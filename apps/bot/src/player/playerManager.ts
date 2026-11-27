import { Client, Guild, PermissionFlagsBits } from "discord.js";
import { LavalinkService } from "../lavalink/lavalinkService";
import { PlayerStore } from "../store/playerStore";
import { LibraryStore } from "../store/libraryStore";
import { RuntimeConfig } from "../config";
import { Logger } from "../logger";
import type { SpotifyCatalog } from "../spotify/spotifyCatalogService";
import { PlayerService } from "./playerService";
import {
  BatchEnqueueResult,
  GuildInfo,
  HealthResponse,
  PlayerStateResponse,
  QueueActor,
  RepeatMode,
  VoiceChannelSummary,
  VoiceChannelsResponse,
  TrackSummary,
} from "../types";

export class PlayerManager {
  private readonly services = new Map<string, PlayerService>();

  constructor(
    private readonly discordClient: Client,
    private readonly lavalink: LavalinkService,
    private readonly store: PlayerStore,
    private readonly libraryStore: LibraryStore,
    private readonly spotifyCatalog: SpotifyCatalog,
    private readonly config: RuntimeConfig,
    private readonly log: Logger,
  ) {}

  async initialize(): Promise<void> {
    this.store.initialize();
    this.lavalink.onFreshSessionAfterReconnect(() => {
      for (const [guildId, service] of this.services) {
        service.recoverAfterSessionLoss().catch((error: unknown) => {
          this.log.error("Failed to reconnect a player after Lavalink restarted.", {
            guildId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
    });
  }

  getService(guildId: string): PlayerService {
    let service = this.services.get(guildId);
    if (!service) {
      service = new PlayerService(
        guildId,
        this.discordClient,
        this.lavalink,
        this.spotifyCatalog,
        this.store,
        this.libraryStore,
        this.config,
        this.log
      );
      this.services.set(guildId, service);
    }
    return service;
  }

  /**
   * Creates the player for every server that was in voice when the bot last
   * stopped, so each one rejoins on its own instead of waiting for someone to
   * use that server. Each player decides whether its saved session is recent
   * enough to rejoin. Returns the servers started.
   */
  restoreSavedSessions(): string[] {
    const guildIds = this.store.listConnectedGuildIds()
      .filter((guildId) => this.discordClient.guilds.cache.has(guildId));
    for (const guildId of guildIds) {
      this.getService(guildId);
    }
    return guildIds;
  }

  /**
   * Someone joined, left or moved voice in this server. Only a server that
   * already has a player can have the bot in voice, so none is created here.
   */
  handleVoiceStateUpdate(guildId: string): void {
    this.services.get(guildId)?.handleVoiceStateChange();
  }

  getDashboardFallbackGuild(): string {
    return this.config.guildId;
  }

  private getRef(guildId?: string): PlayerService {
    return this.getService(guildId || this.getDashboardFallbackGuild());
  }

  async getHealth(): Promise<HealthResponse> {
    return this.getRef().getHealth();
  }
  async getState(guildId?: string): Promise<PlayerStateResponse> {
    return this.getRef(guildId).getState();
  }
  async getVoiceChannels(guildId?: string, userId?: string): Promise<VoiceChannelsResponse> {
    return this.getRef(guildId).getVoiceChannels(undefined, userId);
  }
  async search(query: string, guildId?: string): Promise<{ results: TrackSummary[] }> {
    return this.getRef(guildId).search(query, guildId);
  }
  async connect(voiceChannelId: string, guildId?: string): Promise<PlayerStateResponse> {
    return this.getRef(guildId).connect(voiceChannelId);
  }
  async disconnect(guildId?: string): Promise<PlayerStateResponse> {
    return this.getRef(guildId).disconnect();
  }
  async enqueue(encodedTrack: string, guildId?: string, actor?: QueueActor): Promise<PlayerStateResponse> {
    return this.getRef(guildId).enqueue(encodedTrack, undefined, actor);
  }
  async seek(positionMs: number, guildId?: string): Promise<PlayerStateResponse> {
    return this.getRef(guildId).seek(positionMs);
  }
  async previous(guildId?: string): Promise<PlayerStateResponse> {
    return this.getRef(guildId).previous();
  }
  async shuffleQueue(guildId?: string): Promise<PlayerStateResponse> {
    return this.getRef(guildId).shuffleQueue();
  }
  async setRepeatMode(mode: RepeatMode, guildId?: string): Promise<PlayerStateResponse> {
    return this.getRef(guildId).setRepeatMode(mode);
  }
  async enqueueNext(encodedTrack: string, guildId?: string, actor?: QueueActor): Promise<PlayerStateResponse> {
    return this.getRef(guildId).enqueueNext(encodedTrack, undefined, actor);
  }
  async playNow(encodedTrack: string, guildId?: string, actor?: QueueActor): Promise<PlayerStateResponse> {
    return this.getRef(guildId).playNow(encodedTrack, undefined, actor);
  }
  async enqueueMany(encodedTracks: string[], guildId?: string, actor?: QueueActor): Promise<BatchEnqueueResult> {
    return this.getRef(guildId).enqueueMany(encodedTracks, undefined, actor);
  }
  async pause(guildId?: string): Promise<PlayerStateResponse> {
    return this.getRef(guildId).pause();
  }
  async resume(guildId?: string): Promise<PlayerStateResponse> {
    return this.getRef(guildId).resume();
  }
  async skip(guildId?: string): Promise<PlayerStateResponse> {
    return this.getRef(guildId).skip();
  }
  async stop(guildId?: string): Promise<PlayerStateResponse> {
    return this.getRef(guildId).stop();
  }
  async clearQueue(guildId?: string): Promise<PlayerStateResponse> {
    return this.getRef(guildId).clearQueue();
  }
  async setVolume(volume: number, guildId?: string): Promise<PlayerStateResponse> {
    return this.getRef(guildId).setVolume(volume, guildId);
  }
  async removeQueueItem(index: number, guildId?: string): Promise<PlayerStateResponse> {
    return this.getRef(guildId).removeQueueItem(index);
  }
  async moveQueueItemUp(index: number, guildId?: string): Promise<PlayerStateResponse> {
    return this.getRef(guildId).moveQueueItemUp(index);
  }
  async moveQueueItemDown(index: number, guildId?: string): Promise<PlayerStateResponse> {
    return this.getRef(guildId).moveQueueItemDown(index);
  }
  async moveQueueItem(from: number, to: number, encodedTrack: string, guildId?: string): Promise<PlayerStateResponse> {
    return this.getRef(guildId).moveQueueItem(from, to, encodedTrack);
  }
  async setBoundTextChannelId(channelId: string, guildId?: string): Promise<void> {
    await this.getRef(guildId).setBoundTextChannelId(channelId);
  }

  async getUserDisplayName(userId: string): Promise<string | null> {
    try {
      // Cached by discord.js after the first fetch, so this is cheap on repeat calls.
      const user = await this.discordClient.users.fetch(userId);
      return user.globalName?.trim() || null;
    } catch {
      return null;
    }
  }

  async getSharedGuilds(userId: string): Promise<GuildInfo[]> {
    const guilds = this.discordClient.guilds.cache;
    const results: GuildInfo[] = [];

    for (const guild of guilds.values()) {
      try {
        const member = await guild.members.fetch(userId).catch(() => null);
        if (!member) continue;

        const isAdmin = member.permissions.has(PermissionFlagsBits.ManageGuild);
        results.push({
          id: guild.id,
          name: guild.name,
          icon: guild.iconURL({ size: 64 }) ?? null,
          isAdmin,
        });
      } catch {
        // User is not in this guild, skip
      }
    }

    return results;
  }

  getLibraryStore(): LibraryStore {
    return this.libraryStore;
  }

  /**
   * Returns the admin-configured text channel for bot commands in this guild,
   * or null if no channel lock is set.
   */
  getCommandChannelId(guildId: string): string | null {
    const settings = this.libraryStore.getGuildSettings(guildId);
    return settings.defaultTextChannelId || null;
  }

  /**
   * Returns all text and voice channels the bot can see in a guild.
   */
  async getGuildChannels(guildId: string): Promise<{ textChannels: { id: string; name: string }[]; voiceChannels: { id: string; name: string }[] }> {
    const guild = this.discordClient.guilds.cache.get(guildId);
    if (!guild) return { textChannels: [], voiceChannels: [] };

    const channels = guild.channels.cache;
    const textChannels: { id: string; name: string }[] = [];
    const voiceChannels: { id: string; name: string }[] = [];

    for (const channel of channels.values()) {
      if (channel.type === 0) { // GuildText
        textChannels.push({ id: channel.id, name: channel.name });
      } else if (channel.type === 2 || channel.type === 13) { // GuildVoice or GuildStageVoice
        voiceChannels.push({ id: channel.id, name: channel.name });
      }
    }

    textChannels.sort((a, b) => a.name.localeCompare(b.name));
    voiceChannels.sort((a, b) => a.name.localeCompare(b.name));

    return { textChannels, voiceChannels };
  }
}
