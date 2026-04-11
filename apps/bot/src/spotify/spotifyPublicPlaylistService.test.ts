import { describe, expect, it, vi } from "vitest";

import type { Logger } from "../logger";
import {
  parseSpotifyPublicPlaylistHtml,
  SpotifyPublicPlaylistError,
  SpotifyPublicPlaylistService,
} from "./spotifyPublicPlaylistService";

function createLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function buildTrackItem(trackId: string, title = `Song ${trackId}`, artist = `Artist ${trackId}`) {
  return {
    itemV2: {
      __typename: "TrackResponseWrapper",
      data: {
        __typename: "Track",
        uri: `spotify:track:${trackId}`,
        name: title,
        albumOfTrack: {
          uri: `spotify:album:album-${trackId}`,
          name: `Album ${trackId}`,
        },
        artists: {
          items: [
            {
              uri: `spotify:artist:artist-${trackId}`,
              profile: {
                name: artist,
              },
            },
          ],
        },
        duration: {
          totalMilliseconds: 180_000,
        },
        playability: {
          playable: true,
        },
        trackNumber: 1,
        discNumber: 1,
      },
    },
  };
}

function buildPlaylistPayload(
  playlistId: string,
  items: unknown[],
  overrides: {
    name?: string;
    totalCount?: number;
    nextOffset?: number | null;
  } = {},
) {
  return {
    __typename: "Playlist",
    id: playlistId,
    name: overrides.name ?? "English love songs",
    uri: `spotify:playlist:${playlistId}`,
    content: {
      __typename: "PlaylistContent",
      items,
      pagingInfo: {
        nextOffset: overrides.nextOffset ?? null,
      },
      totalCount: overrides.totalCount ?? items.length,
    },
  };
}

function buildPublicPlaylistHtml(
  playlistId: string,
  items: unknown[],
  overrides: {
    name?: string;
    totalCount?: number;
    nextOffset?: number | null;
    clientVersion?: string;
    serverTime?: number;
  } = {},
): string {
  const playlistPayload = buildPlaylistPayload(playlistId, items, overrides);
  const initialState = Buffer.from(
    JSON.stringify({
      entities: {
        items: {
          [`spotify:playlist:${playlistId}`]: playlistPayload,
        },
      },
    }),
    "utf8",
  ).toString("base64");
  const appServerConfig = Buffer.from(
    JSON.stringify({
      clientVersion: overrides.clientVersion ?? "1.2.88.186.g41342507",
      serverTime: overrides.serverTime ?? 1_775_771_633,
    }),
    "utf8",
  ).toString("base64");

  return `
    <html>
      <body>
        <script id="appServerConfig" type="text/plain">${appServerConfig}</script>
        <script id="initialState" type="text/plain">${initialState}</script>
      </body>
    </html>
  `;
}

describe("SpotifyPublicPlaylistService", () => {
  it("parses a public Spotify playlist page with initial pagination metadata", () => {
    const parsed = parseSpotifyPublicPlaylistHtml(
      buildPublicPlaylistHtml(
        "playlist-1",
        [
          buildTrackItem("track-1", "Song One", "Artist One"),
          buildTrackItem("track-2", "Song Two", "Artist Two"),
        ],
        {
          name: "Roadtrip",
          totalCount: 65,
          nextOffset: 30,
        },
      ),
      "playlist-1",
    );

    expect(parsed.clientVersion).toBe("1.2.88.186.g41342507");
    expect(parsed.serverTime).toBe(1_775_771_633);
    expect(parsed.uri).toBe("spotify:playlist:playlist-1");
    expect(parsed.nextOffset).toBe(30);
    expect(parsed.playlist).toEqual({
      id: "playlist-1",
      name: "Roadtrip",
      url: "https://open.spotify.com/playlist/playlist-1",
      snapshotId: null,
      total: 65,
      tracksAccessible: true,
      tracks: [
        {
          addedAt: null,
          kind: "track",
          track: {
            id: "track-1",
            name: "Song One",
            artists: [{ id: "artist-track-1", name: "Artist One" }],
            albumId: "album-track-1",
            albumName: "Album track-1",
            durationMs: 180_000,
            uri: "spotify:track:track-1",
            trackNumber: 1,
            discNumber: 1,
          },
        },
        {
          addedAt: null,
          kind: "track",
          track: {
            id: "track-2",
            name: "Song Two",
            artists: [{ id: "artist-track-2", name: "Artist Two" }],
            albumId: "album-track-2",
            albumName: "Album track-2",
            durationMs: 180_000,
            uri: "spotify:track:track-2",
            trackNumber: 1,
            discNumber: 1,
          },
        },
      ],
    });
  });

  it("fails cleanly when initialState is missing", () => {
    const appServerConfig = Buffer.from(
      JSON.stringify({
        clientVersion: "1.2.88.186.g41342507",
        serverTime: 1_775_771_633,
      }),
      "utf8",
    ).toString("base64");

    expect(() => parseSpotifyPublicPlaylistHtml(
      `<html><body><script id="appServerConfig" type="text/plain">${appServerConfig}</script></body></html>`,
      "playlist-1",
    )).toThrowError(
      new SpotifyPublicPlaylistError(
        "missing_initial_state",
        "Spotify public playlist page did not include initialState.",
      ),
    );
  });

  it("paginates the public Spotify playlist query beyond the initial page", async () => {
    const initialItems = Array.from({ length: 30 }, (_, index) => buildTrackItem(`track-${index + 1}`));
    const pageTwoItems = Array.from({ length: 30 }, (_, index) => buildTrackItem(`track-${index + 31}`));
    const pageThreeItems = Array.from({ length: 5 }, (_, index) => buildTrackItem(`track-${index + 61}`));

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          buildPublicPlaylistHtml("playlist-1", initialItems, {
            totalCount: 65,
            nextOffset: 30,
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            accessToken: "public-access-token",
            clientId: "spotify-client-id",
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            granted_token: {
              token: "spotify-client-token",
            },
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              playlistV2: buildPlaylistPayload("playlist-1", pageTwoItems, {
                totalCount: 65,
                nextOffset: 60,
              }),
            },
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
            },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              playlistV2: buildPlaylistPayload("playlist-1", pageThreeItems, {
                totalCount: 65,
                nextOffset: null,
              }),
            },
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
            },
          },
        ),
      );
    const service = new SpotifyPublicPlaylistService(createLogger(), fetchMock);

    const playlist = await service.getPlaylist("playlist-1");

    expect(playlist).not.toBeNull();
    expect(playlist?.total).toBe(65);
    expect(playlist?.tracks).toHaveLength(65);
    expect(playlist?.tracks[0]?.track?.id).toBe("track-1");
    expect(playlist?.tracks[64]?.track?.id).toBe("track-65");
    expect(fetchMock).toHaveBeenCalledTimes(5);

    const secondGraphQuery = JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body));
    const thirdGraphQuery = JSON.parse(String(fetchMock.mock.calls[4]?.[1]?.body));
    expect(secondGraphQuery.variables.offset).toBe(30);
    expect(thirdGraphQuery.variables.offset).toBe(60);
  });
});
