import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import jwt from "jsonwebtoken";
import { afterEach, describe, expect, it } from "vitest";
import request from "supertest";

import { createApp, AUTH_COOKIE_NAME } from "./createApp";
import type { RuntimeConfig } from "../config";
import type { MusicController, PlayerStateResponse, QueueActor } from "../types";
import { LibraryStore } from "../store/libraryStore";

const TEST_WEB_URL = "http://127.0.0.1:3000";
const TEST_JWT_SECRET = "test-jwt-secret";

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
    configuredDiscordClientId: "configured-client-id",
    allowedVoiceChannelIds: [],
    lavalinkHost: "localhost",
    lavalinkPort: 2333,
    lavalinkPassword: "password",
    spotifyClientId: "spotify-client-id",
    spotifyClientSecret: "spotify-client-secret",
    webHost: "127.0.0.1",
    webPort: 3000,
    webUrl: TEST_WEB_URL,
    sqlitePath: "player.db",
    librarySqlitePath: "library.db",
    discordClientSecret: "discord-client-secret",
    jwtSecret: TEST_JWT_SECRET,
    dashboardPath: pathFromTests(),
    resumeTimeoutMs: 300_000,
    discordClientId: "resolved-client-id",
    guildId: "guild",
    autoDetectedGuild: false,
  };
}

function sessionCookie(userId: string, username = userId): string {
  const token = jwt.sign(
    {
      userId,
      username,
      avatar: null,
      discriminator: "0",
    },
    TEST_JWT_SECRET,
    { expiresIn: "7d" },
  );

  return `${AUTH_COOKIE_NAME}=${token}`;
}

function pathFromTests(): string {
  return path.resolve(__dirname, "../../../dashboard");
}

type ControllerCall = {
  method: string;
  guildId?: string;
  userId?: string;
  encodedTrack?: string;
  voiceChannelId?: string;
  index?: number;
  actor?: QueueActor;
};

function createController(calls: ControllerCall[]): MusicController {
  return {
    async getHealth() {
      return {
        ok: true,
        timestamp: "2026-04-04T00:00:00.000Z",
        bot: makeState().bot,
        lavalink: makeState().lavalink,
      };
    },
    async getState(guildId) {
      calls.push({ method: "getState", guildId });
      return { ...makeState(), guildId: guildId ?? "guild" };
    },
    async getVoiceChannels(_guildId, userId) {
      calls.push({ method: "getVoiceChannels", userId });
      return { voiceChannels: [], viewerVoiceChannelId: userId === "user-a" ? "voice-a" : null };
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
    async moveQueueItemDown(index, guildId) {
      calls.push({ method: "moveQueueItemDown", guildId, index });
      return makeState();
    },
    async moveQueueItemUp(index, guildId) {
      calls.push({ method: "moveQueueItemUp", guildId, index });
      return makeState();
    },
    async removeQueueItem(index, guildId) {
      calls.push({ method: "removeQueueItem", guildId, index });
      return makeState();
    },
    async setBoundTextChannelId() {
      return;
    },
    async getSharedGuilds() {
      return [];
    },
  };
}

describe("createApp", () => {
  let tempDir = "";
  let libraryStore: LibraryStore | null = null;

  afterEach(() => {
    libraryStore?.close();
    libraryStore = null;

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
      }),
    });

    const logoutResponse = await request(app)
      .post("/api/auth/logout")
      .set("Origin", TEST_WEB_URL)
      .set("Cookie", sessionCookie("user-a", "Alice"));

    expect(logoutResponse.status).toBe(200);
    expect(logoutResponse.body).toEqual({ ok: true });
    expect(logoutResponse.headers["set-cookie"]?.[0]).toContain(`${AUTH_COOKIE_NAME}=`);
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
    });

    const response = await request(app)
      .get("/api/voice-channels")
      .set("Cookie", sessionCookie("user-a", "Alice"));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      voiceChannels: [],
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
});
