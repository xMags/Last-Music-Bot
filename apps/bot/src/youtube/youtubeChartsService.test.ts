import { describe, expect, it, vi } from "vitest";

import type { ChartsDirectory } from "./youtubeChartsDirectory";
import { creditedArtists, leadArtist, YouTubeChartsService } from "./youtubeChartsService";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const GLOBAL_ID = "PL4fGSI1pDJn6puJdseH2Rt9sMvt9E2M4i";

function chartResult(count: number, author = (index: number) => `Artist ${index}`) {
  return {
    loadType: "playlist",
    data: {
      info: { name: "Chart" },
      tracks: Array.from({ length: count }, (_, index) => ({
        encoded: `encoded-${index}`,
        info: { identifier: `id-${index}`, title: `Song ${index}`, author: author(index), length: 200_000, isStream: false },
      })),
    },
  };
}

function directory(overrides: Partial<ChartsDirectory> = {}) {
  const value: ChartsDirectory = {
    region: "India",
    regionCharts: [
      { playlistId: "OLAK5uy_trending20india", title: "Trending 20 India" },
      { playlistId: "PL4fGSI1pDJn5oibdgJt8Hy0-dr2B7kSs2", title: "Daily Top Music Videos - India" },
      { playlistId: "PL4fGSI1pDJn40WjZ6utkIuj2rNg-7iGsq", title: "Top 100 Music Videos India" },
    ],
    genreCharts: [{ playlistId: "PL4fGSI1pDJn4WX22qg1Po7qKOwOb4H6Sk", title: "Top Weekly Videos Tamil" }],
    ...overrides,
  };
  return { getDirectory: vi.fn().mockResolvedValue(value) };
}

describe("leadArtist", () => {
  it("credits the first artist of a shared credit and skips labels", () => {
    expect(leadArtist("Shakira, Burna Boy")).toBe("Shakira");
    expect(leadArtist("Neon Harbor - Topic")).toBe("Neon Harbor");
    expect(leadArtist("T-Series and 2 more")).toBe("");
    expect(creditedArtists("Play DMF and RITO RIBA")).toEqual(["Play DMF", "RITO RIBA"]);
    expect(creditedArtists("Universal Music India")).toEqual([]);
    expect(creditedArtists("MONEY VERSE RECORDS and ARJN")).toEqual(["ARJN"]);
  });
});

describe("YouTubeChartsService", () => {
  it("loads each chart once per hour and keeps the top 20 on the shelf", async () => {
    let now = 0;
    const searchRaw = vi.fn().mockResolvedValue(chartResult(50));
    const service = new YouTubeChartsService({ searchRaw }, ["global"], log as any, undefined, () => now);

    const [first] = await service.getCharts();
    expect(first?.id).toBe(GLOBAL_ID);
    expect(first?.title).toBe("Top songs worldwide");
    expect(first?.tracks).toHaveLength(20);
    expect(searchRaw).toHaveBeenCalledWith(`https://music.youtube.com/playlist?list=${GLOBAL_ID}`, undefined, "home-charts");

    now += 30 * 60 * 1000;
    await service.getCharts();
    expect(searchRaw).toHaveBeenCalledTimes(1);

    now += 31 * 60 * 1000;
    await service.getCharts();
    expect(searchRaw).toHaveBeenCalledTimes(2);
  });

  it("takes the host region's first two charts from YouTube for auto", async () => {
    const searchRaw = vi.fn().mockResolvedValue(chartResult(5));
    const service = new YouTubeChartsService({ searchRaw }, ["global", "auto"], log as any, directory());

    const shelves = await service.getCharts();

    expect(shelves.map((shelf) => shelf.title)).toEqual([
      "Top songs worldwide",
      "Trending 20 India",
      "Daily Top Music Videos - India",
    ]);
    expect(await service.getGenreCharts()).toEqual([
      { id: "PL4fGSI1pDJn4WX22qg1Po7qKOwOb4H6Sk", title: "Top Weekly Videos Tamil" },
    ]);
  });

  it("shows only the global chart when the region cannot be read", async () => {
    const searchRaw = vi.fn().mockResolvedValue(chartResult(5));
    const service = new YouTubeChartsService(
      { searchRaw },
      ["global", "auto"],
      log as any,
      directory({ region: null, regionCharts: [], genreCharts: [] }),
    );

    expect((await service.getCharts()).map((shelf) => shelf.title)).toEqual(["Top songs worldwide"]);
    expect(await service.getGenreCharts()).toEqual([]);
  });

  it("plays only charts Home offers", async () => {
    const searchRaw = vi.fn().mockResolvedValue(chartResult(80));
    const service = new YouTubeChartsService({ searchRaw }, ["auto"], log as any, directory());

    expect(await service.getChartTracks("PL4fGSI1pDJn4WX22qg1Po7qKOwOb4H6Sk")).toHaveLength(50);
    await expect(service.getChartTracks("PLsomeoneelsesplaylist1")).rejects.toThrow("Unknown chart.");
    await expect(service.getChartTracks("../etc/passwd")).rejects.toThrow("Unknown chart.");
  });

  it("ranks popular artists by how often and how high they chart", async () => {
    const authors = ["A and 2 more", "B", "A", "C", "B"];
    const searchRaw = vi.fn().mockResolvedValue(chartResult(5, (index) => authors[index] ?? "Z"));
    const service = new YouTubeChartsService({ searchRaw }, ["global"], log as any);

    const artists = await service.getPopularArtists();

    expect(artists.map((artist) => artist.name)).toEqual(["A", "B", "C"]);
  });

  it("gives each popular artist a cover of their own where one exists", async () => {
    const songs = [
      { author: "A, B", art: "duet" },
      { author: "A", art: "a-solo" },
      { author: "B", art: "b-solo" },
      { author: "C, A", art: "c-duet" },
      { author: "D, E", art: "d-e-duet" },
    ];
    const searchRaw = vi.fn().mockResolvedValue({
      loadType: "playlist",
      data: {
        info: { name: "Chart" },
        tracks: songs.map((song, index) => ({
          encoded: `encoded-${index}`,
          info: {
            identifier: `id-${index}`,
            title: `Song ${index}`,
            author: song.author,
            length: 200_000,
            isStream: false,
            artworkUrl: `https://i.ytimg.com/vi/${song.art}/hqdefault.jpg`,
          },
        })),
      },
    });
    const service = new YouTubeChartsService({ searchRaw }, ["global"], log as any);

    const artists = await service.getPopularArtists();
    const covers = Object.fromEntries(artists.map((artist) => [artist.name, artist.artworkUrl]));

    expect(covers.A).toContain("a-solo");
    expect(covers.B).toContain("b-solo");
    expect(covers.C).toContain("c-duet");
    expect(covers.D).toContain("d-e-duet");
    expect(covers.E).toBeNull();
  });

  it("shows chart entries as YouTube Music songs only, without repeats", async () => {
    const searchRaw = vi.fn().mockResolvedValue(chartResult(4));
    const song = (id: string) => ({
      encodedTrack: `song-${id}`, identifier: `song-${id}`, title: `Song ${id}`, author: "Mira Sol",
      durationMs: 200_000, uri: null, artworkUrl: "https://lh3.googleusercontent.com/x", sourceName: "youtube", isStream: false,
    });
    // id-0 and id-1 are the same song (video and lyric upload); id-2 has no YouTube Music song.
    const answers: Record<string, ReturnType<typeof song> | null> = { "id-0": song("a"), "id-1": song("a"), "id-2": null, "id-3": song("b") };
    const songs = {
      isSong: vi.fn(() => false),
      find: vi.fn(async (track: { identifier: string | null }) => answers[track.identifier ?? ""] ?? null),
    };
    const service = new YouTubeChartsService({ searchRaw }, ["global"], log as any, undefined, Date.now, songs);

    const [shelf] = await service.getCharts();

    expect(shelf?.tracks.map((track) => track.identifier)).toEqual(["song-a", "song-b"]);
    expect(songs.find).toHaveBeenCalledTimes(4);
  });

  it("shares one load between page loads that arrive together", async () => {
    let resolve: (value: unknown) => void = () => undefined;
    const searchRaw = vi.fn().mockReturnValue(new Promise((done) => { resolve = done; }));
    const service = new YouTubeChartsService({ searchRaw }, ["global"], log as any);

    const both = Promise.all([service.getCharts(), service.getCharts()]);
    resolve(chartResult(5));
    const [left, right] = await both;

    expect(searchRaw).toHaveBeenCalledTimes(1);
    expect(left[0]?.tracks).toHaveLength(5);
    expect(right[0]?.tracks).toHaveLength(5);
  });

  it("keeps showing the last chart while YouTube is unreachable", async () => {
    let now = 0;
    const searchRaw = vi.fn()
      .mockResolvedValueOnce(chartResult(3))
      .mockRejectedValue(new Error("Lavalink unreachable"));
    const service = new YouTubeChartsService({ searchRaw }, ["global", "india"], log as any, undefined, () => now);

    expect((await service.getCharts()).map((shelf) => shelf.title)).toEqual(["Top songs worldwide"]);

    now += 2 * 60 * 60 * 1000;
    const later = await service.getCharts();
    expect(later.map((shelf) => shelf.title)).toEqual(["Top songs worldwide"]);
    expect(later[0]?.tracks).toHaveLength(3);
  });
});

describe("creditedArtists", () => {
  it("leaves out one-word record labels", () => {
    expect(creditedArtists("SagaHits")).toEqual([]);
    expect(creditedArtists("Saregama Punjabi")).toEqual([]);
    expect(creditedArtists("YRF")).toEqual([]);
    expect(creditedArtists("Arijit Singh, SagaHits")).toEqual(["Arijit Singh"]);
    expect(creditedArtists("Shakira")).toEqual(["Shakira"]);
    expect(creditedArtists("Yo Yo Honey Singh")).toEqual(["Yo Yo Honey Singh"]);
  });
});
