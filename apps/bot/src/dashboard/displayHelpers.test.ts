import { describe, expect, it } from "vitest";

import {
  collapseRepeatedPlays,
  displayArtist,
  displayTitle,
  displayTrack,
} from "../../../../dashboard/app/shared.js";

describe("displayTitle", () => {
  it("drops upload noise from YouTube titles", () => {
    expect(displayTitle("GUZARISH (गुज़ारिश) - SATINDER SARTAAJ | BHUSHAN KUMAR | Official Video")).toBe("GUZARISH (गुज़ारिश) - SATINDER SARTAAJ");
    expect(displayTitle("60 Lakh (Official Video) Masoom Sharma | Manjeet M")).toBe("60 Lakh Masoom Sharma");
    expect(displayTitle("#Video | गुलाबी नगरिया | Pawan Singh")).toBe("गुलाबी नगरिया");
    expect(displayTitle("#Video - जहिया जा हलो दिलीया")).toBe("जहिया जा हलो दिलीया");
    expect(displayTitle("Shakira - Hips Don't Lie (Official 4K Video) ft. Wyclef Jean")).toBe("Shakira - Hips Don't Lie ft. Wyclef Jean");
    expect(displayTitle("Veezha Veera Lyrical Video | Kantara")).toBe("Veezha Veera");
    expect(displayTitle("Song - Official Video")).toBe("Song");
  });

  it("leaves ordinary titles alone", () => {
    for (const title of ["Video Killed the Radio Star", "Barbaad Song", "A-ha", "Tera Mera Rishta - New Version (From \"Awarapan 2\")"]) {
      expect(displayTitle(title)).toBe(title);
    }
    expect(displayTitle("")).toBe("");
  });
});

describe("displayArtist", () => {
  it("shows YouTube channel names as the artist", () => {
    expect(displayArtist("Mithoon - Topic")).toBe("Mithoon");
    expect(displayArtist("ShakiraVEVO")).toBe("Shakira");
    expect(displayArtist("Arijit Singh")).toBe("Arijit Singh");
  });
});

describe("displayTrack", () => {
  it("moves artists out of the title for multi-credit uploads", () => {
    expect(displayTrack({ title: "Shakira, Burna Boy - Dai Dai (Official Video)", author: "Shakira and 2 more" }))
      .toEqual({ title: "Dai Dai", artist: "Shakira, Burna Boy" });
  });

  it("shows the singer instead of a record label", () => {
    expect(displayTrack({ title: "GUZARISH - SATINDER SARTAAJ | Official Video", author: "T-Series and 2 more" }))
      .toEqual({ title: "GUZARISH", artist: "SATINDER SARTAAJ" });
  });

  it("keeps version names and single-artist credits as they are", () => {
    expect(displayTrack({ title: "Song - Slowed Reverb", author: "Label and 3 more" }))
      .toEqual({ title: "Song - Slowed Reverb", artist: "Label and 3 more" });
    expect(displayTrack({ title: "Tera Mera Rishta - New Version", author: "Mithoon" }))
      .toEqual({ title: "Tera Mera Rishta - New Version", artist: "Mithoon" });
  });
});

describe("collapseRepeatedPlays", () => {
  const play = (identifier: string, playedAt: string) => ({ track: { identifier, encodedTrack: `e-${identifier}` }, playedAt });

  it("folds back-to-back plays of a song and keeps the newest time", () => {
    const collapsed = collapseRepeatedPlays([
      play("a", "10:05"),
      play("a", "10:00"),
      play("b", "09:55"),
      play("a", "09:50"),
    ]);

    expect(collapsed.map((entry: { track: { identifier: string }; playCount: number; playedAt: string }) =>
      [entry.track.identifier, entry.playCount, entry.playedAt])).toEqual([
      ["a", 2, "10:05"],
      ["b", 1, "09:55"],
      ["a", 1, "09:50"],
    ]);
  });

  it("ignores bad input", () => {
    expect(collapseRepeatedPlays(null)).toEqual([]);
    expect(collapseRepeatedPlays([null, { playedAt: "x" }])).toEqual([]);
  });
});

describe("activeLineIndex", () => {
  const lines = [{ timeMs: 0 }, { timeMs: 5_000 }, { timeMs: 9_000 }, { timeMs: 9_000 }, { timeMs: 20_000 }];

  it("picks the last line that has started", async () => {
    const { activeLineIndex } = await import("../../../../dashboard/app/lyricsPanel.js");
    expect(activeLineIndex(lines, -1)).toBe(-1);
    expect(activeLineIndex(lines, 0)).toBe(0);
    expect(activeLineIndex(lines, 4_999)).toBe(0);
    expect(activeLineIndex(lines, 9_000)).toBe(3);
    expect(activeLineIndex(lines, 60_000)).toBe(4);
    expect(activeLineIndex([], 1_000)).toBe(-1);
  });
});
