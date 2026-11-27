// Tracks whether a settings form differs from what was last loaded or saved,
// and shows that form's save bar only while it does (and briefly after a save,
// to confirm it).

const SAVED_NOTICE_MS = 1_600;

export function createSettingsChanges({ form, bar, serialize }) {
  let saved = serialize();
  let savedNoticeTimer = 0;

  const refresh = () => {
    const changed = serialize() !== saved;
    if (changed) {
      // Editing again replaces the "Saved" confirmation.
      window.clearTimeout(savedNoticeTimer);
      bar.classList.remove("is-saved");
    }
    bar.classList.toggle("is-visible", changed || bar.classList.contains("is-saved"));
  };

  form.addEventListener("input", refresh);
  form.addEventListener("change", refresh);

  return {
    /** The form now matches what is stored, for example after loading. */
    markSaved() {
      saved = serialize();
      window.clearTimeout(savedNoticeTimer);
      bar.classList.remove("is-saved");
      refresh();
    },
    /** After a successful save: shows "Saved" for a moment, then hides the bar. */
    confirmSaved() {
      saved = serialize();
      bar.classList.add("is-saved", "is-visible");
      window.clearTimeout(savedNoticeTimer);
      savedNoticeTimer = window.setTimeout(() => {
        bar.classList.remove("is-saved");
        refresh();
      }, SAVED_NOTICE_MS);
    },
    refresh,
  };
}
