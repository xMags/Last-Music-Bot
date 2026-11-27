import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { Logger } from "../logger";
import { LibraryStore } from "../store/libraryStore";
import type {
  SpotifyCatalog,
  SpotifyCatalogAlbum,
  SpotifyCatalogPlaylist,
  SpotifyCatalogTrack,
} from "./spotifyCatalogService";
import { SpotifyPlaylistImportService } from "./spotifyPlaylistImportService";

function createLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function createSpotifyTrack(id: string, name = `Song ${id}`): SpotifyCatalogTrack {
  return {
    id,
    name,
    artists: [{ id: `artist-${id}`, name: `Artist ${id}` }],
    albumId: `album-${id}`,
    albumName: `Album ${id}`,
    durationMs: 180_000,
    uri: `spotify:track:${id}`,
    trackNumber: null,
    discNumber: null,
  };
}

function createPlaylist(
  tracks: SpotifyCatalogPlaylist["tracks"],
  overrides: Partial<SpotifyCatalogPlaylist> = {},
): SpotifyCatalogPlaylist {
  return {
    id: "spotify-playlist-1",
    name: "Roadtrip",
    url: "https://open.spotify.com/playlist/spotify-playlist-1",
    snapshotId: "snapshot-1",
    tracks,
    total: tracks.length,
    tracksAccessible: true,
    ...overrides,
  };
}

function createSearchResult(trackId: string, title = `Playable ${trackId}`) {
  return {
    tracks: [
      {
        encoded: `encoded-${trackId}`,
        info: {
          identifier: `resolved-${trackId}`,
          title,
          author: `Resolved Artist ${trackId}`,
          duration: 180_000,
          uri: `https://example.com/${trackId}`,
          artworkUrl: `https://example.com/${trackId}.jpg`,
          sourceName: "youtube",
          isStream: false,
        },
      },
    ],
  };
}

function createCatalog(getPlaylist: () => Promise<SpotifyCatalogPlaylist | null>): SpotifyCatalog {
  return {
    isConfigured: () => true,
    searchTracks: async () => [],
    getTrack: async () => null,
    getAlbum: async (_albumId: string): Promise<SpotifyCatalogAlbum | null> => null,
    getArtistAlbums: async () => [],
    getPlaylist: async () => await getPlaylist(),
  };
}

function createEmbedCatalog(getPlaylist: () => Promise<SpotifyCatalogPlaylist | null>) {
  return {
    getPlaylist: async () => await getPlaylist(),
  };
}

function createPublicCatalog(getPlaylist: () => Promise<SpotifyCatalogPlaylist | null>) {
  return {
    getPlaylist: async () => await getPlaylist(),
  };
}

class FakeLavalink {
  readonly rawCalls: Array<{ query: string; source: string | undefined }> = [];
  private readonly responses = new Map<string, unknown | Error>();
  private readonly delayMs: number;
  activeCalls = 0;
  maxConcurrent = 0;

  constructor(delayMs = 0) {
    this.delayMs = delayMs;
  }

  setResponse(trackId: string, response: unknown | Error): void {
    this.responses.set(`https://open.spotify.com/track/${trackId}`, response);
  }

  setQueryResponse(query: string, response: unknown | Error): void {
    this.responses.set(query, response);
  }

  async searchRaw(query: string, _guildId?: string | null, source?: string): Promise<unknown> {
    this.rawCalls.push({ query, source });
    this.activeCalls += 1;
    this.maxConcurrent = Math.max(this.maxConcurrent, this.activeCalls);

    try {
      if (this.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.delayMs));
      }

      const response = this.responses.get(query);
      if (response instanceof Error) {
        throw response;
      }

      return response ?? { tracks: [] };
    } finally {
      this.activeCalls -= 1;
    }
  }
}

describe("SpotifyPlaylistImportService", () => {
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

  it("rejects non-Spotify, track, and album URLs", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-import-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const service = new SpotifyPlaylistImportService(
      createCatalog(async () => createPlaylist([])),
      new FakeLavalink(),
      store,
      createLogger(),
    );

    await expect(service.importPlaylist("user-a", "https://example.com/playlist/123")).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(service.importPlaylist("user-a", "https://open.spotify.com/track/123")).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(service.importPlaylist("user-a", "https://open.spotify.com/album/123")).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it("creates a linked playlist, skips unsupported items, tolerates resolution failures, and limits concurrency", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-import-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const spotifyPlaylist = createPlaylist([
      { addedAt: "2026-04-09T00:00:00.000Z", kind: "track", track: createSpotifyTrack("track-1") },
      { addedAt: "2026-04-09T00:01:00.000Z", kind: "local", track: null },
      { addedAt: "2026-04-09T00:02:00.000Z", kind: "track", track: createSpotifyTrack("track-2") },
      { addedAt: "2026-04-09T00:03:00.000Z", kind: "episode", track: null },
      { addedAt: "2026-04-09T00:04:00.000Z", kind: "track", track: createSpotifyTrack("track-3") },
      { addedAt: "2026-04-09T00:05:00.000Z", kind: "track", track: createSpotifyTrack("track-4") },
      { addedAt: "2026-04-09T00:06:00.000Z", kind: "track", track: createSpotifyTrack("track-5") },
    ]);
    const lavalink = new FakeLavalink(15);
    lavalink.setResponse("track-1", createSearchResult("track-1"));
    lavalink.setResponse("track-2", new Error("Provider lookup failed"));
    lavalink.setResponse("track-3", createSearchResult("track-3"));
    lavalink.setResponse("track-4", createSearchResult("track-4"));
    lavalink.setResponse("track-5", createSearchResult("track-5"));

    const service = new SpotifyPlaylistImportService(
      createCatalog(async () => spotifyPlaylist),
      lavalink,
      store,
      createLogger(),
    );

    const result = await service.importPlaylist(
      "user-a",
      "https://open.spotify.com/playlist/spotify-playlist-1?si=demo",
    );

    expect(result).toMatchObject({
      ok: true,
      created: true,
      summary: {
        totalTracks: 7,
        importedTracks: 4,
        appendedTracks: 0,
        skippedUnsupported: 2,
        skippedUnresolvable: 1,
      },
      source: {
        provider: "spotify",
        playlistId: "spotify-playlist-1",
        playlistUrl: "https://open.spotify.com/playlist/spotify-playlist-1",
        snapshotId: "snapshot-1",
      },
    });
    expect(lavalink.rawCalls).toHaveLength(5);
    expect(lavalink.maxConcurrent).toBeLessThanOrEqual(4);
    expect(store.getPlaylistTracks("user-a", result.playlist.id)).toHaveLength(4);
    expect(store.getPlaylist("user-a", result.playlist.id)).toMatchObject({
      external_source: "spotify",
      external_source_id: "spotify-playlist-1",
      external_source_url: "https://open.spotify.com/playlist/spotify-playlist-1",
      external_snapshot_id: "snapshot-1",
      last_imported_at: expect.any(String),
    });
  });

  it("reuses a linked playlist and appends only missing Spotify track occurrences", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-import-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    let currentPlaylist = createPlaylist([
      { addedAt: "2026-04-09T00:00:00.000Z", kind: "track", track: createSpotifyTrack("track-a", "Song A") },
      { addedAt: "2026-04-09T00:01:00.000Z", kind: "track", track: createSpotifyTrack("track-b", "Song B") },
      { addedAt: "2026-04-09T00:02:00.000Z", kind: "track", track: createSpotifyTrack("track-a", "Song A") },
    ]);
    const lavalink = new FakeLavalink();
    lavalink.setResponse("track-a", createSearchResult("track-a", "Playable Song A"));
    lavalink.setResponse("track-b", createSearchResult("track-b", "Playable Song B"));

    const service = new SpotifyPlaylistImportService(
      createCatalog(async () => currentPlaylist),
      lavalink,
      store,
      createLogger(),
    );

    const firstImport = await service.importPlaylist("user-a", "https://open.spotify.com/playlist/spotify-playlist-1");

    currentPlaylist = createPlaylist([
      { addedAt: "2026-04-09T00:00:00.000Z", kind: "track", track: createSpotifyTrack("track-a", "Song A") },
      { addedAt: "2026-04-09T00:01:00.000Z", kind: "track", track: createSpotifyTrack("track-b", "Song B") },
      { addedAt: "2026-04-09T00:02:00.000Z", kind: "track", track: createSpotifyTrack("track-a", "Song A") },
      { addedAt: "2026-04-09T00:03:00.000Z", kind: "track", track: createSpotifyTrack("track-b", "Song B") },
      { addedAt: "2026-04-09T00:04:00.000Z", kind: "track", track: createSpotifyTrack("track-a", "Song A") },
    ], {
      snapshotId: "snapshot-2",
      total: 5,
    });

    const secondImport = await service.importPlaylist("user-a", "https://open.spotify.com/playlist/spotify-playlist-1");

    expect(secondImport.playlist.id).toBe(firstImport.playlist.id);
    expect(secondImport.created).toBe(false);
    expect(secondImport.summary).toEqual({
      totalTracks: 5,
      importedTracks: 2,
      appendedTracks: 2,
      skippedUnsupported: 0,
      skippedUnresolvable: 0,
    });

    const linkedPlaylist = store.getPlaylist("user-a", firstImport.playlist.id);
    const playlistTracks = store.getPlaylistTracks("user-a", firstImport.playlist.id);
    const importedCounts = store.countImportedTrackOccurrences(
      "user-a",
      firstImport.playlist.id,
      "spotify",
      "spotify-playlist-1",
    );

    expect(playlistTracks).toHaveLength(5);
    expect(Object.fromEntries(importedCounts)).toEqual({
      "track-a": 3,
      "track-b": 2,
    });
    expect(linkedPlaylist?.external_snapshot_id).toBe("snapshot-2");
    expect(linkedPlaylist?.last_imported_at).toBeTruthy();
  });

  it("tries app credentials before falling back to a linked Spotify user token", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-import-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const playlist = createPlaylist([
      { addedAt: "2026-04-09T00:00:00.000Z", kind: "track", track: createSpotifyTrack("track-1") },
    ]);
    const getPlaylist = vi
      .fn()
      .mockRejectedValueOnce(new Error("user token cannot read this playlist"))
      .mockResolvedValueOnce(playlist);
    const lavalink = new FakeLavalink();
    lavalink.setResponse("track-1", createSearchResult("track-1"));
    const spotifyAuth = {
      getUserAccessToken: vi.fn().mockResolvedValue("spotify-user-token"),
    };

    const service = new SpotifyPlaylistImportService(
      {
        ...createCatalog(async () => playlist),
        getPlaylist,
      },
      lavalink,
      store,
      createLogger(),
      spotifyAuth,
    );

    const result = await service.importPlaylist("user-a", "https://open.spotify.com/playlist/spotify-playlist-1");

    expect(result.summary.importedTracks).toBe(1);
    expect(spotifyAuth.getUserAccessToken).toHaveBeenCalledWith("user-a");
    expect(getPlaylist).toHaveBeenNthCalledWith(1, "spotify-playlist-1");
    expect(getPlaylist).toHaveBeenNthCalledWith(2, "spotify-playlist-1", {
      accessToken: "spotify-user-token",
    });
  });

  it("falls back to a linked user token when app credentials return playlist metadata without accessible tracks", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-import-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const usablePlaylist = createPlaylist([
      { addedAt: "2026-04-09T00:00:00.000Z", kind: "track", track: createSpotifyTrack("track-1") },
    ]);
    const getPlaylist = vi
      .fn()
      .mockResolvedValueOnce(createPlaylist([], { total: 1 }))
      .mockResolvedValueOnce(usablePlaylist);
    const lavalink = new FakeLavalink();
    lavalink.setResponse("track-1", createSearchResult("track-1"));
    const spotifyAuth = {
      getUserAccessToken: vi.fn().mockResolvedValue("spotify-user-token"),
    };

    const service = new SpotifyPlaylistImportService(
      {
        ...createCatalog(async () => usablePlaylist),
        getPlaylist,
      },
      lavalink,
      store,
      createLogger(),
      spotifyAuth,
    );

    const result = await service.importPlaylist("user-a", "https://open.spotify.com/playlist/spotify-playlist-1");

    expect(result.summary.importedTracks).toBe(1);
    expect(getPlaylist).toHaveBeenNthCalledWith(1, "spotify-playlist-1");
    expect(getPlaylist).toHaveBeenNthCalledWith(2, "spotify-playlist-1", {
      accessToken: "spotify-user-token",
    });
  });

  it("rejects metadata-only playlists instead of creating an empty linked playlist shell", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-import-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const inaccessiblePlaylist = createPlaylist([], {
      name: "Metadata Only Playlist",
      total: 0,
      tracksAccessible: false,
    });
    const service = new SpotifyPlaylistImportService(
      createCatalog(async () => inaccessiblePlaylist),
      new FakeLavalink(),
      store,
      createLogger(),
      {
        getUserAccessToken: vi.fn().mockResolvedValue(null),
      },
    );

    await expect(
      service.importPlaylist("user-a", "https://open.spotify.com/playlist/spotify-playlist-1"),
    ).rejects.toMatchObject({
      statusCode: 404,
      message: "Spotify exposed that playlist's name, but not its track list to the Web API. This usually happens with certain Spotify-managed, regional, or restricted public playlists.",
    });

    expect(store.getPlaylists("user-a")).toEqual([]);
  });

  it("falls back to the public Spotify embed page when the Web API only exposes playlist metadata", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-import-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const metadataOnlyPlaylist = createPlaylist([], {
      name: "Chill Hindi Songs",
      total: 84,
      tracksAccessible: false,
      snapshotId: "snapshot-meta",
    });
    const embedPlaylist = createPlaylist([
      { addedAt: null, kind: "track", track: createSpotifyTrack("track-1") },
      { addedAt: null, kind: "unknown", track: null },
      { addedAt: null, kind: "track", track: createSpotifyTrack("track-2") },
    ], {
      name: "Chill Hindi Songs",
      total: 84,
      snapshotId: null,
    });

    const getPlaylist = vi.fn().mockResolvedValue(metadataOnlyPlaylist);
    const embedCatalog = createEmbedCatalog(async () => embedPlaylist);
    const lavalink = new FakeLavalink();
    lavalink.setResponse("track-1", createSearchResult("track-1"));
    lavalink.setResponse("track-2", createSearchResult("track-2"));

    const service = new SpotifyPlaylistImportService(
      {
        ...createCatalog(async () => metadataOnlyPlaylist),
        getPlaylist,
      },
      lavalink,
      store,
      createLogger(),
      null,
      embedCatalog,
    );

    const result = await service.importPlaylist("user-a", "https://open.spotify.com/playlist/spotify-playlist-1");

    expect(result).toMatchObject({
      created: true,
      summary: {
        totalTracks: 84,
        importedTracks: 2,
        skippedUnsupported: 1,
        skippedUnresolvable: 0,
      },
      source: {
        playlistId: "spotify-playlist-1",
        snapshotId: "snapshot-meta",
      },
    });
    expect(getPlaylist).toHaveBeenCalledWith("spotify-playlist-1");
    expect(store.getPlaylistTracks("user-a", result.playlist.id)).toHaveLength(2);
    expect(store.getPlaylist("user-a", result.playlist.id)?.external_snapshot_id).toBe("snapshot-meta");
  });

  it("falls back to Spotify's public playlist page and imports more than 100 tracks when the Web API is metadata-only", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-import-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const metadataOnlyPlaylist = createPlaylist([], {
      name: "Large Public Playlist",
      total: 125,
      tracksAccessible: false,
      snapshotId: "snapshot-meta",
    });
    const publicPlaylist = createPlaylist(
      Array.from({ length: 125 }, (_, index) => ({
        addedAt: null,
        kind: "track" as const,
        track: createSpotifyTrack(`track-${index + 1}`),
      })),
      {
        name: "Large Public Playlist",
        total: 125,
        snapshotId: null,
      },
    );
    const publicCatalog = createPublicCatalog(async () => publicPlaylist);
    const embedCatalog = createEmbedCatalog(async () =>
      createPlaylist(
        Array.from({ length: 100 }, (_, index) => ({
          addedAt: null,
          kind: "track" as const,
          track: createSpotifyTrack(`track-${index + 1}`),
        })),
        {
          name: "Large Public Playlist",
          total: 125,
          snapshotId: null,
        },
      )
    );
    const lavalink = new FakeLavalink();
    for (let index = 1; index <= 125; index += 1) {
      lavalink.setResponse(`track-${index}`, createSearchResult(`track-${index}`));
    }

    const service = new SpotifyPlaylistImportService(
      createCatalog(async () => metadataOnlyPlaylist),
      lavalink,
      store,
      createLogger(),
      null,
      embedCatalog,
      publicCatalog,
    );

    const result = await service.importPlaylist("user-a", "https://open.spotify.com/playlist/spotify-playlist-1");

    expect(result.summary).toEqual({
      totalTracks: 125,
      importedTracks: 125,
      appendedTracks: 0,
      skippedUnsupported: 0,
      skippedUnresolvable: 0,
    });
    expect(store.getPlaylistTracks("user-a", result.playlist.id)).toHaveLength(125);
  });

  it("reuses an existing empty linked Spotify playlist when embed fallback later succeeds", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-import-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const existingPlaylistId = store.createPlaylist("user-a", "Chill Hindi Songs", {
      externalSource: "spotify",
      externalSourceId: "spotify-playlist-1",
      externalSourceUrl: "https://open.spotify.com/playlist/spotify-playlist-1",
      externalSnapshotId: null,
    });

    const metadataOnlyPlaylist = createPlaylist([], {
      name: "Chill Hindi Songs",
      total: 2,
      tracksAccessible: false,
    });
    const embedPlaylist = createPlaylist([
      { addedAt: null, kind: "track", track: createSpotifyTrack("track-1") },
      { addedAt: null, kind: "track", track: createSpotifyTrack("track-2") },
    ], {
      name: "Chill Hindi Songs",
      total: 2,
      snapshotId: null,
    });

    const lavalink = new FakeLavalink();
    lavalink.setResponse("track-1", createSearchResult("track-1"));
    lavalink.setResponse("track-2", createSearchResult("track-2"));

    const service = new SpotifyPlaylistImportService(
      createCatalog(async () => metadataOnlyPlaylist),
      lavalink,
      store,
      createLogger(),
      null,
      createEmbedCatalog(async () => embedPlaylist),
    );

    const result = await service.importPlaylist("user-a", "https://open.spotify.com/playlist/spotify-playlist-1");

    expect(result.created).toBe(false);
    expect(result.playlist.id).toBe(existingPlaylistId);
    expect(store.getPlaylists("user-a")).toHaveLength(1);
    expect(store.getPlaylistTracks("user-a", existingPlaylistId)).toHaveLength(2);
  });

  it("fails instead of keeping a new or empty linked playlist when embed fallback has no playable tracks", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-import-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const metadataOnlyPlaylist = createPlaylist([], {
      name: "Embed Only",
      total: 1,
      tracksAccessible: false,
    });
    const embedPlaylist = createPlaylist([
      { addedAt: null, kind: "unknown", track: null },
    ], {
      name: "Embed Only",
      total: 1,
      snapshotId: null,
    });

    const service = new SpotifyPlaylistImportService(
      createCatalog(async () => metadataOnlyPlaylist),
      new FakeLavalink(),
      store,
      createLogger(),
      null,
      createEmbedCatalog(async () => embedPlaylist),
    );

    await expect(
      service.importPlaylist("user-a", "https://open.spotify.com/playlist/spotify-playlist-1"),
    ).rejects.toMatchObject({
      statusCode: 404,
      message: "Spotify's public embed page loaded, but it did not expose any playable tracks that this bot can import.",
    });

    expect(store.getPlaylists("user-a")).toEqual([]);
  });

  it("counts unresolved embed-derived tracks while still importing the ones Lavalink can resolve", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-import-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const embedPlaylist = createPlaylist([
      { addedAt: null, kind: "track", track: createSpotifyTrack("track-1") },
      { addedAt: null, kind: "track", track: createSpotifyTrack("track-2") },
    ], {
      name: "Public Embed Playlist",
      total: 2,
      snapshotId: null,
    });

    const getPlaylist = vi.fn().mockResolvedValue(null);
    const lavalink = new FakeLavalink();
    lavalink.setResponse("track-1", createSearchResult("track-1"));
    lavalink.setResponse("track-2", new Error("No playable match"));

    const service = new SpotifyPlaylistImportService(
      {
        ...createCatalog(async () => null),
        getPlaylist,
      },
      lavalink,
      store,
      createLogger(),
      null,
      createEmbedCatalog(async () => embedPlaylist),
    );

    const result = await service.importPlaylist("user-a", "https://open.spotify.com/playlist/spotify-playlist-1");

    expect(result.summary).toEqual({
      totalTracks: 2,
      importedTracks: 1,
      appendedTracks: 0,
      skippedUnsupported: 0,
      skippedUnresolvable: 1,
    });
    expect(store.getPlaylistTracks("user-a", result.playlist.id)).toHaveLength(1);
  });

  it("falls back to metadata search when direct Spotify track resolution fails for embed imports", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-import-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const embedPlaylist = createPlaylist([
      {
        addedAt: null,
        kind: "track",
        track: {
          ...createSpotifyTrack("track-1", "O Re Piya"),
          artists: [{ id: "artist-1", name: "Rahat Fateh Ali Khan" }],
        },
      },
    ], {
      name: "Fallback Search Playlist",
      total: 1,
      snapshotId: null,
    });

    const lavalink = new FakeLavalink();
    lavalink.setResponse("track-1", { tracks: [] });
    lavalink.setQueryResponse(
      "ytmsearch:O Re Piya Rahat Fateh Ali Khan",
      createSearchResult("ytm-o-re-piya", "O Re Piya"),
    );

    const service = new SpotifyPlaylistImportService(
      createCatalog(async () => null),
      lavalink,
      store,
      createLogger(),
      null,
      createEmbedCatalog(async () => embedPlaylist),
    );

    const result = await service.importPlaylist("user-a", "https://open.spotify.com/playlist/spotify-playlist-1");

    expect(result.summary.importedTracks).toBe(1);
    expect(lavalink.rawCalls.map((call) => call.query)).toEqual([
      "https://open.spotify.com/track/track-1",
      "ytmsearch:O Re Piya Rahat Fateh Ali Khan",
    ]);
    expect(store.getPlaylistTracks("user-a", result.playlist.id)).toHaveLength(1);
  });

  it("returns a user-facing 422 when embed tracks exist but none can be resolved", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-import-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const embedPlaylist = createPlaylist([
      { addedAt: null, kind: "track", track: createSpotifyTrack("track-1") },
    ], {
      name: "Unresolvable Public Playlist",
      total: 1,
      snapshotId: null,
    });

    const lavalink = new FakeLavalink();
    lavalink.setResponse("track-1", { tracks: [] });
    lavalink.setQueryResponse("ytmsearch:Song track-1 Artist track-1", { tracks: [] });
    lavalink.setQueryResponse("ytsearch:Song track-1 Artist track-1", { tracks: [] });

    const service = new SpotifyPlaylistImportService(
      createCatalog(async () => null),
      lavalink,
      store,
      createLogger(),
      null,
      createEmbedCatalog(async () => embedPlaylist),
    );

    await expect(
      service.importPlaylist("user-a", "https://open.spotify.com/playlist/spotify-playlist-1"),
    ).rejects.toMatchObject({
      statusCode: 422,
      message: "Spotify exposed this public playlist through its embed page, but none of its tracks could be resolved for playback.",
    });
  });

  it("imports public playlists without Spotify app credentials and never calls the Web API", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-import-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const webApiGetPlaylist = vi.fn(async () => null);
    const publicPlaylist = createPlaylist([
      { addedAt: null, kind: "track", track: createSpotifyTrack("track-1") },
      { addedAt: null, kind: "track", track: createSpotifyTrack("track-2") },
    ], { name: "90s Love Hits", snapshotId: null });
    const lavalink = new FakeLavalink();
    lavalink.setResponse("track-1", createSearchResult("track-1"));
    lavalink.setResponse("track-2", createSearchResult("track-2"));

    const service = new SpotifyPlaylistImportService(
      { ...createCatalog(async () => null), isConfigured: () => false, getPlaylist: webApiGetPlaylist },
      lavalink,
      store,
      createLogger(),
      { getUserAccessToken: async () => null },
      null,
      createPublicCatalog(async () => publicPlaylist),
    );

    const result = await service.importPlaylist("user-a", "https://open.spotify.com/playlist/spotify-playlist-1");

    expect(webApiGetPlaylist).not.toHaveBeenCalled();
    expect(result.created).toBe(true);
    expect(result.playlist.name).toBe("90s Love Hits");
    expect(result.summary).toMatchObject({ totalTracks: 2, importedTracks: 2, skippedUnresolvable: 0 });
  });

  it("falls back to the embed page without credentials when the public page fails", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-import-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const embedPlaylist = createPlaylist([
      { addedAt: null, kind: "track", track: createSpotifyTrack("track-1") },
    ]);
    const lavalink = new FakeLavalink();
    lavalink.setResponse("track-1", createSearchResult("track-1"));

    const service = new SpotifyPlaylistImportService(
      { ...createCatalog(async () => null), isConfigured: () => false },
      lavalink,
      store,
      createLogger(),
      null,
      createEmbedCatalog(async () => embedPlaylist),
      createPublicCatalog(async () => {
        throw new Error("public page unavailable");
      }),
    );

    const result = await service.importPlaylist("user-a", "https://open.spotify.com/playlist/spotify-playlist-1");

    expect(result.summary.importedTracks).toBe(1);
  });

  it("reports import as not configured only when no playlist reader exists", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-import-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const service = new SpotifyPlaylistImportService(
      { ...createCatalog(async () => null), isConfigured: () => false },
      new FakeLavalink(),
      store,
      createLogger(),
    );

    await expect(
      service.importPlaylist("user-a", "https://open.spotify.com/playlist/spotify-playlist-1"),
    ).rejects.toMatchObject({ statusCode: 503 });
  });
});
