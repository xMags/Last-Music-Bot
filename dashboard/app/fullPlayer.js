// The phone's full-screen player, opened from the mini player. It owns no
// playback logic: every button forwards to the player bar's own control, so
// there is one source of truth, and render() mirrors their state.
//
// Closing: the chevron, Escape, a downward swipe, or the phone's back button
// (opening pushes one history entry so Back closes the sheet, not the page).

const PLAY_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l10.9-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14z"></path></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4.5" width="4" height="15" rx="1.2"></rect><rect x="14" y="4.5" width="4" height="15" rx="1.2"></rect></svg>';
const SWIPE_CLOSE_PX = 110;

/**
 * @param {object} options
 * @param {object} options.controls The player bar buttons to forward to:
 *   playPause, previous, next, shuffle, repeat, like.
 * @param {object} options.helpers getArtworkUrl, displayTrack, formatDuration,
 *   createArtworkImage, getTrackKey, createAmbientBackdrop.
 * @param {object} options.callbacks seekTo(ms), openPanel("queue" | "lyrics"),
 *   openTrackMenu(anchor, track), describeContext(payload) -> { label, value }.
 */
export function createFullPlayer({ controls, helpers, callbacks }) {
  const el = (id) => document.getElementById(id);
  const root = el("fullPlayer");
  const sheet = root.querySelector(".full-player-sheet");
  const art = el("fullPlayerArt");
  const title = el("fullPlayerTitle");
  const artist = el("fullPlayerArtist");
  const contextLabel = el("fullPlayerContextLabel");
  const contextValue = el("fullPlayerContext");
  const like = el("fullPlayerLike");
  const seek = el("fullPlayerSeek");
  const elapsed = el("fullPlayerElapsed");
  const total = el("fullPlayerTotal");
  const play = el("fullPlayerPlay");
  const mirrored = {
    previous: el("fullPlayerPrevious"),
    next: el("fullPlayerNext"),
    shuffle: el("fullPlayerShuffle"),
    repeat: el("fullPlayerRepeat"),
  };
  const backdrop = helpers.createAmbientBackdrop(
    el("fullPlayerBackdrop"),
    (url) => helpers.createArtworkImage(url, "ambient-backdrop-image", "eager"),
  );

  let isOpen = false;
  let pushedHistory = false;
  let returnFocusTo = null;
  let currentTrack = null;
  let shownArtwork;
  // Position clock: the last reported position, advanced locally while playing.
  let clock = { positionMs: 0, at: 0, playing: false, durationMs: 0 };
  let seeking = false;
  let frame = 0;

  function positionNow() {
    const advanced = clock.playing ? clock.positionMs + (performance.now() - clock.at) : clock.positionMs;
    return clock.durationMs ? Math.min(advanced, clock.durationMs) : advanced;
  }

  function paintProgress(positionMs) {
    const durationMs = clock.durationMs;
    const fraction = durationMs ? Math.min(Math.max(positionMs / durationMs, 0), 1) : 0;
    seek.style.setProperty("--fill", `${fraction * 100}%`);
    if (!seeking) seek.value = String(Math.round(positionMs / 1000));
    elapsed.textContent = helpers.formatDuration(positionMs);
  }

  function loop() {
    if (!seeking) paintProgress(positionNow());
    frame = isOpen && clock.playing ? window.requestAnimationFrame(loop) : 0;
  }

  function startLoop() {
    if (!frame && isOpen) frame = window.requestAnimationFrame(loop);
  }

  /** Mirrors the player bar after every state update. */
  function render(payload) {
    const current = payload?.current ?? null;
    currentTrack = current;
    const display = current ? helpers.displayTrack(current) : null;
    title.textContent = display?.title ?? "Nothing playing";
    title.title = current?.title ?? "";
    artist.textContent = display?.artist ?? "Pick something on Home to start";

    const context = callbacks.describeContext(payload);
    contextLabel.textContent = context.label;
    contextValue.textContent = context.value;

    const artworkUrl = current ? helpers.getArtworkUrl(current) : null;
    if (artworkUrl !== shownArtwork) {
      shownArtwork = artworkUrl;
      art.replaceChildren(artworkUrl ? helpers.createArtworkImage(artworkUrl, "full-player-art-image", "eager") : placeholderArt());
    }
    backdrop.show(artworkUrl);

    const isPlaying = Boolean(payload?.playing && !payload?.paused);
    play.innerHTML = isPlaying ? PAUSE_ICON : PLAY_ICON;
    play.setAttribute("aria-label", isPlaying ? "Pause" : "Play");
    play.disabled = controls.playPause.disabled;

    for (const [key, button] of Object.entries(mirrored)) {
      const source = controls[key];
      button.disabled = source.disabled;
      button.title = source.title;
    }
    const repeatMode = controls.repeat.dataset.mode || "off";
    mirrored.repeat.dataset.mode = repeatMode;
    mirrored.repeat.setAttribute("aria-label", controls.repeat.getAttribute("aria-label") || "Repeat");
    mirrored.repeat.setAttribute("aria-pressed", String(repeatMode !== "off"));

    const trackKey = current ? helpers.getTrackKey(current) : "";
    if (trackKey) like.dataset.trackKey = trackKey;
    else delete like.dataset.trackKey;
    like.disabled = !trackKey;

    const durationMs = current && !current.isStream ? Number(current.durationMs) || 0 : 0;
    clock = {
      positionMs: Number(payload?.currentPositionMs) || 0,
      at: performance.now(),
      playing: isPlaying,
      durationMs,
    };
    seek.max = String(Math.max(1, Math.round(durationMs / 1000)));
    seek.disabled = !durationMs || !payload?.connected;
    root.classList.toggle("is-live", Boolean(current?.isStream));
    total.textContent = current?.isStream ? "Live" : helpers.formatDuration(durationMs);
    paintProgress(positionNow());
    startLoop();
  }

  function placeholderArt() {
    const placeholder = document.createElement("div");
    placeholder.className = "full-player-art-placeholder";
    placeholder.textContent = "♪";
    return placeholder;
  }

  function open() {
    if (isOpen) return;
    isOpen = true;
    returnFocusTo = document.activeElement;
    root.classList.remove("hidden");
    document.body.classList.add("full-player-open");
    // Lay out the closed position first, so the slide-up transition runs.
    void root.offsetHeight;
    root.classList.add("is-open");
    try {
      window.history.pushState({ fullPlayer: true }, "");
      pushedHistory = true;
    } catch {
      pushedHistory = false;
    }
    el("fullPlayerClose").focus({ preventScroll: true });
    startLoop();
  }

  /** @param {{ fromHistory?: boolean }} [options] */
  function close({ fromHistory = false } = {}) {
    if (!isOpen) return;
    isOpen = false;
    root.classList.remove("is-open");
    document.body.classList.remove("full-player-open");
    sheet.style.transform = "";
    if (frame) {
      window.cancelAnimationFrame(frame);
      frame = 0;
    }
    window.setTimeout(() => {
      if (!isOpen) root.classList.add("hidden");
    }, 320);
    if (pushedHistory && !fromHistory) {
      pushedHistory = false;
      window.history.back();
    }
    pushedHistory = false;
    returnFocusTo?.focus?.({ preventScroll: true });
    returnFocusTo = null;
  }

  // Forwarding: the player bar's buttons do the work.
  play.addEventListener("click", () => controls.playPause.click());
  for (const [key, button] of Object.entries(mirrored)) {
    button.addEventListener("click", () => controls[key].click());
  }
  like.addEventListener("click", () => controls.like.click());
  el("fullPlayerClose").addEventListener("click", () => close());
  el("fullPlayerMore").addEventListener("click", (event) => {
    event.stopPropagation();
    if (currentTrack) callbacks.openTrackMenu(event.currentTarget, currentTrack);
  });
  el("fullPlayerLyrics").addEventListener("click", () => callbacks.openPanel("lyrics"));
  el("fullPlayerQueue").addEventListener("click", () => callbacks.openPanel("queue"));

  // Seeking: the thumb follows the finger; the jump is sent on release.
  seek.addEventListener("input", () => {
    seeking = true;
    const positionMs = Number(seek.value) * 1000;
    seek.style.setProperty("--fill", `${clock.durationMs ? Math.min(positionMs / clock.durationMs, 1) * 100 : 0}%`);
    elapsed.textContent = helpers.formatDuration(positionMs);
  });
  seek.addEventListener("change", async () => {
    const positionMs = Number(seek.value) * 1000;
    clock = { ...clock, positionMs, at: performance.now() };
    try {
      await callbacks.seekTo(positionMs);
    } finally {
      seeking = false;
    }
  });

  // Back from a Queue or Lyrics sheet lands on this player's own entry
  // ({ fullPlayer: true }) and must leave the player open.
  window.addEventListener("popstate", () => {
    if (isOpen && !window.history.state?.fullPlayer) close({ fromHistory: true });
  });
  // While the song menu is open, Escape closes only the menu, not the player
  // under it. Whichever listener runs first, one of these checks holds: the
  // menu (or sheet) is still visible, or it already closed and prevented the key.
  document.addEventListener("keydown", (event) => {
    // A Queue or Lyrics sheet over the player takes Escape for itself the same way.
    const menuHandledIt = event.defaultPrevented
      || document.querySelector(".track-menu:not(.hidden)") !== null
      || document.querySelector(".player-sheet.is-open") !== null;
    if (isOpen && event.key === "Escape" && !menuHandledIt) {
      event.preventDefault();
      close();
    }
  });

  // Swipe down anywhere but the seek bar to close.
  let swipeStartY = null;
  sheet.addEventListener("touchstart", (event) => {
    if (event.touches.length !== 1 || event.target.closest("input, .full-player-controls")) {
      swipeStartY = null;
      return;
    }
    swipeStartY = event.touches[0].clientY;
    sheet.classList.add("is-dragging");
  }, { passive: true });
  sheet.addEventListener("touchmove", (event) => {
    if (swipeStartY === null) return;
    const dy = Math.max(0, event.touches[0].clientY - swipeStartY);
    sheet.style.transform = `translateY(${dy}px)`;
  }, { passive: true });
  sheet.addEventListener("touchend", (event) => {
    if (swipeStartY === null) return;
    const dy = event.changedTouches[0].clientY - swipeStartY;
    swipeStartY = null;
    sheet.classList.remove("is-dragging");
    if (dy > SWIPE_CLOSE_PX) close();
    else sheet.style.transform = "";
  });

  return { open, close, render, isOpen: () => isOpen };
}
