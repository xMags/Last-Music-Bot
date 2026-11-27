// The "Import YouTube playlist" dialog on the Playlists page. It only posts the
// link; the server checks it, loads the playlist and creates or updates the
// linked local playlist.

function buildImportSummary(result) {
  const imported = Number(result?.summary?.importedTracks || 0);
  const appended = Number(result?.summary?.appendedTracks || 0);
  const skipped = Number(result?.summary?.skippedUnresolvable || 0);

  if (!result?.created && appended === 0 && skipped === 0) {
    return "Playlist is already up to date.";
  }

  const primary = !result?.created && appended > 0
    ? `Added ${appended} new song${appended === 1 ? "" : "s"}`
    : `Imported ${imported} song${imported === 1 ? "" : "s"}`;

  return skipped > 0 ? `${primary}, skipped ${skipped} unavailable.` : `${primary}.`;
}

export function createYouTubeImport({ api, callbacks }) {
  const elements = {
    openButton: document.getElementById("importYouTubePlaylistBtn"),
    overlay: document.getElementById("youtubeImportOverlay"),
    form: document.getElementById("youtubeImportForm"),
    input: document.getElementById("youtubeImportUrl"),
    status: document.getElementById("youtubeImportStatus"),
    submit: document.getElementById("youtubeImportSubmit"),
    cancel: document.getElementById("youtubeImportCancel"),
    close: document.getElementById("youtubeImportClose"),
  };
  let busy = false;

  function setStatus(message = "", isError = false) {
    elements.status.textContent = message;
    elements.status.classList.toggle("error", isError);
  }

  function setBusy(isBusy) {
    busy = isBusy;
    elements.input.disabled = isBusy;
    elements.submit.disabled = isBusy;
    elements.cancel.disabled = isBusy;
    elements.close.disabled = isBusy;
  }

  function open() {
    elements.form.reset();
    setBusy(false);
    setStatus("");
    elements.overlay.classList.remove("hidden");
    elements.input.focus();
  }

  function close() {
    if (busy) return;
    elements.overlay.classList.add("hidden");
    elements.form.reset();
    setStatus("");
  }

  async function submit(event) {
    event.preventDefault();
    const url = elements.input.value.trim();
    if (!url) {
      setStatus("Paste a YouTube playlist link first.", true);
      return;
    }

    setBusy(true);
    setStatus("Importing. Large playlists can take a few seconds.");
    try {
      const result = await api.postJson("/api/playlists/import/youtube", { url });
      setBusy(false);
      close();
      callbacks.setPlaylistImportNotice(buildImportSummary(result), false);
      await callbacks.afterImport(result);
    } catch (error) {
      setBusy(false);
      setStatus(error?.message || "Couldn't import that playlist. Try again.", true);
    }
  }

  function bindEvents() {
    if (!elements.openButton || !elements.overlay) return;
    elements.openButton.addEventListener("click", open);
    elements.close.addEventListener("click", close);
    elements.cancel.addEventListener("click", close);
    elements.form.addEventListener("submit", submit);
    elements.overlay.addEventListener("click", (event) => {
      if (event.target === elements.overlay) close();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !elements.overlay.classList.contains("hidden")) close();
    });
  }

  return { bindEvents };
}
