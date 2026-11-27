// The richer parts of Home: quick-pick tiles, auto mixes, recently liked
// songs and YouTube Music charts. app.js loads the data; this module only
// renders it and plays whole collections.

const PLAY_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l12-7.5z"></path></svg>';
const HEART_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21.2l7.8-7.7 1-1.1a5.5 5.5 0 0 0 0-7.8z"></path></svg>';
// Requests per batch call, matching the server's batch limit headroom.
const BATCH_SIZE = 150;
/** Each auto mix kind has a colour; Daily Mixes take turns through four. */
const DAILY_MIX_COLORS = ["#3FE0F0", "#8B7BE8", "#FF4F9E", "#F5B971"];
const MIX_KIND_COLORS = { loop: "#4ADE80", throwback: "#E3A15B", deepcuts: "#C084FC", justadded: "#38BDF8" };

/**
 * A readable title and subtitle for a YouTube Music chart. The names come from
 * YouTube per region ("Trending 20 India", "Daily Top Music Videos - India"),
 * so known patterns are reworded and anything else is shown as it is.
 */
export function describeChart(rawTitle) {
  const name = String(rawTitle ?? "").trim();
  const trending = name.match(/^Trending\s+\d+\s+(.+)$/i);
  if (trending) {
    return { title: `Trending in ${trending[1]}`, subtitle: "Rising fastest on YouTube Music right now" };
  }
  const dailyVideos = name.match(/^Daily Top Music Videos\s*[-:]\s*(.+)$/i);
  if (dailyVideos) {
    return { title: `Top music videos in ${dailyVideos[1]}`, subtitle: "The most watched today, updated daily" };
  }
  if (/worldwide|global/i.test(name)) {
    return { title: name, subtitle: "The most played songs on the planet this week" };
  }
  return { title: name, subtitle: "From the YouTube Music charts" };
}

/** The accent colour of an auto mix. */
export function mixColor(mix) {
  if (mix?.kind === "daily") {
    const number = Number(String(mix.id).replace("daily-", "")) || 1;
    return DAILY_MIX_COLORS[(number - 1) % DAILY_MIX_COLORS.length];
  }
  return MIX_KIND_COLORS[mix?.kind] ?? DAILY_MIX_COLORS[0];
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

  function playlistSubtitle(playlist) {
    const count = Number(playlist.track_count);
    if (!Number.isFinite(count)) return "Playlist";
    return `Playlist · ${count} song${count === 1 ? "" : "s"}`;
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

  /**
   * Up to six tiles: Liked Songs, the top mixes, recent playlists, then more
   * mixes to fill the grid so it never ends on a half-empty row.
   */
  function renderQuickPicks({ likedTracks, mixes, playlists }) {
    const grid = el("quickPickGrid");
    grid.replaceChildren();
    const QUICK_PICK_LIMIT = 6;
    const LEADING_MIXES = 3;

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

    const appendMixPick = (mix) => grid.append(createQuickPick({
      title: mix.title,
      subtitle: mix.description || `${mix.tracks.length} songs`,
      art: createArtTile(mix.tracks.map((track) => helpers.getArtworkUrl(track)), "quick-pick-art"),
      onPlay: () => playCollection(mix.tracks.map((track) => track.encodedTrack), mix.title),
    }));

    mixes.slice(0, LEADING_MIXES).forEach(appendMixPick);

    for (const playlist of playlists.slice(0, Math.max(0, QUICK_PICK_LIMIT - grid.children.length))) {
      grid.append(createQuickPick({
        title: playlist.name,
        subtitle: playlistSubtitle(playlist),
        art: Array.isArray(playlist.artwork_urls) && playlist.artwork_urls.length
          ? createArtTile(playlist.artwork_urls.map((url) => helpers.getArtworkUrl({ artworkUrl: url })), "quick-pick-art")
          : Object.assign(document.createElement("div"), { className: "quick-pick-art is-playlist" }),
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

    mixes.slice(LEADING_MIXES, LEADING_MIXES + Math.max(0, QUICK_PICK_LIMIT - grid.children.length)).forEach(appendMixPick);

    // The stylesheet picks columns from the count so rows fill (see .quick-pick-grid).
    grid.dataset.count = String(grid.children.length);
    el("quickPicks").classList.toggle("hidden", grid.children.length === 0);
  }

  /** The cover of an auto mix: its songs' artwork with a coloured name band. */
  function createMixCover(mix, className) {
    const art = createArtTile(mix.tracks.map((track) => helpers.getArtworkUrl(track)), className);
    art.classList.add("mix-cover");
    art.style.setProperty("--mix-color", mixColor(mix));
    const band = document.createElement("span");
    band.className = "mix-cover-band";
    band.textContent = mix.title;
    art.append(band);
    return art;
  }

  /** A mix card: the play button plays it, the rest of the card opens it. */
  function createMixCard(mix) {
    const card = document.createElement("div");
    card.className = "shelf-card mix-card";
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", `Open ${mix.title}`);
    const art = createMixCover(mix, "shelf-card-art");
    const overlay = document.createElement("div");
    overlay.className = "shelf-play-overlay";
    const play = document.createElement("button");
    play.type = "button";
    play.className = "shelf-play-btn";
    play.setAttribute("aria-label", `Play ${mix.title}`);
    play.innerHTML = PLAY_ICON;
    overlay.append(play);
    art.append(overlay);

    const info = document.createElement("div");
    info.className = "shelf-card-info";
    const title = document.createElement("span");
    title.className = "shelf-card-title";
    title.textContent = mix.title;
    const meta = document.createElement("span");
    meta.className = "shelf-card-meta";
    meta.textContent = mix.description || `${mix.tracks.length} songs`;
    meta.title = meta.textContent;
    info.append(title, meta);
    card.append(art, info);

    play.addEventListener("click", (event) => {
      event.stopPropagation();
      void playCollection(mix.tracks.map((track) => track.encodedTrack), mix.title);
    });
    const openMix = () => open(mixCollection(mix));
    card.addEventListener("click", openMix);
    card.addEventListener("keydown", (event) => {
      if (event.target === card && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        openMix();
      }
    });
    return card;
  }

  let currentMixes = [];

  function renderMixes(mixes) {
    currentMixes = Array.isArray(mixes) ? mixes : [];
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
    const { title, subtitle } = describeChart(chart.title);
    const shelf = document.createElement("div");
    shelf.className = "home-shelf home-chart";
    shelf.style.display = "flex";
    const playAll = document.createElement("button");
    playAll.type = "button";
    playAll.className = "shelf-see-all";
    playAll.textContent = "See all";
    playAll.addEventListener("click", () => open(chartCollection(chart.id, title)));
    const carousel = document.createElement("div");
    carousel.className = "shelf-carousel";
    chart.tracks.forEach((track, index) => {
      const card = helpers.buildShelfCard(track, null);
      // The rank sits large on the cover instead of as a third line of text.
      const rank = document.createElement("span");
      rank.className = "shelf-card-rank";
      rank.textContent = String(index + 1);
      rank.setAttribute("aria-label", `Number ${index + 1}`);
      card.querySelector(".shelf-card-art")?.append(rank);
      carousel.append(card);
    });
    shelf.append(createShelfHeader(title, subtitle, playAll), carousel);
    return shelf;
  }

  /** The songs behind a Home endpoint, for a collection page. */
  async function fetchTracks(path) {
    const data = await api.fetchJson(path);
    return Array.isArray(data?.tracks) ? data.tracks : [];
  }

  const open = (collection) => callbacks.openCollection?.(collection);

  /** A mix as a collection page. */
  function mixCollection(mix) {
    return {
      eyebrow: "Auto mix · updated daily",
      title: mix.title,
      description: mix.description || "",
      color: mixColor(mix),
      cover: "mix",
      mix,
      tracks: mix.tracks,
    };
  }

  function chartCollection(id, title, color) {
    return {
      eyebrow: "YouTube Music chart",
      title,
      color,
      cover: color ? "tile" : "collage",
      load: () => fetchTracks(`/api/home/charts/${encodeURIComponent(id)}/tracks`),
    };
  }



  /** A round artist card that plays that artist's top songs. */
  function createArtistCard(artist) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "artist-card";
    card.setAttribute("aria-label", `Open ${artist.name}`);
    const art = document.createElement("span");
    art.className = "artist-card-art";
    const artworkUrl = helpers.getArtworkUrl({ artworkUrl: artist.artworkUrl });
    if (artworkUrl) {
      art.append(helpers.createArtworkImage(artworkUrl, ""));
    } else {
      art.textContent = artist.name.slice(0, 1).toUpperCase();
    }
    const name = document.createElement("span");
    name.className = "artist-card-name";
    name.textContent = artist.name;
    card.append(art, name);
    card.addEventListener("click", () => open({
      eyebrow: "Artist",
      title: artist.name,
      description: "Top songs on YouTube Music",
      cover: "round",
      artworkUrl: artist.artworkUrl,
      load: () => fetchTracks(`/api/home/artist-mix?name=${encodeURIComponent(artist.name)}`),
    }));
    return card;
  }

  function renderArtists(artists) {
    const shelf = el("shelfArtists");
    const carousel = el("carouselArtists");
    carousel.replaceChildren(...artists.map(createArtistCard));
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
      ariaLabel: `Open the ${mood.title} mix`,
      onPlay: () => open({
        eyebrow: "Mood",
        title: mood.title,
        description: "A fresh mix from YouTube Music",
        color: mood.color,
        cover: "tile",
        load: () => fetchTracks(`/api/home/moods/${encodeURIComponent(mood.id)}/tracks`),
      }),
    })));
    el("shelfMoods").style.display = moods.length ? "flex" : "none";
    updateTiers();
  }

  const GENRE_COLORS = ["#123A4A", "#4A1E36", "#1E3A2E", "#3A2E12", "#2A1E4A", "#1E2A4A", "#401818", "#2E2E14"];

  function renderGenreCharts(tiles) {
    el("genreChartGrid").replaceChildren(...tiles.map((tile, index) => createTile({
      title: tile.title.replace(/^Top Weekly (Videos|Songs)\s*/i, "") || tile.title,
      color: GENRE_COLORS[index % GENRE_COLORS.length],
      ariaLabel: `Open the ${tile.title} chart`,
      onPlay: () => open(chartCollection(tile.id, tile.title.replace(/^Top Weekly (Videos|Songs)\s*/i, "") || tile.title, GENRE_COLORS[index % GENRE_COLORS.length])),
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
    createArtistCard,
    createMixCard,
    createMixCover,
    mixCollection,
    mixColor,
    getMixes: () => currentMixes,
    playCollection,
    renderQuickPicks,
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
