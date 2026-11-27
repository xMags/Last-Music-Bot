// The detail page for anything that holds songs: an auto mix, a chart, an
// artist, a mood, a genre chart, or a Home shelf's "See all". It shows a hero
// (cover, title, description, Play and Shuffle) and the song list; clicking a
// song plays the collection from that song.
//
// open(collection) takes:
//   { eyebrow, title, description?, color?, cover: "mix" | "collage" | "round" | "tile",
//     mix?, artworkUrl?, tracks? | load?: () => Promise<track[]> }

const PLAY_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l12-7.5z"></path></svg>';
const SHUFFLE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 3 21 3 21 8"></polyline><line x1="4" y1="20" x2="21" y2="3"></line><polyline points="21 16 21 21 16 21"></polyline><line x1="15" y1="15" x2="21" y2="21"></line><line x1="4" y1="4" x2="9" y2="9"></line></svg>';
const BACK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"></polyline></svg>';

function shuffled(list) {
  const copy = [...list];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

function totalMinutes(tracks) {
  const minutes = Math.round(tracks.reduce((sum, track) => sum + (Number(track.durationMs) || 0), 0) / 60_000);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

export function createCollectionView({ homeExtras, helpers, callbacks }) {
  const root = document.getElementById("collectionPage");
  let openId = 0;

  function play(collection, tracks) {
    return homeExtras.playCollection(tracks.map((track) => track.encodedTrack), collection.title);
  }

  function cover(collection, tracks) {
    if (collection.cover === "mix" && collection.mix) {
      return homeExtras.createMixCover({ ...collection.mix, tracks }, "collection-cover");
    }
    const element = document.createElement("div");
    element.className = `collection-cover is-${collection.cover || "collage"}`;
    if (collection.color) element.style.setProperty("--collection-color", collection.color);
    if (collection.cover === "tile") {
      const name = document.createElement("span");
      name.className = "collection-cover-name";
      name.textContent = collection.title;
      element.append(name);
      return element;
    }
    const urls = collection.cover === "round" && collection.artworkUrl
      ? [collection.artworkUrl]
      : tracks.map((track) => helpers.getArtworkUrl(track));
    const safe = urls.map((url) => helpers.getArtworkUrl({ artworkUrl: url })).filter(Boolean);
    const picked = [...new Set(safe)].slice(0, collection.cover === "round" ? 1 : 4);
    if (picked.length === 4) element.classList.add("is-mosaic");
    for (const url of picked.length === 4 ? picked : picked.slice(0, 1)) element.append(helpers.createArtworkImage(url, ""));
    return element;
  }

  function trackRow(collection, tracks, track, index) {
    const row = document.createElement("li");
    row.className = "mix-track";
    row.tabIndex = 0;
    const shown = helpers.displayTrack(track);
    const number = document.createElement("span");
    number.className = "mix-track-index";
    number.textContent = String(index + 1);
    const art = document.createElement("span");
    art.className = "mix-track-art";
    const artworkUrl = helpers.getArtworkUrl(track);
    if (artworkUrl) art.append(helpers.createArtworkImage(artworkUrl, ""));
    const text = document.createElement("span");
    text.className = "mix-track-text";
    const title = document.createElement("span");
    title.className = "mix-track-title";
    title.textContent = shown.title;
    title.title = track.title;
    const artist = document.createElement("span");
    artist.className = "mix-track-artist";
    artist.textContent = shown.artist;
    text.append(title, artist);
    const duration = document.createElement("span");
    duration.className = "mix-track-duration";
    duration.textContent = helpers.formatDuration(track.durationMs);
    row.append(number, art, text, duration, helpers.createTrackMoreButton(helpers.normalizeTrack(track), row));
    const start = () => play(collection, tracks.slice(index));
    row.addEventListener("click", (event) => {
      if (event.target instanceof Element && event.target.closest(".track-more-btn")) return;
      void start();
    });
    row.addEventListener("keydown", (event) => {
      if (event.target === row && event.key === "Enter") void start();
    });
    return row;
  }

  function render(collection, tracks, state) {
    const back = document.createElement("button");
    back.type = "button";
    back.className = "mix-back";
    back.innerHTML = `${BACK_ICON}<span>Back</span>`;
    back.addEventListener("click", () => callbacks.back());

    const hero = document.createElement("div");
    hero.className = "mix-hero";
    hero.style.setProperty("--mix-color", collection.color || "var(--accent)");
    const info = document.createElement("div");
    info.className = "mix-hero-info";
    const eyebrow = document.createElement("span");
    eyebrow.className = "mix-hero-eyebrow";
    eyebrow.textContent = collection.eyebrow || "";
    const title = document.createElement("h2");
    title.className = "mix-hero-title";
    title.textContent = collection.title;
    const description = document.createElement("p");
    description.className = "mix-hero-desc";
    description.textContent = collection.description || "";
    const meta = document.createElement("p");
    meta.className = "mix-hero-meta";
    meta.textContent = state === "ready" ? `${tracks.length} songs · ${totalMinutes(tracks)}` : "";
    const actions = document.createElement("div");
    actions.className = "mix-hero-actions";
    const playButton = document.createElement("button");
    playButton.type = "button";
    playButton.className = "accent-btn mix-play";
    playButton.innerHTML = `${PLAY_ICON}<span>Play</span>`;
    playButton.disabled = !tracks.length;
    playButton.addEventListener("click", () => play(collection, tracks));
    const shuffleButton = document.createElement("button");
    shuffleButton.type = "button";
    shuffleButton.className = "mix-shuffle";
    shuffleButton.innerHTML = `${SHUFFLE_ICON}<span>Shuffle</span>`;
    shuffleButton.disabled = !tracks.length;
    shuffleButton.addEventListener("click", () => play(collection, shuffled(tracks)));
    actions.append(playButton, shuffleButton);
    info.append(eyebrow, title, description, meta, actions);
    const heroCover = cover(collection, tracks);
    heroCover.classList.add("mix-hero-cover");
    hero.append(heroCover, info);

    let body;
    if (state === "loading") {
      body = helpers.createEmptyState("Loading songs…");
    } else if (state === "error") {
      body = helpers.createEmptyState("Couldn't load these songs. Try again in a moment.");
    } else if (!tracks.length) {
      body = helpers.createEmptyState("Nothing here yet.");
    } else {
      body = document.createElement("ol");
      body.className = "mix-track-list";
      body.append(...tracks.map((track, index) => trackRow(collection, tracks, track, index)));
    }
    root.replaceChildren(back, hero, body);
  }

  return {
    async open(collection) {
      const id = ++openId;
      root.closest(".scroll-area")?.scrollTo({ top: 0 });
      if (Array.isArray(collection.tracks)) {
        render(collection, collection.tracks, "ready");
        return;
      }
      render(collection, [], "loading");
      try {
        const tracks = await collection.load();
        if (id === openId) render(collection, Array.isArray(tracks) ? tracks : [], "ready");
      } catch (error) {
        if (id !== openId) return;
        render(collection, [], "error");
        callbacks.showError(error?.message || "Couldn't load these songs.");
      }
    },
  };
}
