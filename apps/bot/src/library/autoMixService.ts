import type { Logger } from "../logger";
import type { TrackSummary } from "../types";
import {
  buildDailyMixes,
  buildDeepCutsMix,
  buildJustAddedMix,
  buildLoopMix,
  buildThrowbackMix,
  topArtists,
  trackKey,
  type AutoMix,
  type Play,
} from "./autoMixes";

type LibrarySource = {
  getHistorySince(userId: string, sinceIso: string, limit?: number): Play[];
  getLikedTracks(userId: string): Array<{ track: TrackSummary; addedAt: string }>;
};

type ArtistSongsSource = {
  getArtistMix(name: string): Promise<{ tracks: TrackSummary[] }>;
};

const HISTORY_WINDOW_MS = 365 * 24 * 60 * 60 * 1000;
const DEEP_CUT_ARTISTS = 3;
const CACHE_MAX_USERS = 500;

type Entry = { key: string; mixes: AutoMix[]; deepCuts: AutoMix | null; deepCutsLoading: boolean };

/**
 * A listener's auto mixes, built once a day: plays and likes during the day
 * leave the mixes alone, so they do not reshuffle after every song. They are
 * built again the next day, or as soon as a listener with no music gets some.
 * Deep Cuts needs YouTube Music lookups, so it is fetched in the background
 * and shows from the next request; Home never waits for it.
 */
export class AutoMixService {
  private readonly cache = new Map<string, Entry>();

  constructor(
    private readonly library: LibrarySource,
    private readonly artistSongs: ArtistSongsSource | null,
    private readonly log: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  getMixes(userId: string): AutoMix[] {
    const now = this.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const plays = this.library.getHistorySince(userId, new Date(now - HISTORY_WINDOW_MS).toISOString());
    const likedItems = this.library.getLikedTracks(userId);
    const liked = likedItems.map((item) => item.track);
    const key = `${day}:${plays.length || liked.length ? "music" : "empty"}`;

    let entry = this.cache.get(userId);
    if (!entry || entry.key !== key) {
      const mixes = [
        ...buildDailyMixes(plays, liked, day),
        buildLoopMix(plays, now),
        buildThrowbackMix(plays, now, day),
        buildJustAddedMix(plays, likedItems),
      ].filter((mix): mix is AutoMix => mix !== null);
      entry = { key, mixes, deepCuts: null, deepCutsLoading: false };
      this.remember(userId, entry);
      this.loadDeepCuts(entry, plays, liked);
    }

    if (!entry.deepCuts) return entry.mixes;
    // Deep Cuts sits after On Loop, before the library mixes.
    const at = entry.mixes.findIndex((mix) => mix.kind === "throwback" || mix.kind === "justadded");
    return at === -1 ? [...entry.mixes, entry.deepCuts] : [...entry.mixes.slice(0, at), entry.deepCuts, ...entry.mixes.slice(at)];
  }

  private loadDeepCuts(entry: Entry, plays: Play[], liked: TrackSummary[]): void {
    const source = this.artistSongs;
    const artists = topArtists(plays, DEEP_CUT_ARTISTS);
    if (!source || !artists.length || entry.deepCutsLoading) return;

    entry.deepCutsLoading = true;
    const known = new Set([...plays.map((play) => trackKey(play.track)), ...liked.map((track) => trackKey(track))]);
    void Promise.all(
      artists.map(async (artist) => {
        try {
          return { artist, tracks: (await source.getArtistMix(artist)).tracks };
        } catch {
          return { artist, tracks: [] };
        }
      }),
    )
      .then((perArtist) => {
        entry.deepCuts = buildDeepCutsMix(perArtist, known);
      })
      .catch((error: unknown) => {
        this.log.warn("Could not build Deep Cuts.", { error: error instanceof Error ? error.message : String(error) });
      })
      .finally(() => {
        entry.deepCutsLoading = false;
      });
  }

  private remember(userId: string, entry: Entry): void {
    this.cache.delete(userId);
    this.cache.set(userId, entry);
    while (this.cache.size > CACHE_MAX_USERS) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}
