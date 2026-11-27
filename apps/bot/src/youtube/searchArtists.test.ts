import { describe, expect, it } from "vitest";

import type { TrackSummary } from "../types";
import { topSearchArtists } from "./searchArtists";

function track(id: string, author: string, artworkUrl: string | null = `https://img.example/${id}.jpg`, isStream = false): TrackSummary {
  return {
    encodedTrack: `encoded-${id}`,
    identifier: id,
    title: `Song ${id}`,
    author,
    durationMs: 200_000,
    uri: null,
    artworkUrl,
    sourceName: "youtube",
    isStream,
  };
}

describe("topSearchArtists", () => {
  it("ranks artists by how many results credit them, then by first place", () => {
    const artists = topSearchArtists([
      track("1", "Mira Sol, Kilo Echo"),
      track("2", "Kilo Echo"),
      track("3", "Mira Sol"),
      track("4", "Kilo Echo"),
      track("5", "Neon Harbor"),
    ]);

    expect(artists.map((artist) => artist.name)).toEqual(["Kilo Echo", "Mira Sol", "Neon Harbor"]);
    expect(artists[0]?.artworkUrl).toBe("https://img.example/2.jpg");
    expect(artists[1]?.artworkUrl).toBe("https://img.example/3.jpg");
  });

  it("leaves out labels, one-off guests and live streams, and respects the limit", () => {
    const artists = topSearchArtists([
      track("1", "T-Series and 2 more"),
      track("2", "Mira Sol feat. Guest Star"),
      track("3", "Mira Sol"),
      track("4", "Live Radio", null, true),
      track("5", "A"),
      track("6", "B"),
      track("7", "C"),
    ], 3);

    expect(artists.map((artist) => artist.name)).toEqual(["Mira Sol", "A", "B"]);
  });
});
