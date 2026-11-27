// The Browse page: YouTube Music charts, genre charts and moods as tiles.
// Each tile opens its songs on the collection page.

import { chartGlyph, moodGlyph } from "./tileGlyphs.js";

const CHART_COLORS =["#1E5A6B", "#4A2A6B", "#6B2A45", "#2A4A6B", "#5A4A1E", "#1E5A3A"];
const GENRE_COLORS = ["#123A4A", "#4A1E36", "#1E3A2E", "#3A2E12", "#2A1E4A", "#1A2440", "#4A2A12"];

export function createBrowseView({ api, callbacks }) {
  const root = document.getElementById("browseContent");
  let loaded = false;

  async function fetchTracks(path) {
    const data = await api.fetchJson(path);
    return Array.isArray(data?.tracks) ? data.tracks : [];
  }

  function tile({ title, color, glyph, onOpen }) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mood-tile";
    button.style.setProperty("--tile-color", color);
    button.setAttribute("aria-label", `Open ${title}`);
    const name = document.createElement("span");
    name.className = "mood-tile-name";
    name.textContent = title;
    button.append(glyph, name);
    button.addEventListener("click", onOpen);
    return button;
  }

  function section(title, tiles) {
    if (!tiles.length) return null;
    const wrap = document.createElement("section");
    wrap.className = "browse-section";
    const heading = document.createElement("h3");
    heading.className = "settings-group-title";
    heading.textContent = title;
    const grid = document.createElement("div");
    grid.className = "mood-grid";
    grid.append(...tiles);
    wrap.append(heading, grid);
    return wrap;
  }

  const chartTile = (id, title, color) => tile({
    title,
    color,
    glyph: chartGlyph(title),
    onOpen: () => callbacks.openCollection({
      eyebrow: "YouTube Music chart",
      title,
      color,
      cover: "tile",
      load: () => fetchTracks(`/api/home/charts/${encodeURIComponent(id)}/tracks`),
    }),
  });

  return {
    async open() {
      if (loaded) return;
      root.replaceChildren(Object.assign(document.createElement("p"), { className: "lyrics-message", textContent: "Loading…" }));
      const [charts, moods] = await Promise.all([
        api.fetchJson("/api/home/charts").catch(() => null),
        api.fetchJson("/api/home/moods").catch(() => null),
      ]);
      const top = (charts?.charts ?? []).map((chart, index) => chartTile(chart.id, chart.title, CHART_COLORS[index % CHART_COLORS.length]));
      const genres = (charts?.genreCharts ?? []).map((chart, index) =>
        chartTile(chart.id, chart.title.replace(/^Top Weekly (Videos|Songs)\s*/i, "") || chart.title, GENRE_COLORS[index % GENRE_COLORS.length]));
      const moodTiles = (moods?.moods ?? []).map((mood) => tile({
        title: mood.title,
        color: mood.color,
        glyph: moodGlyph(mood.id),
        onOpen: () => callbacks.openCollection({
          eyebrow: "Mood",
          title: mood.title,
          description: "A fresh mix from YouTube Music",
          color: mood.color,
          cover: "tile",
          load: () => fetchTracks(`/api/home/moods/${encodeURIComponent(mood.id)}/tracks`),
        }),
      }));
      const sections = [section("Charts", top), section("Charts by genre", genres), section("Moods and genres", moodTiles)].filter(Boolean);
      root.replaceChildren(...(sections.length ? sections : [Object.assign(document.createElement("p"), { className: "lyrics-message", textContent: "Nothing to browse right now. Try again in a moment." })]));
      loaded = sections.length > 0;
    },
  };
}
