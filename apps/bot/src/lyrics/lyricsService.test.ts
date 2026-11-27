import { describe, expect, it, vi } from "vitest";

import type { TrackSummary } from "../types";
import { LyricsService, lyricsQuery, parseSyncedLyrics } from "./lyricsService";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

function track(overrides: Partial<TrackSummary> = {}): TrackSummary {
  return {
    encodedTrack: "encoded",
    identifier: "vid",
    title: "Shakira - Hips Don't Lie (Official 4K Video) ft. Wyclef Jean",
    author: "ShakiraVEVO",
    durationMs: 218_000,
    uri: null,
    artworkUrl: null,
    sourceName: "youtube",
    isStream: false,
    ...overrides,
  };
}

function response(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe("lyricsQuery", () => {
  it("looks up the song title and artist without upload noise", () => {
    expect(lyricsQuery(track())).toEqual({ title: "Hips Don't Lie", artist: "Shakira" });
    expect(lyricsQuery(track({ title: "Tum Hi Ho (Lyrics) | Arijit Singh | Aashiqui 2", author: "Arijit Singh - Topic" })))
      .toEqual({ title: "Tum Hi Ho", artist: "Arijit Singh" });
    expect(lyricsQuery(track({ title: "Despacito", author: "Luis Fonsi" }))).toEqual({ title: "Despacito", artist: "Luis Fonsi" });
  });
});

describe("parseSyncedLyrics", () => {
  it("reads timed lines, including repeated stamps and pauses", () => {
    expect(parseSyncedLyrics("[00:01.50] One\n[00:03.00]\n[00:05.2][00:09.75] Chorus\nno stamp")).toEqual([
      { timeMs: 1_500, text: "One" },
      { timeMs: 3_000, text: "" },
      { timeMs: 5_200, text: "Chorus" },
      { timeMs: 9_750, text: "Chorus" },
    ]);
  });
});

describe("LyricsService", () => {
  it("uses the exact match and caches it per song", async () => {
    const fetchImpl = vi.fn(async () => response(200, { syncedLyrics: "[00:01.00] Hello", plainLyrics: "Hello", instrumental: false }));
    const service = new LyricsService(log as any, fetchImpl as any);

    const first = await service.getLyrics(track());
    const second = await service.getLyrics(track());

    expect(first?.synced).toEqual([{ timeMs: 1_000, text: "Hello" }]);
    expect(second).toEqual(first);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const url = new URL(String((fetchImpl.mock.calls[0] as unknown[])[0]));
    expect(url.pathname).toBe("/api/get");
    expect(url.searchParams.get("track_name")).toBe("Hips Don't Lie");
    expect(url.searchParams.get("artist_name")).toBe("Shakira");
    expect(url.searchParams.get("duration")).toBe("218");
  });

  it("falls back to a search and skips results of another length", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response(404, { code: 404 }))
      .mockResolvedValueOnce(response(200, [
        { duration: 300, syncedLyrics: "[00:01.00] Live version" },
        { duration: 220, plainLyrics: "Studio words" },
      ]));
    const service = new LyricsService(log as any, fetchImpl as any);

    const lyrics = await service.getLyrics(track());

    expect(lyrics).toEqual({ source: "lrclib", synced: null, plain: "Studio words", instrumental: false });
  });

  it("remembers that a song has no lyrics, but retries after a failure", async () => {
    const fetchImpl = vi.fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(response(404, {}));
    const service = new LyricsService(log as any, fetchImpl as any);

    expect(await service.getLyrics(track())).toBeNull();
    expect(await service.getLyrics(track())).toBeNull();
    expect(await service.getLyrics(track())).toBeNull();
    // Failure (1 call), then a real lookup (get + search), then the cached "none".
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("never looks up live streams", async () => {
    const fetchImpl = vi.fn();
    const service = new LyricsService(log as any, fetchImpl as any);
    expect(await service.getLyrics(track({ isStream: true }))).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
