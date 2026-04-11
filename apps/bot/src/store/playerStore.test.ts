import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { PlayerStore } from "./playerStore";

describe("PlayerStore", () => {
  let tempDir = "";
  let store: PlayerStore | null = null;

  afterEach(() => {
    store?.close();
    store = null;

    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = "";
    }
  });

  it("initializes a fresh schema before saving snapshots", () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-bot-"));
    const dbPath = path.join(tempDir, "player.db");
    store = new PlayerStore(dbPath);

    store.initialize();

    expect(() =>
      store?.saveSnapshot({
        guildId: "guild-1",
        selectedVoiceChannelId: "voice-1",
        connected: true,
        paused: false,
        volume: 80,
        currentPositionMs: 0,
        updatedAt: "2026-04-07T00:00:00.000Z",
        current: null,
        queue: [],
      }),
    ).not.toThrow();

    expect(store.loadSnapshot("guild-1")?.guildId).toBe("guild-1");
  });

  it("round-trips player and queue snapshots", () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-bot-"));
    const dbPath = path.join(tempDir, "player.db");
    store = new PlayerStore(dbPath);

    store.initialize();
    store.saveSnapshot({
      guildId: "guild-1",
      selectedVoiceChannelId: "voice-1",
      connected: true,
      paused: false,
      volume: 100,
      currentPositionMs: 12_345,
      updatedAt: "2026-04-04T00:00:00.000Z",
      current: {
        encodedTrack: "encoded-current",
        identifier: "video-1",
        title: "Current Song",
        author: "Artist",
        durationMs: 210_000,
        uri: "https://example.com/current",
        artworkUrl: "https://example.com/current.jpg",
        sourceName: "youtube",
        isStream: false,
        requestedByUserId: "user-1",
        requestedByUsername: "Alice",
      },
      queue: [
        {
          encodedTrack: "encoded-next",
          identifier: "video-2",
          title: "Next Song",
          author: "Another Artist",
          durationMs: 180_000,
          uri: "https://example.com/next",
          artworkUrl: null,
          sourceName: "youtube",
          isStream: false,
          requestedByUserId: "user-2",
          requestedByUsername: "Bob",
        },
      ],
    });

    const snapshot = store.loadSnapshot("guild-1");

    expect(snapshot).not.toBeNull();
    expect(snapshot?.selectedVoiceChannelId).toBe("voice-1");
    expect(snapshot?.current?.title).toBe("Current Song");
    expect(snapshot?.current?.requestedByUserId).toBe("user-1");
    expect(snapshot?.queue).toHaveLength(1);
    expect(snapshot?.queue[0]?.title).toBe("Next Song");
    expect(snapshot?.queue[0]?.requestedByUsername).toBe("Bob");
  });

  it("returns the most recently updated snapshot", () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-bot-"));
    const dbPath = path.join(tempDir, "player.db");
    store = new PlayerStore(dbPath);

    store.initialize();
    store.saveSnapshot({
      guildId: "guild-1",
      selectedVoiceChannelId: "voice-1",
      connected: false,
      paused: false,
      volume: 100,
      currentPositionMs: 0,
      updatedAt: "2026-04-04T00:00:00.000Z",
      current: null,
      queue: [],
    });
    store.saveSnapshot({
      guildId: "guild-2",
      selectedVoiceChannelId: "voice-2",
      connected: true,
      paused: false,
      volume: 100,
      currentPositionMs: 99,
      updatedAt: "2026-04-05T00:00:00.000Z",
      current: null,
      queue: [],
    });

    const snapshot = store.loadMostRecentSnapshot();

    expect(snapshot?.guildId).toBe("guild-2");
    expect(snapshot?.selectedVoiceChannelId).toBe("voice-2");
  });
});
