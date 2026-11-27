import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import jwt from "jsonwebtoken";
import { afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

import { createApp as baseCreateApp, AUTH_COOKIE_NAME } from "./createApp";
import type { RuntimeConfig } from "../config";
import type { Logger } from "../logger";
import type { BatchEnqueueResult, MusicController, PlayerStateResponse, QueueActor } from "../types";
import type { SpotifyAccountStatus, SpotifyAuthManager } from "../spotify/spotifyAuthService";
import { LibraryStore } from "../store/libraryStore";
import type { SpotifyPlaylistImportResult, SpotifyPlaylistImporter } from "../spotify/spotifyPlaylistImportService";
import {
  DISCORD_AUTH_STATE_COOKIE_NAME,
  HEALTHCHECK_TOKEN_AUDIENCE,
  HEALTHCHECK_TOKEN_ISSUER,
  SECURE_AUTH_COOKIE_NAME,
} from "./createAppContext";

const TEST_WEB_URL = "http://127.0.0.1:3000";
const TEST_SESSION_SIGNING_KEY = "test-session-signing-key";
const TEST_DATA_ENCRYPTION_KEY = "test-data-encryption-key";
const TEST_JWT_SECRET = "test-legacy-jwt-secret";
// Tests that do not check the audit log still write one; keep it out of the repository.
const DEFAULT_TEST_AUDIT_ROOT = mkdtempSync(path.join(os.tmpdir(), "last-music-test-audit-"));
const NO_SHARED_GUILD_MESSAGE = "You do not share any server with this bot yet.";
let activeLibraryStore: LibraryStore | null = null;

function makeState(): PlayerStateResponse {
  return {
    guildId: "guild",
    guildName: "Guild Name",
    bot: {
      ready: true,
      userTag: "LastMusicBot",
      guildId: "guild",
      guildName: "Guild Name",
    },
    lavalink: {
      connected: true,
      nodeId: "main",
      sessionResumed: false,
      lastError: null,
    },
    selectedVoiceChannelId: "voice",
    allowedVoiceChannels: [],
    connected: true,
    playing: false,
    paused: false,
    volume: 100,
    current: null,
    currentPositionMs: 0,
    queue: [],
    lastError: null,
    updatedAt: "2026-04-04T00:00:00.000Z",
  };
}

function makeConfig(): RuntimeConfig {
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
    spotifyMarket: null,
    webHost: "127.0.0.1",
    webPort: 3000,
    webUrl: TEST_WEB_URL,
    sqlitePath: "player.db",
    librarySqlitePath: "library.db",
    discordClientSecret: "discord-client-secret",
    sessionSigningKey: TEST_SESSION_SIGNING_KEY,
    sessionSigningKeyPrevious: null,
    dataEncryptionKey: TEST_DATA_ENCRYPTION_KEY,
    dataEncryptionKeyPrevious: null,
    jwtSecret: TEST_JWT_SECRET,
    backupRoot: "backups",
    backupIntervalMinutes: 60,
    backupHourlyRetention: 48,
    backupDailyRetention: 14,
    auditLogRetentionDays: 30,
    auditLogRoot: DEFAULT_TEST_AUDIT_ROOT,
    dashboardPath: pathFromTests(),
    resumeTimeoutMs: 300_000,
    discordClientId: "resolved-client-id",
    guildId: "guild",
    autoDetectedGuild: false,
  };
}

function sessionCookie(
  userId: string,
  username = userId,
): string {
  if (!activeLibraryStore) {
    throw new Error("Active library store is not initialized for session creation.");
  }

  const token = `session-${randomUUID()}`;
  const now = Date.now();
  activeLibraryStore.createDashboardSession({
    sessionId: randomUUID(),
    tokenHash: createHash("sha256").update(token, "utf8").digest("hex"),
    userId,
    username,
    avatar: null,
    discriminator: "0",
    createdAt: new Date(now).toISOString(),
    lastSeenAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString(),
  });

  return `${AUTH_COOKIE_NAME}=${token}`;
}

function legacyJwtCookie(
  userId: string,
  username = userId,
  format: "legacy" | "current" = "legacy",
): string {
  const token = jwt.sign(
    {
      userId,
      username,
      avatar: null,
      discriminator: "0",
    },
    format === "current" ? TEST_SESSION_SIGNING_KEY : TEST_JWT_SECRET,
    format === "current"
      ? {
          expiresIn: "7d",
          issuer: "last-music-dashboard-session",
          audience: "last-music-dashboard",
          subject: userId,
        }
      : { expiresIn: "7d" },
  );

  return `${AUTH_COOKIE_NAME}=${token}`;
}

function healthcheckBearerToken(): string {
  return jwt.sign({}, TEST_SESSION_SIGNING_KEY, {
    expiresIn: "5m",
    issuer: HEALTHCHECK_TOKEN_ISSUER,
    audience: HEALTHCHECK_TOKEN_AUDIENCE,
    subject: "healthcheck",
  });
}

function createApp(options: Parameters<typeof baseCreateApp>[0]) {
  activeLibraryStore = options.libraryStore;
  return baseCreateApp(options);
}

function createLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function pathFromTests(): string {
  return path.resolve(__dirname, "../../../../dashboard");
}

type ControllerCall = {
  method: string;
  guildId?: string;
  userId?: string;
  encodedTrack?: string;
  encodedTracks?: string[];
  voiceChannelId?: string;
  index?: number;
  to?: number;
  actor?: QueueActor;
};

type SpotifyImportCall = {
  userId: string;
  url: string;
};

type SpotifyAuthCall = {
  method: string;
  userId: string | undefined;
  code?: string;
  state?: string;
};

function makeSpotifyImportResult(overrides: Partial<SpotifyPlaylistImportResult> = {}): SpotifyPlaylistImportResult {
  return {
    ok: true,
    playlist: {
      id: 1,
      name: "Imported Spotify Playlist",
      created_at: "2026-04-09T00:00:00.000Z",
    },
    created: true,
    summary: {
      totalTracks: 4,
      importedTracks: 3,
      appendedTracks: 0,
      skippedUnsupported: 1,
      skippedUnresolvable: 0,
    },
    source: {
      provider: "spotify",
      playlistId: "spotify-playlist-1",
      playlistUrl: "https://open.spotify.com/playlist/spotify-playlist-1",
      snapshotId: "snapshot-1",
    },
    ...overrides,
  };
}

function createSpotifyPlaylistImporter(
  calls: SpotifyImportCall[],
  result: SpotifyPlaylistImportResult = makeSpotifyImportResult(),
): SpotifyPlaylistImporter {
  return {
    async importPlaylist(userId, url) {
      calls.push({ userId, url });
      return result;
    },
  };
}

function makeSpotifyAccountStatus(overrides: Partial<SpotifyAccountStatus> = {}): SpotifyAccountStatus {
  return {
    configured: true,
    connected: false,
    account: null,
    ...overrides,
  };
}

function createSpotifyAuthManager(
  calls: SpotifyAuthCall[],
  status: SpotifyAccountStatus = makeSpotifyAccountStatus(),
): SpotifyAuthManager {
  return {
    isConfigured() {
      return status.configured;
    },
    createAuthorizationUrl(userId) {
      calls.push({ method: "createAuthorizationUrl", userId });
      return `https://accounts.spotify.com/authorize?state=spotify-state-for-${userId}`;
    },
    async completeAuthorization(userId, code, state) {
      calls.push({ method: "completeAuthorization", userId, code, state });
      return makeSpotifyAccountStatus({
        configured: true,
        connected: true,
        account: {
          connectedAt: "2026-04-09T12:00:00.000Z",
          expiresAt: "2026-04-09T13:00:00.000Z",
          scopes: ["playlist-read-private", "playlist-read-collaborative"],
        },
      });
    },
    async getStatus(userId) {
      calls.push({ method: "getStatus", userId });
      return status;
    },
    disconnect(userId) {
      calls.push({ method: "disconnect", userId });
      return true;
    },
    async getUserAccessToken() {
      return null;
    },
  };
}

function createController(
  calls: ControllerCall[],
  options: {
    sharedGuildsByUserId?: Record<string, Array<{ id: string; name?: string; icon?: string | null; isAdmin?: boolean }>>;
    viewerVoiceChannelByGuildAndUser?: Record<string, string | null>;
    selectedVoiceChannelByGuildId?: Record<string, string | null>;
    voiceChannels?: Array<{
      id: string;
      guildId: string;
      guildName?: string;
      name?: string;
      type?: string;
      memberCount?: number;
    }>;
    healthError?: Error;
    stateError?: Error;
  } = {},
): MusicController {
  const batchState = makeState();
  const sharedGuildsByUserId = options.sharedGuildsByUserId ?? {
    "user-a": [
      { id: "guild", name: "Guild Name", isAdmin: false },
      { id: "guild-2", name: "Guild Two", isAdmin: true },
    ],
    "user-b": [
      { id: "guild", name: "Guild Name", isAdmin: false },
    ],
  };
  const viewerVoiceChannelByGuildAndUser = options.viewerVoiceChannelByGuildAndUser ?? {
    "guild:user-a": "voice-a",
    "guild-2:user-a": "voice-2",
    "guild:user-b": null,
  };
  const selectedVoiceChannelByGuildId = options.selectedVoiceChannelByGuildId ?? {
    guild: "voice-a",
    "guild-2": "voice-2",
  };
  const voiceChannels = options.voiceChannels ?? [
    {
      id: "voice-a",
      guildId: "guild",
      guildName: "Guild Name",
      name: "Voice A",
      type: "2",
      memberCount: 2,
    },
    {
      id: "voice-2",
      guildId: "guild-2",
      guildName: "Guild Two",
      name: "Voice 2",
      type: "2",
      memberCount: 1,
    },
  ];
  return {
    async getHealth() {
      if (options.healthError) {
        throw options.healthError;
      }
      return {
        ok: true,
        timestamp: "2026-04-04T00:00:00.000Z",
        bot: makeState().bot,
        lavalink: makeState().lavalink,
      };
    },
    async getState(guildId) {
      if (options.stateError) {
        throw options.stateError;
      }
      calls.push({ method: "getState", guildId });
      const resolvedGuildId = guildId ?? "guild";
      return {
        ...makeState(),
        guildId: resolvedGuildId,
        selectedVoiceChannelId: selectedVoiceChannelByGuildId[resolvedGuildId] ?? null,
      };
    },
    async getVoiceChannels(guildId, userId) {
      calls.push({ method: "getVoiceChannels", userId });
      const resolvedGuildId = guildId ?? "guild";
      return {
        voiceChannels,
        viewerVoiceChannelId: viewerVoiceChannelByGuildAndUser[`${resolvedGuildId}:${userId}`] ?? null,
      };
    },
    async search() {
      return { results: [] };
    },
    async connect(voiceChannelId, guildId) {
      calls.push({ method: "connect", guildId, voiceChannelId });
      return makeState();
    },
    async disconnect(guildId) {
      calls.push({ method: "disconnect", guildId });
      return { ...makeState(), connected: false };
    },
    async enqueue(encodedTrack, guildId, actor) {
      calls.push({ method: "enqueue", guildId, encodedTrack, actor });
      return makeState();
    },
    async seek(positionMs, guildId) {
      calls.push({ method: "seek", guildId, positionMs } as ControllerCall);
      return makeState();
    },
    async setVolume(volume, guildId) {
      calls.push({ method: "setVolume", guildId, volume } as ControllerCall);
      return makeState();
    },
    async previous(guildId) {
      calls.push({ method: "previous", guildId });
      return makeState();
    },
    async shuffleQueue(guildId) {
      calls.push({ method: "shuffleQueue", guildId });
      return makeState();
    },
    async setRepeatMode(mode, guildId) {
      calls.push({ method: "setRepeatMode", guildId, mode } as ControllerCall);
      return makeState();
    },
    async enqueueNext(encodedTrack, guildId, actor) {
      calls.push({ method: "enqueueNext", guildId, encodedTrack, actor });
      return makeState();
    },
    async playNow(encodedTrack, guildId, actor) {
      calls.push({ method: "playNow", guildId, encodedTrack, actor });
      return makeState();
    },
    async enqueueMany(encodedTracks, guildId, actor): Promise<BatchEnqueueResult> {
      calls.push({ method: "enqueueMany", guildId, encodedTracks, actor });
      return {
        state: { ...batchState, guildId: guildId ?? "guild" },
        queuedTracks: encodedTracks.length,
        warnings: [],
        startedPlaying: false,
      };
    },
    async pause(guildId) {
      calls.push({ method: "pause", guildId });
      return makeState();
    },
    async resume(guildId) {
      calls.push({ method: "resume", guildId });
      return makeState();
    },
    async skip(guildId) {
      calls.push({ method: "skip", guildId });
      return makeState();
    },
    async stop(guildId) {
      calls.push({ method: "stop", guildId });
      return makeState();
    },
    async clearQueue(guildId) {
      calls.push({ method: "clearQueue", guildId });
      return makeState();
    },
    async moveQueueItemDown(index, guildId) {
      calls.push({ method: "moveQueueItemDown", guildId, index });
      return makeState();
    },
    async moveQueueItemUp(index, guildId) {
      calls.push({ method: "moveQueueItemUp", guildId, index });
      return makeState();
    },
    async moveQueueItem(from, to, encodedTrack, guildId) {
      calls.push({ method: "moveQueueItem", guildId, index: from, to, encodedTrack });
      return makeState();
    },
    async removeQueueItem(index, guildId) {
      calls.push({ method: "removeQueueItem", guildId, index });
      return makeState();
    },
    async setBoundTextChannelId() {
      return;
    },
    async getSharedGuilds(userId) {
      return (sharedGuildsByUserId[userId] ?? []).map((guild) => ({
        id: guild.id,
        name: guild.name ?? guild.id,
        icon: guild.icon ?? null,
        isAdmin: guild.isAdmin ?? false,
      }));
    },
  };
}

describe("createApp", () => {
  let tempDir = "";
  let libraryStore: LibraryStore | null = null;

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();

    libraryStore?.close();
    libraryStore = null;
    activeLibraryStore = null;

    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = "";
    }
  });

  it("authenticates from the session cookie and clears it on logout", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const meResponse = await request(app)
      .get("/api/auth/me")
      .set("Cookie", sessionCookie("user-a", "Alice"));

    expect(meResponse.status).toBe(200);
    expect(meResponse.body).toEqual({
      authenticated: true,
      user: expect.objectContaining({
        userId: "user-a",
        username: "Alice",
        displayName: null,
      }),
    });
    expect(meResponse.headers["cache-control"]).toBe("private, no-store, max-age=0");

    const named = createApp({
      controller: { ...createController([]), getUserDisplayName: async (userId: string) => (userId === "user-a" ? "Ally" : null) },
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });
    const namedMe = await request(named).get("/api/auth/me").set("Cookie", sessionCookie("user-a", "Alice"));
    expect(namedMe.body.user).toEqual(expect.objectContaining({ username: "Alice", displayName: "Ally" }));
    expect(meResponse.headers.pragma).toBe("no-cache");

    const logoutResponse = await request(app)
      .post("/api/auth/logout")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"));

    expect(logoutResponse.status).toBe(200);
    expect(logoutResponse.body).toEqual({ ok: true });
    expect(logoutResponse.headers["set-cookie"]?.[0]).toContain(`${AUTH_COOKIE_NAME}=`);
    expect(logoutResponse.headers["clear-site-data"]).toBe("\"cache\", \"cookies\", \"storage\"");
  });

  it("treats sessions without any shared guilds as unauthenticated and clears the cookie", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const app = createApp({
      controller: createController([], {
        sharedGuildsByUserId: {
          "user-a": [],
        },
      }),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const response = await request(app)
      .get("/api/auth/me")
      .set("Cookie", sessionCookie("user-a", "Alice"));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ authenticated: false });
    expect(response.headers["set-cookie"]?.some((value) => value.startsWith(`${AUTH_COOKIE_NAME}=;`))).toBe(true);
  });

  it("exposes Spotify auth routes for the signed-in user", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const spotifyAuthCalls: SpotifyAuthCall[] = [];
    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager(
        spotifyAuthCalls,
        makeSpotifyAccountStatus({
          configured: true,
          connected: true,
          account: {
            connectedAt: "2026-04-09T12:00:00.000Z",
            expiresAt: "2026-04-09T13:00:00.000Z",
            scopes: ["playlist-read-private", "playlist-read-collaborative"],
          },
        }),
      ),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const cookie = sessionCookie("user-a", "Alice");

    const statusResponse = await request(app)
      .get("/api/spotify/status")
      .set("Cookie", cookie);
    const loginResponse = await request(app)
      .get("/api/spotify/login")
      .set("Cookie", cookie);
    const callbackResponse = await request(app)
      .get("/api/spotify/callback?code=spotify-code&state=spotify-state")
      .set("Cookie", cookie);
    const disconnectResponse = await request(app)
      .post("/api/spotify/disconnect")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", cookie);

    expect(statusResponse.status).toBe(200);
    expect(statusResponse.body).toEqual({
      configured: true,
      connected: true,
      account: {
        connectedAt: "2026-04-09T12:00:00.000Z",
        expiresAt: "2026-04-09T13:00:00.000Z",
        scopes: ["playlist-read-private", "playlist-read-collaborative"],
      },
    });
    expect(loginResponse.status).toBe(302);
    expect(loginResponse.headers.location).toBe("https://accounts.spotify.com/authorize?state=spotify-state-for-user-a");
    expect(callbackResponse.status).toBe(302);
    expect(callbackResponse.headers.location).toBe("/?spotify=connected");
    expect(disconnectResponse.status).toBe(200);
    expect(disconnectResponse.body).toEqual({ ok: true });
    expect(spotifyAuthCalls).toEqual([
      { method: "getStatus", userId: "user-a" },
      { method: "createAuthorizationUrl", userId: "user-a" },
      {
        method: "completeAuthorization",
        userId: "user-a",
        code: "spotify-code",
        state: "spotify-state",
      },
      { method: "disconnect", userId: "user-a" },
    ]);
  });

  it("completes Spotify callback using the signed state even when the Discord session cookie is missing", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const spotifyAuthCalls: SpotifyAuthCall[] = [];
    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager(spotifyAuthCalls),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const response = await request(app)
      .get("/api/spotify/callback?code=spotify-code&state=spotify-state");

    expect(response.status).toBe(302);
    expect(response.headers.location).toBe("/?spotify=connected");
    expect(spotifyAuthCalls).toEqual([
      {
        method: "completeAuthorization",
        userId: undefined,
        code: "spotify-code",
        state: "spotify-state",
      },
    ]);
  });

  it("protects health checks with session or probe auth and emits dashboard security headers", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const unauthenticated = await request(app).get("/api/health");
    const authenticated = await request(app)
      .get("/api/health")
      .set("Cookie", sessionCookie("user-a", "Alice"));
    const probeAuthenticated = await request(app)
      .get("/api/health")
      .set("Authorization", `Bearer ${healthcheckBearerToken()}`);
    const dashboard = await request(app).get("/");

    expect(unauthenticated.status).toBe(401);
    expect(authenticated.status).toBe(200);
    expect(authenticated.body.ok).toBe(true);
    expect(probeAuthenticated.status).toBe(200);
    expect(probeAuthenticated.body.ok).toBe(true);
    expect(dashboard.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(dashboard.headers["x-content-type-options"]).toBe("nosniff");
    expect(dashboard.headers["x-frame-options"]).toBe("DENY");
  });

  it("serves dashboard module assets with no-store caching", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const authModule = await request(app).get("/app/auth.js");
    const playlistModule = await request(app).get("/app/playlists.js");
    const responsiveStyles = await request(app).get("/styles/responsive.css");

    expect(authModule.status).toBe(200);
    expect(authModule.headers["cache-control"]).toBe("no-store");
    expect(authModule.headers["content-type"]).toContain("javascript");
    expect(authModule.text).toContain("clearLegacySessionStorage");
    expect(playlistModule.status).toBe(200);
    expect(playlistModule.headers["cache-control"]).toBe("no-store");
    expect(playlistModule.text).toContain("createPlaylistsDomain");
    expect(responsiveStyles.status).toBe(200);
    expect(responsiveStyles.headers["cache-control"]).toBe("no-store");
    expect(responsiveStyles.headers["content-type"]).toContain("css");
  });

  it("requires cookie auth and a trusted origin for queue mutations", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();
    const controllerCalls: ControllerCall[] = [];

    const app = createApp({
      controller: createController(controllerCalls),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const unauthenticated = await request(app)
      .post("/api/queue")
      .set("Origin", TEST_WEB_URL)
      .send({ encodedTrack: "abc123" });

    expect(unauthenticated.status).toBe(401);

    const wrongOrigin = await request(app)
      .post("/api/queue")
      .set("Origin", "http://evil.example")
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({ encodedTrack: "abc123" });

    expect(wrongOrigin.status).toBe(403);

    const success = await request(app)
      .post("/api/queue?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({ encodedTrack: "abc123" });

    expect(success.status).toBe(200);
    expect(controllerCalls).toEqual([
      {
        method: "enqueue",
        guildId: "guild-2",
        encodedTrack: "abc123",
        actor: {
          userId: "user-a",
          username: "Alice",
          avatar: null,
        },
      },
    ]);
  });

  it("queues multiple selected tracks in one request and reports when the first one started playing", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();
    const controllerCalls: ControllerCall[] = [];

    const controller: MusicController = {
      ...createController(controllerCalls),
      async enqueueMany(encodedTracks, guildId, actor): Promise<BatchEnqueueResult> {
        controllerCalls.push({ method: "enqueueMany", guildId, encodedTracks, actor });
        return {
          queuedTracks: encodedTracks.length,
          warnings: [],
          startedPlaying: true,
          state: {
          ...makeState(),
          guildId: guildId ?? "guild",
          current: {
            encodedTrack: "track-1",
            identifier: "track-1",
            title: "Song 1",
            author: "Artist 1",
            durationMs: 180_000,
            uri: "https://example.com/track-1",
            artworkUrl: null,
            sourceName: "youtube",
            isStream: false,
          },
          queue: Array.from({ length: Math.max(0, encodedTracks.length - 1) }, (_, index) => ({
            encodedTrack: `queued-${index + 2}`,
            identifier: `queued-${index + 2}`,
            title: `Queued ${index + 2}`,
            author: "Artist",
            durationMs: 180_000,
            uri: null,
            artworkUrl: null,
            sourceName: "youtube",
            isStream: false,
          })),
          },
        };
      },
    };

    const app = createApp({
      controller,
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const response = await request(app)
      .post("/api/queue/batch?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({ encodedTracks: ["track-1", "track-2", "track-3"] });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      ok: true,
      summary: {
        requestedTracks: 3,
        queuedTracks: 3,
        skippedTracks: 0,
        nowPlayingFromSelection: 1,
      },
      warnings: [],
      state: {
        current: {
          encodedTrack: "track-1",
        },
        queue: [
          { encodedTrack: "queued-2" },
          { encodedTrack: "queued-3" },
        ],
      },
    });
    expect(controllerCalls).toEqual([
      {
        method: "enqueueMany",
        guildId: "guild-2",
        encodedTracks: ["track-1", "track-2", "track-3"],
        actor: {
          userId: "user-a",
          username: "Alice",
          avatar: null,
        },
      },
    ]);
  });

  it("clears the upcoming queue without changing the stop route", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();
    const controllerCalls: ControllerCall[] = [];

    const app = createApp({
      controller: createController(controllerCalls),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const response = await request(app)
      .delete("/api/queue?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"));

    expect(response.status).toBe(200);
    expect(controllerCalls).toEqual([
      {
        method: "clearQueue",
        guildId: "guild-2",
      },
    ]);
  });

  it("routes guild-scoped player requests to the requested guild", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();
    const controllerCalls: ControllerCall[] = [];

    const app = createApp({
      controller: createController(controllerCalls),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const cookie = sessionCookie("user-a", "Alice");

    const stateResponse = await request(app)
      .get("/api/state?guildId=guild-2")
      .set("Cookie", cookie);
    const connectResponse = await request(app)
      .post("/api/connect?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", cookie)
      .send({ voiceChannelId: "voice-2" });
    const disconnectResponse = await request(app)
      .post("/api/disconnect?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", cookie);
    const pauseResponse = await request(app)
      .post("/api/pause?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", cookie);
    const resumeResponse = await request(app)
      .post("/api/resume?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", cookie);
    const skipResponse = await request(app)
      .post("/api/skip?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", cookie);
    const stopResponse = await request(app)
      .post("/api/stop?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", cookie);
    const removeQueueItemResponse = await request(app)
      .delete("/api/queue/3?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", cookie);
    const moveQueueItemUpResponse = await request(app)
      .post("/api/queue/4/move-up?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", cookie);
    const moveQueueItemDownResponse = await request(app)
      .post("/api/queue/5/move-down?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", cookie);
    const moveQueueItemResponse = await request(app)
      .post("/api/queue/6/move?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", cookie)
      .send({ to: 1, encodedTrack: "encoded-6" });
    const badMoveResponse = await request(app)
      .post("/api/queue/6/move?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", cookie)
      .send({ to: -1 });

    expect(stateResponse.status).toBe(200);
    expect(connectResponse.status).toBe(200);
    expect(disconnectResponse.status).toBe(200);
    expect(pauseResponse.status).toBe(200);
    expect(resumeResponse.status).toBe(200);
    expect(skipResponse.status).toBe(200);
    expect(stopResponse.status).toBe(200);
    expect(removeQueueItemResponse.status).toBe(200);
    expect(moveQueueItemUpResponse.status).toBe(200);
    expect(moveQueueItemDownResponse.status).toBe(200);
    expect(moveQueueItemResponse.status).toBe(200);
    expect(badMoveResponse.status).toBe(400);
    expect(controllerCalls).toEqual([
      { method: "getState", guildId: "guild-2" },
      { method: "connect", guildId: "guild-2", voiceChannelId: "voice-2" },
      { method: "disconnect", guildId: "guild-2" },
      { method: "pause", guildId: "guild-2" },
      { method: "resume", guildId: "guild-2" },
      { method: "skip", guildId: "guild-2" },
      { method: "stop", guildId: "guild-2" },
      { method: "removeQueueItem", guildId: "guild-2", index: 3 },
      { method: "moveQueueItemUp", guildId: "guild-2", index: 4 },
      { method: "moveQueueItemDown", guildId: "guild-2", index: 5 },
      { method: "moveQueueItem", guildId: "guild-2", index: 6, to: 1, encodedTrack: "encoded-6" },
    ]);
  });

  it("passes the authenticated user to voice-channel discovery", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();
    const controllerCalls: ControllerCall[] = [];

    const app = createApp({
      controller: createController(controllerCalls),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const response = await request(app)
      .get("/api/voice-channels")
      .set("Cookie", sessionCookie("user-a", "Alice"));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      voiceChannels: [
        {
          id: "voice-a",
          guildId: "guild",
          guildName: "Guild Name",
          name: "Voice A",
          type: "2",
          memberCount: 2,
        },
        {
          id: "voice-2",
          guildId: "guild-2",
          guildName: "Guild Two",
          name: "Voice 2",
          type: "2",
          memberCount: 1,
        },
      ],
      viewerVoiceChannelId: "voice-a",
    });
    expect(controllerCalls).toEqual([{ method: "getVoiceChannels", userId: "user-a" }]);
  });

  it("treats liked tracks idempotently while isolating each signed-in user", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const likePayload = {
      encodedTrack: "encoded-track",
      identifier: "track-1",
      title: "Song Title",
      author: "Artist Name",
      durationMs: 180_000,
      uri: "https://example.com/song",
      artworkUrl: "https://example.com/song.jpg",
      sourceName: "youtube",
      isStream: false,
      queueSource: "autoplay",
      autoplaySeedTrackId: "seed-track",
      recommendationReasons: ["Because you finished Song Title"],
    };

    const firstLike = await request(app)
      .post("/api/liked")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send(likePayload);
    const duplicateLike = await request(app)
      .post("/api/liked")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send(likePayload);
    const otherUserLike = await request(app)
      .post("/api/liked")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-b", "Bob"))
      .send(likePayload);

    expect(firstLike.body).toEqual({ ok: true, id: expect.any(Number), alreadyLiked: false });
    expect(duplicateLike.body).toEqual({ ok: true, id: firstLike.body.id, alreadyLiked: true });
    expect(otherUserLike.body).toEqual({ ok: true, id: expect.any(Number), alreadyLiked: false });
    expect(otherUserLike.body.id).not.toBe(firstLike.body.id);

    const userALikes = await request(app)
      .get("/api/liked")
      .set("Cookie", sessionCookie("user-a", "Alice"));
    const userBLikes = await request(app)
      .get("/api/liked")
      .set("Cookie", sessionCookie("user-b", "Bob"));

    expect(userALikes.body.tracks).toHaveLength(1);
    expect(userBLikes.body.tracks).toHaveLength(1);
    expect(userALikes.body.tracks[0]?.id).toBe(firstLike.body.id);
    expect(userBLikes.body.tracks[0]?.id).toBe(otherUserLike.body.id);

    const likeEvents = libraryStore.getRecentRecommendationEvents({
      userId: "user-a",
      types: ["like"],
      limit: 1,
    });
    expect(likeEvents[0]?.source).toBe("autoplay");
  });

  it("keeps playlists and settings scoped to the authenticated user", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const createPlaylist = await request(app)
      .post("/api/playlists")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({ name: "Favorites" });

    expect(createPlaylist.body).toEqual({ ok: true, id: expect.any(Number) });

    const addTrack = await request(app)
      .post(`/api/playlists/${createPlaylist.body.id}/tracks`)
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({
        encodedTrack: "encoded-track",
        identifier: "track-1",
        title: "Song Title",
        author: "Artist Name",
        durationMs: 180_000,
        uri: "https://example.com/song",
        artworkUrl: "https://example.com/song.jpg",
        sourceName: "youtube",
        isStream: false,
        queueSource: "autoplay",
        autoplaySeedTrackId: "seed-track",
        recommendationReasons: ["From your autoplay tail"],
      });

    expect(addTrack.body).toEqual({ ok: true, id: expect.any(Number) });

    await request(app)
      .post("/api/settings")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({ theme: "midnight" });

    const otherUserPlaylists = await request(app)
      .get("/api/playlists")
      .set("Cookie", sessionCookie("user-b", "Bob"));
    const otherUserTracks = await request(app)
      .get(`/api/playlists/${createPlaylist.body.id}/tracks`)
      .set("Cookie", sessionCookie("user-b", "Bob"));
    const otherUserDelete = await request(app)
      .delete(`/api/playlists/${createPlaylist.body.id}`)
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-b", "Bob"));
    const userASettings = await request(app)
      .get("/api/settings")
      .set("Cookie", sessionCookie("user-a", "Alice"));
    const userBSettings = await request(app)
      .get("/api/settings")
      .set("Cookie", sessionCookie("user-b", "Bob"));

    expect(otherUserPlaylists.body.playlists).toEqual([]);
    expect(otherUserTracks.body.tracks).toEqual([]);
    expect(otherUserDelete.body).toEqual({ ok: false });
    expect(userASettings.body.settings).toEqual({ theme: "midnight" });
    expect(userBSettings.body.settings).toEqual({});

    const playlistEvents = libraryStore.getRecentRecommendationEvents({
      userId: "user-a",
      types: ["playlist_add"],
      limit: 1,
    });
    expect(playlistEvents[0]?.source).toBe("autoplay");
  });

  it("requires auth for Spotify playlist import and returns importer results", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const importCalls: SpotifyImportCall[] = [];
    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter(
        importCalls,
        makeSpotifyImportResult({
          playlist: {
            id: 42,
            name: "Roadtrip",
            created_at: "2026-04-09T12:00:00.000Z",
          },
          created: false,
          summary: {
            totalTracks: 12,
            importedTracks: 2,
            appendedTracks: 2,
            skippedUnsupported: 1,
            skippedUnresolvable: 1,
          },
        }),
      ),
      logger: createLogger(),
    });

    const unauthenticated = await request(app)
      .post("/api/playlists/import/spotify")
      .set("Origin", TEST_WEB_URL)
      .send({ url: "https://open.spotify.com/playlist/spotify-playlist-1" });

    expect(unauthenticated.status).toBe(401);

    const invalidPayload = await request(app)
      .post("/api/playlists/import/spotify")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({});

    expect(invalidPayload.status).toBe(400);

    const success = await request(app)
      .post("/api/playlists/import/spotify")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({ url: "https://open.spotify.com/playlist/spotify-playlist-1" });

    expect(success.status).toBe(200);
    expect(success.body).toEqual({
      ok: true,
      playlist: {
        id: 42,
        name: "Roadtrip",
        created_at: "2026-04-09T12:00:00.000Z",
      },
      created: false,
      summary: {
        totalTracks: 12,
        importedTracks: 2,
        appendedTracks: 2,
        skippedUnsupported: 1,
        skippedUnresolvable: 1,
      },
      source: {
        provider: "spotify",
        playlistId: "spotify-playlist-1",
        playlistUrl: "https://open.spotify.com/playlist/spotify-playlist-1",
        snapshotId: "snapshot-1",
      },
    });
    expect(importCalls).toEqual([
      {
        userId: "user-a",
        url: "https://open.spotify.com/playlist/spotify-playlist-1",
      },
    ]);
  });

  it("writes an audit trail entry for successful Spotify playlist imports", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    const libraryDbPath = path.join(tempDir, "library.db");
    const playerDbPath = path.join(tempDir, "player.db");
    const auditLogRoot = path.join(tempDir, "audit");
    libraryStore = new LibraryStore(libraryDbPath);
    libraryStore.initialize();

    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: {
        ...makeConfig(),
        librarySqlitePath: libraryDbPath,
        sqlitePath: playerDbPath,
        auditLogRoot,
        backupRoot: path.join(tempDir, "backups"),
      },
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const response = await request(app)
      .post("/api/playlists/import/spotify")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({ url: "https://open.spotify.com/playlist/spotify-playlist-1" });

    expect(response.status).toBe(200);
    const auditFile = path.join(auditLogRoot, `${new Date().toISOString().slice(0, 10)}.jsonl`);
    expect(existsSync(auditFile)).toBe(true);
    const events = readFileSync(auditFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        eventType: "spotify.playlist.import",
        result: "success",
        route: "/api/playlists/import/spotify",
        action: "spotify_playlist_import",
        actor: {
          userId: "user-a",
          username: "Alice",
        },
        counts: expect.objectContaining({
          totalTracks: 4,
          importedTracks: 3,
        }),
      }),
    ]));
  });

  it("writes denied audit entries for playback control attempts from the wrong voice channel", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    const libraryDbPath = path.join(tempDir, "library.db");
    const playerDbPath = path.join(tempDir, "player.db");
    const auditLogRoot = path.join(tempDir, "audit");
    libraryStore = new LibraryStore(libraryDbPath);
    libraryStore.initialize();

    const app = createApp({
      controller: createController([], {
        sharedGuildsByUserId: {
          "user-a": [{ id: "guild-2", name: "Guild Two", isAdmin: false }],
        },
        viewerVoiceChannelByGuildAndUser: {
          "guild-2:user-a": "voice-other",
        },
        selectedVoiceChannelByGuildId: {
          "guild-2": "voice-2",
        },
      }),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: {
        ...makeConfig(),
        librarySqlitePath: libraryDbPath,
        sqlitePath: playerDbPath,
        auditLogRoot,
        backupRoot: path.join(tempDir, "backups"),
      },
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const response = await request(app)
      .post("/api/queue?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({ encodedTrack: "abc123" });

    expect(response.status).toBe(403);
    const auditFile = path.join(auditLogRoot, `${new Date().toISOString().slice(0, 10)}.jsonl`);
    const events = readFileSync(auditFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        eventType: "playback.queue.add",
        result: "denied",
        guildId: "guild-2",
        actor: {
          userId: "user-a",
          username: "Alice",
        },
        reason: "You must be in the active voice channel or have Manage Server permission.",
      }),
    ]));
  });

  it("rejects legacy jwt dashboard sessions after the opaque-session rollout", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const response = await request(app)
      .get("/api/auth/me")
      .set("Cookie", legacyJwtCookie("user-a", "Alice", "current"));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ authenticated: false });
  });

  it("protects Discord OAuth with a signed state cookie and completes login", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "discord-access-token" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "user-a",
            username: "Alice",
            avatar: null,
            discriminator: "0",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const loginResponse = await request(app).get("/api/auth/login");
    const stateCookie = loginResponse.headers["set-cookie"]?.find((value) =>
      value.startsWith(`${DISCORD_AUTH_STATE_COOKIE_NAME}=`));
    const redirectUrl = new URL(loginResponse.headers.location);
    const state = redirectUrl.searchParams.get("state");

    expect(loginResponse.status).toBe(302);
    expect(stateCookie).toBeTruthy();
    expect(state).toBeTruthy();

    const callbackResponse = await request(app)
      .get(`/api/auth/callback?code=discord-code&state=${encodeURIComponent(state ?? "")}`)
      .set("Cookie", stateCookie!.split(";")[0]!);

    expect(callbackResponse.status).toBe(302);
    expect(callbackResponse.headers.location).toBe("/");
    expect(callbackResponse.headers["set-cookie"]?.some((value) => value.startsWith(`${AUTH_COOKIE_NAME}=`))).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("uses a __Host- session cookie for https dashboard logins", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "discord-access-token" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "user-a",
            username: "Alice",
            avatar: null,
            discriminator: "0",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: {
        ...makeConfig(),
        webUrl: "https://music.lastbots.online",
      },
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const loginResponse = await request(app).get("/api/auth/login");
    const stateCookie = loginResponse.headers["set-cookie"]?.find((value) =>
      value.startsWith(`${DISCORD_AUTH_STATE_COOKIE_NAME}=`));
    const redirectUrl = new URL(loginResponse.headers.location);
    const state = redirectUrl.searchParams.get("state");

    const callbackResponse = await request(app)
      .get(`/api/auth/callback?code=discord-code&state=${encodeURIComponent(state ?? "")}`)
      .set("Cookie", stateCookie!.split(";")[0]!);

    expect(callbackResponse.headers["set-cookie"]?.some((value) => value.startsWith(`${SECURE_AUTH_COOKIE_NAME}=`))).toBe(true);
  });

  it("rejects Discord OAuth callbacks without a matching signed state cookie", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const response = await request(app).get("/api/auth/callback?code=discord-code&state=wrong-state");

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "Discord sign-in expired. Please try again." });
  });

  it("refuses Discord login when the user shares no guilds with the bot", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "discord-access-token" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "user-a",
            username: "Alice",
            avatar: null,
            discriminator: "0",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const app = createApp({
      controller: createController([], {
        sharedGuildsByUserId: {
          "user-a": [],
        },
      }),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const loginResponse = await request(app).get("/api/auth/login");
    const stateCookie = loginResponse.headers["set-cookie"]?.find((value) =>
      value.startsWith(`${DISCORD_AUTH_STATE_COOKIE_NAME}=`));
    const redirectUrl = new URL(loginResponse.headers.location);
    const state = redirectUrl.searchParams.get("state");
    const expectedRedirect = `/?${new URLSearchParams({
      auth: "error",
      message: NO_SHARED_GUILD_MESSAGE,
    }).toString()}`;

    const callbackResponse = await request(app)
      .get(`/api/auth/callback?code=discord-code&state=${encodeURIComponent(state ?? "")}`)
      .set("Cookie", stateCookie!.split(";")[0]!);

    expect(callbackResponse.status).toBe(302);
    expect(callbackResponse.headers.location).toBe(expectedRedirect);
    expect(callbackResponse.headers["set-cookie"]?.some((value) => value.startsWith(`${AUTH_COOKIE_NAME}=;`))).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("enforces shared-guild membership for guild-scoped dashboard reads", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const app = createApp({
      controller: createController([], {
        sharedGuildsByUserId: {
          "user-a": [{ id: "guild", name: "Guild Name", isAdmin: false }],
        },
      }),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const stateResponse = await request(app)
      .get("/api/state?guildId=guild-2")
      .set("Cookie", sessionCookie("user-a", "Alice"));
    const suggestionsResponse = await request(app)
      .get("/api/home/suggestions?guildId=guild-2")
      .set("Cookie", sessionCookie("user-a", "Alice"));

    expect(stateResponse.status).toBe(403);
    expect(stateResponse.body).toEqual({ error: "You do not have access to this server." });
    expect(suggestionsResponse.status).toBe(403);
    expect(suggestionsResponse.body).toEqual({ error: "You do not have access to this server." });
  });

  it("requires non-admin playback control users to be in the active voice channel", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();
    const controllerCalls: ControllerCall[] = [];

    const app = createApp({
      controller: createController(controllerCalls, {
        sharedGuildsByUserId: {
          "user-a": [{ id: "guild-2", name: "Guild Two", isAdmin: false }],
        },
        viewerVoiceChannelByGuildAndUser: {
          "guild-2:user-a": "voice-other",
        },
        selectedVoiceChannelByGuildId: {
          "guild-2": "voice-2",
        },
      }),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const response = await request(app)
      .post("/api/queue?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({ encodedTrack: "abc123" });

    expect(response.status).toBe(403);
    expect(response.body).toEqual({
      error: "You must be in the active voice channel or have Manage Server permission.",
    });
    expect(controllerCalls).toEqual([
      { method: "getVoiceChannels", userId: "user-a" },
      { method: "getState", guildId: "guild-2" },
    ]);
  });

  it("lets guild admins control playback without being in voice", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();
    const controllerCalls: ControllerCall[] = [];

    const app = createApp({
      controller: createController(controllerCalls, {
        sharedGuildsByUserId: {
          "user-a": [{ id: "guild-2", name: "Guild Two", isAdmin: true }],
        },
        viewerVoiceChannelByGuildAndUser: {
          "guild-2:user-a": null,
        },
        selectedVoiceChannelByGuildId: {
          "guild-2": "voice-2",
        },
      }),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const response = await request(app)
      .post("/api/skip?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({});

    expect(response.status).toBe(200);
    expect(controllerCalls).toEqual([{ method: "skip", guildId: "guild-2" }]);
  });

  it("validates server settings and refuses channels from another server", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const app = createApp({
      controller: {
        ...createController([], {
          sharedGuildsByUserId: { "user-a": [{ id: "guild-2", name: "Guild Two", isAdmin: true }] },
        }),
        async getGuildChannels() {
          return {
            textChannels: [{ id: "111", name: "general" }],
            voiceChannels: [{ id: "222", name: "Lounge" }],
          };
        },
      },
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const save = (body: Record<string, string>) => request(app)
      .post("/api/guilds/guild-2/settings")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send(body);

    expect((await save({ defaultVolume: "150" })).status).toBe(400);
    expect((await save({ announceTracks: "maybe" })).status).toBe(400);
    expect((await save({ defaultTextChannelId: "999" })).status).toBe(400);
    expect((await save({ defaultVoiceChannelId: "111" })).status).toBe(400);

    const accepted = await save({
      defaultTextChannelId: "111",
      defaultVoiceChannelId: "222",
      announceTracks: "false",
      defaultVolume: "65",
      somethingElse: "ignored",
    });

    expect(accepted.status).toBe(200);
    expect(libraryStore.getGuildSettings("guild-2")).toEqual({
      defaultTextChannelId: "111",
      defaultVoiceChannelId: "222",
      announceTracks: "false",
      defaultVolume: "65",
    });
  });

  it("validates user settings and stores only known keys", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const save = (body: Record<string, string>) => request(app)
      .post("/api/settings")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send(body);

    expect((await save({ theme: "neon" })).status).toBe(400);
    expect((await save({ saveHistory: "yes" })).status).toBe(400);
    expect((await save({ defaultVolume: "-1" })).status).toBe(400);
    expect((await save({ homeHiddenShelves: "mixes;drop table" })).status).toBe(400);
    expect((await save({ homeHiddenShelves: "stats,moods" })).status).toBe(200);
    expect(libraryStore.getSettings("user-a").homeHiddenShelves).toBe("stats,moods");

    const accepted = await save({ theme: "amoled", saveHistory: "false", defaultVolume: "40", junk: "x" });

    expect(accepted.status).toBe(200);
    expect(libraryStore.getSettings("user-a")).toEqual({ theme: "amoled", saveHistory: "false", defaultVolume: "40", homeHiddenShelves: "stats,moods" });

    const history = await request(app)
      .get("/api/history?limit=not-a-number")
      .set("Cookie", sessionCookie("user-a", "Alice"));
    expect(history.status).toBe(200);
  });

  it("exposes previous, shuffle, seek, volume and repeat to guild controllers", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();
    const calls: ControllerCall[] = [];
    const app = createApp({
      controller: createController(calls),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });
    const post = (route: string, body: Record<string, unknown> = {}) => request(app)
      .post(`${route}?guildId=guild`)
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send(body);

    expect((await post("/api/previous")).status).toBe(200);
    expect((await post("/api/queue/shuffle")).status).toBe(200);
    expect((await post("/api/seek", { positionMs: 42_000 })).status).toBe(200);
    expect((await post("/api/volume", { volume: 55 })).status).toBe(200);
    expect((await post("/api/repeat", { mode: "one" })).status).toBe(200);
    expect((await post("/api/volume", { volume: 150 })).status).toBe(400);
    expect((await post("/api/repeat", { mode: "forever" })).status).toBe(400);
    expect((await post("/api/seek", { positionMs: -5 })).status).toBe(400);

    const actions = calls
      .filter((call) => ["previous", "shuffleQueue", "seek", "setVolume", "setRepeatMode"].includes(call.method))
      .map((call) => call.method);
    expect(actions).toEqual(["previous", "shuffleQueue", "seek", "setVolume", "setRepeatMode"]);
  });

  it("queues a song next or plays it now for guild controllers", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();
    const calls: ControllerCall[] = [];
    const app = createApp({
      controller: createController(calls),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    for (const route of ["/api/queue/next", "/api/queue/now"]) {
      const response = await request(app)
        .post(`${route}?guildId=guild`)
        .set("Origin", TEST_WEB_URL)
        .set("Cookie", sessionCookie("user-a", "Alice"))
        .send({ encodedTrack: "encoded-track" });
      expect(response.status).toBe(200);
    }

    const queueCalls = calls.filter((call) => call.method === "enqueueNext" || call.method === "playNow");
    expect(queueCalls.map((call) => [call.method, call.encodedTrack, call.guildId])).toEqual([
      ["enqueueNext", "encoded-track", "guild"],
      ["playNow", "encoded-track", "guild"],
    ]);
  });

  it("returns lyrics for the song playing in the selected server", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();
    const playing = {
      encodedTrack: "encoded-now", identifier: "now", title: "Song Now", author: "Mira Sol",
      durationMs: 200_000, uri: null, artworkUrl: null, sourceName: "youtube", isStream: false,
    };
    const base = createController([], { sharedGuildsByUserId: { "user-a": [{ id: "guild" }] } });
    const lyrics = { getLyrics: vi.fn(async () => ({ source: "lrclib" as const, synced: [{ timeMs: 1000, text: "Hello" }], plain: "Hello", instrumental: false })) };
    const app = createApp({
      controller: { ...base, getState: async (guildId?: string) => ({ ...(await base.getState(guildId)), current: playing }) },
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      lyrics,
      logger: createLogger(),
    });

    const response = await request(app).get("/api/lyrics?guildId=guild").set("Cookie", sessionCookie("user-a", "Alice"));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      trackKey: "now",
      lyrics: { source: "lrclib", synced: [{ timeMs: 1000, text: "Hello" }], plain: "Hello", instrumental: false },
    });
    expect(lyrics.getLyrics).toHaveBeenCalledWith(expect.objectContaining({ identifier: "now" }));
  });

  it("returns mixes and recently liked songs on Home, and charts when configured", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();
    const makeTrack = (id: string) => ({
      encodedTrack: `encoded-${id}`, identifier: id, title: `Song ${id}`, author: "Neon Harbor",
      durationMs: 200_000, uri: null, artworkUrl: null, sourceName: "youtube", isStream: false,
    });
    for (const id of ["a", "b", "c", "d", "e", "a"]) {
      libraryStore.addHistoryTrack("user-a", "guild", makeTrack(id));
    }
    const charts = [{ id: "global", title: "Top songs worldwide", tracks: [makeTrack("chart-1")] }];
    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      youtubeCharts: { getCharts: async () => charts as any },
      logger: createLogger(),
    });

    const home = await request(app)
      .get("/api/home/suggestions?guildId=guild")
      .set("Cookie", sessionCookie("user-a", "Alice"));
    expect(home.status).toBe(200);
    expect(home.body.mixes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "daily-1", kind: "daily", title: "Daily Mix 1", description: "Neon Harbor" }),
      expect.objectContaining({ id: "justadded", kind: "justadded" }),
    ]));
    expect(home.body.mixes[0].tracks.map((track: { identifier: string }) => track.identifier).sort()).toEqual(["a", "b", "c", "d", "e"]);
    expect(home.body.recentlyLiked).toEqual([]);
    expect(home.body.likedCount).toBe(0);

    const chartResponse = await request(app)
      .get("/api/home/charts")
      .set("Cookie", sessionCookie("user-a", "Alice"));
    expect(chartResponse.body.charts).toEqual(charts);
  });

  it("imports YouTube playlists for the signed-in user", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();
    const importPlaylist = vi.fn().mockResolvedValue({
      ok: true,
      playlist: { id: 7, name: "Road Trip", created_at: "2026-11-27T00:00:00.000Z" },
      created: true,
      summary: { totalTracks: 2, importedTracks: 2, appendedTracks: 0, skippedUnsupported: 0, skippedUnresolvable: 0 },
      source: { provider: "youtube", playlistId: "PLroad", playlistUrl: "https://www.youtube.com/playlist?list=PLroad", snapshotId: null },
    });
    const baseOptions = {
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    };

    const withoutImporter = await request(createApp(baseOptions))
      .post("/api/playlists/import/youtube")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({ url: "https://www.youtube.com/playlist?list=PLroad" });
    expect(withoutImporter.status).toBe(503);

    const app = createApp({ ...baseOptions, youtubePlaylistImporter: { importPlaylist } });
    const imported = await request(app)
      .post("/api/playlists/import/youtube")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({ url: "https://www.youtube.com/playlist?list=PLroad" });

    expect(imported.status).toBe(200);
    expect(imported.body.playlist.name).toBe("Road Trip");
    expect(importPlaylist).toHaveBeenCalledWith("user-a", "https://www.youtube.com/playlist?list=PLroad");
  });

  it("refuses track links and artwork that are not http or https", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const like = (overrides: Record<string, string>) => request(app)
      .post("/api/liked")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({ encodedTrack: "encoded", title: "Song", author: "Artist", ...overrides });

    expect((await like({ artworkUrl: "javascript:alert(1)" })).status).toBe(400);
    expect((await like({ uri: "file:///etc/passwd" })).status).toBe(400);
    expect((await like({ artworkUrl: "https://i.ytimg.com/vi/x/hq.jpg" })).status).toBe(200);
  });

  it("blocks non-admin connect attempts to a voice channel the user is not currently in", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();
    const controllerCalls: ControllerCall[] = [];

    const app = createApp({
      controller: createController(controllerCalls, {
        sharedGuildsByUserId: {
          "user-a": [{ id: "guild-2", name: "Guild Two", isAdmin: false }],
        },
        viewerVoiceChannelByGuildAndUser: {
          "guild-2:user-a": "voice-2",
        },
      }),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const response = await request(app)
      .post("/api/connect?guildId=guild-2")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({ voiceChannelId: "voice-9" });

    expect(response.status).toBe(403);
    expect(response.body).toEqual({
      error: "You can only connect the bot to the voice channel you're currently in unless you have Manage Server permission.",
    });
    expect(controllerCalls).toEqual([{ method: "getVoiceChannels", userId: "user-a" }]);
  });

  it("rate limits search, Spotify import, and generic mutating api requests", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    let response = null;
    for (let attempt = 0; attempt < 41; attempt += 1) {
      response = await request(app)
        .get(`/api/search?q=track-${attempt}`)
        .set("Cookie", sessionCookie("user-a", "Alice"));
    }
    expect(response?.status).toBe(429);

    for (let attempt = 0; attempt < 6; attempt += 1) {
      response = await request(app)
        .post("/api/playlists/import/spotify")
        .set("Origin", TEST_WEB_URL)
        .set("Cookie", sessionCookie("user-a", "Alice"))
        .send({ url: `https://open.spotify.com/playlist/spotify-playlist-${attempt}` });
      expect(response.status).toBe(200);
    }

    response = await request(app)
      .post("/api/playlists/import/spotify")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({ url: "https://open.spotify.com/playlist/spotify-playlist-7" });
    expect(response.status).toBe(429);

    for (let attempt = 0; attempt < 60; attempt += 1) {
      response = await request(app)
        .post("/api/liked")
        .set("Origin", TEST_WEB_URL)
        .set("Cookie", sessionCookie("user-b", "Bob"))
        .send({
          encodedTrack: `encoded-track-${attempt}`,
          identifier: `track-${attempt}`,
          title: `Song ${attempt}`,
          author: "Artist Name",
          durationMs: 180_000,
        });
      expect(response.status).toBe(200);
    }

    response = await request(app)
      .post("/api/liked")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-b", "Bob"))
      .send({
        encodedTrack: "encoded-track-61",
        identifier: "track-61",
        title: "Song 61",
        author: "Artist Name",
        durationMs: 180_000,
      });
    expect(response.status).toBe(429);
    expect(response.body).toEqual({ error: "Too many requests. Please wait a moment and try again." });
  });

  it("rejects oversized json bodies before they reach route handlers", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const app = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const response = await request(app)
      .post("/api/queue")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"))
      .send({ encodedTrack: "x".repeat(70_000) });

    expect(response.status).toBe(413);
    expect(response.body).toEqual({ error: "JSON body too large." });
  });

  it("returns generic 500 errors with a request id and logs the internal detail", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const logger = createLogger();
    const app = createApp({
      controller: createController([], {
        healthError: new Error("database exploded"),
      }),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger,
    });

    const response = await request(app)
      .get("/api/health")
      .set("Cookie", sessionCookie("user-a", "Alice"));

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: "Internal server error." });
    expect(response.headers["x-request-id"]).toBeTruthy();
    expect(logger.error).toHaveBeenCalledWith(
      "Unhandled API error.",
      expect.objectContaining({
        requestId: expect.any(String),
        error: "database exploded",
      }),
    );
  });

  it("only emits HSTS headers for https dashboard deployments", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-app-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const httpApp = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: makeConfig(),
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const httpsApp = createApp({
      controller: createController([]),
      dashboardPath: pathFromTests(),
      libraryStore,
      config: {
        ...makeConfig(),
        webUrl: "https://music.lastbots.online",
      },
      spotifyAuth: createSpotifyAuthManager([]),
      spotifyPlaylistImporter: createSpotifyPlaylistImporter([]),
      logger: createLogger(),
    });

    const httpResponse = await request(httpApp).get("/");
    const httpsResponse = await request(httpsApp).get("/");

    expect(httpResponse.headers["strict-transport-security"]).toBeUndefined();
    expect(httpsResponse.headers["strict-transport-security"]).toBe("max-age=15552000");
  });
});
