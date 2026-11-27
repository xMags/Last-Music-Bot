import { MessageFlags } from "discord.js";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { RuntimeConfig } from "../config";
import type {
  SpotifyCatalogAlbum,
  SpotifyCatalogTrack,
  SpotifyArtistAlbum,
} from "../spotify/spotifyCatalogService";
import { LibraryStore } from "../store/libraryStore";
import { PlayerStore } from "../store/playerStore";
import type { PersistedSnapshot, TrackSummary } from "../types";
import { PlayerService } from "./playerService";
import { cardButtons, cardText, hasFlag } from "../discord/testing/cardPayload";

const sampleTrackInfo = {
  identifier: "track-1",
  title: "Song Title",
  author: "Artist Name",
  duration: 180_000,
  uri: "https://example.com/song",
  artworkUrl: "https://example.com/song.jpg",
  sourceName: "youtube",
  isStream: false,
};

function createRawTrack(encoded: string, infoOverrides: Partial<typeof sampleTrackInfo> = {}) {
  return {
    encoded,
    info: {
      ...sampleTrackInfo,
      ...infoOverrides,
    },
  };
}

function createTrackSummary(overrides: Partial<TrackSummary> = {}) {
  return {
    encodedTrack: "restored-track",
    identifier: "restored-track-1",
    title: "Restored Song",
    author: "Restored Artist",
    durationMs: 180_000,
    uri: "https://example.com/restored-song",
    artworkUrl: null,
    sourceName: "youtube",
    isStream: false,
    requestedByUserId: "user-a",
    requestedByUsername: "Alice",
    requestedByAvatar: null,
    queueSource: "manual" as const,
    autoplaySeedTrackId: null,
    recommendationReasons: [],
    ...overrides,
  };
}

function createSpotifyTrack(
  id: string,
  overrides: Partial<SpotifyCatalogTrack> = {},
): SpotifyCatalogTrack {
  return {
    id,
    name: "Song Title",
    artists: [{ id: "artist-1", name: "Artist Name" }],
    albumId: "album-1",
    albumName: "Album One",
    durationMs: 180_000,
    uri: `spotify:track:${id}`,
    trackNumber: 1,
    discNumber: 1,
    ...overrides,
  };
}

function createSpotifyAlbum(
  id: string,
  tracks: SpotifyCatalogTrack[],
  name = `Album ${id}`,
): SpotifyCatalogAlbum {
  return {
    id,
    name,
    tracks,
  };
}

class FakePlayer {
  connected = true;
  position = 0;
  connectCalls = 0;
  playCalls = 0;
  stopCalls = 0;
  pauseCalls = 0;
  volumeCalls: number[] = [];
  connectFailures: Error[] = [];
  playFailures: Error[] = [];
  pauseFailures: Error[] = [];

  async connect() {
    this.connectCalls += 1;
    const failure = this.connectFailures.shift();
    if (failure) {
      throw failure;
    }
    this.connected = true;
  }

  async setVolume(volume: number) {
    this.volumeCalls.push(volume);
  }

  /** Encoded tracks sent to Lavalink, in order. */
  playedEncoded: string[] = [];

  async play(payload: { position?: number; track?: { encoded?: string } }) {
    this.playCalls += 1;
    if (payload.track?.encoded) this.playedEncoded.push(payload.track.encoded);
    const failure = this.playFailures.shift();
    if (failure) {
      throw failure;
    }
    this.position = payload.position ?? 0;
  }

  async pause() {
    this.pauseCalls += 1;
    const failure = this.pauseFailures.shift();
    if (failure) {
      throw failure;
    }
  }

  async resume() {}

  readonly seekCalls: number[] = [];
  async seek(position: number) {
    this.seekCalls.push(position);
    this.position = position;
  }

  async stopPlaying() {
    this.stopCalls += 1;
  }

  async destroy() {
    this.connected = false;
  }

  async changeVoiceState() {}
}

class FakeLavalinkService {
  manager = new EventEmitter();
  private readonly players = new Map<string, FakePlayer>();
  readonly rawSearchCalls: Array<{ query: string; guildId?: string | null }> = [];
  /** YouTube Music lookups for YouTube tracks, kept apart from autoplay searches. */
  readonly musicMatchCalls: string[] = [];
  waitForNodeConnectionCalls = 0;
  spotifyAvailable = true;
  private readonly rawSearchResults = new Map<string, { tracks: any[] } | Error>();

  getStatus() {
    return {
      connected: true,
      nodeId: "main",
      sessionResumed: false,
      lastError: null,
    };
  }

  async waitForNodeConnection() {
    this.waitForNodeConnectionCalls += 1;
  }

  consumeResumedPlayer() {
    return null;
  }

  getPlayer(guildId: string) {
    return this.players.get(guildId) ?? null;
  }

  createPlayer(options: { guildId: string }) {
    const player = this.players.get(options.guildId) ?? new FakePlayer();
    this.players.set(options.guildId, player);
    return player;
  }

  destroyPlayer(guildId: string) {
    this.players.delete(guildId);
  }

  async search() {
    return { tracks: [] };
  }

  async searchYouTube() {
    return { tracks: [] };
  }

  async searchRaw(query: string, guildId?: string | null, source?: string) {
    if (source === "youtube-music-match") {
      this.musicMatchCalls.push(query);
      const match = this.rawSearchResults.get(query);
      return match instanceof Error ? { tracks: [] } : match ?? { tracks: [] };
    }
    this.rawSearchCalls.push({ query, guildId });
    const result = this.rawSearchResults.get(query);
    if (result instanceof Error) {
      throw result;
    }

    return result ?? { tracks: [] };
  }

  isSpotifyAutoplayAvailable() {
    return this.spotifyAvailable;
  }

  async decodeTrack(encodedTrack: string) {
    return {
      encoded: encodedTrack,
      info: sampleTrackInfo,
    };
  }

  setRawSearchResult(query: string, tracks: any[]) {
    this.rawSearchResults.set(query, { tracks });
  }

  setRawSearchError(query: string, error: Error) {
    this.rawSearchResults.set(query, error);
  }
}

class FakeSpotifyCatalogService {
  configured = true;
  readonly searchCalls: string[] = [];
  readonly trackCalls: string[] = [];
  readonly albumCalls: string[] = [];
  readonly artistAlbumCalls: string[] = [];
  private readonly searchResults = new Map<string, SpotifyCatalogTrack[] | Error>();
  private readonly tracks = new Map<string, SpotifyCatalogTrack | null | Error>();
  private readonly albums = new Map<string, SpotifyCatalogAlbum | null | Error>();
  private readonly artistAlbums = new Map<string, SpotifyArtistAlbum[] | Error>();

  isConfigured() {
    return this.configured;
  }

  async searchTracks(query: string) {
    this.searchCalls.push(query);
    const result = this.searchResults.get(query);
    if (result instanceof Error) {
      throw result;
    }

    return result ?? [];
  }

  async getTrack(trackId: string) {
    this.trackCalls.push(trackId);
    const result = this.tracks.get(trackId);
    if (result instanceof Error) {
      throw result;
    }

    return result ?? null;
  }

  async getAlbum(albumId: string) {
    this.albumCalls.push(albumId);
    const result = this.albums.get(albumId);
    if (result instanceof Error) {
      throw result;
    }

    return result ?? null;
  }

  async getArtistAlbums(artistId: string) {
    this.artistAlbumCalls.push(artistId);
    const result = this.artistAlbums.get(artistId);
    if (result instanceof Error) {
      throw result;
    }

    return result ?? [];
  }

  setSearchResult(query: string, tracks: SpotifyCatalogTrack[]) {
    this.searchResults.set(query, tracks);
  }

  setSearchError(query: string, error: Error) {
    this.searchResults.set(query, error);
  }

  setTrack(trackId: string, track: SpotifyCatalogTrack | null) {
    this.tracks.set(trackId, track);
  }

  setTrackError(trackId: string, error: Error) {
    this.tracks.set(trackId, error);
  }

  setAlbum(albumId: string, album: SpotifyCatalogAlbum | null) {
    this.albums.set(albumId, album);
  }

  setAlbumError(albumId: string, error: Error) {
    this.albums.set(albumId, error);
  }

  setArtistAlbums(artistId: string, albums: SpotifyArtistAlbum[]) {
    this.artistAlbums.set(artistId, albums);
  }

  setArtistAlbumsError(artistId: string, error: Error) {
    this.artistAlbums.set(artistId, error);
  }
}

function createVoiceChannel(id: string, name = id) {
  return {
    id,
    name,
    type: 2,
    members: new Map(),
    permissionsFor() {
      return {
        has() {
          return true;
        },
      };
    },
  };
}

function createGuild(
  guildId: string,
  voiceChannelIds = ["voice-1", "voice-2"],
  memberVoiceChannelByUserId: Record<string, string | null> = {},
) {
  const channelCache = new Map(
    voiceChannelIds.map((channelId) => [channelId, createVoiceChannel(channelId, `Voice ${channelId}`)]),
  );

  Object.entries(memberVoiceChannelByUserId).forEach(([userId, channelId]) => {
    if (!channelId) {
      return;
    }

    const channel = channelCache.get(channelId);
    channel?.members.set(userId, { id: userId });
  });

  const voiceStateCache = new Map(
    Object.entries(memberVoiceChannelByUserId)
      .filter(([, channelId]) => Boolean(channelId))
      .map(([userId, channelId]) => [userId, { id: userId, channelId, member: { user: { bot: false } } }]),
  );

  return {
    id: guildId,
    name: `Guild ${guildId}`,
    voiceStates: { cache: voiceStateCache },
    channels: {
      cache: channelCache,
      async fetch() {
        return channelCache;
      },
    },
    members: {
      me: {},
      async fetchMe() {
        return {};
      },
      async fetch(userId: string) {
        if (!(userId in memberVoiceChannelByUserId)) {
          return null;
        }

        return {
          voice: {
            channelId: memberVoiceChannelByUserId[userId] ?? null,
          },
        };
      },
    },
  };
}

function createConfig(tempDir: string): RuntimeConfig {
  return {
    nodeEnv: "test",
    discordToken: "discord-token",
    proxyMode: "direct",
    configuredDiscordClientId: "configured-client-id",
    allowedVoiceChannelIds: [],
    lavalinkHost: "localhost",
    lavalinkPort: 2333,
    lavalinkPassword: "password",
    spotifyClientId: "spotify-client-id",
    spotifyClientSecret: "spotify-client-secret",
    webHost: "127.0.0.1",
    webPort: 3000,
    webUrl: "http://127.0.0.1:3000",
    sqlitePath: path.join(tempDir, "player.db"),
    librarySqlitePath: path.join(tempDir, "library.db"),
    discordClientSecret: "discord-client-secret",
    sessionSigningKey: "test-session-signing-key",
    dataEncryptionKey: "test-data-encryption-key",
    jwtSecret: "test-jwt-secret",
    dashboardPath: path.resolve(__dirname, "../../../dashboard"),
    resumeTimeoutMs: 300_000,
    discordClientId: "resolved-client-id",
    guildId: "guild-1",
    autoDetectedGuild: false,
  };
}

function createDiscordClient(options: {
  guilds?: Array<ReturnType<typeof createGuild>>;
  textChannels?: Array<{ id: string; guildId?: string; send: (payload: unknown) => Promise<unknown> }>;
} = {}) {
  const guilds = options.guilds ?? [createGuild("guild-1")];
  const guildCache = new Map(guilds.map((guild) => [guild.id, guild]));
  // Text channels belong to guild-1 unless a test says otherwise.
  const channelCache = new Map(
    (options.textChannels ?? []).map((channel) => [channel.id, { guildId: "guild-1", ...channel }]),
  );

  return {
    guilds: {
      cache: guildCache,
      async fetch(guildId?: string) {
        if (guildId) {
          return guildCache.get(guildId) ?? null;
        }

        return new Map([...guildCache.keys()].map((id) => [id, { id }]));
      },
    },
    channels: {
      cache: channelCache,
      async fetch(channelId: string) {
        return channelCache.get(channelId) ?? null;
      },
    },
    user: {
      username: "LastMusicBot",
      discriminator: "0",
    },
    isReady() {
      return true;
    },
  };
}

function createLogger() {
  return {
    info() {},
    warn() {},
    error() {},
  };
}

describe("PlayerService history attribution", () => {
  let tempDir = "";
  let playerStore: PlayerStore | null = null;
  let libraryStore: LibraryStore | null = null;

  afterEach(() => {
    playerStore?.close();
    playerStore = null;
    libraryStore?.close();
    libraryStore = null;

    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = "";
    }
  });

  async function createService(options: {
    connected?: boolean;
    guildSettings?: Record<string, string>;
    configOverrides?: Partial<RuntimeConfig>;
    snapshot?: PersistedSnapshot;
    playerFailures?: {
      connect?: Error[];
      play?: Error[];
      pause?: Error[];
    };
    textChannels?: Array<{ id: string; guildId?: string; sent: unknown[]; send: (payload: unknown) => Promise<unknown> }>;
    voiceChannelIds?: string[];
    memberVoiceChannelByUserId?: Record<string, string | null>;
    rawSearchResults?: Record<string, any[]>;
    rawSearchErrors?: Record<string, Error>;
    spotifySearchResults?: Record<string, SpotifyCatalogTrack[]>;
    spotifySearchErrors?: Record<string, Error>;
    spotifyTracks?: Record<string, SpotifyCatalogTrack | null>;
    spotifyTrackErrors?: Record<string, Error>;
    spotifyAlbums?: Record<string, SpotifyCatalogAlbum | null>;
    spotifyAlbumErrors?: Record<string, Error>;
    spotifyArtistAlbums?: Record<string, SpotifyArtistAlbum[]>;
    spotifyArtistAlbumErrors?: Record<string, Error>;
    spotifyConfigured?: boolean;
  } = {}) {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-player-"));
    const config = {
      ...createConfig(tempDir),
      ...options.configOverrides,
    };
    playerStore = new PlayerStore(config.sqlitePath);
    playerStore.initialize();
    libraryStore = new LibraryStore(config.librarySqlitePath);
    libraryStore.initialize();

    for (const [key, value] of Object.entries(options.guildSettings ?? {})) {
      libraryStore.setGuildSetting("guild-1", key, value);
    }

    if (options.snapshot) {
      playerStore.saveSnapshot(options.snapshot);
    }

    const lavalink = new FakeLavalinkService();
    Object.entries(options.rawSearchResults ?? {}).forEach(([query, tracks]) => {
      lavalink.setRawSearchResult(query, tracks);
    });
    Object.entries(options.rawSearchErrors ?? {}).forEach(([query, error]) => {
      lavalink.setRawSearchError(query, error);
    });
    const player = lavalink.createPlayer({ guildId: "guild-1" });
    player.connectFailures = [...(options.playerFailures?.connect ?? [])];
    player.playFailures = [...(options.playerFailures?.play ?? [])];
    player.pauseFailures = [...(options.playerFailures?.pause ?? [])];
    const spotifyCatalog = new FakeSpotifyCatalogService();
    spotifyCatalog.configured = options.spotifyConfigured ?? Boolean(config.spotifyClientId && config.spotifyClientSecret);
    Object.entries(options.spotifySearchResults ?? {}).forEach(([query, tracks]) => {
      spotifyCatalog.setSearchResult(query, tracks);
    });
    Object.entries(options.spotifySearchErrors ?? {}).forEach(([query, error]) => {
      spotifyCatalog.setSearchError(query, error);
    });
    Object.entries(options.spotifyTracks ?? {}).forEach(([trackId, track]) => {
      spotifyCatalog.setTrack(trackId, track);
    });
    Object.entries(options.spotifyTrackErrors ?? {}).forEach(([trackId, error]) => {
      spotifyCatalog.setTrackError(trackId, error);
    });
    Object.entries(options.spotifyAlbums ?? {}).forEach(([albumId, album]) => {
      spotifyCatalog.setAlbum(albumId, album);
    });
    Object.entries(options.spotifyAlbumErrors ?? {}).forEach(([albumId, error]) => {
      spotifyCatalog.setAlbumError(albumId, error);
    });
    Object.entries(options.spotifyArtistAlbums ?? {}).forEach(([artistId, albums]) => {
      spotifyCatalog.setArtistAlbums(artistId, albums);
    });
    Object.entries(options.spotifyArtistAlbumErrors ?? {}).forEach(([artistId, error]) => {
      spotifyCatalog.setArtistAlbumsError(artistId, error);
    });

    const textChannels = options.textChannels ?? [];
    const discordClient = createDiscordClient({
      guilds: [
        createGuild(
          "guild-1",
          options.voiceChannelIds,
          options.memberVoiceChannelByUserId ?? { "user-a": "voice-1" },
        ),
      ],
      textChannels,
    });

    const service = new PlayerService(
      "guild-1",
      discordClient as any,
      lavalink as any,
      spotifyCatalog as any,
      playerStore,
      libraryStore,
      config,
      createLogger() as any,
    );

    await service.initialize();
    const internal = service as unknown as {
      connected: boolean;
      selectedVoiceChannelId: string | null;
      current: unknown;
      pendingHistoryTrackEncoded: string | null;
    };
    if (options.connected !== false) {
      internal.connected = true;
      internal.selectedVoiceChannelId = "voice-1";
    }

    return { service, lavalink, discordClient, spotifyCatalog };
  }

  it("records history when a queued track starts for an authenticated requester", async () => {
    const { service, lavalink } = await createService();

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice" });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, { encoded: "encoded-track", info: sampleTrackInfo });
    await delay(0);

    const history = libraryStore?.getHistory("user-a", 10) ?? [];
    expect(history).toHaveLength(1);
    expect(history[0]?.track.title).toBe("Song Title");
  });

  it("skips history writes for ownerless queued tracks", async () => {
    const { service, lavalink } = await createService();

    await service.enqueue("encoded-track");
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, { encoded: "encoded-track", info: sampleTrackInfo });
    await delay(0);

    expect(libraryStore?.getHistory("user-a", 10) ?? []).toEqual([]);
  });

  it("does not create history for already-current restored tracks", async () => {
    const { service, lavalink } = await createService();
    const internal = service as unknown as {
      current: {
        encodedTrack: string;
        identifier: string | null;
        title: string;
        author: string;
        durationMs: number;
        uri: string | null;
        artworkUrl: string | null;
        sourceName: string | null;
        isStream: boolean;
        requestedByUserId: string | null;
        requestedByUsername: string | null;
      } | null;
      pendingHistoryTrackEncoded: string | null;
    };

    internal.current = {
      encodedTrack: "encoded-track",
      identifier: "track-1",
      title: "Song Title",
      author: "Artist Name",
      durationMs: 180_000,
      uri: "https://example.com/song",
      artworkUrl: "https://example.com/song.jpg",
      sourceName: "youtube",
      isStream: false,
      requestedByUserId: "user-a",
      requestedByUsername: "Alice",
    };
    internal.pendingHistoryTrackEncoded = null;

    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, { encoded: "encoded-track", info: sampleTrackInfo });
    await delay(0);

    expect(libraryStore?.getHistory("user-a", 10) ?? []).toEqual([]);
  });

  it("uses the guild default volume for a new idle session", async () => {
    const { service, lavalink } = await createService({
      connected: false,
      guildSettings: {
        defaultVolume: "65",
      },
    });

    const state = await service.getState();
    expect(state.volume).toBe(65);
  });

  it("preserves snapshot volume over the configured guild default", async () => {
    const { service, lavalink } = await createService({
      connected: false,
      guildSettings: {
        defaultVolume: "65",
      },
      snapshot: {
        guildId: "guild-1",
        selectedVoiceChannelId: "voice-1",
        connected: false,
        paused: false,
        volume: 33,
        current: null,
        currentPositionMs: 0,
        queue: [],
        updatedAt: "2026-04-06T00:00:00.000Z",
      },
    });

    const state = await service.getState();
    expect(state.volume).toBe(33);
  });

  it("prefers the saved default voice channel once a session is disconnected", async () => {
    const { service, lavalink } = await createService({
      guildSettings: {
        defaultVoiceChannelId: "voice-2",
      },
    });

    await service.disconnect();

    const state = await service.getState();
    expect(state.connected).toBe(false);
    expect(state.selectedVoiceChannelId).toBe("voice-2");
  });

  it("retries transient restore-time Lavalink readiness failures without a fixed restore sleep", async () => {
    const { service, lavalink } = await createService({
      connected: false,
      snapshot: {
        guildId: "guild-1",
        selectedVoiceChannelId: "voice-1",
        connected: true,
        paused: false,
        volume: 55,
        current: createTrackSummary(),
        currentPositionMs: 42_000,
        queue: [],
        updatedAt: new Date().toISOString(),
      },
      playerFailures: {
        connect: [new Error("Player is not ready yet.")],
      },
    });

    const state = await service.getState();
    const player = lavalink.getPlayer("guild-1");

    expect(lavalink.waitForNodeConnectionCalls).toBe(1);
    expect(player?.connectCalls).toBe(2);
    expect(player?.playCalls).toBe(1);
    expect(player?.position).toBe(42_000);
    expect(state.connected).toBe(true);
    expect(state.current?.title).toBe("Restored Song");
    expect(state.lastError).toBeNull();
  });

  it("keeps a playing session playing after a restart and a paused one paused", async () => {
    for (const savedPaused of [false, true]) {
      const { service, lavalink } = await createService({
        connected: false,
        snapshot: {
          guildId: "guild-1",
          selectedVoiceChannelId: "voice-1",
          connected: true,
          paused: savedPaused,
          volume: 55,
          current: createTrackSummary(),
          currentPositionMs: 30_000,
          queue: [],
          updatedAt: new Date().toISOString(),
        },
      });

      const state = await service.getState();
      const player = lavalink.getPlayer("guild-1");

      expect(player?.playCalls).toBe(1);
      expect(state.paused).toBe(savedPaused);
      expect(state.playing).toBe(!savedPaused);
    }
  });

  it("skips restore cleanly after retry exhaustion and remains usable", async () => {
    const { service, lavalink } = await createService({
      connected: false,
      snapshot: {
        guildId: "guild-1",
        selectedVoiceChannelId: "voice-1",
        connected: true,
        paused: false,
        volume: 55,
        current: createTrackSummary(),
        currentPositionMs: 12_000,
        queue: [],
        updatedAt: new Date().toISOString(),
      },
      playerFailures: {
        connect: [
          new Error("Player is not ready yet."),
          new Error("Player is not ready yet."),
          new Error("Player is not ready yet."),
          new Error("Player is not ready yet."),
        ],
      },
    });

    const state = await service.getState();
    const persistedSnapshot = playerStore?.loadSnapshot("guild-1");

    expect(state.connected).toBe(false);
    expect(state.playing).toBe(false);
    expect(state.paused).toBe(false);
    expect(state.lastError).toBe("Player is not ready yet.");
    expect(persistedSnapshot?.connected).toBe(false);
    expect(persistedSnapshot?.current?.title).toBe("Restored Song");
    expect(lavalink.getPlayer("guild-1")?.connectCalls).toBe(4);

    const reconnectState = await service.connect("voice-1");

    expect(reconnectState.connected).toBe(true);
    expect(reconnectState.current?.title).toBe("Restored Song");
    expect(reconnectState.lastError).toBeNull();
    expect(lavalink.getPlayer("guild-1")?.playCalls).toBe(1);
  });

  it("hands cached voice details to a fresh Lavalink session and resumes the song", async () => {
    const { service, lavalink } = await createService();
    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(0);

    const player = lavalink.getPlayer("guild-1") as any;
    const updatePlayer = vi.fn().mockResolvedValue(undefined);
    player.voice = { token: "voice-token", endpoint: "voice.discord.media", sessionId: "voice-session", channelId: "voice-1" };
    player.node = { updatePlayer };
    const playCallsBefore = player.playCalls;
    const connectCallsBefore = player.connectCalls;

    await service.recoverAfterSessionLoss();

    expect(updatePlayer).toHaveBeenCalledWith(expect.objectContaining({
      guildId: "guild-1",
      playerOptions: {
        voice: { token: "voice-token", endpoint: "voice.discord.media", sessionId: "voice-session", channelId: "voice-1" },
      },
    }));
    expect(player.connectCalls).toBe(connectCallsBefore);
    expect(player.playCalls).toBe(playCallsBefore + 1);
    expect((await service.getState()).current?.encodedTrack).toBe("encoded-track");
  });

  it("asks Discord for new voice details when none are cached", async () => {
    const { service, lavalink } = await createService();
    const player = lavalink.getPlayer("guild-1") as any;
    const connectCallsBefore = player.connectCalls;

    await service.recoverAfterSessionLoss();

    expect(player.connectCalls).toBe(connectCallsBefore + 1);
  });

  it("does not rejoin a voice session saved more than 30 minutes ago", async () => {
    const { service, lavalink } = await createService({
      connected: false,
      snapshot: {
        guildId: "guild-1",
        selectedVoiceChannelId: "voice-1",
        connected: true,
        paused: false,
        volume: 55,
        current: createTrackSummary(),
        currentPositionMs: 12_000,
        queue: [],
        updatedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      },
    });

    const state = await service.getState();

    expect(state.connected).toBe(false);
    expect(state.lastError).toBeNull();
    expect(state.current?.title).toBe("Restored Song");
    expect(lavalink.getPlayer("guild-1")?.connectCalls).toBe(0);
    expect(playerStore?.loadSnapshot("guild-1")?.connected).toBe(false);
  });

  it("counts only people in the bot's channel, ignoring bots", async () => {
    const { service, discordClient } = await createService({
      memberVoiceChannelByUserId: { "user-a": "voice-1", "user-b": "voice-2" },
    });
    const internal = service as unknown as { countListenersInSelectedChannel(): number | null };
    const voiceStates = (discordClient.guilds.cache.get("guild-1") as any).voiceStates.cache as Map<string, any>;

    expect(internal.countListenersInSelectedChannel()).toBe(1);

    voiceStates.set("other-bot", { id: "other-bot", channelId: "voice-1", member: { user: { bot: true } } });
    expect(internal.countListenersInSelectedChannel()).toBe(1);

    voiceStates.delete("user-a");
    expect(internal.countListenersInSelectedChannel()).toBe(0);
  });

  it("leaves an empty voice channel and says why in the server's text channel", async () => {
    const sent: unknown[] = [];
    const { service, discordClient } = await createService({
      guildSettings: { lastBoundTextChannelId: "text-1" },
      textChannels: [
        {
          id: "text-1",
          sent,
          async send(payload: unknown) {
            sent.push(payload);
            return payload;
          },
        },
      ],
    });
    const internal = service as unknown as { leaveIdleVoiceChannel(): Promise<void> };
    const voiceStates = (discordClient.guilds.cache.get("guild-1") as any).voiceStates.cache as Map<string, any>;

    // Someone is still listening: stay.
    await internal.leaveIdleVoiceChannel();
    expect((await service.getState()).connected).toBe(true);
    expect(sent).toHaveLength(0);

    voiceStates.delete("user-a");
    await internal.leaveIdleVoiceChannel();

    expect((await service.getState()).connected).toBe(false);
    expect(sent).toHaveLength(1);
    expect(hasFlag(sent[0] as any, MessageFlags.IsComponentsV2)).toBe(true);
    expect(cardText(sent[0] as any)).toContain("Nobody was listening in <#voice-1> for 10 minutes.");
    expect(cardText(sent[0] as any)).toContain("Use /connect to bring me back.");
  });

  it("limits discoverable voice channels to the configured guild voice lock", async () => {
    const { service, lavalink } = await createService({
      connected: false,
      guildSettings: {
        defaultVoiceChannelId: "voice-2",
      },
      voiceChannelIds: ["voice-1", "voice-2", "voice-3"],
    });

    const payload = await service.getVoiceChannels();
    expect(payload.voiceChannels.map((channel) => channel.id)).toEqual(["voice-2"]);
  });

  it("does not advance the queue on track ends the bot caused itself", async () => {
    const { service, lavalink } = await createService();

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(0);
    await service.enqueue("encoded-manual-2", undefined, { userId: "user-b", username: "Bob", avatar: null });

    // Restarting the same song over a live player (as connect does) reports "replaced".
    lavalink.manager.emit("trackEnd", { guildId: "guild-1" }, createRawTrack("encoded-track"), { reason: "replaced" });
    lavalink.manager.emit("queueEnd", { guildId: "guild-1" }, createRawTrack("encoded-track"), { reason: "cleanup" });
    await delay(0);

    let state = await service.getState();
    expect(state.current?.encodedTrack).toBe("encoded-track");
    expect(state.queue.map((track) => track.encodedTrack)).toEqual(["encoded-manual-2"]);

    // A genuine end still advances.
    lavalink.manager.emit("trackEnd", { guildId: "guild-1" }, createRawTrack("encoded-track"), { reason: "finished" });
    await delay(0);

    state = await service.getState();
    expect(state.current?.encodedTrack).toBe("encoded-manual-2");
    expect(state.queue).toEqual([]);
  });

  it("puts a play-next song first and starts a play-now song right away", async () => {
    const { service, lavalink } = await createService();

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(0);
    await service.enqueue("encoded-later", undefined, { userId: "user-a", username: "Alice", avatar: null });

    await service.enqueueNext("encoded-next", undefined, { userId: "user-b", username: "Bob", avatar: null });
    let state = await service.getState();
    expect(state.current?.encodedTrack).toBe("encoded-track");
    expect(state.queue.map((track) => track.encodedTrack)).toEqual(["encoded-next", "encoded-later"]);
    expect(state.queue[0]?.requestedByUsername).toBe("Bob");

    await service.playNow("encoded-now", undefined, { userId: "user-b", username: "Bob", avatar: null });
    state = await service.getState();
    expect(state.current?.encodedTrack).toBe("encoded-now");
    expect(state.queue.map((track) => track.encodedTrack)).toEqual(["encoded-next", "encoded-later"]);

    // The replaced song's end must not skip the new one.
    lavalink.manager.emit("trackEnd", { guildId: "guild-1" }, createRawTrack("encoded-track"), { reason: "replaced" });
    await delay(0);
    expect((await service.getState()).current?.encodedTrack).toBe("encoded-now");
  });

  it("goes back to the previous song, or restarts the current one when it is well underway", async () => {
    const { service, lavalink } = await createService();
    const player = lavalink.getPlayer("guild-1") as any;

    await service.enqueue("encoded-first", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-first"));
    await delay(0);
    await service.enqueue("encoded-second", undefined, { userId: "user-a", username: "Alice", avatar: null });
    await service.skip();
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-second", { identifier: "track-2", title: "Second" }));
    await delay(0);

    let state = await service.getState();
    expect(state.canGoBack).toBe(true);

    // Well into the song: Previous restarts it.
    player.position = 30_000;
    await service.previous();
    expect(player.seekCalls).toEqual([0]);
    expect((await service.getState()).current?.encodedTrack).toBe("encoded-second");

    // Near the start: Previous goes back, and the song left plays next.
    player.position = 1_000;
    state = await service.previous();
    expect(state.current?.encodedTrack).toBe("encoded-first");
    expect(state.queue[0]?.encodedTrack).toBe("encoded-second");
  });

  it("shuffles queued songs but keeps radio songs at the end", async () => {
    const { service, lavalink } = await createService();
    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(0);

    await expect(service.shuffleQueue()).rejects.toThrow("Add at least two songs");

    const queued = Array.from({ length: 12 }, (_, index) => `encoded-q${index}`);
    for (const encoded of queued) {
      await service.enqueue(encoded, undefined, { userId: "user-a", username: "Alice", avatar: null });
    }
    const state = await service.shuffleQueue();
    const order = state.queue.map((track) => track.encodedTrack);
    expect([...order].sort()).toEqual([...queued].sort());
    expect(order).not.toEqual(queued);
  });

  it("plays the YouTube Music version, falls back to YouTube on failure, then tries YouTube Music again", async () => {
    const musicCover = "https://lh3.googleusercontent.com/song-cover=w1000-h1000";
    const { service, lavalink } = await createService({
      guildSettings: { autoplayEnabled: "false" },
      rawSearchResults: {
        "song title artist name": [
          createRawTrack("encoded-music-song", { identifier: "music-song", duration: 181_000, artworkUrl: musicCover }),
        ],
      },
    });

    let state = await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    const player = lavalink.getPlayer("guild-1")!;
    expect(player.playedEncoded.at(-1)).toBe("encoded-music-song");
    expect(state.current?.identifier).toBe("music-song");
    expect(state.current?.artworkUrl).toBe(musicCover);
    expect(state.current?.requestedByUsername).toBe("Alice");

    // The YouTube Music version fails: the YouTube version plays, and nothing is skipped.
    lavalink.manager.emit("trackError", { guildId: "guild-1" }, { encoded: "encoded-music-song" }, { exception: { message: "blocked" } });
    await delay(0);
    state = await service.getState();
    expect(player.playedEncoded.at(-1)).toBe("encoded-track");
    expect(state.current?.encodedTrack).toBe("encoded-track");
    expect(state.lastError).toBeNull();

    // The next song starts with YouTube Music again.
    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackEnd", { guildId: "guild-1" }, { encoded: "encoded-track" }, { reason: "finished" });
    await delay(0);
    state = await service.getState();
    expect(player.playedEncoded.at(-1)).toBe("encoded-music-song");
    expect(state.current?.identifier).toBe("music-song");
    expect(lavalink.musicMatchCalls).toEqual(["song title artist name"]);
  });

  it("keeps the YouTube version when YouTube Music has no matching song", async () => {
    const { service, lavalink } = await createService({ guildSettings: { autoplayEnabled: "false" } });

    const state = await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });

    expect(lavalink.getPlayer("guild-1")?.playedEncoded.at(-1)).toBe("encoded-track");
    expect(state.current?.artworkUrl).toBe("https://example.com/song.jpg");
  });

  it("moves a queued song by drag and drop, and refuses when the queue changed", async () => {
    const { service, lavalink } = await createService({ guildSettings: { autoplayEnabled: "false" } });
    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(0);
    for (const encoded of ["encoded-a", "encoded-b", "encoded-c", "encoded-d"]) {
      await service.enqueue(encoded, undefined, { userId: "user-a", username: "Alice", avatar: null });
    }

    const state = await service.moveQueueItem(3, 0, "encoded-d");
    expect(state.queue.map((track) => track.encodedTrack)).toEqual(["encoded-d", "encoded-a", "encoded-b", "encoded-c"]);

    // The caller saw a different song at that spot: nothing moves.
    await expect(service.moveQueueItem(1, 3, "encoded-b")).rejects.toThrow("The queue changed");
    await expect(service.moveQueueItem(0, 9, "encoded-d")).rejects.toThrow("can't be moved below");
    const unchanged = await service.getState();
    expect(unchanged.queue.map((track) => track.encodedTrack)).toEqual(["encoded-d", "encoded-a", "encoded-b", "encoded-c"]);
  });

  it("repeats the current song or the whole queue when asked", async () => {
    const { service, lavalink } = await createService({ guildSettings: { autoplayEnabled: "false" } });
    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(0);
    await service.enqueue("encoded-next", undefined, { userId: "user-a", username: "Alice", avatar: null });

    let state = await service.setRepeatMode("one");
    expect(state.repeatMode).toBe("one");
    lavalink.manager.emit("trackEnd", { guildId: "guild-1" }, createRawTrack("encoded-track"), { reason: "finished" });
    await delay(0);
    state = await service.getState();
    expect(state.current?.encodedTrack).toBe("encoded-track");
    expect(state.queue.map((track) => track.encodedTrack)).toEqual(["encoded-next"]);

    await service.setRepeatMode("all");
    lavalink.manager.emit("trackEnd", { guildId: "guild-1" }, createRawTrack("encoded-track"), { reason: "finished" });
    await delay(0);
    state = await service.getState();
    expect(state.current?.encodedTrack).toBe("encoded-next");
    expect(state.queue.map((track) => track.encodedTrack)).toEqual(["encoded-track"]);
  });

  it("seeks within the current song", async () => {
    const { service, lavalink } = await createService();
    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(0);

    await service.seek(60_000);
    await service.seek(10_000_000);

    // Past the end is held just short of it, so the song does not end at once.
    expect((lavalink.getPlayer("guild-1") as any).seekCalls).toEqual([60_000, 179_000]);
  });

  it("starts a play-next song when nothing is playing", async () => {
    const { service } = await createService();

    await service.enqueueNext("encoded-next", undefined, { userId: "user-a", username: "Alice", avatar: null });

    const state = await service.getState();
    expect(state.current?.encodedTrack).toBe("encoded-next");
    expect(state.queue).toEqual([]);
  });

  it("skips only the song that failed, not the one after it", async () => {
    const { service, lavalink } = await createService();

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(0);
    await service.enqueue("encoded-manual-2", undefined, { userId: "user-b", username: "Bob", avatar: null });
    await service.enqueue("encoded-manual-3", undefined, { userId: "user-b", username: "Bob", avatar: null });

    // Lavalink reports a load failure as an exception followed by a "loadFailed" end
    // for the same track; with the bot's own queue the library surfaces it as queueEnd.
    const failed = createRawTrack("encoded-track");
    lavalink.manager.emit("trackError", { guildId: "guild-1" }, failed, {
      exception: { message: "All clients failed to load the item. Client [WEB] failed: internal detail" },
    });
    lavalink.manager.emit("queueEnd", { guildId: "guild-1" }, failed, { reason: "loadFailed" });
    await delay(0);

    const state = await service.getState();
    expect(state.current?.encodedTrack).toBe("encoded-manual-2");
    expect(state.queue.map((track) => track.encodedTrack)).toEqual(["encoded-manual-3"]);
    expect(state.lastError).toBe("A song couldn't be played, so it was skipped.");
  });

  it("keeps the skipped notice for the replacement song only", async () => {
    const { service, lavalink } = await createService();

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(0);
    await service.enqueue("encoded-manual-2", undefined, { userId: "user-b", username: "Bob", avatar: null });
    await service.enqueue("encoded-manual-3", undefined, { userId: "user-b", username: "Bob", avatar: null });

    const failed = createRawTrack("encoded-track");
    lavalink.manager.emit("trackError", { guildId: "guild-1" }, failed, { exception: { message: "load failed" } });
    lavalink.manager.emit("queueEnd", { guildId: "guild-1" }, failed, { reason: "loadFailed" });
    await delay(0);

    // The replacement starting keeps the notice.
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-manual-2"));
    await delay(0);
    expect((await service.getState()).lastError).toBe("A song couldn't be played, so it was skipped.");

    // The song after it clears the notice.
    lavalink.manager.emit("trackEnd", { guildId: "guild-1" }, createRawTrack("encoded-manual-2"), { reason: "finished" });
    await delay(0);
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-manual-3"));
    await delay(0);
    expect((await service.getState()).lastError).toBeNull();
  });

  it("stops after five songs in a row fail and keeps the rest of the queue", async () => {
    const { service, lavalink } = await createService();

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(0);
    for (const encoded of ["encoded-f2", "encoded-f3", "encoded-f4", "encoded-f5", "encoded-ok-6", "encoded-ok-7"]) {
      await service.enqueue(encoded, undefined, { userId: "user-a", username: "Alice", avatar: null });
    }

    for (const encoded of ["encoded-track", "encoded-f2", "encoded-f3", "encoded-f4", "encoded-f5"]) {
      lavalink.manager.emit("trackError", { guildId: "guild-1" }, createRawTrack(encoded), {
        exception: { message: "All clients failed to load the item." },
      });
      await delay(0);
    }

    // The last failure's own "loadFailed" end must not restart playback.
    lavalink.manager.emit("queueEnd", { guildId: "guild-1" }, createRawTrack("encoded-f5"), { reason: "loadFailed" });
    await delay(0);

    let state = await service.getState();
    expect(state.current).toBeNull();
    expect(state.playing).toBe(false);
    expect(state.queue.map((track) => track.encodedTrack)).toEqual(["encoded-ok-6", "encoded-ok-7"]);
    expect(state.lastError).toBe(
      "Several songs in a row couldn't be played, so playback stopped. Add a song to start again.",
    );

    // Adding a song starts the kept queue again.
    await service.enqueue("encoded-new", undefined, { userId: "user-a", username: "Alice", avatar: null });
    state = await service.getState();
    expect(state.current?.encodedTrack).toBe("encoded-ok-6");
    expect(state.queue.map((track) => track.encodedTrack)).toEqual(["encoded-ok-7", "encoded-new"]);
  });

  it("does not autoplay when the guild toggle is disabled", async () => {
    const { service, lavalink, spotifyCatalog } = await createService({
      guildSettings: { autoplayEnabled: "false" },
    });

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(250);

    lavalink.manager.emit("trackEnd", { guildId: "guild-1" });
    await delay(0);

    const state = await service.getState();
    expect(state.current).toBeNull();
    expect(state.playing).toBe(false);
    expect(lavalink.rawSearchCalls).toEqual([]);
    expect(spotifyCatalog.searchCalls).toEqual([]);
  });

  it("autoplays a fresh Spotify-related track and preserves requester ownership", async () => {
    const seedTrack = createSpotifyTrack("spotify-track-1");
    const nextTrack = createSpotifyTrack("spotify-track-2", {
      name: "Next Song",
      artists: [{ id: "artist-2", name: "Next Artist" }],
      albumId: "album-2",
      albumName: "Album Two",
    });
    const { service, lavalink, spotifyCatalog } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
      spotifySearchResults: {
        "Song Title Artist Name": [seedTrack, nextTrack],
        "Artist Name": [nextTrack],
        "Song Title": [nextTrack],
      },
      spotifyArtistAlbums: {
        "artist-1": [],
      },
      rawSearchResults: {
        "https://open.spotify.com/track/spotify-track-2": [
          createRawTrack("spotify-next", {
            identifier: "spotify-track-2",
            title: "Next Song",
            author: "Next Artist",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-2",
          }),
        ],
      },
    });

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(250);

    lavalink.manager.emit("trackEnd", { guildId: "guild-1" });
    await delay(0);

    let state = await service.getState();
    expect(state.current?.identifier).toBe("spotify-track-2");
    expect(state.current?.requestedByUserId).toBe("user-a");
    expect(state.current?.requestedByUsername).toBe("Alice");
    expect(state.current?.requestedByAvatar).toBeNull();
    expect(spotifyCatalog.searchCalls).toEqual(["Song Title Artist Name", "Song Title Artist Name", "Artist Name", "Song Title"]);
    expect(lavalink.rawSearchCalls.map((call) => call.query)).toEqual(["https://open.spotify.com/track/spotify-track-2"]);

    lavalink.manager.emit(
      "trackStart",
      { guildId: "guild-1" },
      createRawTrack("spotify-next", {
        identifier: "spotify-track-2",
        title: "Next Song",
        author: "Next Artist",
        sourceName: "spotify",
        uri: "https://open.spotify.com/track/spotify-track-2",
      }),
    );
    await delay(0);

    const history = libraryStore?.getHistory("user-a", 10) ?? [];
    expect(history).toHaveLength(2);
    expect(history[0]?.track.identifier).toBe("spotify-track-2");

    state = await service.getState();
    expect(state.current?.identifier).toBe("spotify-track-2");
  });

  it("builds a visible autoplay tail with metadata behind the current track", async () => {
    const seedTrack = createSpotifyTrack("spotify-track-1");
    const autoplayTwo = createSpotifyTrack("spotify-track-2", {
      name: "Second Song",
      artists: [{ id: "artist-2", name: "Second Artist" }],
      albumId: "album-2",
      albumName: "Album Two",
    });
    const autoplayThree = createSpotifyTrack("spotify-track-3", {
      name: "Third Song",
      artists: [{ id: "artist-3", name: "Third Artist" }],
      albumId: "album-3",
      albumName: "Album Three",
    });
    const autoplayFour = createSpotifyTrack("spotify-track-4", {
      name: "Fourth Song",
      artists: [{ id: "artist-4", name: "Fourth Artist" }],
      albumId: "album-4",
      albumName: "Album Four",
    });
    const { service, lavalink } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
      spotifySearchResults: {
        "Song Title Artist Name": [seedTrack, autoplayTwo, autoplayThree, autoplayFour],
        "Artist Name": [autoplayTwo, autoplayThree, autoplayFour],
        "Song Title": [autoplayThree, autoplayFour],
      },
      spotifyArtistAlbums: {
        "artist-1": [],
      },
      rawSearchResults: {
        "https://open.spotify.com/track/spotify-track-2": [
          createRawTrack("spotify-two", {
            identifier: "spotify-track-2",
            title: "Second Song",
            author: "Second Artist",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-2",
          }),
        ],
        "https://open.spotify.com/track/spotify-track-3": [
          createRawTrack("spotify-three", {
            identifier: "spotify-track-3",
            title: "Third Song",
            author: "Third Artist",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-3",
          }),
        ],
        "https://open.spotify.com/track/spotify-track-4": [
          createRawTrack("spotify-four", {
            identifier: "spotify-track-4",
            title: "Fourth Song",
            author: "Fourth Artist",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-4",
          }),
        ],
      },
    });

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(250);

    const state = await service.getState();
    expect(state.queue).toHaveLength(3);
    expect(state.queue.every((track) => track.queueSource === "autoplay")).toBe(true);
    expect(state.queue.every((track) => (track.recommendationReasons ?? []).length > 0)).toBe(true);
    expect(state.queue[0]?.autoplaySeedTrackId).toBe("track-1");
  });

  it("does not rebuild autoplay in the background after skipping onto an already buffered autoplay track", async () => {
    const seedTrack = createSpotifyTrack("spotify-track-1");
    const autoplayTwo = createSpotifyTrack("spotify-track-2", {
      name: "Second Song",
      artists: [{ id: "artist-2", name: "Second Artist" }],
      albumId: "album-2",
      albumName: "Album Two",
    });
    const autoplayThree = createSpotifyTrack("spotify-track-3", {
      name: "Third Song",
      artists: [{ id: "artist-3", name: "Third Artist" }],
      albumId: "album-3",
      albumName: "Album Three",
    });
    const autoplayFour = createSpotifyTrack("spotify-track-4", {
      name: "Fourth Song",
      artists: [{ id: "artist-4", name: "Fourth Artist" }],
      albumId: "album-4",
      albumName: "Album Four",
    });
    const { service, lavalink, spotifyCatalog } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
      spotifySearchResults: {
        "Song Title Artist Name": [seedTrack, autoplayTwo, autoplayThree, autoplayFour],
        "Artist Name": [autoplayTwo, autoplayThree, autoplayFour],
        "Song Title": [autoplayThree, autoplayFour],
      },
      spotifyArtistAlbums: {
        "artist-1": [],
      },
      rawSearchResults: {
        "https://open.spotify.com/track/spotify-track-2": [
          createRawTrack("spotify-two", {
            identifier: "spotify-track-2",
            title: "Second Song",
            author: "Second Artist",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-2",
          }),
        ],
        "https://open.spotify.com/track/spotify-track-3": [
          createRawTrack("spotify-three", {
            identifier: "spotify-track-3",
            title: "Third Song",
            author: "Third Artist",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-3",
          }),
        ],
        "https://open.spotify.com/track/spotify-track-4": [
          createRawTrack("spotify-four", {
            identifier: "spotify-track-4",
            title: "Fourth Song",
            author: "Fourth Artist",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-4",
          }),
        ],
      },
    });

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(250);

    const searchCallsBeforeSkip = [...spotifyCatalog.searchCalls];
    const rawCallsBeforeSkip = lavalink.rawSearchCalls.map((call) => call.query);

    await service.skip();
    await delay(250);

    expect(spotifyCatalog.searchCalls).toEqual(searchCallsBeforeSkip);
    expect(lavalink.rawSearchCalls.map((call) => call.query)).toEqual(rawCallsBeforeSkip);
  });

  it("keeps manual queue items ahead of the autoplay tail after a user enqueue", async () => {
    const seedTrack = createSpotifyTrack("spotify-track-1");
    const autoplayTwo = createSpotifyTrack("spotify-track-2", {
      name: "Second Song",
      artists: [{ id: "artist-2", name: "Second Artist" }],
      albumId: "album-2",
      albumName: "Album Two",
    });
    const autoplayThree = createSpotifyTrack("spotify-track-3", {
      name: "Third Song",
      artists: [{ id: "artist-3", name: "Third Artist" }],
      albumId: "album-3",
      albumName: "Album Three",
    });
    const autoplayFour = createSpotifyTrack("spotify-track-4", {
      name: "Fourth Song",
      artists: [{ id: "artist-4", name: "Fourth Artist" }],
      albumId: "album-4",
      albumName: "Album Four",
    });
    const { service, lavalink } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
      spotifySearchResults: {
        "Song Title Artist Name": [seedTrack, autoplayTwo, autoplayThree, autoplayFour],
        "Artist Name": [autoplayTwo, autoplayThree, autoplayFour],
        "Song Title": [autoplayThree, autoplayFour],
      },
      spotifyArtistAlbums: {
        "artist-1": [],
      },
      rawSearchResults: {
        "https://open.spotify.com/track/spotify-track-2": [
          createRawTrack("spotify-two", {
            identifier: "spotify-track-2",
            title: "Second Song",
            author: "Second Artist",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-2",
          }),
        ],
        "https://open.spotify.com/track/spotify-track-3": [
          createRawTrack("spotify-three", {
            identifier: "spotify-track-3",
            title: "Third Song",
            author: "Third Artist",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-3",
          }),
        ],
        "https://open.spotify.com/track/spotify-track-4": [
          createRawTrack("spotify-four", {
            identifier: "spotify-track-4",
            title: "Fourth Song",
            author: "Fourth Artist",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-4",
          }),
        ],
      },
    });

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(0);

    await service.enqueue("encoded-manual-2", undefined, { userId: "user-b", username: "Bob", avatar: null });

    const state = await service.getState();
    expect(state.queue[0]?.queueSource).toBe("manual");
    expect(state.queue[0]?.requestedByUserId).toBe("user-b");
    expect(state.queue.slice(1).every((track) => track.queueSource === "autoplay")).toBe(true);
  });

  it("queues playlist selections as one manual batch without appending autoplay during a long queue", async () => {
    const { service, spotifyCatalog } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
    });

    const result = await service.enqueueMany(
      ["encoded-track-1", "encoded-track-2", "encoded-track-3", "encoded-track-4", "encoded-track-5", "encoded-track-6"],
      undefined,
      { userId: "user-a", username: "Alice", avatar: null },
    );

    expect(result.queuedTracks).toBe(6);
    expect(result.warnings).toEqual([]);
    expect(result.startedPlaying).toBe(true);
    expect(result.state.current?.encodedTrack).toBe("encoded-track-1");
    expect(result.state.queue.map((track) => track.encodedTrack)).toEqual([
      "encoded-track-2",
      "encoded-track-3",
      "encoded-track-4",
      "encoded-track-5",
      "encoded-track-6",
    ]);
    expect(result.state.queue.every((track) => track.queueSource === "manual")).toBe(true);
    expect(spotifyCatalog.searchCalls).toEqual([]);
  });

  it("resolves a non-Spotify seed through normalized Spotify search", async () => {
    const spotifySeed = createSpotifyTrack("spotify-track-1", {
      name: "The Making Of Main Yahaan Hoon",
      artists: [{ id: "artist-1", name: "Madan Mohan" }],
      albumId: "album-veer",
      albumName: "Veer Zaara",
    });
    const spotifyNext = createSpotifyTrack("spotify-track-2", {
      name: "Aisa Des Hai Mera",
      artists: [{ id: "artist-2", name: "Udit Narayan" }],
      albumId: "album-main",
      albumName: "Veer Zaara",
    });
    const { service, spotifyCatalog, lavalink } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
      spotifySearchResults: {
        "Main Yahaan Hoon Madan Mohan": [spotifySeed, spotifyNext],
        "Madan Mohan": [spotifyNext],
        "Main Yahaan Hoon": [spotifyNext],
      },
      spotifyArtistAlbums: {
        "artist-1": [],
      },
      rawSearchResults: {
        "https://open.spotify.com/track/spotify-track-2": [
          createRawTrack("spotify-next", {
            identifier: "spotify-track-2",
            title: "Aisa Des Hai Mera",
            author: "Udit Narayan",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-2",
          }),
        ],
      },
    });

    const internal = service as unknown as {
      resolveAutoplayTrack: (track: any) => Promise<any>;
    };

    const candidate = await internal.resolveAutoplayTrack({
      encodedTrack: "encoded-track",
      identifier: "seed-track",
      title: "The Making Of Main Yahaan Hoon",
      author: "Madan Mohan",
      durationMs: 180_000,
      uri: "https://example.com/non-spotify-seed",
      artworkUrl: null,
      sourceName: "youtube",
      isStream: false,
      requestedByUserId: "user-a",
      requestedByUsername: "Alice",
      requestedByAvatar: null,
    });

    expect(spotifyCatalog.searchCalls[0]).toBe("Main Yahaan Hoon Madan Mohan");
    expect(candidate?.identifier).toBe("spotify-track-2");
    expect(lavalink.rawSearchCalls.map((call) => call.query)).toEqual(["https://open.spotify.com/track/spotify-track-2"]);
  });

  it("filters session repeats and queued duplicates across the wide-variety Spotify pool", async () => {
    const seedTrack = createSpotifyTrack("spotify-track-1");
    const playedTrack = createSpotifyTrack("spotify-track-2", {
      name: "Played Song",
      artists: [{ id: "artist-2", name: "Played Artist" }],
      albumId: "album-2",
    });
    const queuedTrack = createSpotifyTrack("spotify-track-3", {
      name: "Queued Song",
      artists: [{ id: "artist-3", name: "Queued Artist" }],
      albumId: "album-3",
    });
    const freshTrack = createSpotifyTrack("spotify-track-4", {
      name: "Fresh Song",
      artists: [{ id: "artist-4", name: "Fresh Artist" }],
      albumId: "album-4",
    });
    const { service, lavalink, spotifyCatalog } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
      spotifyTracks: {
        "spotify-track-1": seedTrack,
      },
      spotifySearchResults: {
        "Song Title Artist Name": [seedTrack, playedTrack],
        "Artist Name": [queuedTrack],
        "Song Title": [freshTrack],
      },
      spotifyAlbums: {
        "album-1": createSpotifyAlbum("album-1", [seedTrack]),
      },
      spotifyArtistAlbums: {
        "artist-1": [],
      },
      rawSearchResults: {
        "https://open.spotify.com/track/spotify-track-4": [
          createRawTrack("spotify-fresh", {
            identifier: "spotify-track-4",
            title: "Fresh Song",
            author: "Fresh Artist",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-4",
          }),
        ],
      },
    });

    const internal = service as unknown as {
      connected: boolean;
      queue: Array<{
        encodedTrack: string;
        identifier: string | null;
        title: string;
        author: string;
        durationMs: number;
        uri: string | null;
        artworkUrl: string | null;
        sourceName: string | null;
        isStream: boolean;
      }>;
      sessionTrackKeys: Set<string>;
      resolveAutoplayTrack: (track: any) => Promise<any>;
    };

    internal.connected = true;
    internal.queue = [
      {
        encodedTrack: "queued-song",
        identifier: "spotify-track-3",
        title: "Queued Song",
        author: "Queued Artist",
        durationMs: 180_000,
        uri: "https://open.spotify.com/track/spotify-track-3",
        artworkUrl: null,
        sourceName: "spotify",
        isStream: false,
      },
    ];
    internal.sessionTrackKeys.add("spotify:spotify-track-2");

    const candidate = await internal.resolveAutoplayTrack({
      encodedTrack: "seed-song",
      identifier: "spotify-track-1",
      title: "Song Title",
      author: "Artist Name",
      durationMs: 180_000,
      uri: "https://open.spotify.com/track/spotify-track-1",
      artworkUrl: null,
      sourceName: "spotify",
      isStream: false,
      requestedByUserId: "user-a",
      requestedByUsername: "Alice",
      requestedByAvatar: null,
    });

    expect(candidate?.identifier).toBe("spotify-track-4");
    expect(spotifyCatalog.trackCalls).toEqual(["spotify-track-1"]);
    expect(spotifyCatalog.searchCalls).toEqual(["Song Title Artist Name", "Artist Name", "Song Title"]);
    expect(lavalink.rawSearchCalls.map((call) => call.query)).toEqual(["https://open.spotify.com/track/spotify-track-4"]);
  });

  it("skips near-duplicate song variants that only differ by packaging or duration", async () => {
    const seedTrack = createSpotifyTrack("spotify-track-1", {
      name: 'Gaane Gaane (From "Dhumketu")',
      artists: [{ id: "artist-1", name: "Anupam Roy" }],
      albumId: "album-1",
      albumName: "Dhumketu",
      durationMs: 180_000,
    });
    const duplicateVariant = createSpotifyTrack("spotify-track-2", {
      name: "Gaane Gaane",
      artists: [{ id: "artist-1", name: "Anupam Roy" }],
      albumId: "album-2",
      albumName: "Singles",
      durationMs: 181_500,
    });
    const freshTrack = createSpotifyTrack("spotify-track-3", {
      name: "Amake Amar Moto Thakte Dao",
      artists: [{ id: "artist-1", name: "Anupam Roy" }],
      albumId: "album-3",
      albumName: "Autoplay Fresh",
      durationMs: 224_000,
    });
    const { service, lavalink } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
      spotifyTracks: {
        "spotify-track-1": seedTrack,
      },
      spotifySearchResults: {
        "Gaane Gaane Anupam Roy": [seedTrack, duplicateVariant],
        "Anupam Roy": [duplicateVariant],
        "Gaane Gaane": [freshTrack],
      },
      spotifyAlbums: {
        "album-1": createSpotifyAlbum("album-1", [seedTrack, duplicateVariant], "Dhumketu"),
      },
      spotifyArtistAlbums: {
        "artist-1": [],
      },
      rawSearchResults: {
        "https://open.spotify.com/track/spotify-track-2": [
          createRawTrack("spotify-duplicate", {
            identifier: "spotify-track-2",
            title: "Gaane Gaane",
            author: "Anupam Roy",
            duration: 181_500,
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-2",
          }),
        ],
        "https://open.spotify.com/track/spotify-track-3": [
          createRawTrack("spotify-fresh", {
            identifier: "spotify-track-3",
            title: "Amake Amar Moto Thakte Dao",
            author: "Anupam Roy",
            duration: 224_000,
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-3",
          }),
        ],
      },
    });

    const internal = service as unknown as {
      connected: boolean;
      resolveAutoplayTrack: (track: any) => Promise<any>;
    };

    internal.connected = true;

    const candidate = await internal.resolveAutoplayTrack({
      encodedTrack: "seed-song",
      identifier: "spotify-track-1",
      title: 'Gaane Gaane (From "Dhumketu")',
      author: "Anupam Roy",
      durationMs: 180_000,
      uri: "https://open.spotify.com/track/spotify-track-1",
      artworkUrl: null,
      sourceName: "spotify",
      isStream: false,
      requestedByUserId: "user-a",
      requestedByUsername: "Alice",
      requestedByAvatar: null,
    });

    expect(candidate?.identifier).toBe("spotify-track-3");
    expect(lavalink.rawSearchCalls.map((call) => call.query)).toEqual(["https://open.spotify.com/track/spotify-track-3"]);
  });

  it("rejects same-title autoplay variants even when the artist string changes", async () => {
    const seedTrack = createSpotifyTrack("spotify-track-1", {
      name: "Tum Itna Jo Muskura Rahe Ho",
      artists: [{ id: "artist-1", name: "Jagjit Singh" }],
      albumId: "album-1",
    });
    const sameTitleVariant = createSpotifyTrack("spotify-track-2", {
      name: "Tum Itna Jo Muskura Rahe Ho",
      artists: [
        { id: "artist-1", name: "Jagjit Singh" },
        { id: "artist-2", name: "Chitra Singh" },
      ],
      albumId: "album-2",
      albumName: "Duets",
    });
    const freshTrack = createSpotifyTrack("spotify-track-3", {
      name: "Hothon Se Chhu Lo Tum",
      artists: [{ id: "artist-1", name: "Jagjit Singh" }],
      albumId: "album-3",
      albumName: "Fresh Picks",
    });
    const { service, lavalink } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
      spotifyTracks: {
        "spotify-track-1": seedTrack,
      },
      spotifySearchResults: {
        "Tum Itna Jo Muskura Rahe Ho Jagjit Singh": [seedTrack, sameTitleVariant],
        "Jagjit Singh": [sameTitleVariant, freshTrack],
        "Tum Itna Jo Muskura Rahe Ho": [sameTitleVariant],
      },
      spotifyArtistAlbums: {
        "artist-1": [],
      },
      rawSearchResults: {
        "https://open.spotify.com/track/spotify-track-3": [
          createRawTrack("spotify-fresh-jagjit", {
            identifier: "spotify-track-3",
            title: "Hothon Se Chhu Lo Tum",
            author: "Jagjit Singh",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-3",
          }),
        ],
      },
    });

    const internal = service as unknown as {
      connected: boolean;
      resolveAutoplayTrack: (track: any) => Promise<any>;
    };

    internal.connected = true;

    const candidate = await internal.resolveAutoplayTrack({
      encodedTrack: "seed-jagjit",
      identifier: "spotify-track-1",
      title: "Tum Itna Jo Muskura Rahe Ho",
      author: "Jagjit Singh",
      durationMs: 180_000,
      uri: "https://open.spotify.com/track/spotify-track-1",
      artworkUrl: null,
      sourceName: "spotify",
      isStream: false,
      requestedByUserId: "user-a",
      requestedByUsername: "Alice",
      requestedByAvatar: null,
    });

    expect(candidate?.identifier).toBe("spotify-track-3");
    expect(lavalink.rawSearchCalls.map((call) => call.query)).toEqual(["https://open.spotify.com/track/spotify-track-3"]);
  });

  it("blocks autoplay candidates whose normalized title is already queued", async () => {
    const seedTrack = createSpotifyTrack("spotify-track-1", {
      name: "Current Song",
      artists: [{ id: "artist-1", name: "Artist Name" }],
      albumId: "album-1",
    });
    const queuedTitleVariant = createSpotifyTrack("spotify-track-2", {
      name: "Repeat Song",
      artists: [{ id: "artist-1", name: "Artist Name" }],
      albumId: "album-2",
      albumName: "Repeat Album",
    });
    const freshTrack = createSpotifyTrack("spotify-track-3", {
      name: "Fresh Song",
      artists: [{ id: "artist-1", name: "Artist Name" }],
      albumId: "album-3",
      albumName: "Fresh Album",
    });
    const { service, lavalink } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
      spotifyTracks: {
        "spotify-track-1": seedTrack,
      },
      spotifySearchResults: {
        "Current Song Artist Name": [seedTrack, queuedTitleVariant],
        "Artist Name": [queuedTitleVariant, freshTrack],
        "Current Song": [freshTrack],
      },
      spotifyArtistAlbums: {
        "artist-1": [],
      },
      rawSearchResults: {
        "https://open.spotify.com/track/spotify-track-3": [
          createRawTrack("spotify-fresh-queue", {
            identifier: "spotify-track-3",
            title: "Fresh Song",
            author: "Artist Name",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-3",
          }),
        ],
      },
    });

    const internal = service as unknown as {
      connected: boolean;
      queue: Array<{
        encodedTrack: string;
        identifier: string | null;
        title: string;
        author: string;
        durationMs: number;
        uri: string | null;
        artworkUrl: string | null;
        sourceName: string | null;
        isStream: boolean;
      }>;
      resolveAutoplayTrack: (track: any) => Promise<any>;
    };

    internal.connected = true;
    internal.queue = [
      {
        encodedTrack: "queued-repeat",
        identifier: "queued-repeat-1",
        title: "Repeat Song (Live)",
        author: "Artist Name, Guest Singer",
        durationMs: 182_000,
        uri: "https://example.com/repeat-song-live",
        artworkUrl: null,
        sourceName: "youtube",
        isStream: false,
      },
    ];

    const candidate = await internal.resolveAutoplayTrack({
      encodedTrack: "seed-current-song",
      identifier: "spotify-track-1",
      title: "Current Song",
      author: "Artist Name",
      durationMs: 180_000,
      uri: "https://open.spotify.com/track/spotify-track-1",
      artworkUrl: null,
      sourceName: "spotify",
      isStream: false,
      requestedByUserId: "user-a",
      requestedByUsername: "Alice",
      requestedByAvatar: null,
    });

    expect(candidate?.identifier).toBe("spotify-track-3");
    expect(lavalink.rawSearchCalls.map((call) => call.query)).toEqual(["https://open.spotify.com/track/spotify-track-3"]);
  });

  it("clears title-based autoplay memory when a session is stopped", async () => {
    const seedTrack = createSpotifyTrack("spotify-track-1", {
      name: "Seed Song",
      artists: [{ id: "artist-1", name: "Artist Name" }],
      albumId: "album-1",
    });
    const repeatTrack = createSpotifyTrack("spotify-track-2", {
      name: "Repeat Song",
      artists: [{ id: "artist-1", name: "Artist Name" }],
      albumId: "album-2",
      albumName: "Repeat Album",
    });
    const { service, lavalink } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
      spotifyTracks: {
        "spotify-track-1": seedTrack,
      },
      spotifySearchResults: {
        "Seed Song Artist Name": [seedTrack, repeatTrack],
        "Artist Name": [repeatTrack],
        "Seed Song": [repeatTrack],
      },
      spotifyArtistAlbums: {
        "artist-1": [],
      },
      rawSearchResults: {
        "https://open.spotify.com/track/spotify-track-2": [
          createRawTrack("spotify-repeat-after-reset", {
            identifier: "spotify-track-2",
            title: "Repeat Song",
            author: "Artist Name",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-2",
          }),
        ],
      },
    });

    const internal = service as unknown as {
      connected: boolean;
      current: any;
      sessionTrackKeys: Set<string>;
      resolveAutoplayTrack: (track: any) => Promise<any>;
    };

    internal.connected = true;
    internal.sessionTrackKeys.add("song:repeat song");

    const blockedCandidate = await internal.resolveAutoplayTrack({
      encodedTrack: "seed-song-before-reset",
      identifier: "spotify-track-1",
      title: "Seed Song",
      author: "Artist Name",
      durationMs: 180_000,
      uri: "https://open.spotify.com/track/spotify-track-1",
      artworkUrl: null,
      sourceName: "spotify",
      isStream: false,
      requestedByUserId: "user-a",
      requestedByUsername: "Alice",
      requestedByAvatar: null,
    });

    expect(blockedCandidate).toBeNull();
    expect(lavalink.rawSearchCalls).toEqual([]);

    internal.current = {
      encodedTrack: "active-track",
      identifier: "active-track",
      title: "Current Session Track",
      author: "Artist Name",
      durationMs: 180_000,
      uri: "https://example.com/current-session-track",
      artworkUrl: null,
      sourceName: "youtube",
      isStream: false,
    };
    await service.stop();

    const candidateAfterReset = await internal.resolveAutoplayTrack({
      encodedTrack: "seed-song-after-reset",
      identifier: "spotify-track-1",
      title: "Seed Song",
      author: "Artist Name",
      durationMs: 180_000,
      uri: "https://open.spotify.com/track/spotify-track-1",
      artworkUrl: null,
      sourceName: "spotify",
      isStream: false,
      requestedByUserId: "user-a",
      requestedByUsername: "Alice",
      requestedByAvatar: null,
    });

    expect(candidateAfterReset?.identifier).toBe("spotify-track-2");
    expect(lavalink.rawSearchCalls.map((call) => call.query)).toEqual(["https://open.spotify.com/track/spotify-track-2"]);
  });

  it("stops cleanly when no fresh autoplay candidate is available", async () => {
    const seedTrack = createSpotifyTrack("spotify-track-1");
    const { service, lavalink } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
      spotifySearchResults: {
        "Song Title Artist Name": [seedTrack],
        "Artist Name": [seedTrack],
        "Song Title": [seedTrack],
      },
      spotifyArtistAlbums: {
        "artist-1": [],
      },
    });

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(0);

    lavalink.manager.emit("trackEnd", { guildId: "guild-1" });
    await delay(0);

    const state = await service.getState();
    expect(state.current).toBeNull();
    expect(state.playing).toBe(false);
  });

  it("clears the upcoming queue while keeping the current track playing", async () => {
    const { service } = await createService();
    const internal = service as unknown as {
      current: {
        encodedTrack: string;
        identifier: string | null;
        title: string;
        author: string;
        durationMs: number;
        uri: string | null;
        artworkUrl: string | null;
        sourceName: string | null;
        isStream: boolean;
      } | null;
      queue: Array<{
        encodedTrack: string;
        identifier: string | null;
        title: string;
        author: string;
        durationMs: number;
        uri: string | null;
        artworkUrl: string | null;
        sourceName: string | null;
        isStream: boolean;
        queueSource?: "manual" | "autoplay" | null;
      }>;
      connected: boolean;
      playing: boolean;
      paused: boolean;
    };

    internal.connected = true;
    internal.playing = true;
    internal.paused = false;
    internal.current = {
      encodedTrack: "active-track",
      identifier: "active-track",
      title: "Current Track",
      author: "Artist Name",
      durationMs: 180_000,
      uri: "https://example.com/current-track",
      artworkUrl: null,
      sourceName: "youtube",
      isStream: false,
    };
    internal.queue = [
      {
        encodedTrack: "queued-manual",
        identifier: "queued-manual",
        title: "Queued Manual",
        author: "Artist Name",
        durationMs: 180_000,
        uri: "https://example.com/queued-manual",
        artworkUrl: null,
        sourceName: "youtube",
        isStream: false,
        queueSource: "manual",
      },
      {
        encodedTrack: "queued-autoplay",
        identifier: "queued-autoplay",
        title: "Queued Autoplay",
        author: "Artist Name",
        durationMs: 180_000,
        uri: "https://example.com/queued-autoplay",
        artworkUrl: null,
        sourceName: "youtube",
        isStream: false,
        queueSource: "autoplay",
      },
    ];

    const response = await service.clearQueue();

    expect(response.current?.encodedTrack).toBe("active-track");
    expect(response.queue).toEqual([]);
    expect(response.playing).toBe(true);
    expect(response.connected).toBe(true);
    expect((service as unknown as { queue: unknown[] }).queue).toEqual([]);
  });

  it("stops cleanly when the autoplay owner leaves the active voice channel", async () => {
    const { service, lavalink } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
      memberVoiceChannelByUserId: {
        "user-a": "voice-2",
      },
    });

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(0);

    lavalink.manager.emit("trackEnd", { guildId: "guild-1" });
    await delay(0);

    const state = await service.getState();
    expect(state.current).toBeNull();
    expect(lavalink.rawSearchCalls).toEqual([]);
  });

  it("uses the same autoplay refill flow when skip is pressed on the last queued track", async () => {
    const seedTrack = createSpotifyTrack("spotify-track-1");
    const nextTrack = createSpotifyTrack("spotify-track-2", {
      name: "Next Song",
      artists: [{ id: "artist-2", name: "Next Artist" }],
      albumId: "album-2",
      albumName: "Album Two",
    });
    const { service, lavalink, spotifyCatalog } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
      spotifySearchResults: {
        "Song Title Artist Name": [seedTrack, nextTrack],
        "Artist Name": [nextTrack],
        "Song Title": [nextTrack],
      },
      spotifyArtistAlbums: {
        "artist-1": [],
      },
      rawSearchResults: {
        "https://open.spotify.com/track/spotify-track-2": [
          createRawTrack("spotify-next", {
            identifier: "spotify-track-2",
            title: "Next Song",
            author: "Next Artist",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-2",
          }),
        ],
      },
    });

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(0);

    const state = await service.skip();
    expect(state.current?.identifier).toBe("spotify-track-2");
    expect(spotifyCatalog.searchCalls).toEqual(["Song Title Artist Name", "Song Title Artist Name", "Artist Name", "Song Title"]);
    expect(lavalink.rawSearchCalls.map((call) => call.query)).toEqual(["https://open.spotify.com/track/spotify-track-2"]);
  });

  it("jumps straight to an already queued autoplay track when skip is pressed", async () => {
    const seedTrack = createSpotifyTrack("spotify-track-1");
    const autoplayTwo = createSpotifyTrack("spotify-track-2", {
      name: "Second Song",
      artists: [{ id: "artist-2", name: "Second Artist" }],
      albumId: "album-2",
      albumName: "Album Two",
    });
    const autoplayThree = createSpotifyTrack("spotify-track-3", {
      name: "Third Song",
      artists: [{ id: "artist-3", name: "Third Artist" }],
      albumId: "album-3",
      albumName: "Album Three",
    });
    const autoplayFour = createSpotifyTrack("spotify-track-4", {
      name: "Fourth Song",
      artists: [{ id: "artist-4", name: "Fourth Artist" }],
      albumId: "album-4",
      albumName: "Album Four",
    });
    const { service, lavalink } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
      spotifySearchResults: {
        "Song Title Artist Name": [seedTrack, autoplayTwo, autoplayThree, autoplayFour],
        "Artist Name": [autoplayTwo, autoplayThree, autoplayFour],
        "Song Title": [autoplayThree, autoplayFour],
      },
      spotifyArtistAlbums: {
        "artist-1": [],
      },
      rawSearchResults: {
        "https://open.spotify.com/track/spotify-track-2": [
          createRawTrack("spotify-two", {
            identifier: "spotify-track-2",
            title: "Second Song",
            author: "Second Artist",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-2",
          }),
        ],
        "https://open.spotify.com/track/spotify-track-3": [
          createRawTrack("spotify-three", {
            identifier: "spotify-track-3",
            title: "Third Song",
            author: "Third Artist",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-3",
          }),
        ],
        "https://open.spotify.com/track/spotify-track-4": [
          createRawTrack("spotify-four", {
            identifier: "spotify-track-4",
            title: "Fourth Song",
            author: "Fourth Artist",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-4",
          }),
        ],
      },
    });

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(250);

    const player = lavalink.getPlayer("guild-1");
    expect(player?.playCalls).toBe(1);

    const state = await service.skip();

    expect(state.current?.identifier).toBe("spotify-track-2");
    expect(player?.stopCalls).toBe(0);
    expect(player?.playCalls).toBe(2);
  });

  it("keeps playing from YouTube Music radio when Spotify credentials are missing", async () => {
    const videoId = "abcDEF12345";
    const radioUrl = `https://music.youtube.com/watch?v=${videoId}&list=RDAMVM${videoId}`;
    const { service, lavalink, spotifyCatalog } = await createService({
      configOverrides: {
        spotifyClientId: null,
        spotifyClientSecret: null,
      },
      spotifyConfigured: false,
      rawSearchResults: {
        // The seed is not a YouTube video ID, so radio first finds its YouTube match.
        "Song Title Artist Name": [createRawTrack("encoded-match", { identifier: videoId, sourceName: "youtube" })],
        [radioUrl]: [
          createRawTrack("encoded-match", { identifier: videoId }),
          createRawTrack("encoded-radio-1", { identifier: "radioSong01", title: "Radio Song One", author: "Other Artist" }),
          createRawTrack("encoded-radio-2", { identifier: "radioSong02", title: "Radio Song Two", author: "Third Artist" }),
          createRawTrack("encoded-radio-long", { identifier: "radioMixLng", title: "One Hour Mix", duration: 3_600_000 }),
        ],
      },
    });

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(250);

    lavalink.manager.emit("trackEnd", { guildId: "guild-1" });
    await delay(50);

    const state = await service.getState();
    expect(state.current?.encodedTrack).toBe("encoded-radio-1");
    expect(state.current?.queueSource).toBe("autoplay");
    expect(state.current?.requestedByUsername).toBe("Alice");
    expect(state.current?.recommendationReasons).toEqual(["YouTube Music radio"]);
    expect(state.queue.map((track) => track.encodedTrack)).not.toContain("encoded-radio-long");
    expect(lavalink.rawSearchCalls.map((call) => call.query)).toContain(radioUrl);
    expect(spotifyCatalog.searchCalls).toEqual([]);
  });

  it("skips failed Lavalink candidate resolutions and keeps trying fresh Spotify candidates", async () => {
    const seedTrack = createSpotifyTrack("spotify-track-1");
    const brokenCandidate = createSpotifyTrack("spotify-track-2", {
      name: "Broken Song",
      artists: [{ id: "artist-2", name: "Broken Artist" }],
    });
    const workingCandidate = createSpotifyTrack("spotify-track-3", {
      name: "Working Song",
      artists: [{ id: "artist-3", name: "Working Artist" }],
    });
    const { service, lavalink } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
      spotifySearchResults: {
        "Song Title Artist Name": [seedTrack, brokenCandidate, workingCandidate],
        "Artist Name": [],
        "Song Title": [],
      },
      spotifyArtistAlbums: {
        "artist-1": [],
      },
      rawSearchErrors: {
        "https://open.spotify.com/track/spotify-track-2": new Error("Lavalink candidate failed"),
      },
      rawSearchResults: {
        "https://open.spotify.com/track/spotify-track-3": [
          createRawTrack("spotify-working", {
            identifier: "spotify-track-3",
            title: "Working Song",
            author: "Working Artist",
            sourceName: "spotify",
            uri: "https://open.spotify.com/track/spotify-track-3",
          }),
        ],
      },
    });

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(0);

    lavalink.manager.emit("trackEnd", { guildId: "guild-1" });
    await delay(0);

    const state = await service.getState();
    expect(state.current?.identifier).toBe("spotify-track-3");
    expect(lavalink.rawSearchCalls.map((call) => call.query)).toEqual([
      "https://open.spotify.com/track/spotify-track-2",
      "https://open.spotify.com/track/spotify-track-3",
    ]);
  });

  it("stops cleanly when Spotify autoplay bootstrap fails", async () => {
    const { service, lavalink, spotifyCatalog } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
      spotifySearchErrors: {
        "Song Title Artist Name": new Error("Spotify catalog unavailable"),
      },
    });

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice", avatar: null });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, createRawTrack("encoded-track"));
    await delay(0);

    lavalink.manager.emit("trackEnd", { guildId: "guild-1" });
    await delay(0);

    const state = await service.getState();
    expect(state.current).toBeNull();
    expect(state.lastError).toBeNull();
    expect(spotifyCatalog.searchCalls[0]).toBe("Song Title Artist Name");
    expect(lavalink.rawSearchCalls).toEqual([]);
  });

  it("backs off autoplay after Spotify rate limiting instead of retrying immediately", async () => {
    const { service, spotifyCatalog } = await createService({
      guildSettings: {
        autoplayEnabled: "true",
      },
      spotifySearchErrors: {
        "Restored Song Restored Artist": new Error(
          "Spotify API request failed with status 429 for /search?q=Restored+Song+Restored+Artist&type=track&limit=8&market=US.",
        ),
      },
    });

    const internal = service as unknown as {
      buildAutoplayRecommendations: (options?: { seedTrackOverride?: TrackSummary | null }) => Promise<TrackSummary[]>;
      autoplayRateLimitedUntil: number;
    };
    const seedTrack = createTrackSummary();

    await internal.buildAutoplayRecommendations({ seedTrackOverride: seedTrack });
    expect(spotifyCatalog.searchCalls).toEqual(["Restored Song Restored Artist"]);
    expect(internal.autoplayRateLimitedUntil).toBeGreaterThan(Date.now());

    await internal.buildAutoplayRecommendations({ seedTrackOverride: seedTrack });
    expect(spotifyCatalog.searchCalls).toEqual(["Restored Song Restored Artist"]);
  });

  it("loads the persisted last-bound text channel and uses it for announcements", async () => {
    const sent: unknown[] = [];
    const { service, lavalink } = await createService({
      guildSettings: {
        announceTracks: "true",
        lastBoundTextChannelId: "text-1",
      },
      textChannels: [
        {
          id: "text-1",
          sent,
          async send(payload: unknown) {
            sent.push(payload);
            return payload;
          },
        },
      ],
    });

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice" });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, { encoded: "encoded-track", info: sampleTrackInfo });
    await delay(850);

    expect(libraryStore?.getGuildSettings("guild-1").lastBoundTextChannelId).toBe("text-1");
    expect(sent).toHaveLength(1);
  });

  it("refuses to announce into a stored channel that belongs to another server", async () => {
    const sent: unknown[] = [];
    const { service, lavalink } = await createService({
      guildSettings: {
        announceTracks: "true",
        lastBoundTextChannelId: "text-elsewhere",
      },
      textChannels: [
        {
          id: "text-elsewhere",
          guildId: "guild-other",
          sent,
          async send(payload: unknown) {
            sent.push(payload);
            return payload;
          },
        },
      ],
    });

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice" });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, { encoded: "encoded-track", info: sampleTrackInfo });
    await delay(850);

    expect(sent).toHaveLength(0);
  });

  it("skips announcements when no last-bound text channel is available", async () => {
    const sent: unknown[] = [];
    const { service, lavalink } = await createService({
      guildSettings: {
        announceTracks: "true",
      },
      textChannels: [
        {
          id: "text-1",
          sent,
          async send(payload: unknown) {
            sent.push(payload);
            return payload;
          },
        },
      ],
    });

    await service.enqueue("encoded-track", undefined, { userId: "user-a", username: "Alice" });
    lavalink.manager.emit("trackStart", { guildId: "guild-1" }, { encoded: "encoded-track", info: sampleTrackInfo });
    await delay(0);

    expect(sent).toHaveLength(0);
  });

  it("formats now playing announcements with a consistent card layout", async () => {
    const sent: unknown[] = [];
    const { service } = await createService({
      guildSettings: {
        announceTracks: "true",
        lastBoundTextChannelId: "text-1",
      },
      textChannels: [
        {
          id: "text-1",
          sent,
          async send(payload: unknown) {
            sent.push(payload);
            return payload;
          },
        },
      ],
    });

    const internal = service as unknown as {
      current: {
        encodedTrack: string;
        identifier: string | null;
        title: string;
        author: string;
        durationMs: number;
        uri: string | null;
        artworkUrl: string | null;
        sourceName: string | null;
        isStream: boolean;
      } | null;
      currentPositionMs: number;
      sendNowPlayingMessage: () => Promise<void>;
    };

    internal.current = {
      encodedTrack: "encoded-track",
      identifier: "track-1",
      title: "This is a very long track title that should be trimmed for a more even Discord card",
      author: "An artist name that is also intentionally long for the announcement layout",
      durationMs: 180_000,
      uri: "https://example.com/song",
      artworkUrl: "https://example.com/song.jpg",
      sourceName: "youtube",
      isStream: false,
    };
    internal.currentPositionMs = 0;

    await internal.sendNowPlayingMessage();

      expect(sent).toHaveLength(1);
      const payload = sent[0] as any;
      const text = cardText(payload);
      expect(hasFlag(payload, MessageFlags.IsComponentsV2)).toBe(true);
      expect(text).toContain("LAST MUSIC · NOW PLAYING");
      expect(text).toContain("0:00 / 3:00");
      expect(text).toContain("...");
      expect(text).toContain("●");
      expect(cardButtons(payload).map((button) => button.label)).toEqual([
        "Open Web Control",
        "Open Command Panel",
      ]);
    });

  it("clamps runtime volume changes, applies them live, and persists the snapshot", async () => {
    const { service, lavalink } = await createService();

    const state = await service.setVolume(105);

    expect(state.volume).toBe(100);
    expect(playerStore?.loadSnapshot("guild-1")?.volume).toBe(100);
    expect(lavalink.getPlayer("guild-1")?.volumeCalls).toEqual([100]);
  });
});
