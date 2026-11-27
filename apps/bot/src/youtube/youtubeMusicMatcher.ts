import type { Logger } from "../logger";
import { summarizeTrack } from "../player/playerServiceHelpers";
import type { TrackSummary } from "../types";
import { creditedArtists } from "./youtubeChartsService";

/**
 * Finds the YouTube Music version of a song (the "song" entry with its square
 * album cover) for a track that came from YouTube: a music video, a lyric
 * upload, a chart entry or a pasted link. YouTube Music is the preferred
 * source for playback and covers; when no version matches with confidence,
 * callers keep the YouTube track and its thumbnail.
 *
 * YouTube does not link a video to its song version, so the match is made by
 * a YouTube Music search on the cleaned title and artist, and accepted only
 * when the title, an artist and the length all agree.
 */

type LavalinkSearchService = {
  searchRaw(query: string, guildId?: string | null, source?: string): Promise<unknown>;
};

/** How long one lookup may take before the YouTube track is used instead. */
const LOOKUP_TIMEOUT_MS = 2_500;
const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 2_000;
const CANDIDATES_CHECKED = 5;
/** Lengths may differ by an intro or outro: at most this, or 8%, whichever is more. */
const DURATION_TOLERANCE_MS = 12_000;
/** How much longer than the song a music video may run (intros, skits, credits). */
const VIDEO_EXTRA_SHARE = 0.25;

/** Covers served by YouTube Music for its song entries (square album art). */
export function isYouTubeMusicCover(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname;
    return host.endsWith(".googleusercontent.com") || host.endsWith(".ggpht.com");
  } catch {
    return false;
  }
}

/** A YouTube track that should be matched: not a stream, not already a YouTube Music song. */
export function needsYouTubeMusicMatch(track: TrackSummary): boolean {
  return (
    track.sourceName === "youtube" &&
    !track.isStream &&
    Boolean(track.identifier) &&
    !isYouTubeMusicCover(track.artworkUrl)
  );
}

// Bracketed upload noise and featured credits, such as "(Official Video)" or "(with Shreya Ghoshal)".
const BRACKETED_NOISE = /[([][^)\]]*\b(?:official|lyric(?:s|al)?|video|audio|visuali[sz]er|hd|4k|full song|remaster(?:ed)?|from|feat\.?|ft\.?|with)\b[^)\]]*[)\]]/gi;
// Upload words left at the end of a title, such as "OFFICIAL MUSIC VIDEO".
const TRAILING_NOISE = /(?:\s+(?:official|music|video|lyrics?|lyrical|audio|visuali[sz]er|full|song|hd|4k|mv))+$/;

/** Lowercase, accent-free words of a title or name, without upload noise. */
export function normalizeForMatch(value: string): string {
  return value
    .split(/\s+[|｜]\s+/)[0]!
    .replace(BRACKETED_NOISE, " ")
    .replace(/#[\p{L}\p{N}_]+/gu, " ")
    .replace(/\b(?:feat\.?|ft\.?)\s.*$/i, " ")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(TRAILING_NOISE, "")
    .trim();
}

const withoutSpaces = (value: string): string => value.replace(/\s+/g, "");

const VERSION_WORD = /\b(remix|mix|live|acoustic|unplugged|slowed|reverb|lofi|lo fi|sped up|nightcore|cover|karaoke|instrumental|mashup|reprise|edit|8d)\b/g;

/** The version words in a title ("remix", "live", ...), sorted, as one key. */
function versionWords(title: string): string {
  const found = new Set(plainWords(title).match(VERSION_WORD) ?? []);
  return [...found].sort().join(" ");
}

/** Lowercase, accent-free words, with nothing removed. */
function plainWords(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The song title of a YouTube upload, without "Artist - " in front when the artist is credited. */
function songTitle(track: TrackSummary): string {
  const title = track.title.split(/\s+[|｜]\s+/)[0] ?? track.title;
  const parts = title.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) {
    // Channel names drop spaces ("LuisFonsiVEVO"), so compare without them.
    const artists = creditedArtists(track.author).map((name) => withoutSpaces(normalizeForMatch(name)));
    const left = withoutSpaces(normalizeForMatch(parts[0] ?? ""));
    if (artists.some((artist) => artist.length >= 2 && left.includes(artist))) {
      return parts.slice(1).join(" - ");
    }
  }
  return title;
}

/** The text to search YouTube Music for. */
export function buildMatchQuery(track: TrackSummary): string {
  const artist = creditedArtists(track.author)[0] ?? "";
  return `${normalizeForMatch(songTitle(track))} ${normalizeForMatch(artist)}`.trim();
}

/** Whether a YouTube Music result is the same song as the YouTube track. */
export function isSameSong(track: TrackSummary, candidate: TrackSummary): boolean {
  if (candidate.isStream || !isYouTubeMusicCover(candidate.artworkUrl)) return false;
  if (track.identifier && candidate.identifier === track.identifier) return true;

  const wanted = normalizeForMatch(songTitle(track));
  const found = normalizeForMatch(candidate.title);
  if (!wanted || !found) return false;
  const titleMatches = wanted === found || (found.length >= 3 && wanted.startsWith(`${found} `)) || (wanted.length >= 3 && found.startsWith(`${wanted} `));
  if (!titleMatches) return false;
  // A remix, live take or cover is a different recording: both titles must name the same kind.
  if (versionWords(track.title) !== versionWords(candidate.title)) return false;

  // An artist of the candidate must appear in the track's credit or anywhere in
  // its full title, including "(with ...)" and "| ... |" parts the cleaning drops.
  const haystack = plainWords(`${track.author} ${track.title}`);
  const artistMatches = creditedArtists(candidate.author)
    .map((name) => normalizeForMatch(name))
    .some((name) => name.length >= 2 && ` ${haystack} `.includes(` ${name} `));
  if (!artistMatches) return false;

  if (track.durationMs > 0 && candidate.durationMs > 0) {
    // Music videos often add an intro, a skit or credits, so the song may be
    // a good deal shorter than the video; it is rarely longer.
    const longer = Math.max(DURATION_TOLERANCE_MS, track.durationMs * 0.08);
    const shorter = Math.max(DURATION_TOLERANCE_MS, track.durationMs * VIDEO_EXTRA_SHARE);
    const difference = candidate.durationMs - track.durationMs;
    if (difference > longer || -difference > shorter) return false;
  }
  return true;
}

export class YouTubeMusicMatcher {
  private readonly cache = new Map<string, { at: number; match: TrackSummary | null }>();
  private readonly inFlight = new Map<string, Promise<TrackSummary | null>>();

  constructor(
    private readonly lavalink: LavalinkSearchService,
    private readonly log: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  /** True when a track already is a YouTube Music song, so it needs no lookup. */
  isSong(track: TrackSummary): boolean {
    return !track.isStream && isYouTubeMusicCover(track.artworkUrl);
  }

  /** The cached answer for a track, without searching: a match, null for "none", or undefined if unknown. */
  peek(track: TrackSummary): TrackSummary | null | undefined {
    const cached = track.identifier ? this.cache.get(track.identifier) : undefined;
    if (!cached || this.now() - cached.at > CACHE_TTL_MS) return undefined;
    return cached.match;
  }

  /**
   * The YouTube Music version of a YouTube track, or null when there is none
   * (or the lookup failed or took too long). Answers are cached per video;
   * concurrent lookups of one video share a search.
   */
  async find(track: TrackSummary): Promise<TrackSummary | null> {
    if (!needsYouTubeMusicMatch(track) || !track.identifier) return null;
    const cached = this.peek(track);
    if (cached !== undefined) return cached;

    const key = track.identifier;
    const running = this.inFlight.get(key);
    if (running) return running;

    const lookup = this.lookup(track)
      .then((match) => {
        this.remember(key, match);
        return match;
      })
      .catch((error: unknown) => {
        // Not cached: a failed search is worth retrying next time.
        this.log.warn("YouTube Music lookup failed; using the YouTube version.", {
          identifier: key,
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      })
      .finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, lookup);
    return lookup;
  }

  private async lookup(track: TrackSummary): Promise<TrackSummary | null> {
    const query = buildMatchQuery(track);
    if (!query) return null;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("YouTube Music lookup timed out.")), LOOKUP_TIMEOUT_MS);
    });
    try {
      const result = (await Promise.race([
        // Plain text searches YouTube Music: it is the client's default search platform.
        this.lavalink.searchRaw(query, undefined, "youtube-music-match"),
        timeout,
      ])) as { tracks?: unknown[] } | null;
      const candidates = (result?.tracks ?? []).slice(0, CANDIDATES_CHECKED).map((raw) => summarizeTrack(raw));
      return candidates.find((candidate) => candidate.encodedTrack && isSameSong(track, candidate)) ?? null;
    } finally {
      clearTimeout(timer);
    }
  }

  private remember(key: string, match: TrackSummary | null): void {
    this.cache.delete(key);
    this.cache.set(key, { at: this.now(), match });
    while (this.cache.size > CACHE_MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}
