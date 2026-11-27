// Applies the user's Theme setting. The server stores it; a copy is kept in
// this browser only so the page opens in the right theme before the settings
// request returns. Storage can be unavailable (private windows, blocked site
// data), so every access is guarded and the page works without it.

const THEMES = new Set(["dark", "midnight", "amoled"]);
const STORAGE_KEY = "lm-theme";

export function applyTheme(theme) {
  const value = THEMES.has(theme) ? theme : "dark";
  document.documentElement.dataset.theme = value;
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // Not persisted in this browser; the server copy still applies on load.
  }
}

export function restoreCachedTheme() {
  try {
    const cached = localStorage.getItem(STORAGE_KEY);
    if (THEMES.has(cached)) {
      document.documentElement.dataset.theme = cached;
    }
  } catch {
    // Fall back to the default theme until settings load.
  }
}
