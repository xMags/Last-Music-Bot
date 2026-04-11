const SPOTIFY_IMPORT_DRAFT_KEY = "lm_spotify_import_draft";

export function clearLegacySessionStorage() {
  localStorage.removeItem("lm_token");
  localStorage.removeItem("lm_user");
}

export function handleUnauthorized() {
  clearLegacySessionStorage();
  window.location.reload();
}

export async function logout() {
  try {
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    });
  } catch {
    // Best-effort logout; the refresh below still clears the session UI.
  }

  clearLegacySessionStorage();
  window.location.reload();
}

export function consumeSpotifyCallbackResult() {
  const params = new URLSearchParams(window.location.search);
  const spotifyState = params.get("spotify");
  if (!spotifyState) {
    return null;
  }

  const encodedMessage = params.get("message");
  params.delete("spotify");
  params.delete("message");

  const nextQuery = params.toString();
  const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ""}${window.location.hash}`;
  window.history.replaceState({}, document.title, nextUrl);

  if (spotifyState === "connected") {
    return {
      isError: false,
      message: "Spotify connected. You can now import playlists you own or collaborate on.",
    };
  }

  return {
    isError: true,
    message: encodedMessage || "Spotify login could not be completed.",
  };
}

export function consumeAuthCallbackResult() {
  const params = new URLSearchParams(window.location.search);
  const authState = params.get("auth");
  if (!authState) {
    return null;
  }

  const message = params.get("message");
  params.delete("auth");
  params.delete("message");

  const nextQuery = params.toString();
  const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ""}${window.location.hash}`;
  window.history.replaceState({}, document.title, nextUrl);

  return {
    isError: authState !== "success",
    message: message || "Discord login could not be completed.",
  };
}

export function loadSpotifyImportDraft() {
  try {
    const raw = sessionStorage.getItem(SPOTIFY_IMPORT_DRAFT_KEY);
    if (!raw) {
      return null;
    }

    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return null;
    }

    return {
      url: typeof parsed.url === "string" ? parsed.url : "",
      reopenAfterConnect: parsed.reopenAfterConnect !== false,
    };
  } catch {
    return null;
  }
}

export function saveSpotifyImportDraft(draft) {
  sessionStorage.setItem(
    SPOTIFY_IMPORT_DRAFT_KEY,
    JSON.stringify({
      url: typeof draft?.url === "string" ? draft.url : "",
      reopenAfterConnect: draft?.reopenAfterConnect !== false,
      updatedAt: new Date().toISOString(),
    }),
  );
}

export function clearSpotifyImportDraft() {
  sessionStorage.removeItem(SPOTIFY_IMPORT_DRAFT_KEY);
}
