import type { TrackSummary } from "../types";
import { creditedArtists } from "../youtube/youtubeChartsService";

/**
 * Auto mixes: playlists made from a listener's own plays and likes, rebuilt
 * once a day (see AutoMixService). Pure functions over loaded rows.
 *
 *  - Daily Mix 1-4: artists the listener plays in the same sittings, grouped,
 *    each group's songs in one mix.
 *  - On Loop: songs played over and over in the last month.
 *  - Throwbacks: songs played a lot months ago and not lately.
 *  - Deep Cuts (built by AutoMixService): songs by the listener's top artists
 *    they have never played.
 */

export type AutoMixKind = "daily" | "loop" | "throwback" | "deepcuts";

export type AutoMix = {
  /** Stable within a day, so the dashboard can key on it and open it again. */
  id: string;
  kind: AutoMixKind;
  title: string;
  /** One short line: who is in it, or what it is. */
  description: string;
  tracks: TrackSummary[];
};

export type Play = { track: TrackSummary; playedAt: string };

const DAY_MS = 24 * 60 * 60 * 1000;
/** A gap this long between plays starts a new listening session. */
const SESSION_GAP_MS = 45 * 60 * 1000;
const MAX_DAILY_MIXES = 4;
const ARTISTS_PER_DAILY_MIX = 4;
export const AUTO_MIX_LENGTH = 25;
const MIN_MIX_TRACKS = 5;
const LOOP_WINDOW_DAYS = 30;
const LOOP_MIN_PLAYS = 3;
const THROWBACK_FROM_DAYS = 60;
const THROWBACK_TO_DAYS = 365;
const THROWBACK_MIN_PLAYS = 2;

export function trackKey(track: TrackSummary): string {
  return track.identifier || track.encodedTrack;
}

/**
 * The artist a track counts towards: its first credited artist, without
 * channel suffixes. Null for uploads credited only to a record label
 * ("T-Series"), so a label never becomes a Daily Mix artist.
 */
export function leadArtistKey(track: TrackSummary): { key: string; name: string } | null {
  const name = (creditedArtists(track.author)[0] ?? "").trim();
  return name ? { key: name.toLowerCase(), name } : null;
}

/** A number in [0, 1) from a string, the same every time for the same string. */
function stableRandom(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 100_000) / 100_000;
}

type SongStats = { track: TrackSummary; plays: number; liked: boolean; lastPlayedAt: number };
type ArtistStats = { key: string; name: string; plays: number; songs: Map<string, SongStats> };

function collectStats(plays: Play[], liked: TrackSummary[]) {
  const songs = new Map<string, SongStats>();
  const artists = new Map<string, ArtistStats>();

  const artistFor = (track: TrackSummary): ArtistStats | null => {
    const lead = leadArtistKey(track);
    if (!lead) return null;
    let entry = artists.get(lead.key);
    if (!entry) {
      entry = { key: lead.key, name: lead.name, plays: 0, songs: new Map() };
      artists.set(lead.key, entry);
    }
    return entry;
  };

  for (const { track, playedAt } of plays) {
    if (track.isStream) continue;
    const key = trackKey(track);
    const at = Date.parse(playedAt) || 0;
    const song = songs.get(key) ?? { track, plays: 0, liked: false, lastPlayedAt: 0 };
    song.plays += 1;
    song.lastPlayedAt = Math.max(song.lastPlayedAt, at);
    songs.set(key, song);
    const artist = artistFor(track);
    if (artist) {
      artist.plays += 1;
      artist.songs.set(key, song);
    }
  }
  for (const track of liked) {
    if (track.isStream) continue;
    const key = trackKey(track);
    const song = songs.get(key) ?? { track, plays: 0, liked: false, lastPlayedAt: 0 };
    song.liked = true;
    songs.set(key, song);
    artistFor(track)?.songs.set(key, song);
  }
  return { songs, artists };
}

/** How often each pair of artists is played in the same listening session. */
function coListening(plays: Play[]): Map<string, Map<string, number>> {
  const sorted = plays
    .filter((play) => !play.track.isStream)
    .map((play) => ({ at: Date.parse(play.playedAt) || 0, artist: leadArtistKey(play.track)?.key }))
    .filter((play): play is { at: number; artist: string } => Boolean(play.artist))
    .sort((left, right) => left.at - right.at);

  const pairs = new Map<string, Map<string, number>>();
  const add = (a: string, b: string) => {
    const row = pairs.get(a) ?? new Map<string, number>();
    row.set(b, (row.get(b) ?? 0) + 1);
    pairs.set(a, row);
  };
  const flush = (session: Set<string>) => {
    const list = [...session];
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        add(list[i]!, list[j]!);
        add(list[j]!, list[i]!);
      }
    }
  };

  let session = new Set<string>();
  let lastAt = -Infinity;
  for (const play of sorted) {
    if (play.at - lastAt > SESSION_GAP_MS && session.size) {
      flush(session);
      session = new Set();
    }
    session.add(play.artist);
    lastAt = play.at;
  }
  flush(session);
  return pairs;
}

/**
 * Picks songs for a mix: by how much the listener likes them (plays, a like),
 * with a small day-seeded nudge so the order changes from one day to the next,
 * then spread so one artist never plays twice in a row when it can be helped.
 */
function pickSongs(songs: SongStats[], day: string, mixId: string, limit = AUTO_MIX_LENGTH): TrackSummary[] {
  const scored = songs
    .map((song) => ({
      song,
      score: song.plays + (song.liked ? 2 : 0) + stableRandom(`${day}:${mixId}:${trackKey(song.track)}`) * 2.5,
    }))
    .sort((left, right) => right.score - left.score)
    .slice(0, limit)
    .map((entry) => entry.song.track);

  // Spread artists: take the next song whose artist differs from the previous one.
  const spread: TrackSummary[] = [];
  const pending = [...scored];
  while (pending.length) {
    const previous = spread.length ? leadArtistKey(spread[spread.length - 1]!)?.key : null;
    const index = pending.findIndex((track) => leadArtistKey(track)?.key !== previous);
    spread.push(pending.splice(index === -1 ? 0 : index, 1)[0]!);
  }
  return spread;
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Daily Mix 1-4: the top artist not yet used, with the artists played alongside them. */
export function buildDailyMixes(plays: Play[], liked: TrackSummary[], day: string): AutoMix[] {
  const { artists } = collectStats(plays, liked);
  const pairs = coListening(plays);
  const ranked = [...artists.values()].filter((artist) => artist.plays > 0).sort((left, right) => right.plays - left.plays || left.name.localeCompare(right.name));
  const used = new Set<string>();
  const mixes: AutoMix[] = [];

  for (const seed of ranked) {
    if (mixes.length >= MAX_DAILY_MIXES) break;
    if (used.has(seed.key)) continue;

    const neighbours = [...(pairs.get(seed.key) ?? new Map()).entries()]
      .filter(([key]) => !used.has(key) && artists.has(key))
      .sort((left, right) => right[1] - left[1])
      .slice(0, ARTISTS_PER_DAILY_MIX - 1)
      .map(([key]) => artists.get(key)!);
    const group = [seed, ...neighbours];
    const songs = group.flatMap((artist) => [...artist.songs.values()]);
    if (new Set(songs.map((song) => trackKey(song.track))).size < MIN_MIX_TRACKS) continue;

    for (const artist of group) used.add(artist.key);
    const id = `daily-${mixes.length + 1}`;
    mixes.push({
      id,
      kind: "daily",
      title: `Daily Mix ${mixes.length + 1}`,
      description: joinNames(group.slice(0, 3).map((artist) => artist.name)),
      tracks: pickSongs(songs, day, id),
    });
  }
  return mixes;
}

/** On Loop: songs played at least three times in the last month, most played first. */
export function buildLoopMix(plays: Play[], now: number): AutoMix | null {
  const since = now - LOOP_WINDOW_DAYS * DAY_MS;
  const recent = plays.filter((play) => (Date.parse(play.playedAt) || 0) >= since);
  const { songs } = collectStats(recent, []);
  const tracks = [...songs.values()]
    .filter((song) => song.plays >= LOOP_MIN_PLAYS)
    .sort((left, right) => right.plays - left.plays || right.lastPlayedAt - left.lastPlayedAt)
    .slice(0, AUTO_MIX_LENGTH)
    .map((song) => song.track);
  if (tracks.length < MIN_MIX_TRACKS) return null;
  return { id: "loop", kind: "loop", title: "On Loop", description: "The songs you keep coming back to", tracks };
}

/** Throwbacks: songs played a lot 2 to 12 months ago and not in the last month. */
export function buildThrowbackMix(plays: Play[], now: number, day: string): AutoMix | null {
  const recentSince = now - LOOP_WINDOW_DAYS * DAY_MS;
  const from = now - THROWBACK_TO_DAYS * DAY_MS;
  const to = now - THROWBACK_FROM_DAYS * DAY_MS;
  const playedLately = new Set(
    plays.filter((play) => (Date.parse(play.playedAt) || 0) >= recentSince).map((play) => trackKey(play.track)),
  );
  const window = plays.filter((play) => {
    const at = Date.parse(play.playedAt) || 0;
    return at >= from && at <= to;
  });
  const { songs } = collectStats(window, []);
  const candidates = [...songs.values()].filter(
    (song) => song.plays >= THROWBACK_MIN_PLAYS && !playedLately.has(trackKey(song.track)),
  );
  if (candidates.length < MIN_MIX_TRACKS) return null;
  return {
    id: "throwback",
    kind: "throwback",
    title: "Throwbacks",
    description: "Old favourites you haven't played in a while",
    tracks: pickSongs(candidates, day, "throwback"),
  };
}

/** The artists a listener plays most, for Deep Cuts. */
export function topArtists(plays: Play[], limit: number): string[] {
  const { artists } = collectStats(plays, []);
  return [...artists.values()]
    .sort((left, right) => right.plays - left.plays || left.name.localeCompare(right.name))
    .slice(0, limit)
    .map((artist) => artist.name);
}

/**
 * Deep Cuts: from each top artist's songs, the ones never played or liked,
 * taken in turn so every artist is in it. Null when there are too few.
 */
export function buildDeepCutsMix(
  perArtist: Array<{ artist: string; tracks: TrackSummary[] }>,
  known: Set<string>,
): AutoMix | null {
  const fresh = perArtist.map(({ artist, tracks }) => ({
    artist,
    tracks: tracks.filter((track) => !track.isStream && !known.has(trackKey(track))),
  }));
  const seen = new Set<string>();
  const tracks: TrackSummary[] = [];
  for (let round = 0; tracks.length < AUTO_MIX_LENGTH; round += 1) {
    let added = false;
    for (const entry of fresh) {
      const track = entry.tracks[round];
      if (!track || seen.has(trackKey(track))) continue;
      seen.add(trackKey(track));
      tracks.push(track);
      added = true;
      if (tracks.length >= AUTO_MIX_LENGTH) break;
    }
    if (!added && fresh.every((entry) => round >= entry.tracks.length)) break;
  }
  if (tracks.length < MIN_MIX_TRACKS) return null;
  const names = fresh.filter((entry) => entry.tracks.length).map((entry) => entry.artist);
  return {
    id: "deepcuts",
    kind: "deepcuts",
    title: "Deep Cuts",
    description: `Songs you haven't heard from ${joinNames(names.slice(0, 3))}`,
    tracks,
  };
}
