import type { Logger } from "../logger";

/**
 * Reads YouTube Music's charts page to learn which chart playlists apply where
 * the bot runs. YouTube picks the region from the request's network location,
 * so the same code shows Indian charts on a host in India and US charts on a
 * host in the US, with nothing to configure.
 *
 * This uses YouTube Music's own web client request (the one music.youtube.com
 * makes), which is not a published API. Anything unexpected in the answer
 * yields an empty directory, and callers fall back to the global chart.
 */

export type DirectoryChart = { playlistId: string; title: string };

export type ChartsDirectory = {
  /** The region YouTube chose, as it names it (e.g. "India"), or null. */
  region: string | null;
  /** The region's main charts, in YouTube's order. */
  regionCharts: DirectoryChart[];
  /** The region's genre and language charts, in YouTube's order. */
  genreCharts: DirectoryChart[];
};

export const EMPTY_DIRECTORY: ChartsDirectory = { region: null, regionCharts: [], genreCharts: [] };

const BROWSE_URL = "https://music.youtube.com/youtubei/v1/browse?prettyPrint=false";
// The web client version YouTube Music sent when this was written; YouTube
// accepts older versions, and a refusal only hides the regional shelves.
const CLIENT_VERSION = "1.20241127.01.00";
const DIRECTORY_TTL_MS = 12 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;
// Playlist IDs YouTube uses for charts and generated collections.
const PLAYLIST_ID_PATTERN = /^(?:PL|OLAK5uy_)[A-Za-z0-9_-]{8,64}$/;

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

function runsText(value: any): string {
  return Array.isArray(value?.runs) ? value.runs.map((run: any) => String(run?.text ?? "")).join("").trim() : "";
}

/** Chart cards of one carousel shelf: a title and the playlist it opens. */
function shelfCharts(shelf: any): DirectoryChart[] {
  const items = Array.isArray(shelf?.contents) ? shelf.contents : [];
  const charts: DirectoryChart[] = [];
  for (const item of items) {
    const card = item?.musicTwoRowItemRenderer;
    const browseId = card?.navigationEndpoint?.browseEndpoint?.browseId;
    const title = runsText(card?.title);
    if (typeof browseId !== "string" || !browseId.startsWith("VL") || !title) continue;
    const playlistId = browseId.slice(2);
    if (!PLAYLIST_ID_PATTERN.test(playlistId)) continue;
    charts.push({ playlistId, title: title.slice(0, 120) });
  }
  return charts;
}

/** Pulls the region and its chart shelves out of a charts page answer. */
export function parseChartsDirectory(data: any): ChartsDirectory {
  const sections: any[] = [];
  const findSections = (node: any): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node.sectionListRenderer?.contents)) {
      sections.push(...node.sectionListRenderer.contents);
      return;
    }
    for (const value of Object.values(node)) findSections(value);
  };
  findSections(data);

  let region: string | null = null;
  const chartShelves: DirectoryChart[][] = [];
  for (const section of sections) {
    const selector = JSON.stringify(section).match(/"musicSortFilterButtonRenderer":\{"title":\{"runs":\[\{"text":"([^"]{2,60})"/);
    if (selector && !region) region = selector[1] ?? null;
    const charts = shelfCharts(section?.musicCarouselShelfRenderer);
    if (charts.length) chartShelves.push(charts);
  }

  return {
    region,
    regionCharts: chartShelves[0] ?? [],
    genreCharts: chartShelves.slice(1).flat(),
  };
}

export class YouTubeChartsDirectory {
  private cached: { loadedAt: number; directory: ChartsDirectory } | null = null;
  private inFlight: Promise<ChartsDirectory> | null = null;

  constructor(
    private readonly log: Logger,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
    private readonly now: () => number = Date.now,
  ) {}

  async getDirectory(): Promise<ChartsDirectory> {
    if (this.cached && this.now() - this.cached.loadedAt < DIRECTORY_TTL_MS) {
      return this.cached.directory;
    }
    if (this.inFlight) {
      return this.inFlight;
    }

    const stale = this.cached?.directory ?? null;
    this.inFlight = this.load()
      .then((directory) => {
        this.cached = { loadedAt: this.now(), directory };
        return directory;
      })
      .catch((error: unknown) => {
        this.log.warn("Could not read the YouTube Music charts page.", {
          error: error instanceof Error ? error.message : String(error),
        });
        return stale ?? EMPTY_DIRECTORY;
      })
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }

  private async load(): Promise<ChartsDirectory> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(BROWSE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          context: { client: { clientName: "WEB_REMIX", clientVersion: CLIENT_VERSION, hl: "en" } },
          browseId: "FEmusic_charts",
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`YouTube Music answered ${response.status}.`);
      }
      const directory = parseChartsDirectory(await response.json());
      if (!directory.regionCharts.length) {
        throw new Error("The charts page had no chart shelves.");
      }
      return directory;
    } finally {
      clearTimeout(timer);
    }
  }
}
