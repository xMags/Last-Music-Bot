// The richer parts of Home: quick-pick tiles, this week's stats, artist mixes,
// recently liked songs and YouTube Music charts. app.js loads the data; this
// module only renders it and plays whole collections.

const PLAY_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l12-7.5z"></path></svg>';
const HEART_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21.2l7.8-7.7 1-1.1a5.5 5.5 0 0 0 0-7.8z"></path></svg>';
// Requests per batch call, matching the server's batch limit headroom.
const BATCH_SIZE = 150;

function formatListeningTime(ms) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

export function createHomeExtras({ api, helpers, callbacks }) {
  const el = (id) => document.getElementById(id);

  /**
   * Plays a list of songs: the first starts now and the rest join the queue
   * in one batch request (one call per song would hit the API rate limit).
   */
  async function playCollection(encodedTracks, label) {
    const tracks = encodedTracks.filter(Boolean);
    if (!tracks.length) {
      callbacks.showError(`${label} has no songs to play yet.`);
      return;
    }
    try {
      await api.postGuildJson("/api/queue/now", { encodedTrack: tracks[0] });
      const rest = tracks.slice(1, BATCH_SIZE + 1);
      if (rest.length) {
        await api.postGuildJson("/api/queue/batch", { encodedTracks: rest });
      }
      callbacks.showError("");
      await callbacks.refreshState();
    } catch (error) {
      callbacks.showError(error?.message || `Couldn't play ${label}.`);
    }
  }

  function createArtTile(urls, className) {
    const art = document.createElement("div");
    art.className = className;
    const picked = urls.filter(Boolean).slice(0, 4);
    if (picked.length >= 4) {
      art.classList.add("is-mosaic");
      for (const url of picked) art.append(helpers.createArtworkImage(url, ""));
    } else if (picked.length) {
      art.append(helpers.createArtworkImage(picked[0], ""));
    } else {
      art.append(helpers.createMusicNotePlaceholder("", 28));
    }
    return art;
  }

  function createQuickPick({ title, subtitle, art, onPlay }) {
    const tile = document.createElement("button");
    tile.type = "button";
    tile.className = "quick-pick";
    tile.setAttribute("aria-label", `Play ${title}`);
    tile.append(art);
    const text = document.createElement("span");
    text.className = "quick-pick-text";
    const name = document.createElement("span");
    name.className = "quick-pick-title";
    name.textContent = title;
    const meta = document.createElement("span");
    meta.className = "quick-pick-meta";
    meta.textContent = subtitle;
    text.append(name, meta);
    const play = document.createElement("span");
    play.className = "quick-pick-play";
    play.setAttribute("aria-hidden", "true");
    play.innerHTML = PLAY_ICON;
    tile.append(text, play);
    tile.addEventListener("click", onPlay);
    return tile;
  }

  /** Up to six tiles: Liked Songs, the top mixes, then recent playlists. */
  function renderQuickPicks({ likedTracks, mixes, playlists }) {
    const grid = el("quickPickGrid");
    grid.replaceChildren();

    if (likedTracks.length) {
      const likedArt = document.createElement("div");
      likedArt.className = "quick-pick-art is-liked";
      likedArt.innerHTML = HEART_ICON;
      grid.append(createQuickPick({
        title: "Liked Songs",
        subtitle: `${likedTracks.length} song${likedTracks.length === 1 ? "" : "s"}`,
        art: likedArt,
        onPlay: () => playCollection(likedTracks.map((item) => item.track.encodedTrack), "Liked Songs"),
      }));
    }

    for (const mix of mixes.slice(0, 3)) {
      grid.append(createQuickPick({
        title: `${mix.artist} Mix`,
        subtitle: `${mix.tracks.length} songs`,
        art: createArtTile(mix.tracks.map((track) => helpers.getArtworkUrl(track)), "quick-pick-art"),
        onPlay: () => playCollection(mix.tracks.map((track) => track.encodedTrack), `${mix.artist} Mix`),
      }));
    }

    for (const playlist of playlists.slice(0, 6 - grid.children.length)) {
      grid.append(createQuickPick({
        title: playlist.name,
        subtitle: "Playlist",
        art: Object.assign(document.createElement("div"), { className: "quick-pick-art is-playlist" }),
        onPlay: async () => {
          try {
            const data = await api.fetchJson(`/api/playlists/${playlist.id}/tracks`);
            await playCollection((data?.tracks ?? []).map((item) => item.track.encodedTrack), playlist.name);
          } catch (error) {
            callbacks.showError(error?.message || `Couldn't open ${playlist.name}.`);
          }
        },
      }));
    }

    el("quickPicks").classList.toggle("hidden", grid.children.length === 0);
  }

  function renderStats(stats) {
    const section = el("homeStats");
    if (!stats || !stats.plays) {
      section.classList.add("hidden");
      return;
    }
    el("statPlays").textContent = String(stats.plays);
    el("statTracks").textContent = String(stats.distinctTracks);
    el("statTime").textContent = formatListeningTime(stats.listenedMs);
    const artist = el("statArtist");
    artist.textContent = stats.topArtist?.name ?? "-";
    artist.title = stats.topArtist?.name ?? "";
    section.classList.remove("hidden");
  }

  function createMixCard(mix) {
    const card = document.createElement("div");
    card.className = "shelf-card mix-card";
    const art = createArtTile(mix.tracks.map((track) => helpers.getArtworkUrl(track)), "shelf-card-art");
    const overlay = document.createElement("div");
    overlay.className = "shelf-play-overlay";
    const play = document.createElement("button");
    play.type = "button";
    play.className = "shelf-play-btn";
    play.setAttribute("aria-label", `Play ${mix.artist} Mix`);
    play.innerHTML = PLAY_ICON;
    overlay.append(play);
    art.append(overlay);

    const info = document.createElement("div");
    info.className = "shelf-card-info";
    const title = document.createElement("span");
    title.className = "shelf-card-title";
    title.textContent = `${mix.artist} Mix`;
    const meta = document.createElement("span");
    meta.className = "shelf-card-meta";
    meta.textContent = `${mix.tracks.length} songs`;
    info.append(title, meta);
    card.append(art, info);

    const start = (event) => {
      event.stopPropagation();
      void playCollection(mix.tracks.map((track) => track.encodedTrack), `${mix.artist} Mix`);
    };
    play.addEventListener("click", start);
    card.addEventListener("click", start);
    return card;
  }

  function renderMixes(mixes) {
    const shelf = el("shelfMixes");
    const carousel = el("carouselMixes");
    carousel.replaceChildren(...mixes.map(createMixCard));
    shelf.style.display = mixes.length ? "flex" : "none";
  }

  function renderRecentlyLiked(items) {
    const shelf = el("shelfRecentlyLiked");
    const carousel = el("carouselRecentlyLiked");
    carousel.replaceChildren(...items.map((item) => helpers.buildShelfCard(item.track, null)));
    shelf.style.display = items.length ? "flex" : "none";
  }

  /** Charts load on their own so a slow YouTube never holds up the rest of Home. */
  async function loadCharts() {
    const container = el("homeCharts");
    let data = null;
    try {
      data = await api.fetchJson("/api/home/charts");
    } catch {
      data = null;
    }
    const charts = Array.isArray(data?.charts) ? data.charts : [];
    container.replaceChildren(...charts.map(createChartShelf));
    renderArtists(Array.isArray(data?.artists) ? data.artists : []);
    renderGenreCharts(Array.isArray(data?.genreCharts) ? data.genreCharts : []);
    updateTiers();
  }

  function createShelfHeader(titleText, subtitleText, action) {
    const header = document.createElement("div");
    header.className = "shelf-header";
    const text = document.createElement("div");
    const title = document.createElement("h3");
    title.className = "shelf-title";
    title.textContent = titleText;
    const subtitle = document.createElement("p");
    subtitle.className = "shelf-subtitle";
    subtitle.textContent = subtitleText;
    text.append(title, subtitle);
    header.append(text);
    if (action) header.append(action);
    return header;
  }

  function createChartShelf(chart) {
    const shelf = document.createElement("div");
    shelf.className = "home-shelf home-chart";
    shelf.style.display = "flex";
    const playAll = document.createElement("button");
    playAll.type = "button";
    playAll.className = "shelf-see-all";
    playAll.textContent = "Play all";
    playAll.addEventListener("click", () => playChart(chart.id, chart.title));
    const carousel = document.createElement("div");
    carousel.className = "shelf-carousel";
    chart.tracks.forEach((track, index) => {
      carousel.append(helpers.buildShelfCard(track, `#${index + 1}`));
    });
    shelf.append(createShelfHeader(chart.title, "From the YouTube Music charts", playAll), carousel);
    return shelf;
  }

  async function playFetched(path, label) {
    try {
      const data = await api.fetchJson(path);
      await playCollection((data?.tracks ?? []).map((track) => track.encodedTrack), label);
    } catch (error) {
      callbacks.showError(error?.message || `Couldn't load ${label}.`);
    }
  }

  function playChart(id, title) {
    return playFetched(`/api/home/charts/${encodeURIComponent(id)}/tracks`, title);
  }

  function renderArtists(artists) {
    const shelf = el("shelfArtists");
    const carousel = el("carouselArtists");
    carousel.replaceChildren(...artists.map((artist) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "artist-card";
      card.setAttribute("aria-label", `Play top songs by ${artist.name}`);
      const art = document.createElement("span");
      art.className = "artist-card-art";
      if (artist.artworkUrl) {
        art.append(helpers.createArtworkImage(artist.artworkUrl, ""));
      } else {
        art.textContent = artist.name.slice(0, 1).toUpperCase();
      }
      const name = document.createElement("span");
      name.className = "artist-card-name";
      name.textContent = artist.name;
      card.append(art, name);
      card.addEventListener("click", () => playFetched(`/api/home/artist-mix?name=${encodeURIComponent(artist.name)}`, artist.name));
      return card;
    }));
    shelf.style.display = artists.length ? "flex" : "none";
  }

  function createTile({ title, color, onPlay, ariaLabel }) {
    const tile = document.createElement("button");
    tile.type = "button";
    tile.className = "mood-tile";
    tile.style.setProperty("--tile-color", color);
    tile.setAttribute("aria-label", ariaLabel);
    const name = document.createElement("span");
    name.className = "mood-tile-name";
    name.textContent = title;
    const play = document.createElement("span");
    play.className = "mood-tile-play";
    play.setAttribute("aria-hidden", "true");
    play.innerHTML = PLAY_ICON;
    tile.append(name, play);
    tile.addEventListener("click", onPlay);
    return tile;
  }

  async function loadMoods() {
    let moods = [];
    try {
      const data = await api.fetchJson("/api/home/moods");
      moods = Array.isArray(data?.moods) ? data.moods : [];
    } catch {
      moods = [];
    }
    el("moodGrid").replaceChildren(...moods.map((mood) => createTile({
      title: mood.title,
      color: mood.color,
      ariaLabel: `Play a ${mood.title} mix`,
      onPlay: () => playFetched(`/api/home/moods/${encodeURIComponent(mood.id)}/tracks`, `${mood.title} mix`),
    })));
    el("shelfMoods").style.display = moods.length ? "flex" : "none";
    updateTiers();
  }

  const GENRE_COLORS = ["#123A4A", "#4A1E36", "#1E3A2E", "#3A2E12", "#2A1E4A", "#1E2A4A", "#401818", "#2E2E14"];

  function renderGenreCharts(tiles) {
    el("genreChartGrid").replaceChildren(...tiles.map((tile, index) => createTile({
      title: tile.title.replace(/^Top Weekly (Videos|Songs)\s*/i, "") || tile.title,
      color: GENRE_COLORS[index % GENRE_COLORS.length],
      ariaLabel: `Play the ${tile.title} chart`,
      onPlay: () => playChart(tile.id, tile.title),
    })));
    el("shelfGenreCharts").style.display = tiles.length ? "flex" : "none";
  }

  function renderLiked(likedTracks) {
    const shelf = el("shelfLiked");
    const items = likedTracks.slice(0, 15);
    el("carouselLiked").replaceChildren(...items.map((item) => helpers.buildShelfCard(item.track, null)));
    el("likedShelfSubtitle").textContent = `${likedTracks.length} song${likedTracks.length === 1 ? "" : "s"} you've saved`;
    shelf.style.display = items.length ? "flex" : "none";
  }

  function renderWelcome(isNewListener) {
    el("homeWelcome").classList.toggle("hidden", !isNewListener);
  }

  // Showing and hiding shelves, from the user's Home sections setting.
  let hiddenShelves = new Set();

  function setHiddenShelves(keys) {
    hiddenShelves = new Set(keys);
    document.querySelectorAll("[data-home-shelf]").forEach((node) => {
      node.classList.toggle("user-hidden", hiddenShelves.has(node.dataset.homeShelf));
    });
    updateTiers();
  }

  /** A group heading shows only while one of its shelves has something to show. */
  function updateTiers() {
    document.querySelectorAll("[data-home-tier]").forEach((tier) => {
      const visible = [...tier.querySelectorAll(":scope > [data-home-shelf]")].some((shelf) => {
        if (shelf.classList.contains("user-hidden")) return false;
        if (shelf.id === "homeCharts") return shelf.children.length > 0;
        return shelf.style.display === "flex";
      });
      tier.classList.toggle("hidden", !visible);
    });
  }

  function bindEvents() {
    document.querySelectorAll(".shelf-see-all[data-see-view]").forEach((button) => {
      button.addEventListener("click", () => callbacks.openView(button.dataset.seeView));
    });
    el("homeWelcomeExplore")?.addEventListener("click", () => {
      el("homeExplore")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  return {
    renderQuickPicks,
    renderStats,
    renderMixes,
    renderRecentlyLiked,
    renderLiked,
    renderWelcome,
    loadCharts,
    loadMoods,
    setHiddenShelves,
    getHiddenShelves: () => [...hiddenShelves],
    updateTiers,
    bindEvents,
  };
}
