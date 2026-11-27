// The badge on a mood, genre or chart tile: an icon for each mood, the first
// letter in a language's own script for a regional chart, and a chart icon
// for anything else. Shared by Home (homeExtras.js) and Browse (browseView.js).

const SVG_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';

/** Icon paths by mood id, as the server names them (/api/home/moods). */
const MOOD_ICONS = {
  chill: '<path d="M2 8c2-2 4-2 6 0s4 2 6 0 4-2 6 0M2 13c2-2 4-2 6 0s4 2 6 0 4-2 6 0M2 18c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/>',
  focus: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>',
  workout: '<path d="M6 7v10M18 7v10M3 9.5v5M21 9.5v5M6 12h12"/>',
  party: '<path d="M12 3l1.8 4.6L18.5 9l-4.7 1.4L12 15l-1.8-4.6L5.5 9l4.7-1.4z"/><path d="M18.5 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>',
  romance: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21.2l7.8-7.7 1-1.1a5.5 5.5 0 0 0 0-7.8z"/>',
  sleep: '<path d="M20.5 13.5A8.5 8.5 0 1 1 10.5 3.5a6.5 6.5 0 0 0 10 10z"/>',
  lofi: '<path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/>',
  bollywood: '<path d="M3 10h18v10H3zM3 10l2-5h14l2 5M8.5 5 7 10M13.5 5 12 10M18.5 5 17 10"/>',
  hiphop: '<path d="M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM19 11a7 7 0 0 1-14 0M12 18v3"/>',
  pop: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
  rock: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  throwback: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="8.5" cy="11" r="1.8"/><circle cx="15.5" cy="11" r="1.8"/><path d="M7 18l1.5-3h7L17 18"/>',
};
const MUSIC_ICON = '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>';
const CHART_ICON = '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>';

/** A language's first letter in its own script, for regional charts. */
const SCRIPT_LETTERS = {
  tamil: "த",
  haryanvi: "ह",
  bhojpuri: "भो",
  punjabi: "ਪੰ",
  hindi: "हि",
  telugu: "తె",
  kannada: "ಕ",
  malayalam: "മ",
  marathi: "म",
  bengali: "বা",
  gujarati: "ગુ",
  odia: "ଓ",
  urdu: "ا",
  international: "Aa",
};

function iconGlyph(paths) {
  const glyph = document.createElement("span");
  glyph.className = "tile-glyph";
  glyph.setAttribute("aria-hidden", "true");
  glyph.innerHTML = `${SVG_OPEN}${paths}</svg>`;
  return glyph;
}

/** The badge for a mood tile, by its server id; unknown moods get a music note. */
export function moodGlyph(moodId) {
  return iconGlyph(MOOD_ICONS[String(moodId ?? "").toLowerCase()] ?? MUSIC_ICON);
}

/**
 * The badge for a chart tile: a script letter when the chart's name is a known
 * language ("Tamil", "Top Weekly Videos Hindi"), else a chart icon.
 */
export function chartGlyph(chartName) {
  const words = String(chartName ?? "").toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const language = words.find((word) => Object.hasOwn(SCRIPT_LETTERS, word));
  if (!language) return iconGlyph(CHART_ICON);
  const glyph = document.createElement("span");
  glyph.className = "tile-glyph is-script";
  glyph.setAttribute("aria-hidden", "true");
  glyph.textContent = SCRIPT_LETTERS[language];
  return glyph;
}
