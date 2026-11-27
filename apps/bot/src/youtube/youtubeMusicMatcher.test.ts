import { describe, expect, it, vi } from "vitest";

import type { TrackSummary } from "../types";
import {
  YouTubeMusicMatcher,
  buildMatchQuery,
  isSameSong,
  isYouTubeMusicCover,
  needsYouTubeMusicMatch,
} from "./youtubeMusicMatcher";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const MUSIC_COVER = "https://lh3.googleusercontent.com/abc=w1000-h1000";
const VIDEO_THUMB = "https://i.ytimg.com/vi/vid/mqdefault.jpg";

function track(overrides: Partial<TrackSummary> = {}): TrackSummary {
  return {
    encodedTrack: "encoded-video",
    identifier: "vid",
    title: "Shakira - Hips Don't Lie (Official 4K Video) ft. Wyclef Jean",
    author: "ShakiraVEVO",
    durationMs: 219_000,
    uri: null,
    artworkUrl: VIDEO_THUMB,
    sourceName: "youtube",
    isStream: false,
    ...overrides,
  };
}

function raw(info: { identifier: string; title: string; author: string; length: number; artworkUrl: string; isStream?: boolean }) {
  return { encoded: `encoded-${info.identifier}`, info: { sourceName: "youtube", isStream: false, ...info } };
}

describe("YouTube Music matching rules", () => {
  it("knows YouTube Music covers from video thumbnails", () => {
    expect(isYouTubeMusicCover(MUSIC_COVER)).toBe(true);
    expect(isYouTubeMusicCover("https://yt3.googleusercontent.com/x=w1000")).toBe(true);
    expect(isYouTubeMusicCover(VIDEO_THUMB)).toBe(false);
    expect(isYouTubeMusicCover("not a url")).toBe(false);
  });

  it("only matches YouTube tracks that are not already songs or streams", () => {
    expect(needsYouTubeMusicMatch(track())).toBe(true);
    expect(needsYouTubeMusicMatch(track({ artworkUrl: MUSIC_COVER }))).toBe(false);
    expect(needsYouTubeMusicMatch(track({ isStream: true }))).toBe(false);
    expect(needsYouTubeMusicMatch(track({ sourceName: "spotify" }))).toBe(false);
  });

  it("searches for the song title and lead artist without upload noise", () => {
    expect(buildMatchQuery(track())).toBe("hips don t lie shakira");
  });

  it("accepts the same song and rejects covers, other songs and other lengths", () => {
    const song = { ...track(), identifier: "song", title: "Hips Don't Lie (feat. Wyclef Jean)", author: "Shakira", durationMs: 218_000, artworkUrl: MUSIC_COVER };
    expect(isSameSong(track(), song)).toBe(true);
    expect(isSameSong(track(), { ...song, author: "Some Cover Band" })).toBe(false);
    expect(isSameSong(track(), { ...song, title: "Whenever, Wherever" })).toBe(false);
    expect(isSameSong(track(), { ...song, durationMs: 300_000 })).toBe(false);
    // The artist may be named only in a "(with ...)" part of the title.
    const labelUpload = track({ title: "KALYANI (with Shreya Ghoshal) OFFICIAL MUSIC VIDEO", author: "MONEY VERSE RECORDS", durationMs: 240_000 });
    expect(isSameSong(labelUpload, { ...song, title: "Kalyani", author: "ARJN & Shreya Ghoshal", durationMs: 236_000 })).toBe(true);
    // A remix or live take is a different recording.
    expect(isSameSong(labelUpload, { ...song, title: "KALYANI (Remix)", author: "ARJN & Shreya Ghoshal", durationMs: 236_000 })).toBe(false);
    expect(isSameSong(track(), { ...song, title: "Hips Don't Lie (Live)" })).toBe(false);
    expect(isSameSong(track({ title: "Shakira - Hips Don't Lie (Live)" }), { ...song, title: "Hips Don't Lie (Live)" })).toBe(true);
    // A video with a long intro still matches its shorter song; a far shorter one does not.
    expect(isSameSong(track({ durationMs: 282_000 }), { ...song, durationMs: 228_000 })).toBe(true);
    expect(isSameSong(track({ durationMs: 282_000 }), { ...song, durationMs: 150_000 })).toBe(false);
    expect(isSameSong(track(), { ...song, artworkUrl: VIDEO_THUMB })).toBe(false);
  });
});

describe("YouTubeMusicMatcher", () => {
  it("finds the YouTube Music song and caches the answer per video", async () => {
    const searchRaw = vi.fn().mockResolvedValue({
      tracks: [
        raw({ identifier: "cover", title: "Hips Don't Lie", author: "Karaoke Stars", length: 219_000, artworkUrl: MUSIC_COVER }),
        raw({ identifier: "song", title: "Hips Don't Lie (feat. Wyclef Jean)", author: "Shakira", length: 218_000, artworkUrl: MUSIC_COVER }),
      ],
    });
    const matcher = new YouTubeMusicMatcher({ searchRaw }, log as any);

    const match = await matcher.find(track());
    const again = await matcher.find(track());

    expect(match?.identifier).toBe("song");
    expect(match?.encodedTrack).toBe("encoded-song");
    expect(again?.identifier).toBe("song");
    expect(searchRaw).toHaveBeenCalledTimes(1);
    expect(matcher.peek(track())?.identifier).toBe("song");
  });

  it("remembers that there is no match, but retries after a failed search", async () => {
    const searchRaw = vi.fn()
      .mockRejectedValueOnce(new Error("node down"))
      .mockResolvedValue({ tracks: [] });
    const matcher = new YouTubeMusicMatcher({ searchRaw }, log as any);

    expect(await matcher.find(track())).toBeNull();
    expect(matcher.peek(track())).toBeUndefined();
    expect(await matcher.find(track())).toBeNull();
    expect(matcher.peek(track())).toBeNull();
    expect(searchRaw).toHaveBeenCalledTimes(2);
  });

  it("shares one search between lookups of the same video", async () => {
    let resolve: (value: unknown) => void = () => undefined;
    const searchRaw = vi.fn().mockReturnValue(new Promise((done) => { resolve = done; }));
    const matcher = new YouTubeMusicMatcher({ searchRaw }, log as any);

    const both = Promise.all([matcher.find(track()), matcher.find(track())]);
    resolve({ tracks: [] });
    await both;

    expect(searchRaw).toHaveBeenCalledTimes(1);
  });
});
