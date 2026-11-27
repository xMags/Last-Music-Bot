
/**
 * Artist name helpers shared by Home features (auto mixes, popular artists).
 */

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

