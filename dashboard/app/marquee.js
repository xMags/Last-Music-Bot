// One-line text that scrolls like a train when it does not fit: the text runs
// left, followed by a second copy, and loops without a jump. Used for the song
// playing now (titles and artists); lists keep a plain ellipsis.
//
// The element keeps its own text, so code can go on setting textContent. The
// second copy is a ::after showing data-marquee-text, and the scroll animates
// text-indent (which moves the whole line, copy included) over a distance this
// module measures. It re-measures when the text or the element's width changes.

const GAP_PX = 48;
const SPEED_PX_PER_S = 32;
const MIN_DURATION_S = 6;

const tracked = new Set();
// The text and width each element was last measured at. State updates re-set
// the same text every couple of seconds; re-measuring then would restart the
// scroll from the beginning each time.
const measured = new WeakMap();
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

function update(element, { force = false } = {}) {
  const text = element.textContent ?? "";
  const width = element.clientWidth;
  const last = measured.get(element);
  if (!force && last && last.text === text && last.width === width) return;
  measured.set(element, { text, width });
  // Measure without the marquee, so the copy does not count towards the width.
  element.classList.remove("is-marquee");
  const overflows = text.trim() !== "" && element.scrollWidth > element.clientWidth + 1;
  if (!overflows || reducedMotion.matches) {
    element.removeAttribute("data-marquee-text");
    return;
  }
  const distance = element.scrollWidth + GAP_PX;
  element.dataset.marqueeText = text;
  element.style.setProperty("--marquee-distance", `${distance}px`);
  element.style.setProperty("--marquee-gap", `${GAP_PX}px`);
  // Scrolling takes 80% of each loop; the first 20% holds the start still.
  element.style.setProperty("--marquee-duration", `${Math.max(MIN_DURATION_S, distance / SPEED_PX_PER_S / 0.8)}s`);
  element.classList.add("is-marquee");
}

const resizeObserver = new ResizeObserver((entries) => {
  for (const entry of entries) update(entry.target);
});
const textObserver = new MutationObserver((records) => {
  const changed = new Set(records.map((record) => (record.target.nodeType === Node.TEXT_NODE ? record.target.parentElement : record.target)));
  for (const element of changed) {
    const owner = element?.closest?.("[data-marquee]");
    if (owner && tracked.has(owner)) update(owner);
  }
});
reducedMotion.addEventListener("change", () => tracked.forEach((element) => update(element, { force: true })));

/** Makes `element` a one-line marquee. Safe to call once per element. */
export function marquee(element) {
  if (!element || tracked.has(element)) return;
  tracked.add(element);
  element.dataset.marquee = "";
  resizeObserver.observe(element);
  // childList and characterData only: the attributes this module sets never retrigger it.
  textObserver.observe(element, { childList: true, characterData: true, subtree: true });
  update(element);
}
