import { BadRequestError } from "../api/errors";
import { displayArtistName } from "../library/homeInsights";
import type { Logger } from "../logger";
import type { TrackSummary } from "../types";

/**
 * Explore content for Home, built from YouTube Music searches through Lavalink:
 * a mix per mood or genre, and an artist's top songs. Searches are cached for
 * an hour and concurrent requests share one search, so browsing Home does not
 * send YouTube a request per click.
 */

export const HOME_MOODS = [
  { id: "chill", title: "Chill", query: "chill hits", color: "#123A4A" },
  { id: "focus", title: "Focus", query: "focus instrumental music", color: "#1E2A4A" },
  { id: "workout", title: "Workout", query: "workout hits", color: "#4A1E36" },
  { id: "party", title: "Party", query: "party hits", color: "#3A2E12" },
  { id: "romance", title: "Romance", query: "romantic love songs", color: "#4A1E2A" },
  { id: "sleep", title: "Sleep", query: "calm sleep music", color: "#1A2440" },
  { id: "lofi", title: "Lo-fi", query: "lofi hip hop beats", color: "#2A1E4A" },
  { id: "bollywood", title: "Bollywood", query: "bollywood hits", color: "#4A2A12" },
  { id: "hiphop", title: "Hip-hop", query: "hip hop hits", color: "#2E2E14" },
  { id: "pop", title: "Pop", query: "pop hits", color: "#3A1E4A" },
  { id: "rock", title: "Rock", query: "rock classics", color: "#401818" },
  { id: "throwback", title: "Throwback", query: "2000s hits", color: "#1E3A2E" },
] as const;

export type HomeMoodId = (typeof HOME_MOODS)[number]["id"];

export type DiscoveryMix = { title: string; tracks: TrackSummary[] };

type LavalinkSearchService = {
  searchRaw(query: string, guildId?: string | null, source?: string): Promise<unknown>;
};

const CACHE_TTL_MS = 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;
const MIX_LENGTH = 25;
const ARTIST_NAME_MAX = 100;
// Searches also return hour-long DJ mixes and short clips; a mix of songs keeps
// only song-length results.
const MIN_SONG_MS = 60 * 1000;
const MAX_SONG_MS = 10 * 60 * 1000;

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
    durationMs: Number(info.duration ?? info.length ?? 0),
    uri: info.uri ?? null,
    artworkUrl: info.artworkUrl ?? null,
    sourceName: info.sourceName ?? null,
    isStream: Boolean(info.isStream),
  };
}

function extractTracks(result: any): unknown[] {
  if (Array.isArray(result?.tracks)) return result.tracks;
  if (Array.isArray(result?.data)) return result.data;
  if (Array.isArray(result?.data?.tracks)) return result.data.tracks;
  return [];
}

/** Playable, non-live songs, each video once, in search order. */
function toMix(result: unknown): TrackSummary[] {
  const seen = new Set<string>();
  const tracks: TrackSummary[] = [];
  for (const raw of extractTracks(result)) {
    const track = summarize(raw);
    if (!track || track.isStream) continue;
    if (track.durationMs < MIN_SONG_MS || track.durationMs > MAX_SONG_MS) continue;
    const key = track.identifier || track.encodedTrack;
    if (seen.has(key)) continue;
    seen.add(key);
    tracks.push(track);
  }
  return tracks;
}

export function isHomeMoodId(value: string): value is HomeMoodId {
  return HOME_MOODS.some((mood) => mood.id === value);
}

export class YouTubeDiscoveryService {
  private readonly cache = new Map<string, { loadedAt: number; tracks: TrackSummary[] }>();
  private readonly inFlight = new Map<string, Promise<TrackSummary[]>>();

  constructor(
    private readonly lavalink: LavalinkSearchService,
    private readonly log: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  async getMoodMix(id: string): Promise<DiscoveryMix> {
    const mood = HOME_MOODS.find((entry) => entry.id === id);
    if (!mood) {
      throw new BadRequestError("Unknown mood.");
    }
    return { title: mood.title, tracks: (await this.search(`mood:${mood.id}`, mood.query)).slice(0, MIX_LENGTH) };
  }

  /**
   * An artist's songs from a YouTube Music search. Results by other artists
   * are dropped when enough of the artist's own songs come back.
   */
  async getArtistMix(name: string): Promise<DiscoveryMix> {
    const artist = displayArtistName(name.trim()).slice(0, ARTIST_NAME_MAX);
    if (!artist) {
      throw new BadRequestError("Choose an artist.");
    }
    const results = await this.search(`artist:${artist.toLowerCase()}`, artist);
    const wanted = artist.toLowerCase();
    const own = results.filter((track) => displayArtistName(track.author).toLowerCase().includes(wanted));
    return { title: artist, tracks: (own.length >= 5 ? own : results).slice(0, MIX_LENGTH) };
  }

  private async search(cacheKey: string, query: string): Promise<TrackSummary[]> {
    const cached = this.cache.get(cacheKey);
    if (cached && this.now() - cached.loadedAt < CACHE_TTL_MS) {
      return cached.tracks;
    }

    const pending = this.inFlight.get(cacheKey);
    if (pending) {
      return pending;
    }

    const load = this.lavalink.searchRaw(query, undefined, "home-discovery")
      .then((result) => {
        const tracks = toMix(result);
        if (tracks.length) {
          this.remember(cacheKey, tracks);
        }
        return tracks;
      })
      .catch((error: unknown) => {
        this.log.warn("A Home discovery search failed.", {
          key: cacheKey,
          error: error instanceof Error ? error.message : String(error),
        });
        return cached?.tracks ?? [];
      })
      .finally(() => {
        this.inFlight.delete(cacheKey);
      });
    this.inFlight.set(cacheKey, load);
    return load;
  }

  /** Bounded, so arbitrary artist names cannot grow the cache without limit. */
  private remember(cacheKey: string, tracks: TrackSummary[]): void {
    this.cache.delete(cacheKey);
    this.cache.set(cacheKey, { loadedAt: this.now(), tracks });
    while (this.cache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}
