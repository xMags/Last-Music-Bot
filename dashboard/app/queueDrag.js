// Drag and drop for the queue list. Rows the user added can be dragged; the
// autoplay picks at the end can't, and nothing can be dropped below them.
// The up/down buttons stay for keyboards and touch screens, where native
// drag and drop isn't available.

export function createQueueDrag({ list, moveTrack }) {
  let dragged = null;

  function rowFrom(target) {
    const row = target instanceof Element ? target.closest(".queue-row") : null;
    return row && list.contains(row) ? row : null;
  }

  function clearMarkers() {
    for (const row of list.querySelectorAll(".drop-before, .drop-after")) {
      row.classList.remove("drop-before", "drop-after");
    }
  }

  /** The queue position a drop on `row` lands at, or null if it can't land there. */
  function dropIndex(row, clientY) {
    if (!dragged || row.dataset.draggableRow !== "true") return null;
    const rect = row.getBoundingClientRect();
    const after = clientY > rect.top + rect.height / 2;
    const from = Number(dragged.dataset.index);
    let to = Number(row.dataset.index) + (after ? 1 : 0);
    if (to > from) to -= 1;
    return { to, after };
  }

  list.addEventListener("dragstart", (event) => {
    const row = rowFrom(event.target);
    if (!row || row.dataset.draggableRow !== "true") {
      event.preventDefault();
      return;
    }
    dragged = row;
    row.classList.add("is-dragging");
    event.dataTransfer.effectAllowed = "move";
    // Firefox only starts a drag when some data is set.
    event.dataTransfer.setData("text/plain", row.dataset.index ?? "");
  });

  list.addEventListener("dragover", (event) => {
    const row = rowFrom(event.target);
    if (!row) return;
    const target = dropIndex(row, event.clientY);
    clearMarkers();
    if (!target) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (row !== dragged) row.classList.add(target.after ? "drop-after" : "drop-before");
  });

  list.addEventListener("dragleave", (event) => {
    if (!list.contains(event.relatedTarget)) clearMarkers();
  });

  list.addEventListener("drop", (event) => {
    const row = rowFrom(event.target);
    const target = row ? dropIndex(row, event.clientY) : null;
    const source = dragged;
    clearMarkers();
    if (!target || !source) return;
    event.preventDefault();
    const from = Number(source.dataset.index);
    if (target.to === from) return;
    void moveTrack(from, target.to, source.dataset.encodedTrack ?? "");
  });

  list.addEventListener("dragend", () => {
    dragged?.classList.remove("is-dragging");
    dragged = null;
    clearMarkers();
  });
}
