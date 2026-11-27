// A blurred copy of a song's artwork behind a surface (the Home hero, the
// right panel), so the page takes on the colours of what is playing. The image
// fades in only once it has loaded, so a slow or broken URL never flashes.

/**
 * @param {HTMLElement} container The backdrop element; CSS sizes and blurs it.
 * @param {(url: string) => HTMLImageElement} createImage Builds the <img>.
 */
export function createAmbientBackdrop(container, createImage) {
  let shownUrl;

  return {
    /** Shows `url`, or clears the backdrop when it is empty. */
    show(url) {
      const next = url || null;
      if (next === shownUrl) return;
      shownUrl = next;
      container.classList.remove("is-ready");
      if (!next) {
        container.replaceChildren();
        return;
      }
      const image = createImage(next);
      image.addEventListener("load", () => {
        if (shownUrl === next) container.classList.add("is-ready");
      }, { once: true });
      image.addEventListener("error", () => {
        if (shownUrl === next) container.classList.remove("is-ready");
      }, { once: true });
      container.replaceChildren(image);
    },
  };
}
