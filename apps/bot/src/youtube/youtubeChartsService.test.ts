import { describe, expect, it, vi } from "vitest";

import { YouTubeChartsService } from "./youtubeChartsService";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

function chartResult(count: number) {
  return {
    loadType: "playlist",
    data: {
      info: { name: "Top 100 Songs Global" },
      tracks: Array.from({ length: count }, (_, index) => ({
        encoded: `encoded-${index}`,
        info: { identifier: `id-${index}`, title: `Song ${index}`, author: "Artist", length: 200_000, isStream: false },
      })),
    },
  };
}

describe("YouTubeChartsService", () => {
  it("loads each configured chart once per hour and keeps the top 20", async () => {
    let now = 0;
    const searchRaw = vi.fn().mockResolvedValue(chartResult(50));
    const service = new YouTubeChartsService({ searchRaw }, ["global"], log as any, () => now);

    const [first] = await service.getCharts();
    expect(first?.title).toBe("Top songs worldwide");
    expect(first?.tracks).toHaveLength(20);
    expect(searchRaw).toHaveBeenCalledWith(
      "https://music.youtube.com/playlist?list=PL4fGSI1pDJn6puJdseH2Rt9sMvt9E2M4i",
      undefined,
      "home-charts",
    );

    now += 30 * 60 * 1000;
    await service.getCharts();
    expect(searchRaw).toHaveBeenCalledTimes(1);

    now += 31 * 60 * 1000;
    await service.getCharts();
    expect(searchRaw).toHaveBeenCalledTimes(2);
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

  it("keeps showing the last chart while YouTube is unreachable, and skips charts it never loaded", async () => {
    let now = 0;
    const searchRaw = vi.fn()
      .mockResolvedValueOnce(chartResult(3))
      .mockRejectedValue(new Error("Lavalink unreachable"));
    const service = new YouTubeChartsService({ searchRaw }, ["global", "india"], log as any, () => now);

    const firstLoad = await service.getCharts();
    expect(firstLoad.map((shelf) => shelf.id)).toEqual(["global"]);

    now += 2 * 60 * 60 * 1000;
    const later = await service.getCharts();
    expect(later.map((shelf) => shelf.id)).toEqual(["global"]);
    expect(later[0]?.tracks).toHaveLength(3);
  });
});
