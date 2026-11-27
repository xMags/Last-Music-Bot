// The phone full player's Queue and Lyrics, each a sheet over the player (as
// the Last Music app shows them) instead of the desktop side panel:
//   Queue  — a bottom sheet: "Up next" over "Queue", Clear upcoming, the song
//            playing now, then the upcoming songs with a remove button each.
//   Lyrics — full screen in the song's colours: a collapse arrow, the cover and
//            the song, play/pause, then large lines that follow playback.
//
// Opening a sheet pushes a history entry on top of the full player's, so the
// phone's Back closes the sheet and leaves the player open. Escape, the scrim,
// the collapse arrow and a downward swipe close it too.

const PLAY_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l10.9-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14z"></path></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4.5" width="4" height="15" rx="1.2"></rect><rect x="14" y="4.5" width="4" height="15" rx="1.2"></rect></svg>';
const REMOVE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"></path></svg>';
const SWIPE_CLOSE_PX = 110;
const CLEAR_CONFIRM_MS = 3_000;
const SHEET_CLOSE_MS = 320;

/**
 * @param {object} options
 * @param {object} options.controls playPause: the player bar's play/pause button.
 * @param {object} options.helpers getArtworkUrl, displayTrack, formatDuration,
 *   createArtworkImage, createAmbientBackdrop, createLyricsPanel(body).
 * @param {object} options.callbacks removeAt(index), clearUpcoming().
 */
export function createPlayerSheets({ controls, helpers, callbacks }) {
  const el = (id) => document.getElementById(id);
  const sheets = { queue: el("queueSheet"), lyrics: el("lyricsSheet") };
  const queueBody = el("queueSheetBody");
  const clearButton = el("queueSheetClear");
  const lyricsPlay = el("lyricsSheetPlay");
  const lyricsPanel = helpers.createLyricsPanel(el("lyricsSheetBody"));
  const lyricsBackdrop = helpers.createAmbientBackdrop(
    el("lyricsSheetBackdrop"),
    (url) => helpers.createArtworkImage(url, "ambient-backdrop-image", "eager"),
  );

  let openKind = null;
  let pushedHistory = false;
  let lastPayload = null;
  let clearArmedUntil = 0;
  let clearTimer = 0;
  let lyricsArtwork;

  function render(payload) {
    lastPayload = payload;
    lyricsPanel.update(payload);
    if (openKind === "queue") renderQueue(payload);
    if (openKind === "lyrics") renderLyricsHead(payload);
  }

  function trackRow(track, { index = null, isCurrent = false } = {}) {
    const row = document.createElement("li");
    row.className = isCurrent ? "sheet-queue-row is-current" : "sheet-queue-row";
    const artworkUrl = helpers.getArtworkUrl(track);
    const art = document.createElement("span");
    art.className = "sheet-queue-art";
    if (artworkUrl) art.append(helpers.createArtworkImage(artworkUrl, ""));
    const info = document.createElement("span");
    info.className = "sheet-queue-info";
    const title = document.createElement("span");
    title.className = "sheet-queue-title";
    title.textContent = helpers.displayTrack(track).title;
    const meta = document.createElement("span");
    meta.className = "sheet-queue-meta";
    meta.textContent = helpers.displayTrack(track).artist;
    info.append(title, meta);
    if (track.queueSource === "autoplay") {
      const pill = document.createElement("span");
      pill.className = "queue-source-pill";
      pill.textContent = "Autoplay";
      title.after(pill);
    }
    const duration = document.createElement("span");
    duration.className = "sheet-queue-duration";
    duration.textContent = track.isStream ? "Live" : helpers.formatDuration(track.durationMs);
    row.append(art, info, duration);
    if (index !== null) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "sheet-queue-remove";
      remove.setAttribute("aria-label", `Remove ${title.textContent} from the queue`);
      remove.innerHTML = REMOVE_ICON;
      remove.addEventListener("click", async () => {
        remove.disabled = true;
        await callbacks.removeAt(index);
      });
      row.append(remove);
    }
    return row;
  }

  function label(text) {
    const element = document.createElement("li");
    element.className = "sheet-queue-label";
    element.textContent = text;
    return element;
  }

  function renderQueue(payload) {
    const current = payload?.current ?? null;
    const queue = Array.isArray(payload?.queue) ? payload.queue : [];
    const items = [];
    if (current) items.push(label("Now playing"), trackRow(current, { isCurrent: true }));
    if (queue.length) {
      items.push(label("Next"), ...queue.map((track, index) => trackRow(track, { index })));
    } else {
      const empty = document.createElement("li");
      empty.className = "sheet-queue-empty";
      empty.textContent = "Nothing up next. Add songs from search or Home.";
      items.push(empty);
    }
    queueBody.replaceChildren(...items);
    clearButton.hidden = queue.length === 0;
  }

  function renderLyricsHead(payload) {
    const current = payload?.current ?? null;
    el("lyricsSheetTitle").textContent = current ? helpers.displayTrack(current).title : "Nothing playing";
    el("lyricsSheetArtist").textContent = current ? helpers.displayTrack(current).artist : "";
    const artworkUrl = current ? helpers.getArtworkUrl(current) : null;
    if (artworkUrl !== lyricsArtwork) {
      lyricsArtwork = artworkUrl;
      el("lyricsSheetArt").replaceChildren(...(artworkUrl ? [helpers.createArtworkImage(artworkUrl, "", "eager")] : []));
    }
    lyricsBackdrop.show(artworkUrl);
    const isPlaying = Boolean(payload?.playing && !payload?.paused);
    lyricsPlay.innerHTML = isPlaying ? PAUSE_ICON : PLAY_ICON;
    lyricsPlay.setAttribute("aria-label", isPlaying ? "Pause" : "Play");
    lyricsPlay.disabled = controls.playPause.disabled;
  }

  function open(kind) {
    if (!sheets[kind] || openKind === kind) return;
    // Switching sheets reuses the history entry: history.back() is async, so
    // going back and pushing again could pop the new entry instead.
    const switching = openKind !== null && pushedHistory;
    if (openKind) close({ fromHistory: true, silent: true });
    openKind = kind;
    const sheet = sheets[kind];
    sheet.classList.remove("hidden");
    void sheet.offsetHeight;
    sheet.classList.add("is-open");
    render(lastPayload);
    if (kind === "lyrics") lyricsPanel.setVisible(true);
    try {
      const entry = { fullPlayer: true, sheet: kind };
      if (switching) window.history.replaceState(entry, "");
      else window.history.pushState(entry, "");
      pushedHistory = true;
    } catch {
      pushedHistory = false;
    }
    sheet.querySelector("[data-sheet-focus]")?.focus({ preventScroll: true });
  }

  /** @param {{ fromHistory?: boolean, silent?: boolean }} [options] */
  function close({ fromHistory = false, silent = false } = {}) {
    if (!openKind) return;
    const sheet = sheets[openKind];
    if (openKind === "lyrics") lyricsPanel.setVisible(false);
    openKind = null;
    disarmClear();
    sheet.classList.remove("is-open");
    sheet.querySelector(".player-sheet-surface")?.style.removeProperty("transform");
    window.setTimeout(() => {
      if (!sheet.classList.contains("is-open")) sheet.classList.add("hidden");
    }, silent ? 0 : SHEET_CLOSE_MS);
    if (pushedHistory && !fromHistory) {
      pushedHistory = false;
      window.history.back();
    }
    pushedHistory = false;
  }

  // Clear upcoming empties the queue at once, so a first tap only arms it.
  function disarmClear() {
    clearArmedUntil = 0;
    window.clearTimeout(clearTimer);
    clearButton.textContent = "Clear upcoming";
    clearButton.classList.remove("is-armed");
  }
  clearButton.addEventListener("click", async () => {
    if (Date.now() > clearArmedUntil) {
      clearArmedUntil = Date.now() + CLEAR_CONFIRM_MS;
      clearButton.textContent = "Tap again to clear";
      clearButton.classList.add("is-armed");
      clearTimer = window.setTimeout(disarmClear, CLEAR_CONFIRM_MS);
      return;
    }
    disarmClear();
    await callbacks.clearUpcoming();
  });

  lyricsPlay.addEventListener("click", () => controls.playPause.click());
  document.querySelectorAll("[data-sheet-close]").forEach((button) => {
    button.addEventListener("click", () => close());
  });

  window.addEventListener("popstate", () => {
    if (openKind && window.history.state?.sheet !== openKind) close({ fromHistory: true });
  });
  document.addEventListener("keydown", (event) => {
    if (!openKind || event.key !== "Escape" || event.defaultPrevented) return;
    if (document.querySelector(".track-menu:not(.hidden)")) return;
    event.preventDefault();
    close();
  });

  // Swipe down on a sheet to close it (the lyrics only from their header, so
  // scrolling the lines is never mistaken for a close).
  for (const [kind, sheet] of Object.entries(sheets)) {
    const surface = sheet.querySelector(".player-sheet-surface");
    const handle = kind === "lyrics" ? sheet.querySelector(".lyrics-sheet-head") : surface;
    let startY = null;
    handle.addEventListener("touchstart", (event) => {
      const scroller = event.target.closest(".sheet-queue-list");
      if (event.touches.length !== 1 || event.target.closest("button") || (scroller && scroller.scrollTop > 0)) {
        startY = null;
        return;
      }
      startY = event.touches[0].clientY;
      surface.classList.add("is-dragging");
    }, { passive: true });
    handle.addEventListener("touchmove", (event) => {
      if (startY === null) return;
      surface.style.transform = `translateY(${Math.max(0, event.touches[0].clientY - startY)}px)`;
    }, { passive: true });
    handle.addEventListener("touchend", (event) => {
      if (startY === null) return;
      const dy = event.changedTouches[0].clientY - startY;
      startY = null;
      surface.classList.remove("is-dragging");
      if (dy > SWIPE_CLOSE_PX) close();
      else surface.style.removeProperty("transform");
    });
  }

  return { open, close, render, isOpen: () => openKind !== null };
}
