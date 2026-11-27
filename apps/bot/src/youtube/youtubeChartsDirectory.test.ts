import { describe, expect, it, vi } from "vitest";

import { parseChartsDirectory, YouTubeChartsDirectory } from "./youtubeChartsDirectory";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

function card(title: string, browseId: string) {
  return {
    musicTwoRowItemRenderer: {
      title: { runs: [{ text: title }] },
      navigationEndpoint: { browseEndpoint: { browseId } },
    },
  };
}

// The shape of YouTube Music's charts page, trimmed to what is read.
const chartsPage = {
  contents: {
    singleColumnBrowseResultsRenderer: {
      tabs: [{
        tabRenderer: {
          content: {
            sectionListRenderer: {
              contents: [
                { musicShelfRenderer: { header: { musicSortFilterButtonRenderer: { title: { runs: [{ text: "India" }] } } } } },
                {
                  musicCarouselShelfRenderer: {
                    contents: [
                      card("Trending 20 India", "VLOLAK5uy_lSTp1DIuzZBUyee3kDsXwPgP25WdfwB40"),
                      card("Top 100 Music Videos India", "VLPL4fGSI1pDJn40WjZ6utkIuj2rNg-7iGsq"),
                      card("Not a playlist", "UCsomechannel"),
                    ],
                  },
                },
                {
                  musicCarouselShelfRenderer: {
                    contents: [card("Top Weekly Videos Tamil", "VLPL4fGSI1pDJn4WX22qg1Po7qKOwOb4H6Sk")],
                  },
                },
              ],
            },
          },
        },
      }],
    },
  },
};

describe("parseChartsDirectory", () => {
  it("reads the region, its charts and its genre charts", () => {
    expect(parseChartsDirectory(chartsPage)).toEqual({
      region: "India",
      regionCharts: [
        { playlistId: "OLAK5uy_lSTp1DIuzZBUyee3kDsXwPgP25WdfwB40", title: "Trending 20 India" },
        { playlistId: "PL4fGSI1pDJn40WjZ6utkIuj2rNg-7iGsq", title: "Top 100 Music Videos India" },
      ],
      genreCharts: [{ playlistId: "PL4fGSI1pDJn4WX22qg1Po7qKOwOb4H6Sk", title: "Top Weekly Videos Tamil" }],
    });
  });

  it("returns nothing for an unexpected page", () => {
    expect(parseChartsDirectory({ error: { code: 400 } })).toEqual({ region: null, regionCharts: [], genreCharts: [] });
  });
});

describe("YouTubeChartsDirectory", () => {
  it("asks once per 12 hours and falls back to the last answer on failure", async () => {
    let now = 0;
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => chartsPage })
      .mockResolvedValue({ ok: false, status: 429, json: async () => ({}) });
    const directory = new YouTubeChartsDirectory(log as any, fetchImpl, () => now);

    expect((await directory.getDirectory()).region).toBe("India");
    now += 60 * 60 * 1000;
    await directory.getDirectory();
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    now += 12 * 60 * 60 * 1000;
    expect((await directory.getDirectory()).regionCharts).toHaveLength(2);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("is empty when YouTube cannot be reached at all", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("offline"));
    const directory = new YouTubeChartsDirectory(log as any, fetchImpl);

    expect(await directory.getDirectory()).toEqual({ region: null, regionCharts: [], genreCharts: [] });
  });
});
