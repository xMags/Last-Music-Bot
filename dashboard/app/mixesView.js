// The Mixes page: every auto mix as a card. A card opens the mix on the
// collection page (collectionView.js). Mixes come from Home's last load, or
// are fetched when the page is opened directly.

export function createMixesView({ api, homeExtras, helpers, callbacks }) {
  const root = document.getElementById("viewMixes");
  const grid = document.getElementById("mixesGrid");

  async function loadMixes() {
    const known = homeExtras.getMixes();
    if (known.length) return known;
    const data = await api.fetchJson("/api/home/suggestions");
    const mixes = Array.isArray(data?.mixes) ? data.mixes : [];
    homeExtras.renderMixes(mixes);
    return mixes;
  }

  return {
    async open() {
      let mixes = [];
      try {
        mixes = await loadMixes();
      } catch (error) {
        callbacks.showError(error?.message || "Couldn't load your mixes.");
      }
      grid.replaceChildren(
        ...(mixes.length
          ? mixes.map((mix) => homeExtras.createMixCard(mix))
          : [helpers.createEmptyState("Play some music and your mixes will show up here tomorrow.", "grid-column: 1 / -1;")]),
      );
      root.closest(".scroll-area")?.scrollTo({ top: 0 });
    },
  };
}
