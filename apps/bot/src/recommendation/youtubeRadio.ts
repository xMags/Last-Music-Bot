import type { Logger } from "../logger";
import type { TrackSummary } from "../types";
import { summarizeTrack } from "../player/playerServiceHelpers";

/**
 * Autoplay's YouTube Music source: the "radio" YouTube builds for a song (its
 * RDAMVM mix of related songs), loaded through Lavalink. It needs no API keys,
 * so autoplay works on any host. Mixes are cached per song for half an hour,
 * because autoplay asks again every time it tops the queue up.
 */

type LavalinkSearchService = {
  searchRaw(query: string, guildId?: string | null, source?: string): Promise<unknown>;
};

const RADIO_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_CACHED_RADIOS = 100;
const VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
// Radio sometimes includes hour-long mixes or short clips; autoplay wants songs.
const MIN_SONG_MS = 60 * 1000;
const MAX_SONG_MS = 10 * 60 * 1000;

function extractTracks(result: any): unknown[] {
  if (Array.isArray(result?.tracks)) return result.tracks;
  if (Array.isArray(result?.data?.tracks)) return result.data.tracks;
  if (Array.isArray(result?.data)) return result.data;
  return [];
}

/** The YouTube video ID behind a song, when the song came from YouTube. */
export function youtubeVideoId(track: TrackSummary): string | null {
  const identifier = track.identifier?.trim() ?? "";
  const fromYouTube = (track.sourceName ?? "").toLowerCase().includes("youtube")
    || /youtu(?:\.be|be\.com)/i.test(track.uri ?? "");
  if (fromYouTube && VIDEO_ID_PATTERN.test(identifier)) {
    return identifier;
  }
  return null;
}

export class YouTubeRadio {
  private readonly cache = new Map<string, { loadedAt: number; tracks: TrackSummary[] }>();

  constructor(
    private readonly lavalink: LavalinkSearchService,
    private readonly log: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  /** Songs related to `seed`, in YouTube's order, without live streams or long mixes. */
  async related(seed: TrackSummary): Promise<TrackSummary[]> {
    const videoId = youtubeVideoId(seed) ?? await this.findVideoId(seed);
    if (!videoId) {
      return [];
    }

    const cached = this.cache.get(videoId);
    if (cached && this.now() - cached.loadedAt < RADIO_CACHE_TTL_MS) {
      return cached.tracks;
    }

    try {
      const result = await this.lavalink.searchRaw(
        `https://music.youtube.com/watch?v=${videoId}&list=RDAMVM${videoId}`,
        undefined,
        "autoplay-radio",
      );
      const tracks = extractTracks(result)
        .map((raw) => summarizeTrack(raw))
        .filter((track) => track.encodedTrack && !track.isStream)
        .filter((track) => track.durationMs >= MIN_SONG_MS && track.durationMs <= MAX_SONG_MS);
      this.remember(videoId, tracks);
      return tracks;
    } catch (error) {
      this.log.warn("Could not load a YouTube Music radio for autoplay.", {
        videoId,
        error: error instanceof Error ? error.message : String(error),
      });
      return cached?.tracks ?? [];
    }
  }

  /** For a song from elsewhere (Spotify, a file), the closest YouTube Music match. */
  private async findVideoId(seed: TrackSummary): Promise<string | null> {
    const query = `${seed.title} ${seed.author}`.trim();
    if (!query) return null;
    try {
      const result = await this.lavalink.searchRaw(query, undefined, "autoplay-radio");
      for (const raw of extractTracks(result)) {
        const id = youtubeVideoId(summarizeTrack(raw));
        if (id) return id;
      }
    } catch (error) {
      this.log.warn("Could not find a YouTube Music match to start radio from.", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return null;
  }

  private remember(videoId: string, tracks: TrackSummary[]): void {
    this.cache.delete(videoId);
    this.cache.set(videoId, { loadedAt: this.now(), tracks });
    while (this.cache.size > MAX_CACHED_RADIOS) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}
