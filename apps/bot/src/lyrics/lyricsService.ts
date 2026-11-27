import type { Logger } from "../logger";
import type { TrackSummary } from "../types";
import { creditedArtists } from "../youtube/youtubeChartsService";
import { displayArtistName } from "../library/homeInsights";

/**
 * Lyrics for the playing song, from LRCLIB (lrclib.net), a free public lyrics
 * database with time-synced lines. Only the song's title, artist and length
 * are sent. Answers, including "no lyrics", are cached per song.
 */

export type LyricLine = { timeMs: number; text: string };

export type Lyrics = {
  source: "lrclib";
  /** Lines with start times, when LRCLIB has synced lyrics. */
  synced: LyricLine[] | null;
  /** The whole text, for songs without synced lyrics. */
  plain: string | null;
  instrumental: boolean;
};

type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

type LrclibRecord = {
  trackName?: string;
  artistName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
};

const API = "https://lrclib.net/api";
// LRCLIB asks clients to name themselves; this names the open-source project only.
const USER_AGENT = "LastMusicBot (https://github.com/xMags/Last-Music-Bot)";
const REQUEST_TIMEOUT_MS = 6_000;
/** How far a result's length may be from the song's before it is another recording. */
const DURATION_TOLERANCE_S = 6;
const FOUND_TTL_MS = 24 * 60 * 60 * 1000;
const MISSING_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX = 500;

const BRACKETED_NOISE = /\s*[([][^)\]]*\b(?:official|lyric(?:s|al)?|video|audio|visuali[sz]er|hd|4k|full song|remaster(?:ed)?|from|feat\.?|ft\.?|with)\b[^)\]]*[)\]]/gi;
const TRAILING_NOISE = /(?:\s+(?:official|music|video|lyrics?|lyrical|audio|visuali[sz]er|full|song|hd|4k|mv))+$/i;

/** The song title and artist to look up, without YouTube upload noise. */
export function lyricsQuery(track: TrackSummary): { title: string; artist: string } {
  const artist = creditedArtists(track.author)[0] ?? displayArtistName(track.author);
  let title = (track.title.split(/\s+[|｜]\s+/)[0] ?? track.title)
    .replace(BRACKETED_NOISE, "")
    .replace(/(^|\s)#[\p{L}\p{N}_]+/gu, "$1")
    .replace(/\s+(?:feat\.?|ft\.?)\s.*$/i, "")
    .trim();
  // "Artist - Song": keep the song when the artist is named in front.
  const parts = title.split(/\s+[-–—]\s+/);
  if (parts.length >= 2 && artist && parts[0]!.toLowerCase().replace(/\s+/g, "").includes(artist.toLowerCase().replace(/\s+/g, ""))) {
    title = parts.slice(1).join(" - ");
  }
  title = title.replace(TRAILING_NOISE, "").replace(/\s{2,}/g, " ").trim();
  return { title: title || track.title, artist: artist.trim() };
}

/** "[01:02.50] words" lines into timed lines, sorted, empty lines kept as pauses. */
export function parseSyncedLyrics(lrc: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    if (!stamps.length) continue;
    const text = raw.replace(/\[[^\]]*\]/g, "").trim();
    for (const stamp of stamps) {
      const fraction = stamp[3] ? Number(stamp[3].padEnd(3, "0")) : 0;
      lines.push({ timeMs: Number(stamp[1]) * 60_000 + Number(stamp[2]) * 1_000 + fraction, text });
    }
  }
  return lines.sort((left, right) => left.timeMs - right.timeMs);
}

function toLyrics(record: LrclibRecord): Lyrics | null {
  const synced = record.syncedLyrics ? parseSyncedLyrics(record.syncedLyrics) : [];
  const plain = record.plainLyrics?.trim() || null;
  if (!synced.length && !plain && !record.instrumental) return null;
  return { source: "lrclib", synced: synced.length ? synced : null, plain, instrumental: Boolean(record.instrumental) };
}

export class LyricsService {
  private readonly cache = new Map<string, { at: number; lyrics: Lyrics | null }>();
  private readonly inFlight = new Map<string, Promise<Lyrics | null>>();

  constructor(
    private readonly log: Logger,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
    private readonly now: () => number = Date.now,
  ) {}

  async getLyrics(track: TrackSummary): Promise<Lyrics | null> {
    if (track.isStream) return null;
    const key = track.identifier || track.encodedTrack;
    const cached = this.cache.get(key);
    if (cached && this.now() - cached.at < (cached.lyrics ? FOUND_TTL_MS : MISSING_TTL_MS)) return cached.lyrics;

    const running = this.inFlight.get(key);
    if (running) return running;

    const lookup = this.lookup(track)
      .then((lyrics) => {
        this.remember(key, lyrics);
        return lyrics;
      })
      .catch((error: unknown) => {
        // Not cached: a failed request is worth trying again.
        this.log.warn("Lyrics lookup failed.", { error: error instanceof Error ? error.message : String(error) });
        return null;
      })
      .finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, lookup);
    return lookup;
  }

  private async lookup(track: TrackSummary): Promise<Lyrics | null> {
    const { title, artist } = lyricsQuery(track);
    const seconds = Math.round(track.durationMs / 1000);

    const exact = new URLSearchParams({ track_name: title, artist_name: artist });
    if (seconds > 0) exact.set("duration", String(seconds));
    const found = await this.request(`${API}/get?${exact}`);
    if (found && !Array.isArray(found)) {
      const lyrics = toLyrics(found as LrclibRecord);
      if (lyrics) return lyrics;
    }

    const search = await this.request(`${API}/search?${new URLSearchParams({ track_name: title, artist_name: artist })}`);
    const candidates = (Array.isArray(search) ? search : []) as LrclibRecord[];
    const fits = candidates.filter((record) => !seconds || !record.duration || Math.abs(record.duration - seconds) <= DURATION_TOLERANCE_S);
    // Synced lyrics first, then any text.
    const best = fits.find((record) => record.syncedLyrics) ?? fits.find((record) => record.plainLyrics);
    return best ? toLyrics(best) : null;
  }

  /** The parsed JSON, or null for "not found". Throws on network or server failures. */
  private async request(url: string): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" }, signal: controller.signal });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`LRCLIB answered ${response.status}.`);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }

  private remember(key: string, lyrics: Lyrics | null): void {
    this.cache.delete(key);
    this.cache.set(key, { at: this.now(), lyrics });
    while (this.cache.size > CACHE_MAX) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}
