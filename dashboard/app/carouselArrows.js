// "<" and ">" buttons for the Home shelves. Each shelf's row of cards scrolls
// by about one screen width per press; a button is disabled at its end, and
// both hide when the row fits without scrolling. Shelves added later (charts,
// mixes) get their arrows automatically. Phones hide them and keep swiping.

const ARROW_ICONS = {
  left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"></polyline></svg>',
  right: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>',
};
/** Pixels of slack so a row scrolled to within a rounding error counts as at its end. */
const END_SLACK = 4;

function createArrow(direction, label) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `shelf-arrow shelf-arrow-${direction}`;
  button.setAttribute("aria-label", label);
  button.title = label;
  // Static markup from this file only; nothing outside is inserted here.
  button.innerHTML = ARROW_ICONS[direction];
  return button;
}

function attach(carousel) {
  const shelf = carousel.closest(".home-shelf");
  if (!shelf || carousel.dataset.arrows === "true") return;
  carousel.dataset.arrows = "true";

  const group = document.createElement("div");
  group.className = "shelf-arrows";
  const back = createArrow("left", "Scroll left");
  const forward = createArrow("right", "Scroll right");
  group.append(back, forward);

  const header = shelf.querySelector(":scope > .shelf-header");
  if (header) {
    const action = header.querySelector(":scope > button");
    header.insertBefore(group, action ?? null);
  } else {
    shelf.classList.add("has-floating-arrows");
    shelf.prepend(group);
  }

  const update = () => {
    const maxScroll = carousel.scrollWidth - carousel.clientWidth;
    const scrollable = maxScroll > END_SLACK;
    group.classList.toggle("is-hidden", !scrollable);
    back.disabled = !scrollable || carousel.scrollLeft <= END_SLACK;
    forward.disabled = !scrollable || carousel.scrollLeft >= maxScroll - END_SLACK;
  };
  // Moves by whole cards, so the row always stops with a card at its left edge.
  const page = (direction) => {
    const cards = carousel.children;
    const stride = cards.length > 1 ? cards[1].offsetLeft - cards[0].offsetLeft : 0;
    if (stride <= 0) {
      carousel.scrollBy({ left: direction * carousel.clientWidth * 0.9, behavior: "smooth" });
      return;
    }
    // Rows bleed into the page padding, so only the space between the paddings counts.
    const style = getComputedStyle(carousel);
    const visible = carousel.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const perPage = Math.max(1, Math.floor((visible + END_SLACK) / stride));
    const current = Math.round(carousel.scrollLeft / stride);
    const maxScroll = carousel.scrollWidth - carousel.clientWidth;
    const target = Math.min(Math.max((current + direction * perPage) * stride, 0), maxScroll);
    carousel.scrollTo({ left: target, behavior: "smooth" });
  };

  back.addEventListener("click", () => page(-1));
  forward.addEventListener("click", () => page(1));
  carousel.addEventListener("scroll", update, { passive: true });
  new ResizeObserver(update).observe(carousel);
  new MutationObserver(update).observe(carousel, { childList: true });
  update();
}

/** Adds arrows to every shelf under `root`, now and whenever shelves are added. */
export function installCarouselArrows(root) {
  if (!root) return;
  const scan = () => root.querySelectorAll(".home-shelf .shelf-carousel").forEach(attach);
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      scan();
    });
  }).observe(root, { childList: true, subtree: true });
  scan();
}
