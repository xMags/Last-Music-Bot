import type { Logger } from "../logger";
import type { TrackSummary } from "../types";

/**
 * YouTube Music's official "Top 100 Songs" chart playlists, loaded through
 * Lavalink. Each ID was checked by loading it and reading the playlist name
 * YouTube returns. Which ones the Home page shows is a setting
 * (YOUTUBE_MUSIC_CHARTS), so a host can pick its own region.
 */
export const YOUTUBE_MUSIC_CHARTS = {
  global: { title: "Top songs worldwide", playlistId: "PL4fGSI1pDJn6puJdseH2Rt9sMvt9E2M4i" },
  india: { title: "Top songs in India", playlistId: "PL4fGSI1pDJn4pTWyM3t61lOyZ6_4jcNOw" },
  us: { title: "Top songs in the US", playlistId: "PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI" },
  japan: { title: "Top songs in Japan", playlistId: "PL4fGSI1pDJn4-UIb6RKHdxam-oAUULIGB" },
  indonesia: { title: "Top songs in Indonesia", playlistId: "PL4fGSI1pDJn5ObxTlEPlkkornHXUiKX1z" },
} as const;

export type YouTubeMusicChartId = keyof typeof YOUTUBE_MUSIC_CHARTS;

export function isYouTubeMusicChartId(value: string): value is YouTubeMusicChartId {
  return Object.hasOwn(YOUTUBE_MUSIC_CHARTS, value);
}

export type ChartShelf = {
  id: YouTubeMusicChartId;
  title: string;
  tracks: TrackSummary[];
};

type LavalinkSearchService = {
  searchRaw(query: string, guildId?: string | null, source?: string): Promise<unknown>;
};

type CacheEntry = { loadedAt: number; shelf: ChartShelf };

// Charts change daily at most; an hour keeps them fresh without asking
// YouTube again for every page load.
const CHART_CACHE_TTL_MS = 60 * 60 * 1000;
const TRACKS_PER_CHART = 20;

function summarize(raw: any): TrackSummary | null {
  const encodedTrack = raw?.encoded ?? raw?.encodedTrack;
  const info = raw?.info ?? {};
  if (typeof encodedTrack !== "string" || !encodedTrack || typeof info.title !== "string") {
    return null;
  }
  return {
    encodedTrack,
    identifier: info.identifier ?? null,
    title: info.title,
    author: info.author ?? "Unknown artist",
    durationMs: Number(info.length ?? info.duration ?? 0),
    uri: info.uri ?? null,
    artworkUrl: info.artworkUrl ?? null,
    sourceName: info.sourceName ?? null,
    isStream: Boolean(info.isStream),
  };
}

function extractTracks(result: any): unknown[] {
  if (Array.isArray(result?.tracks)) return result.tracks;
  if (Array.isArray(result?.data?.tracks)) return result.data.tracks;
  return [];
}

export class YouTubeChartsService {
  private readonly cache = new Map<YouTubeMusicChartId, CacheEntry>();
  /** One load per chart at a time; concurrent page loads share it. */
  private readonly inFlight = new Map<YouTubeMusicChartId, Promise<ChartShelf | null>>();

  constructor(
    private readonly lavalink: LavalinkSearchService,
    private readonly chartIds: YouTubeMusicChartId[],
    private readonly log: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  /** The configured charts that could be loaded, in configured order. */
  async getCharts(): Promise<ChartShelf[]> {
    const shelves = await Promise.all(this.chartIds.map((id) => this.getChart(id)));
    return shelves.filter((shelf): shelf is ChartShelf => shelf !== null && shelf.tracks.length > 0);
  }

  private async getChart(id: YouTubeMusicChartId): Promise<ChartShelf | null> {
    const cached = this.cache.get(id);
    if (cached && this.now() - cached.loadedAt < CHART_CACHE_TTL_MS) {
      return cached.shelf;
    }

    const pending = this.inFlight.get(id);
    if (pending) {
      return pending;
    }

    const load = this.loadChart(id)
      .then((shelf) => {
        this.cache.set(id, { loadedAt: this.now(), shelf });
        return shelf;
      })
      .catch((error: unknown) => {
        this.log.warn("Could not load a YouTube Music chart.", {
          chart: id,
          error: error instanceof Error ? error.message : String(error),
        });
        // A stale chart beats an empty shelf while YouTube is unreachable.
        return cached?.shelf ?? null;
      })
      .finally(() => {
        this.inFlight.delete(id);
      });
    this.inFlight.set(id, load);
    return load;
  }

  private async loadChart(id: YouTubeMusicChartId): Promise<ChartShelf> {
    const chart = YOUTUBE_MUSIC_CHARTS[id];
    const url = `https://music.youtube.com/playlist?list=${chart.playlistId}`;
    const result = await this.lavalink.searchRaw(url, undefined, "home-charts");
    const tracks = extractTracks(result)
      .map(summarize)
      .filter((track): track is TrackSummary => track !== null)
      .slice(0, TRACKS_PER_CHART);
    if (!tracks.length) {
      throw new Error("The chart playlist came back empty.");
    }
    return { id, title: chart.title, tracks };
  }
}
