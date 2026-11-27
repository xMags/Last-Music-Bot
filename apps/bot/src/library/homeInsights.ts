import type { TrackSummary } from "../types";

/**
 * Builds artist mixes for the Home page from a user's plays and likes. Pure
 * functions over already-loaded rows, so they can be tested without a database.
 */

export type ArtistMix = {
  /** Stable for the same artist, so the dashboard can key cards on it. */
  id: string;
  artist: string;
  tracks: TrackSummary[];
};

type Play = { track: TrackSummary; playedAt: string };

// YouTube names an artist's auto-generated channel "Artist - Topic" and some
// official channels "ArtistVEVO"; both are the same artist for a mix.
const ARTIST_SUFFIXES = [/\s+-\s+topic$/i, /vevo$/i, /\s+official$/i];

export function displayArtistName(author: string): string {
  let name = author.trim();
  for (const suffix of ARTIST_SUFFIXES) {
    name = name.replace(suffix, "").trim();
  }
  return name || author.trim();
}

function artistKey(author: string): string {
  return displayArtistName(author).toLowerCase();
}

function trackKey(track: TrackSummary): string {
  return track.identifier || track.encodedTrack;
}

/**
 * One mix per artist the user plays most, best first. An artist needs at least
 * `minTracks` different songs, so a mix is never a single song on repeat. Each
 * mix lists that artist's songs by how often they were played, then liked
 * songs of theirs that were never played.
 */
export function buildArtistMixes(
  plays: Play[],
  liked: TrackSummary[],
  options: { maxMixes?: number; maxTracksPerMix?: number; minTracks?: number } = {},
): ArtistMix[] {
  const maxMixes = options.maxMixes ?? 6;
  const maxTracksPerMix = options.maxTracksPerMix ?? 25;
  const minTracks = options.minTracks ?? 3;

  type ArtistEntry = {
    name: string;
    plays: number;
    tracks: Map<string, { track: TrackSummary; plays: number }>;
  };
  const artists = new Map<string, ArtistEntry>();

  const entryFor = (author: string): ArtistEntry | null => {
    const key = artistKey(author);
    if (!key) return null;
    let entry = artists.get(key);
    if (!entry) {
      entry = { name: displayArtistName(author), plays: 0, tracks: new Map() };
      artists.set(key, entry);
    }
    return entry;
  };

  for (const { track } of plays) {
    if (track.isStream) continue;
    const entry = entryFor(track.author);
    if (!entry) continue;
    entry.plays += 1;
    const existing = entry.tracks.get(trackKey(track));
    if (existing) {
      existing.plays += 1;
    } else {
      entry.tracks.set(trackKey(track), { track, plays: 1 });
    }
  }

  for (const track of liked) {
    if (track.isStream) continue;
    const entry = artists.get(artistKey(track.author));
    // Likes fill out mixes of artists the user plays; they do not start new ones.
    if (!entry || entry.tracks.has(trackKey(track))) continue;
    entry.tracks.set(trackKey(track), { track, plays: 0 });
  }

  return [...artists.entries()]
    .filter(([, entry]) => entry.tracks.size >= minTracks)
    .sort((left, right) => right[1].plays - left[1].plays || left[1].name.localeCompare(right[1].name))
    .slice(0, maxMixes)
    .map(([key, entry]) => ({
      id: `artist:${key}`,
      artist: entry.name,
      tracks: [...entry.tracks.values()]
        .sort((left, right) => right.plays - left.plays)
        .slice(0, maxTracksPerMix)
        .map((item) => item.track),
    }));
}
