import { BadRequestError } from "../api/errors";
import { displayArtistName } from "../library/homeInsights";
import type { Logger } from "../logger";
import type { TrackSummary } from "../types";
import { EMPTY_DIRECTORY, type ChartsDirectory, type DirectoryChart } from "./youtubeChartsDirectory";

/**
 * YouTube Music's official chart playlists, loaded through Lavalink. "auto"
 * (the default, with "global") takes the region's charts from YouTube itself,
 * so they follow wherever the bot is hosted; the named ones can be listed in
 * YOUTUBE_MUSIC_CHARTS to pin a region. Each named ID was checked by loading
 * it and reading the playlist name YouTube returned.
 */
export const YOUTUBE_MUSIC_CHARTS = {
  global: { title: "Top songs worldwide", playlistId: "PL4fGSI1pDJn6puJdseH2Rt9sMvt9E2M4i" },
  india: { title: "Top songs in India", playlistId: "PL4fGSI1pDJn4pTWyM3t61lOyZ6_4jcNOw" },
  us: { title: "Top songs in the US", playlistId: "PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI" },
  japan: { title: "Top songs in Japan", playlistId: "PL4fGSI1pDJn4-UIb6RKHdxam-oAUULIGB" },
  indonesia: { title: "Top songs in Indonesia", playlistId: "PL4fGSI1pDJn5ObxTlEPlkkornHXUiKX1z" },
} as const;

export type YouTubeMusicChartId = keyof typeof YOUTUBE_MUSIC_CHARTS;
/** A named chart, or "auto" for the host region's charts as YouTube reports them. */
export type YouTubeMusicChartSetting = YouTubeMusicChartId | "auto";

export function isYouTubeMusicChartSetting(value: string): value is YouTubeMusicChartSetting {
  return value === "auto" || Object.hasOwn(YOUTUBE_MUSIC_CHARTS, value);
}

export type ChartShelf = {
  /** The chart's playlist ID, also used to play the whole chart. */
  id: string;
  title: string;
  tracks: TrackSummary[];
};

export type ChartTile = { id: string; title: string };
export type PopularArtist = { name: string; artworkUrl: string | null };

/** Turns chart videos into YouTube Music songs (see YouTubeMusicMatcher). */
type SongSource = {
  /** True when a track already is a YouTube Music song. */
  isSong(track: TrackSummary): boolean;
  find(track: TrackSummary): Promise<TrackSummary | null>;
};

/** YouTube Music lookups running at once when a chart is converted. */
const SONG_LOOKUP_CONCURRENCY = 8;

type LavalinkSearchService = {
  searchRaw(query: string, guildId?: string | null, source?: string): Promise<unknown>;
};

type DirectorySource = { getDirectory(): Promise<ChartsDirectory> };

// Charts change daily at most; an hour keeps them fresh without asking
// YouTube again for every page load.
const CHART_CACHE_TTL_MS = 60 * 60 * 1000;
const SHELF_LENGTH = 20;
const PLAY_LENGTH = 50;
// The region's first few charts are its headline ones ("Trending 20",
// "Daily Top", "Top 100"); two shelves of them is enough for Home.
const AUTO_REGION_SHELVES = 2;
const POPULAR_ARTIST_COUNT = 12;
const PLAYLIST_ID_PATTERN = /^(?:PL|OLAK5uy_)[A-Za-z0-9_-]{8,64}$/;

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

// Music-video charts credit the uploading channel, which is often a record
// label rather than an artist; those are not shown as artists.
const LABEL_NAME_PATTERN = /\b(?:music|records?|recordings|series|entertainment|films?|studios?|label|productions?|media|tv|channel|official)\b/i;
// One-word record labels the words above miss, common in Indian charts ("SagaHits", "Saregama Punjabi", "YRF").
const LABEL_NAMES = /^(?:saregama\b.*|saga ?hits|\w+hits|yrf|tips(?: official)?|venus|eros now|lahari|aditya music|think music|white hill.*|desi music factory|geet mp3|speed records|zee music.*|t-?series.*)$/i;

/** Every artist named in a credit such as "A, B", "A & B", "A and B" or "A and 2 more". */
export function creditedArtists(author: string): string[] {
  return author
    .replace(/\s+and\s+\d+\s+more$/i, "")
    .split(/,|&|\s+and\s+|\s+x\s+|\s+feat\.?\s+|\s+ft\.?\s+/i)
    .map((name) => displayArtistName(name.trim()))
    .filter((name) => name.length > 0 && !LABEL_NAME_PATTERN.test(name) && !LABEL_NAMES.test(name));
}

/** The first artist credited, or "" when the credit names only labels. */
export function leadArtist(author: string): string {
  return creditedArtists(author)[0] ?? "";
}

export class YouTubeChartsService {
  private readonly cache = new Map<string, { loadedAt: number; tracks: TrackSummary[] }>();
  /** One load per playlist at a time; concurrent page loads share it. */
  private readonly inFlight = new Map<string, Promise<TrackSummary[] | null>>();

  constructor(
    private readonly lavalink: LavalinkSearchService,
    private readonly settings: YouTubeMusicChartSetting[],
    private readonly log: Logger,
    private readonly directory: DirectorySource = { getDirectory: async () => EMPTY_DIRECTORY },
    private readonly now: () => number = Date.now,
    private readonly songs: SongSource | null = null,
  ) {}

  /** The chart shelves Home shows, in configured order, without duplicates. */
  async getCharts(): Promise<ChartShelf[]> {
    const wanted = await this.resolveShelves();
    const loaded = await Promise.all(wanted.map(async (chart) => {
      const tracks = await this.loadPlaylist(chart.playlistId);
      return tracks?.length ? { id: chart.playlistId, title: chart.title, tracks: tracks.slice(0, SHELF_LENGTH) } : null;
    }));
    const shelves = loaded.filter((shelf): shelf is ChartShelf => shelf !== null);
    const songs = await Promise.all(shelves.map(async (shelf) => ({ ...shelf, tracks: await this.toMusicSongs(shelf.tracks) })));
    return songs.filter((shelf) => shelf.tracks.length > 0);
  }

  /**
   * Chart entries as YouTube Music songs only: each video is swapped for its
   * YouTube Music song (title, artist, square cover), entries without one are
   * left out, and a song charting twice (video and lyric upload) shows once.
   * Lookups run a few at a time and are cached, so this is slow only after a
   * chart refresh. Without a matcher the entries are returned as they are.
   */
  private async toMusicSongs(tracks: TrackSummary[]): Promise<TrackSummary[]> {
    const songs = this.songs;
    if (!songs) return tracks;
    const results: Array<TrackSummary | null> = new Array(tracks.length).fill(null);
    let next = 0;
    const worker = async () => {
      while (next < tracks.length) {
        const index = next++;
        const track = tracks[index]!;
        results[index] = songs.isSong(track) ? track : await songs.find(track);
      }
    };
    await Promise.all(Array.from({ length: Math.min(SONG_LOOKUP_CONCURRENCY, tracks.length) }, worker));

    const seen = new Set<string>();
    return results.filter((song): song is TrackSummary => {
      if (!song) return false;
      const key = song.identifier || song.encodedTrack;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  /** The region's genre and language charts, for Explore; only when "auto" is on. */
  async getGenreCharts(): Promise<ChartTile[]> {
    if (!this.settings.includes("auto")) return [];
    const directory = await this.directory.getDirectory();
    return directory.genreCharts.map((chart) => ({ id: chart.playlistId, title: chart.title }));
  }

  /** Artists who appear most across the chart shelves, best placed first. */
  async getPopularArtists(): Promise<PopularArtist[]> {
    const shelves = await this.getCharts();
    type Entry = { name: string; score: number; soloArtwork: string[]; sharedArtwork: string[] };
    const scores = new Map<string, Entry>();
    for (const shelf of shelves) {
      shelf.tracks.forEach((track, index) => {
        const credited = creditedArtists(track.author);
        for (const name of credited) {
          const key = name.toLowerCase();
          const entry = scores.get(key) ?? { name, score: 0, soloArtwork: [], sharedArtwork: [] };
          // Higher chart places count for more.
          entry.score += SHELF_LENGTH - index;
          if (track.artworkUrl) {
            (credited.length === 1 ? entry.soloArtwork : entry.sharedArtwork).push(track.artworkUrl);
          }
          scores.set(key, entry);
        }
      });
    }

    // Each artist gets a cover of their own: songs they sing alone first, and
    // never a cover a higher-placed artist already shows. With none left the
    // dashboard shows the artist's initial rather than a repeated cover.
    const usedArtwork = new Set<string>();
    return [...scores.values()]
      .sort((left, right) => right.score - left.score)
      .slice(0, POPULAR_ARTIST_COUNT)
      .map((entry) => {
        const candidates = [...entry.soloArtwork, ...entry.sharedArtwork];
        const artworkUrl = candidates.find((url) => !usedArtwork.has(url)) ?? null;
        if (artworkUrl) usedArtwork.add(artworkUrl);
        return { name: entry.name, artworkUrl };
      });
  }

  /** A whole chart to play. Only charts Home offers can be loaded this way. */
  async getChartTracks(playlistId: string): Promise<TrackSummary[]> {
    if (!PLAYLIST_ID_PATTERN.test(playlistId)) {
      throw new BadRequestError("Unknown chart.");
    }
    const offered = [...(await this.resolveShelves()), ...(await this.getGenreCharts()).map((tile) => ({ playlistId: tile.id, title: tile.title }))];
    if (!offered.some((chart) => chart.playlistId === playlistId)) {
      throw new BadRequestError("Unknown chart.");
    }
    return this.toMusicSongs((await this.loadPlaylist(playlistId) ?? []).slice(0, PLAY_LENGTH));
  }

  private async resolveShelves(): Promise<DirectoryChart[]> {
    const shelves: DirectoryChart[] = [];
    const add = (chart: DirectoryChart): void => {
      if (!shelves.some((existing) => existing.playlistId === chart.playlistId)) shelves.push(chart);
    };
    for (const setting of this.settings) {
      if (setting === "auto") {
        const directory = await this.directory.getDirectory();
        directory.regionCharts.slice(0, AUTO_REGION_SHELVES).forEach(add);
      } else {
        const chart = YOUTUBE_MUSIC_CHARTS[setting];
        add({ playlistId: chart.playlistId, title: chart.title });
      }
    }
    return shelves;
  }

  private async loadPlaylist(playlistId: string): Promise<TrackSummary[] | null> {
    const cached = this.cache.get(playlistId);
    if (cached && this.now() - cached.loadedAt < CHART_CACHE_TTL_MS) {
      return cached.tracks;
    }

    const pending = this.inFlight.get(playlistId);
    if (pending) {
      return pending;
    }

    const load = this.lavalink.searchRaw(`https://music.youtube.com/playlist?list=${playlistId}`, undefined, "home-charts")
      .then((result) => {
        const tracks = extractTracks(result)
          .map(summarize)
          .filter((track): track is TrackSummary => track !== null);
        if (!tracks.length) {
          throw new Error("The chart playlist came back empty.");
        }
        this.cache.set(playlistId, { loadedAt: this.now(), tracks });
        return tracks;
      })
      .catch((error: unknown) => {
        this.log.warn("Could not load a YouTube Music chart.", {
          playlistId,
          error: error instanceof Error ? error.message : String(error),
        });
        // A stale chart beats an empty shelf while YouTube is unreachable.
        return cached?.tracks ?? null;
      })
      .finally(() => {
        this.inFlight.delete(playlistId);
      });
    this.inFlight.set(playlistId, load);
    return load;
  }
}
