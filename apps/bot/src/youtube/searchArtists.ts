import type { TrackSummary } from "../types";
import { creditedArtists } from "./youtubeChartsService";

export type SearchArtist = { name: string; artworkUrl: string | null };

/**
 * The artists a search found, for an "Artists" row above the songs. An artist
 * ranks by how many results credit them, then by their first result's place.
 * Record labels are left out (see creditedArtists). Each artist's picture is
 * the cover of a song they sing alone, where there is one.
 */
export function topSearchArtists(results: TrackSummary[], max = 4): SearchArtist[] {
  type Entry = { name: string; count: number; firstIndex: number; soloArtwork: string | null; anyArtwork: string | null };
  const artists = new Map<string, Entry>();

  results.forEach((track, index) => {
    if (track.isStream) return;
    const credited = creditedArtists(track.author);
    for (const name of credited) {
      const key = name.toLowerCase();
      const entry = artists.get(key) ?? { name, count: 0, firstIndex: index, soloArtwork: null, anyArtwork: null };
      entry.count += 1;
      if (track.artworkUrl) {
        entry.anyArtwork ??= track.artworkUrl;
        if (credited.length === 1) entry.soloArtwork ??= track.artworkUrl;
      }
      artists.set(key, entry);
    }
  });

  return [...artists.values()]
    // A name credited once on a song that isn't theirs alone is usually a
    // featured guest, not what the person searched for.
    .filter((entry) => entry.count >= 2 || entry.soloArtwork !== null)
    .sort((left, right) => right.count - left.count || left.firstIndex - right.firstIndex)
    .slice(0, max)
    .map((entry) => ({ name: entry.name, artworkUrl: entry.soloArtwork ?? entry.anyArtwork }));
}
