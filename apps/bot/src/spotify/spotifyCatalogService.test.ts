import { describe, expect, it, vi } from "vitest";

import type { RuntimeConfig } from "../config";
import type { Logger } from "../logger";
import { SpotifyCatalogService } from "./spotifyCatalogService";

function createConfig(): RuntimeConfig {
  return {
    nodeEnv: "test",
    discordToken: "token",
    proxyMode: "direct",
    configuredDiscordClientId: null,
    discordClientId: "client-id",
    configuredGuildId: null,
    guildId: "guild-id",
    autoDetectedGuild: true,
    allowedVoiceChannelIds: [],
    lavalinkHost: "localhost",
    lavalinkPort: 2333,
    lavalinkPassword: "secret",
    spotifyClientId: "spotify-client-id",
    spotifyClientSecret: "spotify-client-secret",
    spotifyMarket: "US",
    webHost: "127.0.0.1",
    webPort: 3000,
    webUrl: "http://127.0.0.1:3000",
    sqlitePath: "C:\\temp\\player.db",
    librarySqlitePath: "C:\\temp\\library.db",
    discordClientSecret: "discord-client-secret",
    sessionSigningKey: "session-signing-key",
    dataEncryptionKey: "data-encryption-key",
    jwtSecret: "jwt-secret",
    dashboardPath: "C:\\temp\\dashboard",
    resumeTimeoutMs: 300_000,
  };
}

function createLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
    },
  });
}

describe("SpotifyCatalogService", () => {
  it("caches the client credentials token until expiry", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: "token-1", expires_in: 3600 }))
      .mockResolvedValueOnce(
        jsonResponse({
          tracks: {
            items: [
              {
                id: "track-1",
                name: "Song One",
                uri: "spotify:track:track-1",
                duration_ms: 120_000,
                artists: [{ id: "artist-1", name: "Artist One" }],
                album: { id: "album-1", name: "Album One" },
              },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: "track-2",
          name: "Song Two",
          uri: "spotify:track:track-2",
          duration_ms: 180_000,
          artists: [{ id: "artist-2", name: "Artist Two" }],
          album: { id: "album-2", name: "Album Two" },
        }),
      );

    const service = new SpotifyCatalogService(createConfig(), createLogger(), fetchMock as typeof fetch);

    await service.searchTracks("song one");
    await service.getTrack("track-2");

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://accounts.spotify.com/api/token");
  });

  it("parses Spotify track search results", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: "token-1", expires_in: 3600 }))
      .mockResolvedValueOnce(
        jsonResponse({
          tracks: {
            items: [
              {
                id: "track-1",
                name: "Song One",
                uri: "spotify:track:track-1",
                duration_ms: 120_000,
                track_number: 3,
                disc_number: 1,
                artists: [{ id: "artist-1", name: "Artist One" }],
                album: { id: "album-1", name: "Album One" },
              },
            ],
          },
        }),
      );

    const service = new SpotifyCatalogService(createConfig(), createLogger(), fetchMock as typeof fetch);
    const tracks = await service.searchTracks("Song One", 5);

    expect(tracks).toEqual([
      {
        id: "track-1",
        name: "Song One",
        artists: [{ id: "artist-1", name: "Artist One" }],
        albumId: "album-1",
        albumName: "Album One",
        durationMs: 120_000,
        uri: "spotify:track:track-1",
        trackNumber: 3,
        discNumber: 1,
      },
    ]);
  });

  it("parses Spotify track details", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: "token-1", expires_in: 3600 }))
      .mockResolvedValueOnce(
        jsonResponse({
          id: "track-1",
          name: "Song One",
          uri: "spotify:track:track-1",
          duration_ms: 120_000,
          track_number: 2,
          disc_number: 1,
          artists: [{ id: "artist-1", name: "Artist One" }],
          album: { id: "album-1", name: "Album One" },
        }),
      );

    const service = new SpotifyCatalogService(createConfig(), createLogger(), fetchMock as typeof fetch);
    const track = await service.getTrack("track-1");

    expect(track).toEqual({
      id: "track-1",
      name: "Song One",
      artists: [{ id: "artist-1", name: "Artist One" }],
      albumId: "album-1",
      albumName: "Album One",
      durationMs: 120_000,
      uri: "spotify:track:track-1",
      trackNumber: 2,
      discNumber: 1,
    });
  });

  it("parses album tracks with album context", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: "token-1", expires_in: 3600 }))
      .mockResolvedValueOnce(
        jsonResponse({
          id: "album-1",
          name: "Album One",
          tracks: {
            items: [
              {
                id: "track-1",
                name: "Song One",
                uri: "spotify:track:track-1",
                duration_ms: 120_000,
                track_number: 1,
                disc_number: 1,
                artists: [{ id: "artist-1", name: "Artist One" }],
              },
            ],
          },
        }),
      );

    const service = new SpotifyCatalogService(createConfig(), createLogger(), fetchMock as typeof fetch);
    const album = await service.getAlbum("album-1");

    expect(album).toEqual({
      id: "album-1",
      name: "Album One",
      tracks: [
        {
          id: "track-1",
          name: "Song One",
          artists: [{ id: "artist-1", name: "Artist One" }],
          albumId: "album-1",
          albumName: "Album One",
          durationMs: 120_000,
          uri: "spotify:track:track-1",
          trackNumber: 1,
          discNumber: 1,
        },
      ],
    });
  });

  it("parses artist albums and de-duplicates ids", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: "token-1", expires_in: 3600 }))
      .mockResolvedValueOnce(
        jsonResponse({
          items: [
            { id: "album-1", name: "Album One" },
            { id: "album-1", name: "Album One Duplicate" },
            { id: "album-2", name: "Album Two" },
          ],
        }),
      );

    const service = new SpotifyCatalogService(createConfig(), createLogger(), fetchMock as typeof fetch);
    const albums = await service.getArtistAlbums("artist-1", 10);

    expect(albums).toEqual([
      { id: "album-1", name: "Album One" },
      { id: "album-2", name: "Album Two" },
    ]);
  });

  it("fetches playlist pages and classifies unsupported entries", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: "token-1", expires_in: 3600 }))
      .mockResolvedValueOnce(
        jsonResponse({
          id: "playlist-1",
          name: "Roadtrip",
          snapshot_id: "snapshot-1",
          external_urls: {
            spotify: "https://open.spotify.com/playlist/playlist-1",
          },
          tracks: {
            total: 4,
            next: "https://api.spotify.com/v1/playlists/playlist-1/tracks?offset=2&limit=2",
            items: [
              {
                added_at: "2026-04-09T00:00:00.000Z",
                is_local: false,
                track: {
                  type: "track",
                  id: "track-1",
                  name: "Song One",
                  uri: "spotify:track:track-1",
                  duration_ms: 120_000,
                  artists: [{ id: "artist-1", name: "Artist One" }],
                  album: { id: "album-1", name: "Album One" },
                },
              },
              {
                added_at: "2026-04-09T00:01:00.000Z",
                is_local: true,
                track: {
                  type: "track",
                },
              },
            ],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          next: null,
          items: [
            {
              added_at: "2026-04-09T00:02:00.000Z",
              is_local: false,
              track: {
                type: "episode",
              },
            },
            {
              added_at: "2026-04-09T00:03:00.000Z",
              is_local: false,
              track: {
                type: "track",
                id: "track-2",
                name: "Song Two",
                uri: "spotify:track:track-2",
                duration_ms: 180_000,
                artists: [{ id: "artist-2", name: "Artist Two" }],
                album: { id: "album-2", name: "Album Two" },
              },
            },
          ],
        }),
      );

    const service = new SpotifyCatalogService(createConfig(), createLogger(), fetchMock as typeof fetch);
    const playlist = await service.getPlaylist("playlist-1");

    expect(playlist).toEqual({
      id: "playlist-1",
      name: "Roadtrip",
      url: "https://open.spotify.com/playlist/playlist-1",
      snapshotId: "snapshot-1",
      total: 4,
      tracksAccessible: true,
      tracks: [
        {
          addedAt: "2026-04-09T00:00:00.000Z",
          kind: "track",
          track: {
            id: "track-1",
            name: "Song One",
            artists: [{ id: "artist-1", name: "Artist One" }],
            albumId: "album-1",
            albumName: "Album One",
            durationMs: 120_000,
            uri: "spotify:track:track-1",
            trackNumber: null,
            discNumber: null,
          },
        },
        {
          addedAt: "2026-04-09T00:01:00.000Z",
          kind: "local",
          track: null,
        },
        {
          addedAt: "2026-04-09T00:02:00.000Z",
          kind: "episode",
          track: null,
        },
        {
          addedAt: "2026-04-09T00:03:00.000Z",
          kind: "track",
          track: {
            id: "track-2",
            name: "Song Two",
            artists: [{ id: "artist-2", name: "Artist Two" }],
            albumId: "album-2",
            albumName: "Album Two",
            durationMs: 180_000,
            uri: "spotify:track:track-2",
            trackNumber: null,
            discNumber: null,
          },
        },
      ],
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("uses a linked user token to fetch playlist items from the items endpoint", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          id: "playlist-1",
          name: "Owned Playlist",
          snapshot_id: "snapshot-1",
          external_urls: {
            spotify: "https://open.spotify.com/playlist/playlist-1",
          },
          tracks: {
            total: 1,
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          next: null,
          items: [
            {
              added_at: "2026-04-09T00:00:00.000Z",
              is_local: false,
              item: {
                type: "track",
                id: "track-1",
                name: "Song One",
                uri: "spotify:track:track-1",
                duration_ms: 120_000,
                artists: [{ id: "artist-1", name: "Artist One" }],
                album: { id: "album-1", name: "Album One" },
              },
            },
          ],
        }),
      );

    const service = new SpotifyCatalogService(createConfig(), createLogger(), fetchMock as typeof fetch);
    const playlist = await service.getPlaylist("playlist-1", { accessToken: "spotify-user-token" });

    expect(playlist?.tracks).toEqual([
      {
        addedAt: "2026-04-09T00:00:00.000Z",
        kind: "track",
        track: {
          id: "track-1",
          name: "Song One",
          artists: [{ id: "artist-1", name: "Artist One" }],
          albumId: "album-1",
          albumName: "Album One",
          durationMs: 120_000,
          uri: "spotify:track:track-1",
          trackNumber: null,
          discNumber: null,
        },
      },
    ]);
    expect(playlist?.tracksAccessible).toBe(true);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://api.spotify.com/v1/playlists/playlist-1?market=US",
      expect.objectContaining({
        headers: {
          Authorization: "Bearer spotify-user-token",
        },
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://api.spotify.com/v1/playlists/playlist-1/items?market=US&limit=100",
      expect.objectContaining({
        headers: {
          Authorization: "Bearer spotify-user-token",
        },
      }),
    );
  });

  it("uses the configured Spotify market for catalog requests", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: "token-1", expires_in: 3600 }))
      .mockResolvedValueOnce(
        jsonResponse({
          tracks: {
            items: [],
          },
        }),
      );

    const service = new SpotifyCatalogService(
      {
        ...createConfig(),
        spotifyMarket: "IN",
      },
      createLogger(),
      fetchMock as typeof fetch,
    );

    await service.searchTracks("regional playlist");

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://api.spotify.com/v1/search?q=regional+playlist&type=track&limit=10&market=IN",
      expect.any(Object),
    );
  });

  it("marks playlists without a tracks field as not accessible for import", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ access_token: "token-1", expires_in: 3600 }))
      .mockResolvedValueOnce(
        jsonResponse({
          id: "playlist-1",
          name: "Metadata Only",
          snapshot_id: "snapshot-1",
          external_urls: {
            spotify: "https://open.spotify.com/playlist/playlist-1",
          },
        }),
      );

    const service = new SpotifyCatalogService(createConfig(), createLogger(), fetchMock as typeof fetch);
    const playlist = await service.getPlaylist("playlist-1");

    expect(playlist).toEqual({
      id: "playlist-1",
      name: "Metadata Only",
      url: "https://open.spotify.com/playlist/playlist-1",
      snapshotId: "snapshot-1",
      total: 0,
      tracksAccessible: false,
      tracks: [],
    });
  });
});
