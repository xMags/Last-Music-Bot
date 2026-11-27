import { describe, expect, it, vi } from "vitest";

import type { TrackSummary } from "../types";
import { AutoMixService } from "./autoMixService";
import { buildDailyMixes, buildDeepCutsMix, buildLoopMix, buildThrowbackMix, type Play } from "./autoMixes";

const NOW = Date.parse("2026-11-27T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function track(id: string, author: string): TrackSummary {
  return {
    encodedTrack: `encoded-${id}`,
    identifier: id,
    title: `Song ${id}`,
    author,
    durationMs: 200_000,
    uri: null,
    artworkUrl: null,
    sourceName: "youtube",
    isStream: false,
  };
}

const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();

/** One listening session: songs played a few minutes apart, `hoursAgo` hours ago. */
function session(hoursAgo: number, tracks: TrackSummary[]): Play[] {
  return tracks.map((t, index) => ({ track: t, playedAt: at(hoursAgo * 3_600_000 - index * 4 * 60_000) }));
}

describe("buildDailyMixes", () => {
  it("groups artists played in the same sittings and keeps separate tastes apart", () => {
    const pop = ["p1", "p2", "p3"].map((id) => track(id, "Mira Sol"));
    const popFriend = ["f1", "f2", "f3"].map((id) => track(id, "Kilo Echo"));
    const rock = ["r1", "r2", "r3", "r4", "r5", "r6"].map((id) => track(id, "Stone Arc"));
    const plays = [
      ...session(2, [...pop, ...popFriend]),
      ...session(30, [...pop, ...popFriend]),
      ...session(60, rock),
      ...session(90, rock),
    ];

    const mixes = buildDailyMixes(plays, [], "2026-11-27");

    // Stone Arc has the most plays, so it leads Daily Mix 1.
    // Later mixes may reuse songs in a library this small; the first two are the real groups.
    expect(mixes.slice(0, 2).map((mix) => mix.title)).toEqual(["Daily Mix 1", "Daily Mix 2"]);
    expect(new Set(mixes[0]!.tracks.map((t) => t.author))).toEqual(new Set(["Stone Arc"]));
    expect(new Set(mixes[1]!.tracks.map((t) => t.author))).toEqual(new Set(["Mira Sol", "Kilo Echo"]));
    expect(mixes[1]!.description).toMatch(/^(Mira Sol and Kilo Echo|Kilo Echo and Mira Sol)$/);
  });

  it("is the same all day and changes order from one day to the next", () => {
    const songs = Array.from({ length: 12 }, (_, index) => track(`s${index}`, index % 2 ? "Kilo Echo" : "Mira Sol"));
    const plays = session(3, songs);

    const today = buildDailyMixes(plays, [], "2026-11-27")[0]!.tracks.map((t) => t.identifier);
    const again = buildDailyMixes(plays, [], "2026-11-27")[0]!.tracks.map((t) => t.identifier);
    const tomorrow = buildDailyMixes(plays, [], "2026-11-28")[0]!.tracks.map((t) => t.identifier);

    expect(again).toEqual(today);
    expect(tomorrow).not.toEqual(today);
    expect([...tomorrow].sort()).toEqual([...today].sort());
  });

  it("never names a record label as a mix artist", () => {
    const plays = session(2, [
      ...["a", "b", "c", "d", "e"].map((id) => track(id, "Mira Sol")),
      ...["l1", "l2", "l3"].map((id) => track(id, "T-Series")),
    ]);

    const [mix] = buildDailyMixes(plays, [], "2026-11-27");

    expect(mix?.description).toBe("Mira Sol");
    // Label uploads may fill the mix up, but are never named as its artists.
    expect(mix?.tracks.filter((t) => t.author === "Mira Sol")).toHaveLength(5);
  });

  it("fills five mixes from a mid-sized library without repeating a song", () => {
    const artists = ["Mira Sol", "Kilo Echo", "Stone Arc", "June Parallel", "Aurel Vey", "The Low Arcs", "Neon Harbor"];
    const plays = artists.flatMap((artist, a) =>
      session(a * 30 + 2, Array.from({ length: 7 }, (_, i) => track(`${a}-${i}`, artist))),
    );

    const mixes = buildDailyMixes(plays, [], "2026-11-27");
    const all = mixes.flatMap((mix) => mix.tracks.map((t) => t.identifier));

    expect(mixes.map((mix) => mix.title)).toEqual(["Daily Mix 1", "Daily Mix 2", "Daily Mix 3", "Daily Mix 4", "Daily Mix 5"]);
    expect(new Set(all).size).toBe(all.length);
    expect(mixes.every((mix) => mix.tracks.length >= 8)).toBe(true);
  });

  it("needs a few different songs before it makes a mix", () => {
    const plays = session(1, [track("a", "One Hit"), track("a", "One Hit"), track("b", "One Hit")]);
    expect(buildDailyMixes(plays, [], "2026-11-27")).toEqual([]);
  });
});

describe("buildLoopMix and buildThrowbackMix", () => {
  it("collects songs played over and over this month", () => {
    const loop = ["l1", "l2", "l3", "l4", "l5"].map((id) => track(id, "Mira Sol"));
    const plays = [0, 1, 2].flatMap((repeat) => loop.map((t, index) => ({ track: t, playedAt: at((repeat * 5 + index) * DAY / 10) })));
    plays.push({ track: track("once", "Mira Sol"), playedAt: at(DAY) });

    const mix = buildLoopMix(plays, NOW);

    expect(mix?.tracks.map((t) => t.identifier).sort()).toEqual(["l1", "l2", "l3", "l4", "l5"]);
  });

  it("brings back songs loved months ago but not played lately", () => {
    const old = ["o1", "o2", "o3", "o4", "o5"].map((id) => track(id, "Stone Arc"));
    const plays = old.flatMap((t) => [{ track: t, playedAt: at(100 * DAY) }, { track: t, playedAt: at(120 * DAY) }]);
    plays.push({ track: old[0]!, playedAt: at(2 * DAY) });
    const extra = track("o6", "Stone Arc");
    plays.push({ track: extra, playedAt: at(90 * DAY) }, { track: extra, playedAt: at(95 * DAY) });

    const mix = buildThrowbackMix(plays, NOW, "2026-11-27");

    const ids = mix?.tracks.map((t) => t.identifier) ?? [];
    expect(ids).not.toContain("o1");
    expect(ids.sort()).toEqual(["o2", "o3", "o4", "o5", "o6"]);
  });
});

describe("buildDeepCutsMix", () => {
  it("takes unheard songs from each artist in turn", () => {
    const mix = buildDeepCutsMix(
      [
        { artist: "Mira Sol", tracks: ["m1", "m2", "m3", "m4"].map((id) => track(id, "Mira Sol")) },
        { artist: "Kilo Echo", tracks: ["k1", "k2", "k3"].map((id) => track(id, "Kilo Echo")) },
      ],
      new Set(["m1"]),
    );

    expect(mix?.tracks.map((t) => t.identifier)).toEqual(["m2", "k1", "m3", "k2", "m4", "k3"]);
    expect(mix?.description).toBe("Songs you haven't heard from Mira Sol and Kilo Echo");
  });
});

describe("AutoMixService", () => {
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

  it("keeps the day's mixes when new plays arrive, then adds Deep Cuts once fetched", async () => {
    const songs = Array.from({ length: 8 }, (_, index) => track(`s${index}`, "Mira Sol"));
    let plays = session(2, songs);
    const library = {
      getHistorySince: vi.fn(() => plays),
      getLikedTracks: vi.fn(() => []),
    };
    const artistSongs = {
      getArtistMix: vi.fn(async () => ({ tracks: Array.from({ length: 6 }, (_, index) => track(`new${index}`, "Mira Sol")) })),
    };
    const service = new AutoMixService(library, artistSongs, log as any, () => NOW);

    const first = service.getMixes("user-a");
    plays = [...plays, ...session(1, [track("late", "Someone Else")])];
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = service.getMixes("user-a");

    expect(first.map((mix) => mix.id)).not.toContain("deepcuts");
    expect(first.map((mix) => mix.id)).toEqual(expect.arrayContaining(["daily-1", "loop", "throwback", "justadded"]));
    expect(second.map((mix) => mix.id)).toEqual([...first.slice(0, -2).map((mix) => mix.id), "deepcuts", "throwback", "justadded"]);
    expect(second[0]!.tracks).toEqual(first[0]!.tracks);
    expect(artistSongs.getArtistMix).toHaveBeenCalledTimes(1);
  });
});

describe("buildDailyMixes with one big favourite", () => {
  it("still makes five mixes when one artist group holds most of the library", () => {
    const plays = session(2, [
      ...Array.from({ length: 30 }, (_, i) => track(`big-${i}`, "Mira Sol")),
      ...Array.from({ length: 12 }, (_, i) => track(`other-${i}`, i % 2 ? "Kilo Echo" : "Stone Arc")),
    ]);

    const mixes = buildDailyMixes(plays, [], "2026-11-27");

    expect(mixes).toHaveLength(5);
    const all = mixes.flatMap((mix) => mix.tracks.map((t) => t.identifier));
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("buildDailyMixes with a small library", () => {
  it("still makes five mixes, each centred on a different artist", () => {
    const artists = ["Mira Sol", "Kilo Echo", "Stone Arc", "June Parallel", "Aurel Vey", "Neon Harbor"];
    const plays = artists.flatMap((artist, a) => session(a * 30 + 2, Array.from({ length: 4 }, (_, i) => track(`${a}-${i}`, artist))));

    const mixes = buildDailyMixes(plays, [], "2026-11-27");

    expect(mixes).toHaveLength(5);
    const leads = mixes.map((mix) => mix.description.split(/,| and /)[0]);
    expect(new Set(leads).size).toBe(5);
    for (const mix of mixes) {
      const ids = mix.tracks.map((t) => t.identifier);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});
