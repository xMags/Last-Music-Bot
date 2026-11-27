import { describe, expect, it } from "vitest";

import type { TrackSummary } from "../types";
import { buildArtistMixes, buildListeningStats, displayArtistName } from "./homeInsights";

function track(id: string, author: string, durationMs = 180_000, isStream = false): TrackSummary {
  return {
    encodedTrack: `encoded-${id}`,
    identifier: id,
    title: `Song ${id}`,
    author,
    durationMs,
    uri: null,
    artworkUrl: null,
    sourceName: "youtube",
    isStream,
  };
}

const play = (t: TrackSummary, playedAt = "2026-11-27T10:00:00.000Z") => ({ track: t, playedAt });

describe("displayArtistName", () => {
  it("drops YouTube channel suffixes", () => {
    expect(displayArtistName("Neon Harbor - Topic")).toBe("Neon Harbor");
    expect(displayArtistName("NeonHarborVEVO")).toBe("NeonHarbor");
    expect(displayArtistName("Mira Sol")).toBe("Mira Sol");
  });
});

describe("buildArtistMixes", () => {
  it("groups an artist's channels, orders songs by plays, and needs several songs", () => {
    const plays = [
      play(track("a", "Neon Harbor")),
      play(track("a", "Neon Harbor")),
      play(track("b", "Neon Harbor - Topic")),
      play(track("c", "Neon Harbor")),
      play(track("c", "Neon Harbor")),
      play(track("c", "Neon Harbor")),
      play(track("x", "One Hit")),
      play(track("x", "One Hit")),
      play(track("x", "One Hit")),
      play(track("x", "One Hit")),
    ];

    const mixes = buildArtistMixes(plays, [], { minTracks: 3 });

    expect(mixes).toHaveLength(1);
    expect(mixes[0]?.artist).toBe("Neon Harbor");
    expect(mixes[0]?.id).toBe("artist:neon harbor");
    expect(mixes[0]?.tracks.map((t) => t.identifier)).toEqual(["c", "a", "b"]);
  });

  it("fills a mix with liked songs of that artist but never starts one from likes", () => {
    const plays = [play(track("a", "Mira Sol")), play(track("b", "Mira Sol"))];
    const liked = [track("c", "Mira Sol"), track("z", "Only Liked"), track("y", "Only Liked"), track("w", "Only Liked")];

    const mixes = buildArtistMixes(plays, liked, { minTracks: 3 });

    expect(mixes.map((mix) => mix.artist)).toEqual(["Mira Sol"]);
    expect(mixes[0]?.tracks.map((t) => t.identifier)).toEqual(["a", "b", "c"]);
  });

  it("ignores live streams and respects the limits", () => {
    const plays = ["a", "b", "c", "d", "e"].map((id) => play(track(id, "Kilo Echo")));
    plays.push(play(track("live", "Kilo Echo", 0, true)));

    const [mix] = buildArtistMixes(plays, [], { minTracks: 3, maxTracksPerMix: 4 });

    expect(mix?.tracks).toHaveLength(4);
    expect(mix?.tracks.some((t) => t.isStream)).toBe(false);
  });
});

describe("buildListeningStats", () => {
  it("counts plays, distinct songs, time and the top artist", () => {
    const stats = buildListeningStats([
      play(track("a", "Neon Harbor - Topic", 200_000)),
      play(track("a", "Neon Harbor", 200_000)),
      play(track("b", "Mira Sol", 100_000)),
      play(track("live", "Radio", 0, true)),
    ]);

    expect(stats).toEqual({
      plays: 4,
      distinctTracks: 3,
      listenedMs: 500_000,
      topArtist: { name: "Neon Harbor", plays: 2 },
    });
  });

  it("is empty for no plays", () => {
    expect(buildListeningStats([])).toEqual({ plays: 0, distinctTracks: 0, listenedMs: 0, topArtist: null });
  });
});
