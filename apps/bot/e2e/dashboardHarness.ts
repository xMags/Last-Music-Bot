import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import jwt from "jsonwebtoken";

import { AUTH_COOKIE_NAME, createApp } from "../src/api/createApp";
import type { RuntimeConfig } from "../src/config";
import type { SpotifyAccountStatus, SpotifyAuthManager } from "../src/spotify/spotifyAuthService";
import type { SpotifyPlaylistImportResult, SpotifyPlaylistImporter } from "../src/spotify/spotifyPlaylistImportService";
import { LibraryStore } from "../src/store/libraryStore";
import type {
  GuildInfo,
  HealthResponse,
  MusicController,
  PlayerStateResponse,
  QueueActor,
  TrackSummary,
  VoiceChannelSummary,
  VoiceChannelsResponse,
} from "../src/types";

const TEST_JWT_SECRET = "playwright-jwt-secret";
const TEST_GUILD: GuildInfo = {
  id: "guild-1",
  name: "Smoke Test Guild",
  icon: null,
  isAdmin: true,
};

const TEST_VOICE_CHANNEL: VoiceChannelSummary = {
  id: "voice-1",
  guildId: TEST_GUILD.id,
  guildName: TEST_GUILD.name,
  name: "General",
  type: "voice",
  memberCount: 4,
};

function createTrack(seed: string, title: string, author = "Last Music Bot"): TrackSummary {
  return {
    encodedTrack: `encoded-${seed}`,
    identifier: seed,
    title,
    author,
    durationMs: 180_000,
    uri: `https://example.com/${seed}`,
    artworkUrl: null,
    sourceName: "youtube",
    isStream: false,
  };
}

function cloneTrack(track: TrackSummary): TrackSummary {
  return {
    ...track,
    recommendationReasons: [...(track.recommendationReasons ?? [])],
  };
}

function createState(queue: TrackSummary[] = []): PlayerStateResponse {
  return {
    guildId: TEST_GUILD.id,
    guildName: TEST_GUILD.name,
    bot: {
      ready: true,
      userTag: "LastMusicBot",
      guildId: TEST_GUILD.id,
      guildName: TEST_GUILD.name,
    },
    lavalink: {
      connected: true,
      nodeId: "main",
      sessionResumed: false,
      lastError: null,
    },
    selectedVoiceChannelId: TEST_VOICE_CHANNEL.id,
    allowedVoiceChannels: [TEST_VOICE_CHANNEL],
    connected: true,
    playing: false,
    paused: false,
    volume: 80,
    current: null,
    currentPositionMs: 0,
    queue,
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
}

class DashboardSmokeController implements MusicController {
  private readonly trackedResults = new Map<string, TrackSummary>();
  private queue: TrackSummary[] = [];

  async getHealth(): Promise<HealthResponse> {
    return {
      ok: true,
      timestamp: new Date().toISOString(),
      bot: createState().bot,
      lavalink: createState().lavalink,
    };
  }

  async getState(guildId?: string): Promise<PlayerStateResponse> {
    return {
      ...createState(this.queue.map(cloneTrack)),
      guildId: guildId ?? TEST_GUILD.id,
    };
  }

  async getVoiceChannels(): Promise<VoiceChannelsResponse> {
    return {
      voiceChannels: [TEST_VOICE_CHANNEL],
      viewerVoiceChannelId: TEST_VOICE_CHANNEL.id,
    };
  }

  async search(query: string): Promise<{ results: TrackSummary[] }> {
    const normalized = query.trim().replace(/\s+/g, "-").toLowerCase() || "search";
    const results = [
      createTrack(`${normalized}-1`, `${query} Result 1`, "Smoke Artist"),
      createTrack(`${normalized}-2`, `${query} Result 2`, "Smoke Artist"),
    ];

    for (const result of results) {
      this.trackedResults.set(result.encodedTrack, result);
    }

    return { results };
  }

  async connect(): Promise<PlayerStateResponse> {
    return this.getState();
  }

  async disconnect(): Promise<PlayerStateResponse> {
    this.queue = [];
    return {
      ...createState(),
      connected: false,
    };
  }

  async enqueue(encodedTrack: string, _guildId?: string, actor?: QueueActor): Promise<PlayerStateResponse> {
    const track = cloneTrack(
      this.trackedResults.get(encodedTrack)
      ?? createTrack(encodedTrack.replace(/^encoded-/, ""), `Queued ${encodedTrack}`),
    );
    track.requestedByUserId = actor?.userId ?? null;
    track.requestedByUsername = actor?.username ?? null;
    track.requestedByAvatar = actor?.avatar ?? null;
    this.queue.push(track);
    return this.getState();
  }

  async pause(): Promise<PlayerStateResponse> {
    return this.getState();
  }

  async resume(): Promise<PlayerStateResponse> {
    return this.getState();
  }

  async skip(): Promise<PlayerStateResponse> {
    this.queue.shift();
    return this.getState();
  }

  async stop(): Promise<PlayerStateResponse> {
    this.queue = [];
    return this.getState();
  }

  async setVolume(): Promise<PlayerStateResponse> {
    return this.getState();
  }

  async removeQueueItem(index: number): Promise<PlayerStateResponse> {
    this.queue.splice(index, 1);
    return this.getState();
  }

  async moveQueueItemUp(index: number): Promise<PlayerStateResponse> {
    if (index > 0 && index < this.queue.length) {
      [this.queue[index - 1], this.queue[index]] = [this.queue[index], this.queue[index - 1]];
    }
    return this.getState();
  }

  async moveQueueItemDown(index: number): Promise<PlayerStateResponse> {
    if (index >= 0 && index < this.queue.length - 1) {
      [this.queue[index], this.queue[index + 1]] = [this.queue[index + 1], this.queue[index]];
    }
    return this.getState();
  }

  async setBoundTextChannelId(): Promise<void> {
    return;
  }

  async getSharedGuilds(): Promise<GuildInfo[]> {
    return [TEST_GUILD];
  }

  async getGuildChannels(): Promise<{ textChannels: Array<{ id: string; name: string }>; voiceChannels: Array<{ id: string; name: string }> }> {
    return {
      textChannels: [{ id: "text-1", name: "music" }],
      voiceChannels: [{ id: TEST_VOICE_CHANNEL.id, name: TEST_VOICE_CHANNEL.name }],
    };
  }
}

class DashboardSpotifyAuth implements SpotifyAuthManager {
  private status: SpotifyAccountStatus = {
    configured: true,
    connected: false,
    account: null,
  };

  isConfigured(): boolean {
    return true;
  }

  createAuthorizationUrl(): string {
    return "/api/spotify/callback?code=smoke-code&state=smoke-state";
  }

  async completeAuthorization(): Promise<SpotifyAccountStatus> {
    this.status = {
      configured: true,
      connected: true,
      account: {
        connectedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        scopes: ["playlist-read-private", "playlist-read-collaborative"],
      },
    };
    return this.status;
  }

  async getStatus(): Promise<SpotifyAccountStatus> {
    return this.status;
  }

  disconnect(): boolean {
    this.status = {
      configured: true,
      connected: false,
      account: null,
    };
    return true;
  }

  async getUserAccessToken(): Promise<string | null> {
    return this.status.connected ? "smoke-access-token" : null;
  }
}

class DashboardSpotifyImporter implements SpotifyPlaylistImporter {
  constructor(private readonly libraryStore: LibraryStore) {}

  async importPlaylist(userId: string, url: string): Promise<SpotifyPlaylistImportResult> {
    if (url.includes("fail")) {
      throw new Error("Spotify could not import that playlist.");
    }

    const playlistId = url.split("/playlist/")[1]?.split(/[?#]/)[0] || "smoke-playlist";
    const existing = this.libraryStore.findLinkedPlaylist(userId, "spotify", playlistId);
    const created = !existing;
    const playlist = existing ?? this.libraryStore.getPlaylist(
      userId,
      this.libraryStore.createPlaylist(userId, `Imported ${playlistId}`, {
        externalSource: "spotify",
        externalSourceId: playlistId,
        externalSourceUrl: url,
        externalSnapshotId: `snapshot-${playlistId}`,
        lastImportedAt: new Date().toISOString(),
      }),
    );

    if (!playlist) {
      throw new Error("Failed to create imported playlist.");
    }

    const importedTrackId = `${playlistId}-track-1`;
    const importedCounts = this.libraryStore.countImportedTrackOccurrences(userId, playlist.id, "spotify", playlistId);
    if ((importedCounts.get(importedTrackId) ?? 0) === 0) {
      this.libraryStore.addTrackToPlaylist(userId, playlist.id, createTrack(importedTrackId, `Imported ${playlistId}`), {
        externalSource: "spotify",
        externalSourcePlaylistId: playlistId,
        externalSourceTrackId: importedTrackId,
        importedAt: new Date().toISOString(),
      });
    }

    this.libraryStore.updatePlaylistSourceMetadata(userId, playlist.id, {
      externalSource: "spotify",
      externalSourceId: playlistId,
      externalSourceUrl: url,
      externalSnapshotId: `snapshot-${playlistId}`,
      lastImportedAt: new Date().toISOString(),
    });

    return {
      ok: true,
      playlist: {
        id: playlist.id,
        name: playlist.name,
        created_at: playlist.created_at,
      },
      created,
      summary: {
        totalTracks: 2,
        importedTracks: created ? 1 : 0,
        appendedTracks: created ? 0 : 1,
        skippedUnsupported: 1,
        skippedUnresolvable: 0,
      },
      source: {
        provider: "spotify",
        playlistId,
        playlistUrl: url,
        snapshotId: `snapshot-${playlistId}`,
      },
    };
  }
}

function createConfig(webUrl: string): RuntimeConfig {
  return {
    nodeEnv: "test",
    discordToken: "discord-token",
    configuredDiscordClientId: "configured-client-id",
    allowedVoiceChannelIds: [],
    lavalinkHost: "localhost",
    lavalinkPort: 2333,
    lavalinkPassword: "password",
    spotifyClientId: "spotify-client-id",
    spotifyClientSecret: "spotify-client-secret",
    webHost: "127.0.0.1",
    webPort: Number(new URL(webUrl).port),
    webUrl,
    sqlitePath: path.join(os.tmpdir(), "player.db"),
    librarySqlitePath: path.join(os.tmpdir(), "library.db"),
    discordClientSecret: "discord-client-secret",
    jwtSecret: TEST_JWT_SECRET,
    dashboardPath: path.resolve(process.cwd(), "../../dashboard"),
    resumeTimeoutMs: 300_000,
    discordClientId: "resolved-client-id",
    guildId: TEST_GUILD.id,
    autoDetectedGuild: false,
  };
}

async function getAvailablePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const probe = http.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(port);
      });
    });
  });
}

export async function startDashboardHarness() {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-dashboard-e2e-"));
  const libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
  libraryStore.initialize();
  libraryStore.addLikedTrack("user-a", createTrack("liked-seed", "Liked Seed"));
  libraryStore.addHistoryTrack("user-a", TEST_GUILD.id, createTrack("history-seed", "History Seed"));

  const spotifyAuth = new DashboardSpotifyAuth();
  const port = await getAvailablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const app = createApp({
    controller: new DashboardSmokeController(),
    dashboardPath: path.resolve(process.cwd(), "../../dashboard"),
    libraryStore,
    config: createConfig(baseUrl),
    spotifyAuth,
    spotifyPlaylistImporter: new DashboardSpotifyImporter(libraryStore),
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(port, "127.0.0.1", resolve);
  });
  const sessionToken = jwt.sign(
    {
      userId: "user-a",
      username: "Alice",
      avatar: null,
      discriminator: "0",
    },
    TEST_JWT_SECRET,
    { expiresIn: "7d" },
  );

  return {
    baseUrl,
    authCookie: {
      name: AUTH_COOKIE_NAME,
      value: sessionToken,
      url: baseUrl,
      httpOnly: true,
      sameSite: "Lax" as const,
    },
    async stop() {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      });
      libraryStore.close();
      rmSync(tempDir, { recursive: true, force: true });
    },
  };
}
