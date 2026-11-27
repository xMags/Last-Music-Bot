// The Mixes page: every auto mix as a card, and one mix opened as a track
// list with Play and Shuffle. Mixes come from Home's last load, or are fetched
// when the page is opened directly.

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
  const ms = tracks.reduce((sum, track) => sum + (Number(track.durationMs) || 0), 0);
  const minutes = Math.round(ms / 60_000);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}

export function createMixesView({ api, homeExtras, helpers, callbacks }) {
  const root = document.getElementById("viewMixes");
  const grid = document.getElementById("mixesGrid");
  const detail = document.getElementById("mixDetail");
  let openMixId = null;

  async function loadMixes() {
    const known = homeExtras.getMixes();
    if (known.length) return known;
    const data = await api.fetchJson("/api/home/suggestions");
    const mixes = Array.isArray(data?.mixes) ? data.mixes : [];
    homeExtras.renderMixes(mixes);
    return mixes;
  }

  function play(mix, tracks) {
    return homeExtras.playCollection(tracks.map((track) => track.encodedTrack), mix.title);
  }

  function renderGrid(mixes) {
    detail.classList.add("hidden");
    grid.classList.remove("hidden");
    grid.replaceChildren(
      ...(mixes.length
        ? mixes.map((mix) => homeExtras.createMixCard(mix))
        : [helpers.createEmptyState("Play some music and your mixes will show up here tomorrow.", "grid-column: 1 / -1;")]),
    );
  }

  function trackRow(mix, track, index) {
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

    // Plays the mix from this song on.
    const start = () => play(mix, mix.tracks.slice(index));
    row.addEventListener("click", (event) => {
      if (event.target instanceof Element && event.target.closest(".track-more-btn")) return;
      void start();
    });
    row.addEventListener("keydown", (event) => {
      if (event.target === row && event.key === "Enter") void start();
    });
    return row;
  }

  function renderDetail(mix) {
    grid.classList.add("hidden");
    detail.classList.remove("hidden");

    const back = document.createElement("button");
    back.type = "button";
    back.className = "mix-back";
    back.innerHTML = `${BACK_ICON}<span>All mixes</span>`;
    back.addEventListener("click", () => {
      openMixId = null;
      void show();
    });

    const hero = document.createElement("div");
    hero.className = "mix-hero";
    hero.style.setProperty("--mix-color", homeExtras.mixColor(mix));
    const cover = homeExtras.createMixCover(mix, "mix-hero-cover");
    const info = document.createElement("div");
    info.className = "mix-hero-info";
    const eyebrow = document.createElement("span");
    eyebrow.className = "mix-hero-eyebrow";
    eyebrow.textContent = "Auto mix · updated daily";
    const title = document.createElement("h2");
    title.className = "mix-hero-title";
    title.textContent = mix.title;
    const description = document.createElement("p");
    description.className = "mix-hero-desc";
    description.textContent = mix.description || "";
    const meta = document.createElement("p");
    meta.className = "mix-hero-meta";
    meta.textContent = `${mix.tracks.length} songs · ${totalMinutes(mix.tracks)}`;
    const actions = document.createElement("div");
    actions.className = "mix-hero-actions";
    const playButton = document.createElement("button");
    playButton.type = "button";
    playButton.className = "accent-btn mix-play";
    playButton.innerHTML = `${PLAY_ICON}<span>Play</span>`;
    playButton.addEventListener("click", () => play(mix, mix.tracks));
    const shuffleButton = document.createElement("button");
    shuffleButton.type = "button";
    shuffleButton.className = "mix-shuffle";
    shuffleButton.innerHTML = `${SHUFFLE_ICON}<span>Shuffle</span>`;
    shuffleButton.addEventListener("click", () => play(mix, shuffled(mix.tracks)));
    actions.append(playButton, shuffleButton);
    info.append(eyebrow, title, description, meta, actions);
    hero.append(cover, info);

    const list = document.createElement("ol");
    list.className = "mix-track-list";
    list.append(...mix.tracks.map((track, index) => trackRow(mix, track, index)));

    detail.replaceChildren(back, hero, list);
  }

  async function show() {
    let mixes = [];
    try {
      mixes = await loadMixes();
    } catch (error) {
      callbacks.showError(error?.message || "Couldn't load your mixes.");
    }
    const mix = openMixId ? mixes.find((candidate) => candidate.id === openMixId) : null;
    if (mix) renderDetail(mix);
    else renderGrid(mixes);
    root.closest(".scroll-area")?.scrollTo({ top: 0 });
  }

  return {
    /** Shows every mix, or one mix when `mixId` is given. */
    open(mixId = null) {
      openMixId = mixId;
      return show();
    },
  };
}
