// The Lyrics tab of the right panel. Lyrics are fetched once per song, only
// while the tab is open. Synced lyrics follow playback: the position from the
// last state update is advanced locally between updates, the current line is
// lit and kept in view (unless the listener scrolled away a moment ago), and
// clicking a line seeks there.

const MANUAL_SCROLL_HOLD_MS = 4_000;

/** Index of the last line starting at or before `positionMs`, or -1. */
export function activeLineIndex(lines, positionMs) {
  let low = 0;
  let high = lines.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (lines[middle].timeMs <= positionMs) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

export function createLyricsPanel({ api, body, callbacks }) {
  let visible = false;
  let trackKey = null;
  let lyrics = null;
  let lineElements = [];
  let activeIndex = -1;
  let clock = { positionMs: 0, at: 0, playing: false };
  let frame = 0;
  let lastManualScrollAt = -Infinity;
  let requestId = 0;

  const message = (text, className = "lyrics-message") => {
    const element = document.createElement("p");
    element.className = className;
    element.textContent = text;
    body.replaceChildren(element);
    lineElements = [];
  };

  function render() {
    activeIndex = -1;
    if (!lyrics) {
      message("No lyrics are available for this song yet.");
      return;
    }
    if (lyrics.instrumental && !lyrics.synced && !lyrics.plain) {
      message("This one's instrumental, so there are no words to follow.");
      return;
    }
    const credit = document.createElement("p");
    credit.className = "lyrics-credit";
    credit.textContent = "Lyrics from LRCLIB";

    if (lyrics.synced?.length) {
      lineElements = lyrics.synced.map((line) => {
        const element = document.createElement("button");
        element.type = "button";
        element.className = line.text ? "lyrics-line" : "lyrics-line is-pause";
        element.textContent = line.text || "♪";
        element.addEventListener("click", () => callbacks.seekTo(line.timeMs));
        return element;
      });
      const list = document.createElement("div");
      list.className = "lyrics-lines is-synced";
      list.append(...lineElements);
      body.replaceChildren(list, credit);
      tick();
      return;
    }

    lineElements = [];
    const list = document.createElement("div");
    list.className = "lyrics-lines";
    for (const text of String(lyrics.plain || "").split(/\r?\n/)) {
      const element = document.createElement("p");
      element.className = text.trim() ? "lyrics-line is-static" : "lyrics-gap";
      element.textContent = text;
      list.append(element);
    }
    body.replaceChildren(list, credit);
  }

  async function load(key) {
    const id = ++requestId;
    message("Finding lyrics…");
    try {
      const data = await api.fetchGuildJson("/api/lyrics");
      if (id !== requestId) return;
      // The song may have changed while the request ran; keep the answer only for this one.
      if (data?.trackKey !== key) {
        trackKey = null;
        return;
      }
      lyrics = data.lyrics ?? null;
      render();
    } catch {
      if (id !== requestId) return;
      trackKey = null;
      message("Couldn't load lyrics right now. Try again in a moment.");
    }
  }

  function currentPosition() {
    return clock.playing ? clock.positionMs + (performance.now() - clock.at) : clock.positionMs;
  }

  function tick() {
    if (!lineElements.length || !lyrics?.synced) return;
    const index = activeLineIndex(lyrics.synced, currentPosition() + 250);
    if (index === activeIndex) return;
    lineElements[activeIndex]?.classList.remove("is-active");
    activeIndex = index;
    const element = lineElements[index];
    if (!element) return;
    element.classList.add("is-active");
    if (performance.now() - lastManualScrollAt > MANUAL_SCROLL_HOLD_MS) {
      element.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }

  function loop() {
    tick();
    frame = visible ? window.requestAnimationFrame(loop) : 0;
  }

  body.addEventListener("wheel", () => { lastManualScrollAt = performance.now(); }, { passive: true });
  body.addEventListener("touchmove", () => { lastManualScrollAt = performance.now(); }, { passive: true });

  return {
    /** Called with every player state update. */
    update(state) {
      const current = state?.current ?? null;
      clock = {
        positionMs: Number(state?.currentPositionMs) || 0,
        at: performance.now(),
        playing: Boolean(state?.playing && !state?.paused),
      };
      const key = current ? current.identifier || current.encodedTrack : null;
      if (key === trackKey) return;
      trackKey = key;
      lyrics = null;
      requestId += 1;
      if (!key) {
        message("Play a song to see its lyrics.");
        return;
      }
      if (visible) void load(key);
      else body.replaceChildren();
    },
    setVisible(isVisible) {
      visible = isVisible;
      if (visible) {
        // Load now if the song changed while the tab was hidden.
        if (trackKey && !body.childElementCount) void load(trackKey);
        if (!frame) frame = window.requestAnimationFrame(loop);
      } else if (frame) {
        window.cancelAnimationFrame(frame);
        frame = 0;
      }
    },
  };
}
