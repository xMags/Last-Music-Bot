import { describe, expect, it, vi } from "vitest";

import type { Logger } from "../logger";
import {
  parseSpotifyEmbedPlaylistHtml,
  SpotifyEmbedPlaylistError,
  SpotifyEmbedPlaylistService,
} from "./spotifyEmbedPlaylistService";

function createLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function buildEmbedHtml(entity: Record<string, unknown>): string {
  return `
    <html>
      <head></head>
      <body>
        <script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
          props: {
            pageProps: {
              state: {
                data: {
                  entity,
                },
              },
            },
          },
        })}</script>
      </body>
    </html>
  `;
}

describe("SpotifyEmbedPlaylistService", () => {
  it("parses playable tracks from Spotify embed __NEXT_DATA__", () => {
    const playlist = parseSpotifyEmbedPlaylistHtml(
      buildEmbedHtml({
        uri: "spotify:playlist:playlist-1",
        title: "Roadtrip",
        trackList: [
          {
            uri: "spotify:track:track-1",
            title: "Song One",
            subtitle: "Artist One",
            duration: 120_000,
            isPlayable: true,
            playabilityReason: "PLAYABLE",
          },
          {
            uri: "spotify:episode:episode-1",
            title: "Episode One",
            subtitle: "Host",
            duration: 180_000,
            isPlayable: true,
          },
          {
            uri: "spotify:track:track-2",
            title: "Song Two",
            subtitle: "Artist Two",
            duration: "200000",
            isPlayable: false,
            playabilityReason: "UNPLAYABLE",
          },
          {
            uri: "spotify:track:track-3",
            title: "Song Three",
            subtitle: "Artist Three",
            duration: 240_000,
            isPlayable: true,
            playabilityReason: "",
          },
        ],
      }),
    );

    expect(playlist).toEqual({
      id: "playlist-1",
      name: "Roadtrip",
      url: "https://open.spotify.com/playlist/playlist-1",
      total: 4,
      tracks: [
        {
          addedAt: null,
          kind: "track",
          track: {
            id: "track-1",
            name: "Song One",
            artists: [{ id: null, name: "Artist One" }],
            albumId: null,
            albumName: null,
            durationMs: 120_000,
            uri: "spotify:track:track-1",
            trackNumber: null,
            discNumber: null,
          },
        },
        {
          addedAt: null,
          kind: "unknown",
          track: null,
        },
        {
          addedAt: null,
          kind: "unknown",
          track: null,
        },
        {
          addedAt: null,
          kind: "track",
          track: {
            id: "track-3",
            name: "Song Three",
            artists: [{ id: null, name: "Artist Three" }],
            albumId: null,
            albumName: null,
            durationMs: 240_000,
            uri: "spotify:track:track-3",
            trackNumber: null,
            discNumber: null,
          },
        },
      ],
    });
  });

  it("fails cleanly when __NEXT_DATA__ is missing", () => {
    expect(() => parseSpotifyEmbedPlaylistHtml("<html><body>No script here</body></html>")).toThrowError(
      new SpotifyEmbedPlaylistError(
        "missing_next_data",
        "Spotify embed page did not include __NEXT_DATA__.",
      ),
    );
  });

  it("fails cleanly when the embed payload does not expose a track list", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(buildEmbedHtml({
        uri: "spotify:playlist:playlist-1",
        title: "Roadtrip",
      })),
    );
    const service = new SpotifyEmbedPlaylistService(createLogger(), fetchMock as typeof fetch);

    await expect(service.getPlaylist("playlist-1")).rejects.toMatchObject({
      code: "missing_track_list",
    });
  });
});
