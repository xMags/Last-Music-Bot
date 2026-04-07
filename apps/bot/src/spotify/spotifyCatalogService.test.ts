import { describe, expect, it, vi } from "vitest";

import type { RuntimeConfig } from "../config";
import type { Logger } from "../logger";
import { SpotifyCatalogService } from "./spotifyCatalogService";

function createConfig(): RuntimeConfig {
  return {
    nodeEnv: "test",
    discordToken: "token",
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
    webHost: "127.0.0.1",
    webPort: 3000,
    webUrl: "http://127.0.0.1:3000",
    sqlitePath: "C:\\temp\\player.db",
    librarySqlitePath: "C:\\temp\\library.db",
    discordClientSecret: "discord-client-secret",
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
});
