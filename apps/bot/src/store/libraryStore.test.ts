import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import { LibraryStore } from "./libraryStore";

const sampleTrack = {
  encodedTrack: "encoded-track",
  identifier: "track-1",
  title: "Song Title",
  author: "Artist Name",
  durationMs: 180_000,
  uri: "https://example.com/song",
  artworkUrl: "https://example.com/song.jpg",
  sourceName: "youtube",
  isStream: false,
};

describe("LibraryStore", () => {
  let tempDir = "";
  let store: LibraryStore | null = null;

  afterEach(() => {
    store?.close();
    store = null;

    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = "";
    }
  });

  it("makes liked tracks idempotent per user while keeping users isolated", () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-library-"));
    const dbPath = path.join(tempDir, "library.db");
    store = new LibraryStore(dbPath);
    store.initialize();

    const firstLike = store.addLikedTrack("user-a", sampleTrack);
    const secondLike = store.addLikedTrack("user-a", sampleTrack);
    const otherUserLike = store.addLikedTrack("user-b", sampleTrack);

    expect(firstLike.alreadyLiked).toBe(false);
    expect(secondLike).toEqual({ id: firstLike.id, alreadyLiked: true });
    expect(otherUserLike.alreadyLiked).toBe(false);
    expect(otherUserLike.id).not.toBe(firstLike.id);
    expect(store.getLikedTracks("user-a")).toHaveLength(1);
    expect(store.getLikedTracks("user-b")).toHaveLength(1);
  });

  it("deduplicates existing liked rows before enforcing uniqueness", () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-library-"));
    const dbPath = path.join(tempDir, "library.db");
    const rawDb = new DatabaseSync(dbPath);

    rawDb.exec(`
      CREATE TABLE liked_tracks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        encoded_track TEXT NOT NULL,
        identifier TEXT,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        uri TEXT,
        artwork_url TEXT,
        duration_ms INTEGER NOT NULL,
        source_name TEXT,
        is_stream INTEGER NOT NULL DEFAULT 0,
        added_at TEXT NOT NULL
      );
    `);

    rawDb
      .prepare(`
        INSERT INTO liked_tracks (user_id, encoded_track, identifier, title, author, uri, artwork_url, duration_ms, source_name, is_stream, added_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run("user-a", "encoded-old", "track-1", "Song Title", "Artist Name", null, null, 180_000, "youtube", 0, "2026-04-01T00:00:00.000Z");
    rawDb
      .prepare(`
        INSERT INTO liked_tracks (user_id, encoded_track, identifier, title, author, uri, artwork_url, duration_ms, source_name, is_stream, added_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run("user-a", "encoded-new", "track-1", "Song Title", "Artist Name", null, null, 180_000, "youtube", 0, "2026-04-02T00:00:00.000Z");
    rawDb.close();

    store = new LibraryStore(dbPath);
    store.initialize();

    const liked = store.getLikedTracks("user-a");
    expect(liked).toHaveLength(1);
    expect(liked[0]?.track.encodedTrack).toBe("encoded-new");

    const duplicateAttempt = store.addLikedTrack("user-a", sampleTrack);
    expect(duplicateAttempt.alreadyLiked).toBe(true);
    expect(store.getLikedTracks("user-a")).toHaveLength(1);
  });

  it("enforces playlist ownership and keeps settings isolated", () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-library-"));
    const dbPath = path.join(tempDir, "library.db");
    store = new LibraryStore(dbPath);
    store.initialize();

    const playlistId = store.createPlaylist("user-a", "Favorites");
    const playlistItemId = store.addTrackToPlaylist("user-a", playlistId, sampleTrack);

    store.setSetting("user-a", "theme", "midnight");
    store.setSetting("user-b", "theme", "dark");

    expect(playlistItemId).not.toBeNull();
    expect(store.getPlaylistTracks("user-a", playlistId)).toHaveLength(1);
    expect(store.getPlaylistTracks("user-b", playlistId)).toEqual([]);
    expect(store.removeTrackFromPlaylist("user-b", playlistId, playlistItemId ?? 0)).toBe(false);
    expect(store.deletePlaylist("user-b", playlistId)).toBe(false);
    expect(store.getSettings("user-a")).toEqual({ theme: "midnight" });
    expect(store.getSettings("user-b")).toEqual({ theme: "dark" });
  });
});
