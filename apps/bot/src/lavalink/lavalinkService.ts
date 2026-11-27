import { LavalinkManager } from "lavalink-client";
import type { Client } from "discord.js";

import type { RuntimeConfig } from "../config";
import type { Logger } from "../logger";
import type { LavalinkStatus } from "../types";

type ResumedPlayerState = {
  nodeId: string;
  data: any;
};

export class LavalinkService {
  readonly manager: LavalinkManager;

  private readonly resumedPlayers = new Map<string, ResumedPlayerState>();
  private readonly status: LavalinkStatus = {
    connected: false,
    nodeId: null,
    sessionResumed: false,
    lastError: null,
  };

  private resolveNodeReady: (() => void) | null = null;
  /** Whether any Lavalink session has been established yet in this process. */
  private hadSession = false;
  private readonly freshSessionListeners: Array<() => void> = [];
  private nodeReadyPromise = new Promise<void>((resolve) => {
    this.resolveNodeReady = resolve;
  });

  constructor(
    private readonly discordClient: Client,
    private readonly config: RuntimeConfig,
    private readonly log: Logger,
  ) {
    this.manager = new LavalinkManager({
      nodes: [
        {
          authorization: config.lavalinkPassword,
          host: config.lavalinkHost,
          port: config.lavalinkPort,
          id: "main",
          secure: false,
          retryAmount: 10,
          retryDelay: 10_000,
        },
      ],
      autoSkip: false,
      client: {
        id: config.discordClientId,
        username: "Last Music Bot",
      },
      sendToShard: (guildId, payload) => {
        this.discordClient.guilds.cache.get(guildId)?.shard?.send(payload);
      },
      playerOptions: {
        defaultSearchPlatform: "ytmsearch",
        onDisconnect: {
          autoReconnect: false,
          destroyPlayer: false,
        },
      },
    });

    this.bindNodeEvents();
  }

  /** Runs `listener` whenever Lavalink replaces an earlier session with a fresh one. */
  onFreshSessionAfterReconnect(listener: () => void): void {
    this.freshSessionListeners.push(listener);
  }

  init(clientUser: { id: string; username: string }): void {
    this.manager.init(clientUser);
  }

  sendRawData(packet: unknown): void {
    this.manager.sendRawData(packet as never);
  }

  getStatus(): LavalinkStatus {
    return { ...this.status };
  }

  async waitForNodeConnection(timeoutMs = 20_000): Promise<void> {
    if (this.status.connected) {
      return;
    }

    await Promise.race([
      this.nodeReadyPromise,
      new Promise<void>((_, reject) => {
        setTimeout(() => reject(new Error("Timed out waiting for Lavalink node connection.")), timeoutMs);
      }),
    ]);
  }

  getPlayer(guildId: string): any | null {
    try {
      return this.manager.getPlayer(guildId);
    } catch {
      return null;
    }
  }

  createPlayer(options: { guildId: string; voiceChannelId: string; volume: number; nodeId?: string }): any {
    return this.manager.createPlayer({
      guildId: options.guildId,
      voiceChannelId: options.voiceChannelId,
      volume: options.volume,
      node: options.nodeId,
      selfDeaf: true,
      selfMute: false,
      instaUpdateFiltersFix: true,
      applyVolumeAsFilter: false,
    } as never);
  }

  destroyPlayer(guildId: string): void {
    try {
      this.manager.destroyPlayer(guildId);
    } catch {
      // Ignore missing local player records.
    }
  }

  async search(query: string, guildId?: string | null): Promise<any> {
    return this.executeSearch(this.toSearchQuery(query), guildId, "dashboard");
  }

  /** A plain YouTube search, for when YouTube Music finds nothing. */
  async searchYouTube(query: string, guildId?: string | null): Promise<any> {
    return this.executeSearch({ query, source: "ytsearch" }, guildId, "dashboard");
  }

  async searchRaw(query: string, guildId?: string | null, source = "autoplay"): Promise<any> {
    return this.executeSearch({ query }, guildId, source);
  }

  isSpotifyAutoplayAvailable(): boolean {
    return Boolean(this.config.spotifyClientId && this.config.spotifyClientSecret);
  }

  async decodeTrack(encodedTrack: string): Promise<any> {
    const node = this.getLeastLoadedNode();
    return node.decode.singleTrack(encodedTrack, { source: "dashboard" });
  }

  consumeResumedPlayer(guildId: string): ResumedPlayerState | null {
    const payload = this.resumedPlayers.get(guildId) ?? null;

    if (payload) {
      this.resumedPlayers.delete(guildId);
    }

    return payload;
  }

  private async executeSearch(
    query: { query: string; source?: string },
    guildId?: string | null,
    requester = "dashboard",
  ): Promise<any> {
    const player = guildId ? this.getPlayer(guildId) : null;

    if (player) {
      return player.search(query, { source: requester }, false);
    }

    const node = this.getLeastLoadedNode();
    return node.search(query, { source: requester }, false);
  }

  private bindNodeEvents(): void {
    this.manager.nodeManager.on("connect", async (node: any) => {
      this.status.connected = true;
      this.status.nodeId = node.id ?? "main";
      this.status.lastError = null;
      this.emitNodeReady();
      this.log.info("Lavalink node connected.", { nodeId: this.status.nodeId });

      try {
        await node.updateSession(true, this.config.resumeTimeoutMs);
      } catch (error) {
        this.status.lastError = `Failed to enable session resuming: ${String(error)}`;
        this.log.warn(this.status.lastError);
      }
    });

    // Lavalink's "ready" message says whether the session was resumed. A fresh
    // session after an earlier one (Lavalink restarted, or the resume window
    // passed) has no players at all, so every server still in voice must hand
    // its voice details over again or it stays silent until Discord happens to
    // send new ones.
    this.manager.nodeManager.on("raw", (_node: any, payload: unknown) => {
      const message = payload as { op?: unknown; resumed?: unknown } | null;
      if (message?.op !== "ready") {
        return;
      }

      const replacedEarlierSession = this.hadSession && message.resumed !== true;
      this.hadSession = true;
      if (!replacedEarlierSession) {
        return;
      }

      this.log.warn("Lavalink started a fresh session; reconnecting players.");
      // Deferred so the library has stored the new session id first.
      setImmediate(() => {
        for (const listener of this.freshSessionListeners) {
          listener();
        }
      });
    });

    this.manager.nodeManager.on("disconnect", (_node: any, reason: unknown) => {
      this.status.connected = false;
      this.status.lastError = `Lavalink node disconnected: ${String(reason ?? "unknown reason")}`;
      this.resetNodeReady();
      this.log.warn(this.status.lastError);
    });

    this.manager.nodeManager.on("error", (_node: any, error: Error) => {
      this.status.lastError = error.message;
      this.log.error("Lavalink node error.", { message: error.message });
    });

    this.manager.nodeManager.on("resumed", (node: any, _payload: unknown, fetchedPlayers: any[] | unknown) => {
      this.status.sessionResumed = true;
      this.status.connected = true;
      this.status.nodeId = node.id ?? "main";
      const players = Array.isArray(fetchedPlayers) ? fetchedPlayers : [];
      this.log.info("Lavalink session resumed.", {
        nodeId: this.status.nodeId,
        players: players.length,
      });

      for (const playerState of players) {
        this.resumedPlayers.set(playerState.guildId, {
          nodeId: node.id ?? "main",
          data: playerState,
        });
      }

      this.emitNodeReady();
    });
  }

  private emitNodeReady(): void {
    this.resolveNodeReady?.();
    this.resolveNodeReady = null;
  }

  private resetNodeReady(): void {
    this.nodeReadyPromise = new Promise<void>((resolve) => {
      this.resolveNodeReady = resolve;
    });
  }

  private getLeastLoadedNode(): any {
    if (!this.manager.useable) {
      throw new Error("No Lavalink node is currently connected.");
    }

    return this.manager.nodeManager.leastUsedNodes("players")[0];
  }

  private toSearchQuery(query: string): { query: string; source?: string } {
    if (/^https?:\/\//i.test(query)) {
      return { query };
    }

    return {
      query,
      source: "ytmsearch",
    };
  }
}
