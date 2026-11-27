// One song menu for every card and row: Play now, Play next, Add to queue,
// Like, Add to playlist. It is a single popover reused for all songs, opened
// from a "More" button or a right-click, and closed by Escape, a click
// elsewhere, scrolling or resizing.

const ICONS = {
  now: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l12-7.5z"></path></svg>',
  next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3 6h11M3 12h11M3 18h7"></path><path d="m16 15 5 3-5 3z" fill="currentColor"></path></svg>',
  queue: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3 6h12M3 12h12M3 18h7M17 15v6M14 18h6"></path></svg>',
  like: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21.2l7.8-7.7 1-1.1a5.5 5.5 0 0 0 0-7.8z"></path></svg>',
  playlist: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>',
};

export const MORE_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"></circle><circle cx="12" cy="12" r="2"></circle><circle cx="19" cy="12" r="2"></circle></svg>';

export function createTrackMenu({ api, isLiked, actions }) {
  const menu = document.createElement("div");
  menu.className = "track-menu hidden";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Song options");
  document.body.append(menu);

  let currentTrack = null;
  let returnFocusTo = null;

  const items = [
    { id: "now", label: "Play now", run: (track) => queue("/api/queue/now", track) },
    { id: "next", label: "Play next", run: (track) => queue("/api/queue/next", track) },
    { id: "queue", label: "Add to queue", run: (track) => queue("/api/queue", track) },
    { id: "like", label: "Like", run: (track) => actions.toggleLike(track) },
    { id: "playlist", label: "Add to playlist", run: (track) => actions.addToPlaylist(track) },
  ];

  async function queue(path, track) {
    await api.postGuildJson(path, { encodedTrack: track.encodedTrack });
    await actions.refreshState();
  }

  for (const item of items) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "track-menu-item";
    button.dataset.action = item.id;
    button.setAttribute("role", "menuitem");
    button.innerHTML = `${ICONS[item.id]}<span></span>`;
    button.querySelector("span").textContent = item.label;
    button.addEventListener("click", async () => {
      const track = currentTrack;
      close();
      if (!track) return;
      try {
        await item.run(track);
      } catch (error) {
        actions.showError(error?.message || "That didn't work. Try again.");
      }
    });
    menu.append(button);
  }

  function position(anchor, point) {
    const rect = point
      ? { left: point.x, right: point.x, top: point.y, bottom: point.y }
      : anchor.getBoundingClientRect();
    menu.style.visibility = "hidden";
    menu.classList.remove("hidden");
    const { width, height } = menu.getBoundingClientRect();
    const margin = 8;
    let left = Math.min(rect.right - width, window.innerWidth - width - margin);
    if (point) left = Math.min(rect.left, window.innerWidth - width - margin);
    left = Math.max(margin, left);
    let top = rect.bottom + 6;
    if (top + height > window.innerHeight - margin) top = Math.max(margin, rect.top - height - 6);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    menu.style.visibility = "";
  }

  function open(anchor, track, point = null) {
    currentTrack = track;
    returnFocusTo = anchor;
    const liked = isLiked(track);
    const likeButton = menu.querySelector('[data-action="like"]');
    likeButton.querySelector("span").textContent = liked ? "Remove from liked" : "Like";
    likeButton.classList.toggle("liked", liked);
    position(anchor, point);
    menu.querySelector(".track-menu-item")?.focus();
  }

  function close() {
    if (menu.classList.contains("hidden")) return;
    menu.classList.add("hidden");
    currentTrack = null;
    returnFocusTo?.focus?.({ preventScroll: true });
    returnFocusTo = null;
  }

  document.addEventListener("click", (event) => {
    if (!menu.contains(event.target) && !event.target.closest?.(".track-more-btn")) close();
  });
  document.addEventListener("keydown", (event) => {
    if (menu.classList.contains("hidden")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const buttons = [...menu.querySelectorAll(".track-menu-item")];
      const index = buttons.indexOf(document.activeElement);
      const step = event.key === "ArrowDown" ? 1 : -1;
      buttons[(index + step + buttons.length) % buttons.length]?.focus();
    }
  });
  window.addEventListener("resize", close, { passive: true });
  document.addEventListener("scroll", close, { passive: true, capture: true });

  /** A "More" button that opens this menu for `track`; also wires right-click on `host`. */
  function createMoreButton(track, host = null) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "track-more-btn";
    button.setAttribute("aria-label", `More options for ${track.title}`);
    button.setAttribute("aria-haspopup", "menu");
    button.innerHTML = MORE_ICON;
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!menu.classList.contains("hidden") && currentTrack === track) {
        close();
        return;
      }
      open(button, track);
    });
    host?.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      open(button, track, { x: event.clientX, y: event.clientY });
    });
    return button;
  }

  return { open, close, createMoreButton };
}
