// A blurred copy of a song's artwork behind a surface (the whole page, the
// Home hero, the phone's full player), so it takes on the colours of what is
// playing. A new cover loads underneath the old one and cross-fades in only
// once it has loaded, so a song change never flashes to black and a slow or
// broken URL never shows a broken frame.

const FADE_MS = 900;

/**
 * @param {HTMLElement | null} container The backdrop element; CSS sizes and blurs it.
 * @param {(url: string) => HTMLImageElement} createImage Builds the <img>.
 */
export function createAmbientBackdrop(container, createImage) {
  let shownUrl;

  function retireOthers(keep) {
    for (const image of [...container.children]) {
      if (image === keep) continue;
      image.classList.remove("is-current");
      window.setTimeout(() => image.remove(), FADE_MS);
    }
  }

  return {
    /** Shows `url`, or fades the backdrop out when it is empty. */
    show(url) {
      if (!container) return;
      const next = url || null;
      if (next === shownUrl) return;
      shownUrl = next;
      if (!next) {
        container.classList.remove("is-ready");
        retireOthers(null);
        return;
      }
      const image = createImage(next);
      image.addEventListener("load", () => {
        if (shownUrl !== next) {
          image.remove();
          return;
        }
        container.classList.add("is-ready");
        // Next frame, so the new image starts from opacity 0 and fades in.
        window.requestAnimationFrame(() => {
          image.classList.add("is-current");
          retireOthers(image);
        });
      }, { once: true });
      image.addEventListener("error", () => {
        image.remove();
        if (shownUrl === next && !container.querySelector(".is-current")) container.classList.remove("is-ready");
      }, { once: true });
      container.append(image);
    },
  };
}
