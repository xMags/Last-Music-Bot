import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it, vi } from "vitest";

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

  it("summarises each playlist's song count and first different covers, per owner", () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-library-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const mixed = store.createPlaylist("user-a", "Mixed");
    const covers = ["a", "a", "b", "c", null, "d", "e"];
    covers.forEach((cover, index) => {
      store!.addTrackToPlaylist("user-a", mixed, {
        ...sampleTrack,
        encodedTrack: `encoded-${index}`,
        identifier: `track-${index}`,
        artworkUrl: cover ? `https://img.example/${cover}.jpg` : null,
      });
    });
    const empty = store.createPlaylist("user-a", "Empty");
    const someoneElse = store.createPlaylist("user-b", "Theirs");
    store.addTrackToPlaylist("user-b", someoneElse, sampleTrack);

    const result = store.getPlaylistCovers("user-a");

    expect(result.get(mixed)).toEqual({
      trackCount: 7,
      artworkUrls: ["a", "b", "c", "d"].map((cover) => `https://img.example/${cover}.jpg`),
    });
    expect(result.has(empty)).toBe(false);
    expect(result.has(someoneElse)).toBe(false);
  });

  it("lists songs by when they first came into the library: a play, a like or a playlist add", () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-library-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();
    const song = (id: string, isStream = false) => ({ ...sampleTrack, encodedTrack: `encoded-${id}`, identifier: id, title: `Song ${id}`, isStream });

    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-11-01T10:00:00.000Z"));
      store.addHistoryTrack("user-a", "guild", song("played-long-ago"));
      vi.setSystemTime(new Date("2026-11-10T10:00:00.000Z"));
      const playlistId = store.createPlaylist("user-a", "Mix");
      store.addTrackToPlaylist("user-a", playlistId, song("from-playlist"));
      vi.setSystemTime(new Date("2026-11-20T10:00:00.000Z"));
      store.addLikedTrack("user-a", song("liked-only"));
      store.addHistoryTrack("user-a", "guild", song("live", true));
      vi.setSystemTime(new Date("2026-11-25T10:00:00.000Z"));
      // Liking an old song does not make it new to the library.
      store.addLikedTrack("user-a", song("played-long-ago"));
      store.addHistoryTrack("user-b", "guild", song("someone-elses"));
    } finally {
      vi.useRealTimers();
    }

    const added = store.getRecentlyAddedTracks("user-a");

    expect(added.map((item) => item.track.identifier)).toEqual(["liked-only", "from-playlist", "played-long-ago"]);
    expect(added[2]?.addedAt).toBe("2026-11-01T10:00:00.000Z");
  });

  it("builds unique Spotify import names when unrelated playlists already exist", () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-library-"));
    const dbPath = path.join(tempDir, "library.db");
    store = new LibraryStore(dbPath);
    store.initialize();

    store.createPlaylist("user-a", "Roadtrip");
    store.createPlaylist("user-a", "Roadtrip (Spotify)");

    expect(store.resolveImportedPlaylistName("user-a", "Roadtrip")).toBe("Roadtrip (Spotify) 2");
    expect(store.resolveImportedPlaylistName("user-a", "Late Night")).toBe("Late Night");
  });

  it("tracks linked Spotify playlists and imported occurrence counts per user", () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-library-"));
    const dbPath = path.join(tempDir, "library.db");
    store = new LibraryStore(dbPath);
    store.initialize();

    const linkedPlaylistId = store.createPlaylist("user-a", "Roadtrip (Spotify)", {
      externalSource: "spotify",
      externalSourceId: "spotify-playlist-1",
      externalSourceUrl: "https://open.spotify.com/playlist/spotify-playlist-1",
      externalSnapshotId: "snapshot-1",
    });
    store.addTrackToPlaylist("user-a", linkedPlaylistId, sampleTrack, {
      externalSource: "spotify",
      externalSourcePlaylistId: "spotify-playlist-1",
      externalSourceTrackId: "spotify-track-1",
      importedAt: "2026-04-09T00:00:00.000Z",
    });
    store.addTrackToPlaylist("user-a", linkedPlaylistId, {
      ...sampleTrack,
      encodedTrack: "encoded-track-2",
      identifier: "track-2",
      title: "Song Title Two",
      uri: "https://example.com/song-2",
    }, {
      externalSource: "spotify",
      externalSourcePlaylistId: "spotify-playlist-1",
      externalSourceTrackId: "spotify-track-1",
      importedAt: "2026-04-09T00:00:01.000Z",
    });
    store.addTrackToPlaylist("user-a", linkedPlaylistId, {
      ...sampleTrack,
      encodedTrack: "encoded-track-3",
      identifier: "track-3",
      title: "Song Title Three",
      uri: "https://example.com/song-3",
    }, {
      externalSource: "spotify",
      externalSourcePlaylistId: "spotify-playlist-1",
      externalSourceTrackId: "spotify-track-2",
      importedAt: "2026-04-09T00:00:02.000Z",
    });

    const otherUserLinkedPlaylistId = store.createPlaylist("user-b", "Roadtrip", {
      externalSource: "spotify",
      externalSourceId: "spotify-playlist-1",
      externalSourceUrl: "https://open.spotify.com/playlist/spotify-playlist-1",
    });

    expect(store.findLinkedPlaylist("user-a", "spotify", "spotify-playlist-1")?.id).toBe(linkedPlaylistId);
    expect(store.findLinkedPlaylist("user-b", "spotify", "spotify-playlist-1")?.id).toBe(otherUserLinkedPlaylistId);

    const counts = store.countImportedTrackOccurrences("user-a", linkedPlaylistId, "spotify", "spotify-playlist-1");
    expect(Object.fromEntries(counts)).toEqual({
      "spotify-track-1": 2,
      "spotify-track-2": 1,
    });
  });

  it("stores linked Spotify account tokens outside user settings", () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-library-"));
    const dbPath = path.join(tempDir, "library.db");
    store = new LibraryStore(dbPath);
    store.initialize();

    const saved = store.saveSpotifyAccount("user-a", {
      accessTokenEncrypted: "encrypted-access-token",
      refreshTokenEncrypted: "encrypted-refresh-token",
      tokenType: "Bearer",
      scope: "playlist-read-private playlist-read-collaborative",
      expiresAt: "2026-04-09T13:00:00.000Z",
      connectedAt: "2026-04-09T12:00:00.000Z",
      updatedAt: "2026-04-09T12:00:00.000Z",
    });

    expect(saved).toMatchObject({
      user_id: "user-a",
      access_token_encrypted: "encrypted-access-token",
      refresh_token_encrypted: "encrypted-refresh-token",
      token_type: "Bearer",
      scope: "playlist-read-private playlist-read-collaborative",
      expires_at: "2026-04-09T13:00:00.000Z",
      connected_at: "2026-04-09T12:00:00.000Z",
    });
    expect(store.getSettings("user-a")).toEqual({});
    expect(store.deleteSpotifyAccount("user-a")).toBe(true);
    expect(store.getSpotifyAccount("user-a")).toBeNull();
  });

  it("reopens an older library database and upgrades it idempotently", () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-library-"));
    const dbPath = path.join(tempDir, "library.db");
    const rawDb = new DatabaseSync(dbPath);

    rawDb.exec(`
      CREATE TABLE playlists (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE playlist_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        playlist_id INTEGER NOT NULL,
        encoded_track TEXT NOT NULL,
        identifier TEXT,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        uri TEXT,
        artwork_url TEXT,
        duration_ms INTEGER NOT NULL,
        source_name TEXT,
        is_stream INTEGER NOT NULL DEFAULT 0,
        ordinal INTEGER NOT NULL DEFAULT 0,
        added_at TEXT NOT NULL
      );

      INSERT INTO playlists (user_id, name, created_at)
      VALUES ('user-a', 'Legacy Playlist', '2026-04-01T00:00:00.000Z');
    `);
    rawDb.close();

    store = new LibraryStore(dbPath);
    store.initialize();
    store.initialize();

    const linkedPlaylist = store.createPlaylist("user-a", "Imported", {
      externalSource: "spotify",
      externalSourceId: "spotify-playlist-1",
      externalSourceUrl: "https://open.spotify.com/playlist/spotify-playlist-1",
    });

    expect(store.getPlaylist("user-a", linkedPlaylist)).toMatchObject({
      external_source: "spotify",
      external_source_id: "spotify-playlist-1",
    });

    const reopened = new LibraryStore(dbPath);
    reopened.initialize();

    expect(reopened.findLinkedPlaylist("user-a", "spotify", "spotify-playlist-1")?.id).toBe(linkedPlaylist);
    reopened.close();
  });
});
