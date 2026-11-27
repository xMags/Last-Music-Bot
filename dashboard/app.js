import {
  clearLegacySessionStorage,
  consumeAuthCallbackResult,
  clearSpotifyImportDraft,
  consumeSpotifyCallbackResult,
  handleUnauthorized,
  loadSpotifyImportDraft,
  logout,
  saveSpotifyImportDraft,
} from "./app/auth.js";
import { createApiClient } from "./app/api.js";
import { chunkTracksForQueueSelection, mergeQueueBatchResults } from "./app/queueSelection.js";
import {
  POLL_INTERVAL_MS,
  buildDiscordAvatarUrl,
  collapseRepeatedPlays,
  createEmptyState,
  displayArtist,
  displayTitle,
  displayTrack,
  formatDuration,
  getInitials,
  getArtworkUrl,
  getTrackKey,
  normalizeTrack,
  resolveDiscordAvatarUrl,
  state,
  timeAgo,
  trackToLibraryPayload,
} from "./app/shared.js";
import { createPlaylistsDomain } from "./app/playlists.js";
import { createYouTubeImport } from "./app/youtubeImport.js";
import { applyTheme, restoreCachedTheme } from "./app/theme.js";
import { createTrackMenu } from "./app/trackMenu.js";
import { createHomeExtras } from "./app/homeExtras.js";
import { createQueueDrag } from "./app/queueDrag.js";
import { installKeyboardShortcuts } from "./app/keyboardShortcuts.js";
import { createSearchSuggest } from "./app/searchSuggest.js";
import { installCarouselArrows } from "./app/carouselArrows.js";
import { createSettingsChanges } from "./app/settingsChanges.js";
import { createMixesView } from "./app/mixesView.js";
import { createCollectionView } from "./app/collectionView.js";
import { createBrowseView } from "./app/browseView.js";
import { createServerView } from "./app/serverView.js";
import { createLyricsPanel } from "./app/lyricsPanel.js";
import { createAmbientBackdrop } from "./app/ambientBackdrop.js";
import { createFullPlayer } from "./app/fullPlayer.js";
import { createPlayerSheets } from "./app/playerSheets.js";
import { enhanceSelects } from "./app/selectMenu.js";
import { marquee } from "./app/marquee.js";
import { makeActivatable } from "./app/activatable.js";

restoreCachedTheme();
// Every dropdown opens the app's own menu instead of the browser's list.
enhanceSelects();
// The song playing now: one line each for title and artist, scrolling when too long.
for (const id of [
  "queueNowTitle", "queueNowMeta",
  "currentTitle", "currentMeta",
  "fullPlayerTitle", "fullPlayerArtist",
  "lyricsSheetTitle", "lyricsSheetArtist",
]) {
  marquee(document.getElementById(id));
}

// ── Boot decision: show login or app ──────────────────────────────────
function setLoginStatus(message = "", isError = false) {
  const statusElement = document.getElementById("loginStatus");
  if (!statusElement) {
    return;
  }

  statusElement.textContent = message;
  statusElement.classList.toggle("hidden", !message);
  statusElement.classList.toggle("error", Boolean(message) && isError);
}

async function checkAuth(authCallbackResult = null) {
  try {
    const res = await fetch("/api/auth/me", {
      credentials: "same-origin",
    });
    const data = await res.json();
    if (!data.authenticated) {
      clearLegacySessionStorage();
      setLoginStatus(authCallbackResult?.message ?? "", Boolean(authCallbackResult?.isError));
      document.getElementById("loginOverlay").classList.remove("hidden");
      document.getElementById("appLayout").classList.add("hidden");
      return false;
    }
    state.user = data.user;
  } catch {
    setLoginStatus(authCallbackResult?.message ?? "", Boolean(authCallbackResult?.isError));
    document.getElementById("loginOverlay").classList.remove("hidden");
    document.getElementById("appLayout").classList.add("hidden");
    return false;
  }

  clearLegacySessionStorage();
  setLoginStatus("");
  document.getElementById("loginOverlay").classList.add("hidden");
  document.getElementById("appLayout").classList.remove("hidden");

  renderUserAvatar(state.user);
  document.getElementById("dropdownUsername").textContent = state.user.displayName || state.user.username;

  return true;
}

// ── Elements ───────────────────────────────────────────────────────────
const elements = {
  albumArt: document.getElementById("albumArt"),
  botDetail: document.getElementById("botDetail"),
  botStatus: document.getElementById("botStatus"),
  playerBar: document.querySelector(".player-bar"),
  toggleConnectionButton: document.getElementById("toggleConnectionButton"),
  currentMeta: document.getElementById("currentMeta"),
  currentTitle: document.getElementById("currentTitle"),
  clearQueueButton: document.getElementById("clearQueueButton"),
  createPlaylistCancel: document.getElementById("createPlaylistCancel"),
  createPlaylistClose: document.getElementById("createPlaylistClose"),
  createPlaylistForm: document.getElementById("createPlaylistForm"),
  createPlaylistInput: document.getElementById("createPlaylistInput"),
  createPlaylistOverlay: document.getElementById("createPlaylistOverlay"),
  createPlaylistStatus: document.getElementById("createPlaylistStatus"),
  createPlaylistSubmit: document.getElementById("createPlaylistSubmit"),
  errorBanner: document.getElementById("errorBanner"),
  lavalinkDetail: document.getElementById("lavalinkDetail"),
  lavalinkStatus: document.getElementById("lavalinkStatus"),
  playbackMode: document.getElementById("playbackMode"),
  playlistPickerCancel: document.getElementById("playlistPickerCancel"),
  playlistPickerClose: document.getElementById("playlistPickerClose"),
  playlistPickerCreateButton: document.getElementById("playlistPickerCreateButton"),
  playlistPickerCreateForm: document.getElementById("playlistPickerCreateForm"),
  playlistPickerCreateInput: document.getElementById("playlistPickerCreateInput"),
  playlistPickerEmpty: document.getElementById("playlistPickerEmpty"),
  playlistPickerList: document.getElementById("playlistPickerList"),
  playlistPickerOverlay: document.getElementById("playlistPickerOverlay"),
  playlistPickerStatus: document.getElementById("playlistPickerStatus"),
  playlistPickerTitle: document.getElementById("playlistPickerTitle"),
  playlistPickerTrackMeta: document.getElementById("playlistPickerTrackMeta"),
  playlistImportNotice: document.getElementById("playlistImportNotice"),
  mobileQueueToggle: document.getElementById("mobileQueueToggle"),
  queueOverlay: document.getElementById("queueOverlay"),
  rightSidebar: document.getElementById("rightSidebar"),
  mobileNavToggle: document.getElementById("mobileNavToggle"),
  navOverlay: document.getElementById("navOverlay"),
  sidebar: document.getElementById("sidebar"),
  playPauseButton: document.getElementById("playPauseButton"),
  progressWave: document.getElementById("progressWave"),
  queueList: document.getElementById("queueList"),
  searchFeedback: document.getElementById("searchFeedback"),
  searchForm: document.getElementById("searchForm"),
  searchInput: document.getElementById("searchInput"),
  searchResults: document.getElementById("searchResults"),
  searchResultsSection: document.getElementById("searchResultsSection"),
  serverSelect: document.getElementById("serverSelect"),
  spotifyAccountPanel: document.getElementById("spotifyAccountPanel"),
  spotifyAccountMessage: document.getElementById("spotifyAccountMessage"),
  spotifyConnectButton: document.getElementById("spotifyConnectBtn"),
  spotifyDisconnectButton: document.getElementById("spotifyDisconnectBtn"),
  skipButton: document.getElementById("skipButton"),
  stopButton: document.getElementById("stopButton"),
  thumb: document.querySelector(".squgl-player-container .thumb"),
  timeCurrent: document.querySelector(".time-current"),
  timeTotal: document.getElementById("totalTime"),
  spotifyImportCancel: document.getElementById("spotifyImportCancel"),
  spotifyImportClose: document.getElementById("spotifyImportClose"),
  spotifyImportForm: document.getElementById("spotifyImportForm"),
  spotifyImportInput: document.getElementById("spotifyImportUrl"),
  spotifyImportOverlay: document.getElementById("spotifyImportOverlay"),
  spotifyImportOpenButton: document.getElementById("importSpotifyPlaylistBtn"),
  spotifyImportStatus: document.getElementById("spotifyImportStatus"),
  spotifyImportSubmit: document.getElementById("spotifyImportSubmit"),
  trackRowTemplate: document.getElementById("trackRowTemplate"),
  userAvatar: document.getElementById("userAvatar"),
  voiceChannelSelect: document.getElementById("voiceChannelSelect"),
  volumeSlider: document.getElementById("volumeSlider"),
  voiceDetail: document.getElementById("voiceDetail"),
  voiceStatus: document.getElementById("voiceStatus"),
};

let playerBarResizeObserver = null;
let playerBarResizeRaf = 0;
let responsiveLayoutReady = false;

// ── Helpers ────────────────────────────────────────────────────────────
function setFeedback(message = "", isError = false) {
  elements.searchFeedback.textContent = message;
  elements.searchFeedback.style.color = isError ? "var(--danger)" : "var(--muted)";
}

function createMusicNotePlaceholder(className, size = 24) {
  const placeholder = document.createElement("div");
  placeholder.className = className;
  placeholder.style.display = "grid";
  placeholder.style.placeItems = "center";
  placeholder.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="width:${size}px;height:${size}px;color:rgba(255,255,255,0.2)">
      <path d="M9 18V5l12-2v13"></path>
      <circle cx="6" cy="18" r="3"></circle>
      <circle cx="18" cy="16" r="3"></circle>
    </svg>
  `;
  return placeholder;
}

/**
 * A playlist cover from its songs' artwork: a 2x2 collage with four or more
 * different covers, otherwise the first one. Null when there is no usable cover.
 */
function createCoverArt(urls, className) {
  const safe = (Array.isArray(urls) ? urls : [])
    .map((url) => getArtworkUrl({ artworkUrl: url }))
    .filter(Boolean)
    .slice(0, 4);
  if (!safe.length) return null;
  const art = document.createElement("div");
  art.className = className;
  if (safe.length === 4) {
    art.classList.add("is-mosaic");
    for (const url of safe) art.append(createArtworkImage(url, ""));
  } else {
    art.append(createArtworkImage(safe[0], ""));
  }
  return art;
}

function createArtworkImage(url, className, loading = "lazy", useCrossOrigin = true) {
  const image = document.createElement("img");
  image.className = className;
  image.src = url;
  image.alt = "";
  image.loading = loading;
  image.referrerPolicy = "no-referrer";
  if (useCrossOrigin) {
    image.crossOrigin = "anonymous";
  }
  return image;
}

function createDiscordAvatarImage(url, className, loading = "lazy") {
  const image = document.createElement("img");
  image.className = className;
  image.src = url;
  image.alt = "";
  image.loading = loading;
  image.decoding = "async";
  return image;
}

function createInitialsAvatar(label, className, title = "") {
  const avatar = document.createElement("div");
  avatar.className = className;
  avatar.textContent = getInitials(label);
  if (title) {
    avatar.title = title;
  }
  avatar.setAttribute("aria-hidden", "true");
  return avatar;
}

function renderUserAvatar(user) {
  if (!elements.userAvatar) {
    return;
  }

  elements.userAvatar.replaceChildren();
  const avatarUrl = buildDiscordAvatarUrl(user);
  if (avatarUrl) {
    const avatarImage = createDiscordAvatarImage(avatarUrl, "avatar avatar-image", "eager");
    avatarImage.alt = `${user.username} avatar`;
    avatarImage.addEventListener("error", () => {
      elements.userAvatar.replaceChildren(createInitialsAvatar(user?.username || "Last Music", "avatar avatar-initials"));
    }, { once: true });
    elements.userAvatar.append(avatarImage);
    return;
  }

  elements.userAvatar.append(createInitialsAvatar(user?.username || "Last Music", "avatar avatar-initials"));
}

function syncPlayerBarHeight() {
  if (!elements.playerBar) return;
  const nextHeight = Math.max(90, Math.ceil(elements.playerBar.getBoundingClientRect().height));
  document.documentElement.style.setProperty("--player-bar-height", `${nextHeight}px`);
}

function schedulePlayerBarHeightSync() {
  if (playerBarResizeRaf) return;
  playerBarResizeRaf = window.requestAnimationFrame(() => {
    playerBarResizeRaf = 0;
    syncPlayerBarHeight();
  });
}

function initializeResponsiveLayoutShell() {
  if (!elements.playerBar) return;

  schedulePlayerBarHeightSync();

  if (responsiveLayoutReady) {
    return;
  }

  responsiveLayoutReady = true;

  if ("ResizeObserver" in window) {
    playerBarResizeObserver = new ResizeObserver(() => {
      schedulePlayerBarHeightSync();
    });
    playerBarResizeObserver.observe(elements.playerBar);
  }

  window.addEventListener("resize", schedulePlayerBarHeightSync, { passive: true });
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", schedulePlayerBarHeightSync, { passive: true });
  }
}

// The error banner is a notice: it shows, then fades out on its own.
const ERROR_BANNER_VISIBLE_MS = 6_000;
const ERROR_BANNER_FADE_MS = 400;
let errorBannerTimer = 0;
// The bot's own notice (state.lastError) as last shown, so the same notice
// reported again by every state update does not keep reappearing.
let lastShownStateError = null;

function hideErrorBanner() {
  window.clearTimeout(errorBannerTimer);
  elements.errorBanner.classList.add("is-leaving");
  errorBannerTimer = window.setTimeout(() => {
    elements.errorBanner.classList.add("hidden");
    elements.errorBanner.classList.remove("is-leaving");
    elements.errorBanner.textContent = "";
  }, ERROR_BANNER_FADE_MS);
}

function setErrorBanner(message) {
  window.clearTimeout(errorBannerTimer);
  if (!message) {
    elements.errorBanner.classList.add("hidden");
    elements.errorBanner.classList.remove("is-leaving");
    elements.errorBanner.textContent = "";
    return;
  }
  elements.errorBanner.textContent = message;
  elements.errorBanner.classList.remove("hidden", "is-leaving");
  errorBannerTimer = window.setTimeout(hideErrorBanner, ERROR_BANNER_VISIBLE_MS);
}

/** Shows the bot's notice once when it appears or changes; it then fades like any other. */
function syncStateError(message) {
  const next = message || null;
  if (next === lastShownStateError) return;
  lastShownStateError = next;
  if (next) setErrorBanner(next);
}

function setLikedTracks(items) {
  state.likedTracks = items.map((item) => ({
    id: item.id,
    addedAt: item.addedAt,
    track: normalizeTrack(item.track),
  }));
  state.likedTrackIds = new Map(
    state.likedTracks
      .map((item) => [getTrackKey(item.track), item.id])
      .filter(([key]) => Boolean(key)),
  );
  state.likedLoaded = true;
}

function updateLikedCount() {
  const likedCount = document.getElementById("likedCount");
  if (!likedCount) return;
  const count = state.likedTracks.length;
  likedCount.textContent = `${count} liked track${count !== 1 ? "s" : ""}`;
}

function syncLikeButtons() {
  document.querySelectorAll(".like-action-btn[data-track-key], .player-like-btn[data-track-key], .full-player-like[data-track-key]").forEach((button) => {
    const isLiked = state.likedTrackIds.has(button.dataset.trackKey || "");
    button.classList.toggle("liked", isLiked);
    button.title = isLiked ? "Unlike" : "Like";
    button.setAttribute("aria-pressed", String(isLiked));
  });
}

function upsertLikedTrack(item) {
  const key = getTrackKey(item.track);
  const existingIndex = state.likedTracks.findIndex((entry) => getTrackKey(entry.track) === key);

  if (existingIndex >= 0) {
    state.likedTracks.splice(existingIndex, 1);
  }

  state.likedTracks.unshift({
    id: item.id,
    addedAt: item.addedAt,
    track: normalizeTrack(item.track),
  });

  state.likedTrackIds.set(key, item.id);
  updateLikedCount();
  syncLikeButtons();
}

function removeLikedTrack(key) {
  state.likedTracks = state.likedTracks.filter((item) => getTrackKey(item.track) !== key);
  state.likedTrackIds.delete(key);
  updateLikedCount();
  syncLikeButtons();
}

function renderLikedTracks() {
  const likedList = document.getElementById("likedList");
  likedList.replaceChildren();
  updateLikedCount();
  likedSelection.reset();

  if (!state.likedTracks.length) {
    likedList.append(createEmptyState("No liked tracks yet. Like songs from search results!", "grid-column: 1 / -1;"));
    return;
  }

  for (const item of state.likedTracks) {
    const fragment = buildTrackRow(item.track, async ({ encodedTrack }) => {
      await postGuildJson("/api/queue", { encodedTrack });
      await refreshState();
    });
    const card = fragment.querySelector(".track-card");
    if (card) {
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "track-select-checkbox";
      cb.dataset.encodedTrack = item.track.encodedTrack;
      cb.addEventListener("change", () => {
        card.classList.toggle("selected", cb.checked);
        likedSelection.update();
      });
      cb.addEventListener("click", (e) => e.stopPropagation());
      card.prepend(cb);
    }
    likedList.append(fragment);
  }
}

async function ensureLikedLibraryLoaded(force = false) {
  if (state.likedLoaded && !force) {
    return state.likedTracks;
  }

  const data = await fetchJson("/api/liked");
  if (!data) {
    return state.likedTracks;
  }

  setLikedTracks(data.tracks);
  return state.likedTracks;
}

function setPlaylistImportNotice(message = "", isError = false) {
  elements.playlistImportNotice.textContent = message;
  elements.playlistImportNotice.classList.toggle("hidden", !message);
  elements.playlistImportNotice.classList.toggle("error", Boolean(message) && isError);
  elements.playlistImportNotice.classList.toggle("success", Boolean(message) && !isError);
}

function getSelectedGuildId() {
  if (typeof state.selectedServerId !== "string" || state.selectedServerId === "undefined") {
    return "";
  }

  return state.selectedServerId;
}

const {
  fetchJson,
  postJson,
  deleteJson,
  fetchGuildJson,
  postGuildJson,
  deleteGuildJson,
} = createApiClient({
  handleUnauthorized,
  getSelectedGuildId,
});

async function toggleTrackLike(track) {
  const key = getTrackKey(track);
  if (!key) {
    throw new Error("This track cannot be liked.");
  }

  const existingId = state.likedTrackIds.get(key);
  if (existingId) {
    await deleteJson(`/api/liked/${existingId}`);
    removeLikedTrack(key);
    if (state.currentView === "liked") {
      renderLikedTracks();
    }
    return;
  }

  const result = await postJson("/api/liked", trackToLibraryPayload(track));
  if (!result) {
    return;
  }

  upsertLikedTrack({
    id: result.id,
    addedAt: new Date().toISOString(),
    track,
  });

  if (state.currentView === "liked") {
    renderLikedTracks();
  }
}

async function promptAddToPlaylist(track) {
  await ensurePlaylistsLoaded(true);
  openPlaylistPicker(track);
}

// ── Track Card Builder ─────────────────────────────────────────────────
function buildTrackRow(track, actionHandler) {
  const fragment = elements.trackRowTemplate.content.cloneNode(true);
  const row = fragment.querySelector(".track-card");
  const title = fragment.querySelector(".track-title");
  const meta = fragment.querySelector(".track-meta");
  const likeBtn = fragment.querySelector(".like-action-btn");
  const playlistBtn = fragment.querySelector(".playlist-action-btn");
  const artContainer = fragment.querySelector(".track-card-art");
  const trackKey = getTrackKey(track);

  title.textContent = displayTrack(track).title;
  title.title = track.title;

  const artworkUrl = getArtworkUrl(track);
  if (artworkUrl) {
    const svgIcon = artContainer.querySelector(":scope > svg");
    if (svgIcon) {
      svgIcon.remove();
    }
    artContainer.prepend(createArtworkImage(artworkUrl, "track-card-art-image"));
  }

  const metaText = [displayTrack(track).artist, formatDuration(track.durationMs)]
    .filter(Boolean)
    .join(" • ");
  meta.textContent = metaText;
  meta.title = metaText;

  // Tapping the card runs its action (play or queue, as the caller decides).
  makeActivatable(row, async () => {
    try {
      await actionHandler(track);
    } catch (err) {
      setErrorBanner(err?.message || "Failed to queue track.");
    }
  });

  if (trackKey) {
    likeBtn.dataset.trackKey = trackKey;
    likeBtn.classList.toggle("liked", state.likedTrackIds.has(trackKey));
    likeBtn.title = state.likedTrackIds.has(trackKey) ? "Unlike" : "Like";
  }

  likeBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    try {
      await toggleTrackLike(track);
    } catch (err) {
      setErrorBanner(err.message || "Failed to update liked tracks.");
    }
  });

  playlistBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    try {
      await promptAddToPlaylist(track);
    } catch (err) {
      setErrorBanner(err.message || "Failed to add track to playlist.");
    }
  });

  row.dataset.encodedTrack = track.encodedTrack;
  row.append(trackMenu.createMoreButton(track, row));
  return fragment;
}

// ── Home Dashboard ─────────────────────────────────────────────────────
function getTimeGreeting() {
  const hour = new Date().getHours();
  if (hour < 5) return "Good night";
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

/** The Home hero: the time of day small, the person's name large. */
function renderGreeting(mixes = null) {
  const name = state.user?.displayName || state.user?.username || "";
  const hour = new Date().getHours();
  document.getElementById("homeGreetingTime").dataset.time = hour >= 6 && hour < 18 ? "day" : "night";
  document.getElementById("homeGreetingTimeText").textContent = getTimeGreeting();
  document.getElementById("homeGreeting").textContent = name || "Welcome back";
  if (Array.isArray(mixes)) {
    document.getElementById("homeGreetingSubtitle").textContent = mixes.length
      ? `${mixes.length === 1 ? "Your mix is" : `${mixes.length} fresh mixes are`} ready, built from what you play.`
      : "What do you want to hear?";
    const firstMixTrack = mixes[0]?.tracks?.find((track) => getArtworkUrl(track));
    homeHeroFallbackArtwork = firstMixTrack ? getArtworkUrl(firstMixTrack) : null;
    renderArtworkBackdrops();
  }
}

// Blurred artwork backdrops. The hero shows the current song's artwork, or
// else the first mix's; the page-wide layer shows the current song's only.
let homeHeroNowPlayingArtwork = null;
let homeHeroFallbackArtwork = null;
const homeHeroBackdrop = createAmbientBackdrop(
  document.getElementById("homeHeroBackdrop"),
  (url) => createArtworkImage(url, "ambient-backdrop-image", "eager"),
);
const appBackdrop = createAmbientBackdrop(
  document.getElementById("appAmbient"),
  (url) => createArtworkImage(url, "ambient-backdrop-image", "eager"),
);

function renderArtworkBackdrops() {
  homeHeroBackdrop.show(homeHeroNowPlayingArtwork || homeHeroFallbackArtwork);
  appBackdrop.show(homeHeroNowPlayingArtwork);
}

function buildShelfCard(track, badge) {
  const card = document.createElement("div");
  card.className = "shelf-card";
  card.innerHTML = `
    <div class="shelf-card-art"></div>
    <div class="shelf-card-info">
      <span class="shelf-card-title"></span>
      <span class="shelf-card-meta"></span>
    </div>
  `;

  const artworkContainer = card.querySelector(".shelf-card-art");
  const artworkUrl = getArtworkUrl(track);
  if (artworkUrl) {
    artworkContainer.prepend(createArtworkImage(artworkUrl, ""));
  } else {
    artworkContainer.prepend(createMusicNotePlaceholder("", 32));
  }

  const title = card.querySelector(".shelf-card-title");
  title.textContent = displayTrack(track).title;
  title.title = track.title;

  const meta = card.querySelector(".shelf-card-meta");
  meta.textContent = displayTrack(track).artist;
  meta.title = track.author;

  if (badge) {
    const badgeElement = document.createElement("span");
    badgeElement.className = "shelf-card-badge";
    badgeElement.textContent = badge;
    card.querySelector(".shelf-card-info").append(badgeElement);
  }

  card.append(trackMenu.createMoreButton(track, card));

  // Tapping the card queues the song.
  makeActivatable(card, async () => {
    try {
      await postGuildJson("/api/queue", { encodedTrack: track.encodedTrack });
      await refreshState();
    } catch (err) {
      setErrorBanner(err.message || "Failed to queue track.");
    }
  });

  return card;
}

/** The songs behind each Home shelf, for its "See all" page. */
const shelfTracks = new Map();

function populateShelf(carouselId, shelfId, items, mapFn) {
  const carousel = document.getElementById(carouselId);
  const shelf = document.getElementById(shelfId);
  carousel.replaceChildren();
  shelfTracks.set(shelf?.dataset.homeShelf, (items || []).map((item) => mapFn(item).track));

  if (!items || items.length === 0) {
    shelf.style.display = "none";
    return;
  }

  shelf.style.display = "flex";
  for (const item of items) {
    const { track, badge } = mapFn(item);
    carousel.append(buildShelfCard(track, badge));
  }
}

async function loadHomeView({ keepSearch = false } = {}) {
  // A search switches to Home itself and must keep its query and results.
  if (!keepSearch) {
    // Restore home shelves and hero (may have been hidden by search)
    const shelvesContainer = document.getElementById("homeShelvesContainer");
    const homeHero = document.getElementById("homeHero");
    if (shelvesContainer) shelvesContainer.style.display = "";
    if (homeHero) homeHero.style.display = "";
    document.getElementById("viewHome")?.classList.remove("is-searching");

    if (elements.searchResultsSection) {
      elements.searchResultsSection.style.display = "none";
    }

    // Clear search input and results when returning to Home
    if (elements.searchInput) elements.searchInput.value = "";
    if (elements.searchFeedback) elements.searchFeedback.textContent = "";
    renderSearchArtists([]);
    renderSearchResults([]);
  }

  // Set greeting
  renderGreeting();

  void homeExtras.loadCharts();
  void homeExtras.loadMoods();

  // Fetch suggestions
  try {
    const data = await fetchGuildJson("/api/home/suggestions");

    populateShelf("carouselJumpBackIn", "shelfJumpBackIn", data.jumpBackIn, (item) => ({
      track: item.track,
      badge: item.playedAt ? `Played ${timeAgo(item.playedAt)}` : null,
    }));

    populateShelf("carouselOnRotation", "shelfOnRotation", data.onRotation, (item) => ({
      track: item.track,
      badge: `${item.playCount} play${item.playCount !== 1 ? "s" : ""}`,
    }));

    populateShelf("carouselRediscover", "shelfRediscover", data.rediscover, (item) => ({
      track: item.track,
      badge: null,
    }));

    populateShelf("carouselTrending", "shelfTrending", data.trending, (item) => ({
      track: item.track,
      badge: `${item.playCount} play${item.playCount !== 1 ? "s" : ""} this week`,
    }));

    const mixes = Array.isArray(data.mixes) ? data.mixes : [];
    homeExtras.renderMixes(mixes);
    renderGreeting(mixes);
    const recentlyAdded = Array.isArray(data.recentlyAdded) ? data.recentlyAdded : Array.isArray(data.recentlyLiked) ? data.recentlyLiked : [];
    homeExtras.renderRecentlyLiked(recentlyAdded);
    shelfTracks.set("recentlyAdded", recentlyAdded.map((item) => item.track));

    let playlists = [];
    try {
      await ensureLikedLibraryLoaded();
      playlists = await ensurePlaylistsLoaded();
    } catch {
      // Quick picks fall back to what is already loaded.
    }
    homeExtras.renderQuickPicks({ likedTracks: state.likedTracks, mixes, playlists });
    homeExtras.renderLiked(state.likedTracks);
    // Nothing played or liked yet: greet instead of showing empty personal shelves.
    homeExtras.renderWelcome(!data.jumpBackIn?.length && !mixes.length && !state.likedTracks.length);
    homeExtras.updateTiers();

  } catch (err) {
    // Silently fail — shelves just stay hidden
    console.error("Failed to load home suggestions:", err);
  }
}

async function quickShufflePlay() {
  try {
    const data = await fetchGuildJson("/api/home/suggestions");
    // Gather all unique tracks from onRotation + jumpBackIn
    const allTracks = [...(data.onRotation || []), ...(data.jumpBackIn || [])];
    const seen = new Set();
    const unique = allTracks.filter((item) => {
      const key = item.track.encodedTrack;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    // Shuffle
    for (let i = unique.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [unique[i], unique[j]] = [unique[j], unique[i]];
    }

    // Queue up to 10
    const toQueue = unique.slice(0, 10);
    if (!toQueue.length) {
      setErrorBanner("Nothing to shuffle yet. Play a few songs first.");
      return;
    }

    for (const item of toQueue) {
      await postGuildJson("/api/queue", { encodedTrack: item.track.encodedTrack });
    }
    await refreshState();
  } catch (err) {
    setErrorBanner(err.message || "Shuffle failed.");
  }
}

// ── Render Functions ───────────────────────────────────────────────────
function renderSearchArtists(artists) {
  const block = document.getElementById("searchArtistsBlock");
  const row = document.getElementById("searchArtists");
  if (!block || !row) return;
  const list = Array.isArray(artists) ? artists.filter((artist) => typeof artist?.name === "string" && artist.name) : [];
  row.replaceChildren(...list.map((artist) => homeExtras.createArtistCard(artist)));
  block.classList.toggle("hidden", list.length === 0);
}

function renderSearchResults(results, query = "") {
  elements.searchResults.replaceChildren();
  if (!results.length) {
    const message = query ? `Nothing found for “${query}”. Try different words or paste a link.` : "Search for a song, an artist, or paste a link.";
    elements.searchResults.append(createEmptyState(message, "grid-column: 1 / -1;"));
    return;
  }
  for (const track of results) {
    elements.searchResults.append(
      buildTrackRow(track, async ({ encodedTrack }) => {
        await postGuildJson("/api/queue", { encodedTrack });
        await refreshState();
      }),
    );
  }
}

/** "1 hr 4 min", "38 min" or "under a minute", for the queue's total length. */
function formatTotalDuration(totalMs) {
  const totalMinutes = Math.floor(totalMs / 60_000);
  if (totalMinutes < 1) return "under a minute";
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (!hours) return `${minutes} min`;
  return minutes ? `${hours} hr ${minutes} min` : `${hours} hr`;
}

/** "12 songs · 1 hr 4 min" beside the Up next heading; live streams add no length. */
function renderQueueSummary(queue) {
  const summary = document.getElementById("queueSummary");
  if (!summary) return;
  if (!queue.length) {
    summary.textContent = "";
    return;
  }
  const totalMs = queue.reduce((sum, track) => sum + (track.isStream ? 0 : Number(track.durationMs) || 0), 0);
  const count = `${queue.length} song${queue.length === 1 ? "" : "s"}`;
  summary.textContent = totalMs > 0 ? `${count} · ${formatTotalDuration(totalMs)}` : count;
}

function renderQueue(queue) {
  elements.queueList.replaceChildren();
  renderQueueSummary(queue);
  if (!queue.length) {
    const emptyState = document.createElement("li");
    emptyState.className = "empty-state queue-empty";
    emptyState.textContent = "Nothing up next. Add songs from search or Home.";
    elements.queueList.append(emptyState);
    return;
  }
  // One avatar per row only says something when several people added songs.
  const showRequesters = new Set(queue.map((track) => track.requestedByUserId ?? track.requestedByUsername ?? "")).size > 1;
  queue.forEach((track, index) => {
    const artworkUrl = getArtworkUrl(track);
    const isAutoplay = track.queueSource === "autoplay";
    const autoplayReasons = Array.isArray(track.recommendationReasons) && track.recommendationReasons.length
      ? ` • ${track.recommendationReasons.slice(0, 2).join(" · ")}`
      : "";
    const avatarHash = track.requestedByAvatar
      || (state.user && track.requestedByUserId === state.user.userId ? state.user.avatar : null);
    const requesterAvatar = resolveDiscordAvatarUrl(track.requestedByUserId ?? null, avatarHash, 32);
    const item = document.createElement("li");
    item.className = "queue-row";
    item.innerHTML = `
      <div class="queue-index"></div>
      <div class="queue-track-info">
        <div class="queue-title-row">
          <strong class="queue-track-title truncate"></strong>
        </div>
        <span class="queue-track-meta truncate"></span>
      </div>
      <div class="queue-requester-slot"></div>
      <div class="queue-actions">
        <button class="queue-btn move-up-btn">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="18 15 12 9 6 15"></polyline></svg>
        </button>
        <button class="queue-btn move-down-btn">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
        </button>
        <button class="queue-btn delete-btn" title="Remove">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
        </button>
      </div>
    `;

    item.querySelector(".queue-index").textContent = String(index + 1);

    const requesterSlot = item.querySelector(".queue-requester-slot");
    if (artworkUrl) {
      item.insertBefore(createArtworkImage(artworkUrl, "queue-art"), item.querySelector(".queue-track-info"));
    } else {
      item.insertBefore(createMusicNotePlaceholder("queue-art-placeholder", 20), item.querySelector(".queue-track-info"));
    }

    const title = item.querySelector(".queue-track-title");
    title.textContent = displayTrack(track).title;
    title.title = track.title;

    if (isAutoplay) {
      const autoplayPill = document.createElement("span");
      autoplayPill.className = "queue-source-pill";
      autoplayPill.textContent = "Autoplay";
      item.querySelector(".queue-title-row").append(autoplayPill);
    }

    const meta = item.querySelector(".queue-track-meta");
    meta.textContent = `${displayTrack(track).artist} • ${formatDuration(track.durationMs)}${isAutoplay ? autoplayReasons : ""}`;
    meta.title = track.requestedByUsername ? `${track.author} · Added by ${track.requestedByUsername}` : track.author;

    if (!showRequesters) {
      requesterSlot.remove();
    } else if (requesterAvatar) {
      const requesterImage = createDiscordAvatarImage(requesterAvatar, "queue-requester", "lazy");
      requesterImage.alt = track.requestedByUsername || "";
      requesterImage.title = `Added by ${track.requestedByUsername || "Unknown"}`;
      requesterImage.addEventListener("error", () => {
        if (track.requestedByUsername) {
          requesterImage.replaceWith(
            createInitialsAvatar(
              track.requestedByUsername,
              "queue-requester queue-requester-initials",
              `Added by ${track.requestedByUsername}`,
            ),
          );
          return;
        }

        requesterImage.remove();
      }, { once: true });
      requesterSlot.replaceWith(requesterImage);
    } else if (track.requestedByUsername) {
      requesterSlot.replaceWith(
        createInitialsAvatar(
          track.requestedByUsername,
          "queue-requester queue-requester-initials",
          `Added by ${track.requestedByUsername}`,
        ),
      );
    }

    const moveUpButton = item.querySelector(".move-up-btn");
    moveUpButton.dataset.index = String(index);
    moveUpButton.title = isAutoplay ? "Autoplay tracks reorder automatically" : "Move Up";
    moveUpButton.disabled = isAutoplay;

    const moveDownButton = item.querySelector(".move-down-btn");
    moveDownButton.dataset.index = String(index);
    moveDownButton.title = isAutoplay ? "Autoplay tracks reorder automatically" : "Move Down";
    moveDownButton.disabled = isAutoplay;

    const songName = displayTrack(track).title;
    moveUpButton.setAttribute("aria-label", `Move ${songName} up`);
    moveDownButton.setAttribute("aria-label", `Move ${songName} down`);
    const deleteButton = item.querySelector(".delete-btn");
    deleteButton.dataset.index = String(index);
    deleteButton.setAttribute("aria-label", `Remove ${songName} from the queue`);

    // Drag and drop (queueDrag.js); autoplay picks stay where they are.
    item.dataset.index = String(index);
    item.dataset.encodedTrack = track.encodedTrack;
    item.dataset.draggableRow = String(!isAutoplay);
    item.draggable = !isAutoplay;
    elements.queueList.append(item);
  });
}

function renderVoiceChannels(voiceChannels, selectedVoiceChannelId, viewerVoiceChannelId = state.viewerVoiceChannelId) {
  state.voiceChannels = voiceChannels;
  state.viewerVoiceChannelId = viewerVoiceChannelId || "";
  const viewerVoiceChannel = state.viewerVoiceChannelId
    ? voiceChannels.find((voiceChannel) => voiceChannel.id === state.viewerVoiceChannelId) || null
    : null;

  if (!state.selectedServerId && selectedVoiceChannelId) {
    const connectedChannel = voiceChannels.find(vc => vc.id === selectedVoiceChannelId);
    if (connectedChannel) state.selectedServerId = connectedChannel.guildId;
  }
  if (!state.selectedServerId && viewerVoiceChannel) {
    state.selectedServerId = viewerVoiceChannel.guildId;
  }

  const servers = Array.from(new Set(voiceChannels.map(vc => vc.guildId))).map(guildId => ({
    guildId,
    guildName: voiceChannels.find(vc => vc.guildId === guildId).guildName,
  }));

  elements.serverSelect.replaceChildren();
  if (!servers.length) {
    const option = document.createElement("option");
    option.textContent = "No servers found";
    option.value = "";
    elements.serverSelect.append(option);
    elements.serverSelect.disabled = true;
  } else {
    elements.serverSelect.disabled = false;
    servers.forEach(server => {
      const option = document.createElement("option");
      option.value = server.guildId;
      option.textContent = server.guildName || server.guildId;
      elements.serverSelect.append(option);
    });
    if (!state.selectedServerId || !servers.find(s => s.guildId === state.selectedServerId)) {
      state.selectedServerId = servers[0].guildId;
    }
    elements.serverSelect.value = state.selectedServerId;
  }

  elements.voiceChannelSelect.replaceChildren();
  const filteredChannels = voiceChannels.filter(c => c.guildId === state.selectedServerId);
  if (!filteredChannels.length) {
    const option = document.createElement("option");
    option.textContent = "No voice channels found";
    option.value = "";
    elements.voiceChannelSelect.append(option);
    elements.voiceChannelSelect.disabled = true;
    state.selectedVoiceChannelId = "";
    return;
  }

  elements.voiceChannelSelect.disabled = false;
  filteredChannels.forEach((channel) => {
    const option = document.createElement("option");
    option.value = channel.id;
    option.textContent = channel.memberCount > 0 ? `${channel.name} (${channel.memberCount})` : channel.name;
    option.title = `${channel.memberCount} ${channel.memberCount === 1 ? "person" : "people"} in this channel`;
    elements.voiceChannelSelect.append(option);
  });

  const fallback = filteredChannels[0]?.id ?? "";
  const preferredSelection = filteredChannels.find(c => c.id === selectedVoiceChannelId)?.id || "";
  const viewerSelection = viewerVoiceChannel?.guildId === state.selectedServerId ? viewerVoiceChannel.id : "";
  const nextSelection = preferredSelection || state.selectedVoiceChannelId || viewerSelection || fallback;
  const isNextValid = filteredChannels.some(c => c.id === nextSelection);
  const finalSelection = isNextValid ? nextSelection : fallback;

  state.selectedVoiceChannelId = finalSelection;
  elements.voiceChannelSelect.value = finalSelection;
}

function renderState(payload) {
  if (!payload) return;

  // ── Bot & Lavalink Status ──
  const bot = payload.bot || {};
  const lavalink = payload.lavalink || {};

  if (elements.botStatus) elements.botStatus.textContent = bot.ready ? "Ready" : "Offline";
  if (elements.botDetail) {
    elements.botDetail.textContent = bot.userTag
      ? `${bot.userTag} in ${bot.guildName || bot.guildId || "unknown server"}`
      : `Waiting for ${bot.guildId || "server connection"}...`;
  }

  if (elements.lavalinkStatus) elements.lavalinkStatus.textContent = lavalink.connected ? "Connected" : "Offline";
  if (elements.lavalinkDetail) {
    elements.lavalinkDetail.textContent = lavalink.connected
      ? `${lavalink.nodeId || "main"}${lavalink.sessionResumed ? " • resumed" : ""}`
      : lavalink.lastError || "No active Lavalink session";
  }

  // ── Voice Connection ──
  if (elements.voiceStatus) elements.voiceStatus.textContent = payload.connected ? "Connected" : "Idle";
  const selectedChannel = (state.voiceChannels || []).find(c => c.id === payload.selectedVoiceChannelId);
  if (elements.voiceDetail) {
    elements.voiceDetail.textContent = selectedChannel
      ? `${selectedChannel.guildName} • ${selectedChannel.name}`
      : "No active channel";
  }

  const botDot = document.getElementById("botDot");
  const lavalinkDot = document.getElementById("lavalinkDot");
  const voiceDot = document.getElementById("voiceDot");
  if (botDot) botDot.className = `status-dot ${bot.ready ? "online" : "offline"}`;
  if (lavalinkDot) lavalinkDot.className = `status-dot ${lavalink.connected ? "online" : "offline"}`;
  if (voiceDot) voiceDot.className = `status-dot ${payload.connected ? "online" : "idle"}`;

  if (elements.voiceChannelSelect && elements.voiceChannelSelect.options.length > 0) {
    const nextVoiceChannelId = payload.selectedVoiceChannelId || elements.voiceChannelSelect.options[0].value;
    elements.voiceChannelSelect.value = nextVoiceChannelId;
    state.selectedVoiceChannelId = elements.voiceChannelSelect.value;
  } else {
    state.selectedVoiceChannelId = payload.selectedVoiceChannelId || "";
  }

  if (payload.guildId) {
    state.selectedServerId = payload.guildId;
    if ([...elements.serverSelect.options].some((option) => option.value === payload.guildId)) {
      elements.serverSelect.value = payload.guildId;
    }
  }

  // ── Track Info ──
  if (payload.current) {
    if (elements.currentTitle) { elements.currentTitle.textContent = displayTrack(payload.current).title; elements.currentTitle.title = payload.current.title; }
    if (elements.currentMeta) {
      elements.currentMeta.textContent = `${displayTrack(payload.current).artist} • ${formatDuration(payload.current.durationMs)}`;
    }
    if (elements.timeTotal) elements.timeTotal.textContent = formatDuration(payload.current.durationMs);
    if (elements.timeCurrent) elements.timeCurrent.textContent = formatDuration(payload.currentPositionMs);
    
    if (elements.progressWave && elements.thumb) {
      if (payload.current.durationMs > 0) {
        const percentage = Math.min(Math.max((payload.currentPositionMs / payload.current.durationMs) * 100, 0), 100);
        elements.progressWave.style.width = `${percentage}%`;
        elements.thumb.style.left = `${percentage}%`;
      } else {
        elements.progressWave.style.width = "100%";
        elements.thumb.style.left = "100%";
      }
    }
    
    const artworkUrl = getArtworkUrl(payload.current);
    if (elements.albumArt) {
      elements.albumArt.replaceChildren();
      if (artworkUrl) {
        elements.albumArt.append(createArtworkImage(artworkUrl, "album-art-image"));
      } else {
        elements.albumArt.textContent = payload.current.title.split(" ").slice(0, 2).map(p => p[0]).join("").toUpperCase();
      }
    }
  } else {
    if (elements.currentTitle) elements.currentTitle.textContent = "Nothing queued";
    if (elements.currentMeta) elements.currentMeta.textContent = "Queue up a track to begin playback.";
    if (elements.timeTotal) elements.timeTotal.textContent = "0:00";
    if (elements.timeCurrent) elements.timeCurrent.textContent = "0:00";
    if (elements.progressWave && elements.thumb) {
      elements.progressWave.style.width = "0%";
      elements.thumb.style.left = "0%";
    }
    if (elements.albumArt) {
      elements.albumArt.replaceChildren();
      elements.albumArt.textContent = "LM";
    }
  }

  // ── Playback Mode ──
  if (elements.playbackMode) {
    if (!payload.connected) {
      elements.playbackMode.textContent = "Disconnected";
    } else if (payload.paused) {
      elements.playbackMode.textContent = "Paused";
    } else if (payload.playing) {
      elements.playbackMode.textContent = "Playing";
    } else {
      elements.playbackMode.textContent = "Connected / idle";
    }
  }

  syncStateError(payload.lastError);
  renderQueue(payload.queue || []);

  // ── Connection Button ──
  if (elements.toggleConnectionButton) {
    if (payload.connected) {
      elements.toggleConnectionButton.textContent = "Disconnect";
      elements.toggleConnectionButton.className = "action-btn disconnect-btn";
      elements.toggleConnectionButton.disabled = false;
    } else {
      elements.toggleConnectionButton.textContent = "Connect";
      elements.toggleConnectionButton.className = "action-btn connect-btn";
      elements.toggleConnectionButton.disabled = !state.selectedVoiceChannelId;
    }
  }

  // ── Play/Pause Button State ──
  if (elements.playPauseButton) {
    elements.playPauseButton.disabled = !payload.connected || (!payload.playing && !payload.current);
    
    if (payload.playing && !payload.paused) {
      elements.playPauseButton.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>';
      elements.playPauseButton.title = "Pause";
    } else {
      elements.playPauseButton.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>';
      elements.playPauseButton.title = "Play";
    }
  }

  if (elements.skipButton) {
    elements.skipButton.disabled = !payload.connected || !payload.current;
  }
  if (elements.stopButton) {
    elements.stopButton.disabled = !payload.connected || (!payload.current && !(payload.queue || []).length);
  }
  if (elements.clearQueueButton) {
    elements.clearQueueButton.disabled = !(payload.queue || []).length;
  }
  
  state.connected = payload.connected;
  state.paused = payload.paused;
  state.playing = payload.playing;
  state.currentTrack = payload.current || null;
  renderNowPlaying(payload);

  if (payload.playing && !payload.paused) {
    elements.playPauseButton.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>';
    elements.playPauseButton.title = "Pause";
  } else {
    elements.playPauseButton.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>';
    elements.playPauseButton.title = "Play";
  }

  elements.skipButton.disabled = !payload.connected || !payload.current;
  elements.stopButton.disabled = !payload.connected || (!payload.current && !payload.queue.length);
  if (elements.clearQueueButton) {
    elements.clearQueueButton.disabled = !payload.queue.length;
  }
}

// ── Now playing: queue panel artwork and player bar extras ────────────
// The queue panel's large artwork and title for the current song.
const queueNow = {
  root: document.getElementById("queueNow"),
  art: document.getElementById("queueNowArt"),
  label: document.getElementById("queueNowLabel"),
  title: document.getElementById("queueNowTitle"),
  meta: document.getElementById("queueNowMeta"),
};
let queueNowArtworkUrl;

function renderQueueNow(payload) {
  if (!queueNow.root) return;
  const current = payload.current;
  queueNow.root.classList.toggle("hidden", !current);
  if (!current) {
    queueNowArtworkUrl = undefined;
    queueNow.art.replaceChildren();
    homeHeroNowPlayingArtwork = null;
    renderArtworkBackdrops();
    return;
  }

  const isPlaying = payload.playing && !payload.paused;
  queueNow.label.textContent = !payload.connected ? "Loaded" : isPlaying ? "Now playing" : "Paused";
  // The label's bars move only while sound is actually playing.
  queueNow.root.classList.toggle("is-playing", Boolean(payload.connected && isPlaying));
  queueNow.title.textContent = displayTrack(current).title;
  queueNow.title.title = current.title;
  queueNow.meta.textContent = [displayTrack(current).artist, current.requestedByUsername ? `Added by ${current.requestedByUsername}` : ""]
    .filter(Boolean)
    .join(" · ");

  const artworkUrl = getArtworkUrl(current);
  if (artworkUrl !== queueNowArtworkUrl) {
    queueNowArtworkUrl = artworkUrl;
    queueNow.art.replaceChildren(
      artworkUrl ? createArtworkImage(artworkUrl, "queue-now-image", "eager") : createMusicNotePlaceholder("queue-now-placeholder", 64),
    );
    homeHeroNowPlayingArtwork = artworkUrl || null;
    renderArtworkBackdrops();
  }
}

// Player bar controls beyond play/pause, next and stop.
const playerExtras = {
  previous: document.getElementById("previousButton"),
  shuffle: document.getElementById("shuffleButton"),
  repeat: document.getElementById("repeatButton"),
  like: document.getElementById("playerLikeButton"),
  volume: document.getElementById("volumeSlider"),
  progress: document.getElementById("progressTrack"),
};
const REPEAT_ORDER = ["off", "all", "one"];
const REPEAT_LABELS = { off: "Repeat: off", all: "Repeat: whole queue", one: "Repeat: this song" };
let volumeDragging = false;
let volumeSendTimer = 0;

function renderPlayerExtras(payload) {
  const current = payload.current;
  const controllable = Boolean(payload.connected && current);
  const manualQueued = (payload.queue || []).filter((track) => track.queueSource !== "autoplay").length;

  playerExtras.previous.disabled = !controllable;
  playerExtras.previous.title = payload.canGoBack ? "Previous" : "Back to the start";
  playerExtras.shuffle.disabled = !payload.connected || manualQueued < 2;

  const mode = REPEAT_ORDER.includes(payload.repeatMode) ? payload.repeatMode : "off";
  state.repeatMode = mode;
  playerExtras.repeat.dataset.mode = mode;
  playerExtras.repeat.title = REPEAT_LABELS[mode];
  playerExtras.repeat.setAttribute("aria-label", REPEAT_LABELS[mode]);
  playerExtras.repeat.setAttribute("aria-pressed", String(mode !== "off"));
  playerExtras.repeat.disabled = !payload.connected;

  const trackKey = current ? getTrackKey(current) : "";
  if (trackKey) {
    playerExtras.like.dataset.trackKey = trackKey;
  } else {
    delete playerExtras.like.dataset.trackKey;
    playerExtras.like.classList.remove("liked");
    playerExtras.like.setAttribute("aria-pressed", "false");
  }
  playerExtras.like.disabled = !trackKey;

  // Leave the slider alone while someone is dragging it.
  if (!volumeDragging && Number.isFinite(payload.volume)) {
    playerExtras.volume.value = String(payload.volume);
  }
  playerExtras.volume.disabled = !payload.connected;

  const durationMs = current && !current.isStream ? current.durationMs || 0 : 0;
  playerExtras.progress.setAttribute("aria-valuemax", String(Math.round(durationMs / 1000)));
  playerExtras.progress.setAttribute("aria-valuenow", String(Math.round((payload.currentPositionMs || 0) / 1000)));
  playerExtras.progress.classList.toggle("is-seekable", controllable && durationMs > 0);
  syncLikeButtons();
}

const lyricsPanel = createLyricsPanel({
  api: { fetchGuildJson },
  body: document.getElementById("lyricsBody"),
  callbacks: { seekTo: (positionMs) => seekTo(positionMs) },
});

/** The right panel shows the queue or the lyrics. */
function showPanelTab(name) {
  const lyrics = name === "lyrics";
  for (const tab of document.querySelectorAll(".panel-tab")) {
    const selected = tab.dataset.panelTab === name;
    tab.classList.toggle("active", selected);
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  document.getElementById("panelQueue").classList.toggle("hidden", lyrics);
  document.getElementById("panelLyrics").classList.toggle("hidden", !lyrics);
  lyricsPanel.setVisible(lyrics);
}
document.querySelectorAll(".panel-tab").forEach((tab) => {
  tab.addEventListener("click", () => showPanelTab(tab.dataset.panelTab));
  tab.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = tab.dataset.panelTab === "queue" ? "lyrics" : "queue";
    showPanelTab(next);
    document.querySelector(`.panel-tab[data-panel-tab="${next}"]`)?.focus();
  });
});

// The phone full player's Queue and Lyrics sheets.
const playerSheets = createPlayerSheets({
  controls: { playPause: elements.playPauseButton },
  helpers: {
    getArtworkUrl,
    displayTrack,
    formatDuration,
    createArtworkImage,
    createAmbientBackdrop,
    createLyricsPanel: (body) => createLyricsPanel({
      api: { fetchGuildJson },
      body,
      callbacks: { seekTo: (positionMs) => seekTo(positionMs) },
    }),
  },
  callbacks: {
    removeAt: async (index) => {
      try {
        await deleteGuildJson(`/api/queue/${index}`);
      } catch (error) {
        setErrorBanner(error?.message || "Couldn't remove that song.");
      }
      await refreshState();
    },
    clearUpcoming: async () => {
      try {
        await deleteGuildJson("/api/queue");
      } catch (error) {
        setErrorBanner(error?.message || "Couldn't clear the queue.");
      }
      await refreshState();
    },
  },
});

// Phone full-screen player. Its buttons forward to the player bar's controls.
const fullPlayer = createFullPlayer({
  controls: {
    playPause: elements.playPauseButton,
    previous: playerExtras.previous,
    next: elements.skipButton,
    shuffle: playerExtras.shuffle,
    repeat: playerExtras.repeat,
    like: playerExtras.like,
  },
  helpers: { getArtworkUrl, displayTrack, formatDuration, createArtworkImage, getTrackKey, createAmbientBackdrop },
  callbacks: {
    seekTo: (positionMs) => seekTo(positionMs),
    openPanel: (kind) => playerSheets.open(kind),
    openTrackMenu: (anchor, track) => trackMenu.open(anchor, normalizeTrack(track)),
    describeContext: (payload) => {
      const channel = (state.voiceChannels || []).find((item) => item.id === payload?.selectedVoiceChannelId);
      if (payload?.connected && channel) return { label: "Playing in", value: channel.name };
      return { label: "Ready in", value: channel?.guildName || elements.serverSelect.selectedOptions[0]?.textContent || "Last Music" };
    },
  },
});

// The phone's mini player: the play button plays or pauses, anything else opens the full player.
const PHONE_LAYOUT = window.matchMedia("(max-width: 768px)");
const miniPlayer = document.querySelector(".player-now-playing");

/** On phones the mini player is a button; on desktop it is plain text. */
function syncMiniPlayerRole() {
  if (PHONE_LAYOUT.matches) {
    miniPlayer.setAttribute("role", "button");
    miniPlayer.tabIndex = 0;
    miniPlayer.setAttribute("aria-label", "Open the player");
  } else {
    miniPlayer.removeAttribute("role");
    miniPlayer.removeAttribute("tabindex");
    miniPlayer.removeAttribute("aria-label");
  }
}
miniPlayer.addEventListener("click", (event) => {
  if (!PHONE_LAYOUT.matches || event.target.closest("button")) return;
  fullPlayer.open();
});
miniPlayer.addEventListener("keydown", (event) => {
  if (!PHONE_LAYOUT.matches || event.target !== miniPlayer) return;
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  fullPlayer.open();
});
PHONE_LAYOUT.addEventListener("change", (event) => {
  syncMiniPlayerRole();
  if (!event.matches) {
    playerSheets.close();
    fullPlayer.close();
  }
});
syncMiniPlayerRole();

function renderNowPlaying(payload) {
  state.lastPayload = payload;
  lyricsPanel.update(payload);
  if (state.currentView === "server") serverView.render(payload);
  renderQueueNow(payload);
  renderPlayerExtras(payload);
  fullPlayer.render(payload);
  playerSheets.render(payload);
}

async function runPlayerAction(path, body, failureText) {
  try {
    await postGuildJson(path, body);
    await refreshState();
  } catch (error) {
    setErrorBanner(error?.message || failureText);
  }
}

function seekTo(positionMs) {
  const current = state.currentTrack;
  if (!current || current.isStream || !current.durationMs) return;
  const target = Math.max(0, Math.min(Math.round(positionMs), current.durationMs));
  return runPlayerAction("/api/seek", { positionMs: target }, "Couldn't jump to that point.");
}

playerExtras.previous.addEventListener("click", () => runPlayerAction("/api/previous", {}, "Couldn't go back."));
playerExtras.shuffle.addEventListener("click", () => runPlayerAction("/api/queue/shuffle", {}, "Couldn't shuffle the queue."));
playerExtras.repeat.addEventListener("click", () => {
  const next = REPEAT_ORDER[(REPEAT_ORDER.indexOf(state.repeatMode || "off") + 1) % REPEAT_ORDER.length];
  return runPlayerAction("/api/repeat", { mode: next }, "Couldn't change repeat.");
});
playerExtras.like.addEventListener("click", async () => {
  if (!state.currentTrack) return;
  try {
    await toggleTrackLike(normalizeTrack(state.currentTrack));
  } catch (error) {
    setErrorBanner(error?.message || "Failed to update liked tracks.");
  }
});

// Volume: send once the slider settles, not on every pixel of a drag.
playerExtras.volume.addEventListener("input", () => {
  volumeDragging = true;
  window.clearTimeout(volumeSendTimer);
  volumeSendTimer = window.setTimeout(async () => {
    await runPlayerAction("/api/volume", { volume: Number(playerExtras.volume.value) }, "Couldn't change the volume.");
    volumeDragging = false;
  }, 250);
});

playerExtras.progress.addEventListener("click", (event) => {
  const current = state.currentTrack;
  if (!current?.durationMs || !playerExtras.progress.classList.contains("is-seekable")) return;
  const rect = playerExtras.progress.getBoundingClientRect();
  const fraction = Math.min(Math.max((event.clientX - rect.left) / rect.width, 0), 1);
  void seekTo(fraction * current.durationMs);
});
playerExtras.progress.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  if (!playerExtras.progress.classList.contains("is-seekable")) return;
  event.preventDefault();
  const step = event.key === "ArrowRight" ? 10_000 : -10_000;
  const now = Number(playerExtras.progress.getAttribute("aria-valuenow") || 0) * 1000;
  void seekTo(now + step);
});

installKeyboardShortcuts({
  buttons: {
    playPause: document.getElementById("playPauseButton"),
    next: document.getElementById("skipButton"),
    previous: playerExtras.previous,
  },
  seekBy: (deltaMs) => {
    if (!playerExtras.progress.classList.contains("is-seekable")) return;
    const now = Number(playerExtras.progress.getAttribute("aria-valuenow") || 0) * 1000;
    void seekTo(now + deltaMs);
  },
});

// ── Liked Music View ───────────────────────────────────────────────────
async function loadLikedView() {
  try {
    await ensureLikedLibraryLoaded();
    renderLikedTracks();
  } catch (err) {
    const likedList = document.getElementById("likedList");
    likedList.replaceChildren(createEmptyState("Failed to load liked tracks.", "grid-column: 1 / -1;"));
  }
}

// ── History View ───────────────────────────────────────────────────────
async function loadHistoryView() {
  const historyList = document.getElementById("historyList");
  historyList.replaceChildren();
  historySelection.reset();

  try {
    const data = await fetchJson("/api/history");
    const tracks = collapseRepeatedPlays(data.tracks);

    if (!tracks.length) {
      historyList.append(createEmptyState("No listening history yet. Start playing some music!"));
      return;
    }

    tracks.forEach((item, index) => {
      const artworkUrl = getArtworkUrl(item.track);
      const trackKey = getTrackKey(item.track);
      const row = document.createElement("li");
      row.className = "history-row";
      row.innerHTML = `
        <input type="checkbox" class="track-select-checkbox" />
        <span class="history-index"></span>
        <div class="history-info">
          <span class="history-title"></span>
          <span class="history-meta"></span>
        </div>
        <span class="history-time"></span>
        <div class="history-actions">
          <button class="history-btn like-action-btn">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
          </button>
        </div>
      `;

      const checkbox = row.querySelector(".track-select-checkbox");
      checkbox.dataset.encodedTrack = item.track.encodedTrack;
      row.querySelector(".history-index").textContent = String(index + 1);

      if (artworkUrl) {
        row.insertBefore(createArtworkImage(artworkUrl, "history-art"), row.querySelector(".history-info"));
      } else {
        row.insertBefore(createMusicNotePlaceholder("history-art", 24), row.querySelector(".history-info"));
      }

      row.querySelector(".history-title").textContent = displayTrack(item.track).title;
      row.querySelector(".history-title").title = item.track.title;
      row.querySelector(".history-meta").textContent = `${displayTrack(item.track).artist} • ${formatDuration(item.track.durationMs)}`;
      row.querySelector(".history-time").textContent = item.playCount > 1
        ? `${timeAgo(item.playedAt)} · ${item.playCount}×`
        : timeAgo(item.playedAt);
      if (item.playCount > 1) row.querySelector(".history-time").title = `Played ${item.playCount} times in a row`;

      const likeButton = row.querySelector(".like-action-btn");
      likeButton.classList.toggle("liked", state.likedTrackIds.has(trackKey));
      likeButton.title = state.likedTrackIds.has(trackKey) ? "Unlike" : "Like";

      checkbox.addEventListener("change", () => {
        row.classList.toggle("selected", checkbox.checked);
        historySelection.update();
      });
      checkbox.addEventListener("click", (e) => e.stopPropagation());

      if (likeButton && trackKey) {
        likeButton.dataset.trackKey = trackKey;
        likeButton.addEventListener("click", async () => {
          try {
            await toggleTrackLike(item.track);
          } catch (err) {
            setErrorBanner(err.message || "Failed to update liked tracks.");
          }
        });
      }

      row.querySelector(".history-actions").append(trackMenu.createMoreButton(item.track, row));

      // Tapping the row queues the song.
      makeActivatable(row, async () => {
        try {
          await postGuildJson("/api/queue", { encodedTrack: item.track.encodedTrack });
          await refreshState();
        } catch (err) {
          setErrorBanner("Failed to queue track.");
        }
      });

      historyList.append(row);
    });
  } catch (err) {
    historyList.replaceChildren(createEmptyState("Failed to load history."));
  }
}

// ── Settings View ──────────────────────────────────────────────────────
let settingsGuilds = [];
let settingsSelectedGuildId = null;

// Home shelves a user can turn off, in the order Home shows them.
const HOME_SHELF_OPTIONS = [
  ["quickPicks", "Quick picks"],
  ["mixes", "Your mixes"],
  ["jumpBackIn", "Listen again"],
  ["rediscover", "Rediscover"],
  ["charts", "YouTube Music charts"],
  ["artists", "Popular artists"],
  ["trending", "Trending in your server"],
  ["onRotation", "Most played"],
  ["liked", "Liked songs"],
  ["recentlyLiked", "Recently added"],
  ["moods", "Moods and genres"],
  ["genreCharts", "Charts by genre"],
];

function parseHiddenShelves(value) {
  const known = new Set(HOME_SHELF_OPTIONS.map(([key]) => key));
  return String(value || "").split(",").map((key) => key.trim()).filter((key) => known.has(key));
}

function renderHomeShelfToggles(hidden) {
  const container = document.getElementById("homeShelfToggles");
  if (!container) return;
  container.replaceChildren(...HOME_SHELF_OPTIONS.map(([key, label]) => {
    // A chip: the checkbox stays the real control (keyboard and screen readers).
    const chip = document.createElement("label");
    chip.className = "home-shelf-chip";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = key;
    input.checked = !hidden.includes(key);
    const mark = document.createElement("span");
    mark.className = "home-shelf-chip-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';
    const text = document.createElement("span");
    text.textContent = label;
    chip.append(input, mark, text);
    return chip;
  }));
}

const THEME_CHOICES = ["dark", "midnight", "amoled"];

function getThemeChoice() {
  return document.querySelector("#settingTheme input[name=settingTheme]:checked")?.value || "dark";
}

function setThemeChoice(theme) {
  const value = THEME_CHOICES.includes(theme) ? theme : "dark";
  const input = document.querySelector(`#settingTheme input[value="${value}"]`);
  if (input) input.checked = true;
}

function readHiddenShelvesFromToggles() {
  return [...document.querySelectorAll("#homeShelfToggles input[type=checkbox]")]
    .filter((input) => !input.checked)
    .map((input) => input.value);
}

async function loadSettingsView() {
  // Shown before settings load so a failed load never saves "show nothing hidden" by accident.
  renderHomeShelfToggles(homeExtras.getHiddenShelves());

  // Load user settings
  try {
    const data = await fetchJson("/api/settings");
    const settings = data.settings;
    const volumeEl = document.getElementById("settingVolume");
    const saveHistoryEl = document.getElementById("settingSaveHistory");

    if (settings.defaultVolume) volumeEl.value = settings.defaultVolume;
    setThemeChoice(settings.theme || "dark");
    applyTheme(getThemeChoice());
    renderHomeShelfToggles(parseHiddenShelves(settings.homeHiddenShelves));
    if (settings.saveHistory !== undefined) saveHistoryEl.checked = settings.saveHistory !== "false";
    document.getElementById("settingVolumeValue").textContent = `${volumeEl.value}%`;
  } catch {
    // Defaults are fine
  }
  userSettingsChanges.markSaved();

  // Load guilds for server settings
  try {
    const data = await fetchJson("/api/guilds");
    settingsGuilds = data.guilds || [];
    renderSettingsGuildPicker();
  } catch {
    settingsGuilds = [];
    renderSettingsGuildPicker();
  }
}

function renderSettingsGuildPicker() {
  const selectEl = document.getElementById("settingsGuildSelect");
  selectEl.replaceChildren();

  if (!settingsGuilds.length) {
    const option = document.createElement("option");
    option.textContent = "No shared servers";
    option.value = "";
    selectEl.append(option);
    selectEl.disabled = true;
    updateServerSettingsVisibility(null);
    return;
  }

  selectEl.disabled = false;
  settingsGuilds.forEach((guild) => {
    const option = document.createElement("option");
    option.value = guild.id;
    option.textContent = guild.name;
    selectEl.append(option);
  });

  // Prefer currently selected server in topbar, or first guild
  const preferred = settingsGuilds.find((g) => g.id === state.selectedServerId);
  settingsSelectedGuildId = preferred ? preferred.id : settingsGuilds[0].id;
  selectEl.value = settingsSelectedGuildId;

  const selectedGuild = settingsGuilds.find((g) => g.id === settingsSelectedGuildId);
  updateServerSettingsVisibility(selectedGuild);
}

function updateServerSettingsVisibility(guild) {
  const roleEl = document.getElementById("settingsServerRole");
  const contentEl = document.getElementById("serverSettingsContent");
  const lockedEl = document.getElementById("serverSettingsLocked");

  if (!guild) {
    roleEl.innerHTML = "";
    contentEl.classList.add("hidden");
    lockedEl.classList.remove("hidden");
    return;
  }

  if (guild.isAdmin) {
    roleEl.innerHTML = `<span class="admin-badge is-admin">Admin</span> You can change this server's settings`;
    contentEl.classList.remove("hidden");
    lockedEl.classList.add("hidden");
    loadGuildSettings(guild.id);
  } else {
    roleEl.innerHTML = `<span class="admin-badge not-admin">Member</span> Only admins can change these`;
    contentEl.classList.add("hidden");
    lockedEl.classList.remove("hidden");
  }
}

async function loadGuildSettings(guildId) {
  try {
    const data = await fetchJson(`/api/guilds/${guildId}/settings`);
    const settings = data.settings;
    const volumeEl = document.getElementById("guildSettingVolume");
    const announceEl = document.getElementById("guildSettingAnnounce");
    const autoplayEl = document.getElementById("guildSettingAutoplay");

    if (settings.defaultVolume) volumeEl.value = settings.defaultVolume;
    else volumeEl.value = 80;
    if (settings.announceTracks !== undefined) announceEl.checked = settings.announceTracks !== "false";
    else announceEl.checked = true;
    // On unless the server turned it off.
    autoplayEl.checked = settings.autoplayEnabled !== "false";
    document.getElementById("guildSettingVolumeValue").textContent = `${volumeEl.value}%`;

    // Fetch channels and populate dropdowns
    try {
      const channelData = await fetchJson(`/api/guilds/${guildId}/channels`);
      populateChannelSelect("guildSettingTextChannel", channelData.textChannels || [], settings.defaultTextChannelId || "");
      populateChannelSelect("guildSettingVoiceChannel", channelData.voiceChannels || [], settings.defaultVoiceChannelId || "");
    } catch {
      // Channel fetch failed, leave dropdowns at defaults
    }
  } catch {
    // Defaults are fine – might be 403 if not admin
  }
  serverSettingsChanges.markSaved();
}

function populateChannelSelect(selectId, channels, selectedId) {
  const select = document.getElementById(selectId);
  const firstOption = select.options[0]; // "Any channel" or "Not set"
  select.replaceChildren();
  select.append(firstOption);

  channels.forEach((ch) => {
    const option = document.createElement("option");
    option.value = ch.id;
    option.textContent = `# ${ch.name}`;
    select.append(option);
  });

  if (selectedId) select.value = selectedId;
}

function showSettingsFeedback(elementId, message, isError = false) {
  const el = document.getElementById(elementId);
  el.textContent = message;
  el.className = `settings-save-feedback ${isError ? "error" : "success"}`;
  setTimeout(() => {
    el.textContent = "";
    el.className = "settings-save-feedback";
  }, 3000);
}

function switchSettingsTab(tabName) {
  document.querySelectorAll(".settings-tab").forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.settingsTab === tabName);
  });
  document.getElementById("settingsPanelUser").classList.toggle("active", tabName === "user");
  document.getElementById("settingsPanelServer").classList.toggle("active", tabName === "server");
}

// ── Navigation ─────────────────────────────────────────────────────────
function switchView(viewName, { keepSearch = false } = {}) {
  state.currentView = viewName;

  // Update sidebar active state
  document.querySelectorAll(".sidebar-nav li[data-view]").forEach((li) => {
    const isActive = li.dataset.view === viewName;
    li.classList.toggle("active", isActive);
    if (isActive) {
      li.setAttribute("aria-current", "page");
    } else {
      li.removeAttribute("aria-current");
    }
  });
  // Pages reached from Library light the Library tab; a detail page keeps the tab it came from.
  const LIBRARY_VIEWS = ["library", "liked", "history", "playlists", "mixes"];
  const tabView = LIBRARY_VIEWS.includes(viewName) ? "library" : viewName === "collection" ? (LIBRARY_VIEWS.includes(collectionReturnView) ? "library" : collectionReturnView) : viewName;
  document.querySelectorAll(".mobile-tab[data-tab-view]").forEach((tab) => {
    const isActive = tab.dataset.tabView === tabView;
    tab.classList.toggle("active", isActive);
    if (isActive) {
      tab.setAttribute("aria-current", "page");
    } else {
      tab.removeAttribute("aria-current");
    }
  });

  // Toggle view sections
  document.querySelectorAll(".view-section").forEach((section) => {
    section.classList.remove("active");
  });

  const viewMap = {
    home: "viewHome",
    liked: "viewLiked",
    history: "viewHistory",
    playlists: "viewPlaylists",
    settings: "viewSettings",
    mixes: "viewMixes",
    collection: "viewCollection",
    browse: "viewBrowse",
    library: "viewLibrary",
    server: "viewServer",
  };

  const targetId = viewMap[viewName];
  if (targetId) {
    document.getElementById(targetId).classList.add("active");
  }

  // Load data for the view
  if (viewName === "home") loadHomeView({ keepSearch });
  if (viewName === "liked") loadLikedView();
  if (viewName === "history") loadHistoryView();
  if (viewName === "playlists") loadPlaylistsView();
  if (viewName === "settings") loadSettingsView();
  if (viewName === "mixes") void mixesView.open();
  if (viewName === "browse") void browseView.open();
  if (viewName === "server") serverView.render(state.lastPayload ?? null);
  if (viewName === "collection" && pendingCollection) {
    void collectionView.open(pendingCollection);
    pendingCollection = null;
  }
}

// "See all" on a Home shelf opens its songs as a collection page.
document.querySelectorAll(".shelf-see-all[data-see-shelf]").forEach((button) => {
  button.addEventListener("click", () => {
    const shelf = button.closest(".home-shelf");
    openCollection({
      eyebrow: button.dataset.seeShelf === "trending" ? "From your server" : "From your library",
      title: shelf?.querySelector(".shelf-title")?.textContent || "Songs",
      description: shelf?.querySelector(".shelf-subtitle")?.textContent || "",
      cover: "collage",
      tracks: shelfTracks.get(button.dataset.seeShelf) ?? [],
    });
  });
});

/** What the collection page shows next, and the page Back returns to. */
let pendingCollection = null;
let collectionReturnView = "home";

function openCollection(collection) {
  if (state.currentView !== "collection") collectionReturnView = state.currentView || "home";
  pendingCollection = collection;
  switchView("collection");
}

// ── Refresh ────────────────────────────────────────────────────────────
createQueueDrag({
  list: elements.queueList,
  moveTrack: async (from, to, encodedTrack) => {
    try {
      await postGuildJson(`/api/queue/${from}/move`, { to, encodedTrack });
    } catch (error) {
      setErrorBanner(error?.message || "Couldn't move that song.");
    }
    await refreshState();
  },
});

async function refreshState() {
  try {
    const healthPayload = await fetchJson("/api/health");
    const statePayload = await fetchGuildJson("/api/state");

    if (healthPayload && statePayload) {
      renderState({ ...statePayload, bot: healthPayload.bot, lavalink: healthPayload.lavalink });
    } else if (healthPayload) {
      // If we only have health, render a partial state (e.g. no server selected yet)
      renderState({ bot: healthPayload.bot, lavalink: healthPayload.lavalink, connected: false, queue: [] });
    }
  } catch (error) {
    // Console log the error but don't crash the update loop
    console.error("Refresh state error:", error);
  }
}

async function refreshVoiceChannels() {
  const payload = await fetchJson("/api/voice-channels");
  if (payload) {
    renderVoiceChannels(payload.voiceChannels, state.selectedVoiceChannelId, payload.viewerVoiceChannelId || "");
  }
}

// ── Selection Manager ──────────────────────────────────────────────────
class SelectionManager {
  constructor(listId, selectAllId, countId, playBtnId) {
    this.listId = listId;
    this.selectAllEl = document.getElementById(selectAllId);
    this.countEl = document.getElementById(countId);
    this.playBtnEl = document.getElementById(playBtnId);

    this.selectAllEl.addEventListener("change", () => this.toggleAll(this.selectAllEl.checked));
    this.playBtnEl.addEventListener("click", () => this.playSelected());
  }

  getDefaultPlayButtonHtml() {
    return '<svg viewBox="0 0 24 24" fill="currentColor" style="width:16px;height:16px"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg> Play Selected';
  }

  getCheckboxes() {
    return document.querySelectorAll(`#${this.listId} .track-select-checkbox`);
  }

  reset() {
    this.selectAllEl.checked = false;
    this.countEl.textContent = "";
    this.playBtnEl.disabled = true;
  }

  update() {
    const boxes = this.getCheckboxes();
    const checked = [...boxes].filter((cb) => cb.checked);
    const count = checked.length;
    this.countEl.textContent = count > 0 ? `${count} selected` : "";
    this.playBtnEl.disabled = count === 0;
    this.selectAllEl.checked = boxes.length > 0 && count === boxes.length;
  }

  toggleAll(checked) {
    const boxes = this.getCheckboxes();
    boxes.forEach((cb) => {
      cb.checked = checked;
      const row = cb.closest(".track-card, .history-row");
      if (row) row.classList.toggle("selected", checked);
    });
    this.update();
  }

  async playSelected() {
    const boxes = this.getCheckboxes();
    const tracks = [...boxes]
      .filter((cb) => cb.checked)
      .map((cb) => cb.dataset.encodedTrack)
      .filter(Boolean);
    if (!tracks.length) return;

    const trackChunks = chunkTracksForQueueSelection(tracks);
    const batchResults = [];
    let queuedTracks = 0;
    let processedTracks = 0;
    this.playBtnEl.disabled = true;
    this.playBtnEl.textContent = `Queueing 0 / ${tracks.length}...`;
    let completionMessage = "";
    try {
      for (const chunk of trackChunks) {
        const result = await postGuildJson("/api/queue/batch", { encodedTracks: chunk });
        batchResults.push(result);
        queuedTracks += Number.isFinite(result?.summary?.queuedTracks) ? result.summary.queuedTracks : 0;
        processedTracks += chunk.length;
        this.playBtnEl.textContent = `Queueing ${processedTracks} / ${tracks.length}...`;
      }

      const summary = mergeQueueBatchResults(tracks.length, batchResults);

      if (summary?.skippedTracks > 0) {
        const skippedLabel = summary.skippedTracks === 1 ? "track was" : "tracks were";
        const warningDetail = summary.warnings[0] ? ` ${summary.warnings[0]}` : "";
        setErrorBanner(
          `Queued ${summary.queuedTracks} of ${summary.requestedTracks} selected tracks. ${summary.skippedTracks} ${skippedLabel} skipped.${warningDetail}`,
        );
      } else {
        setErrorBanner("");
      }

      await refreshState();
      this.toggleAll(false);
      if (summary?.nowPlayingFromSelection) {
        completionMessage = `Playing 1 now, ${Math.max(0, summary.queuedTracks - 1)} up next`;
      } else if (summary?.queuedTracks) {
        completionMessage = `Queued ${summary.queuedTracks} tracks`;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to queue selected tracks.";
      if (queuedTracks > 0) {
        setErrorBanner(`Queued ${queuedTracks} of ${tracks.length} selected tracks before queueing stopped. ${message}`);
        await refreshState();
        this.toggleAll(false);
        completionMessage = `Queued ${queuedTracks} tracks`;
      } else {
        setErrorBanner(message);
      }
    } finally {
      if (completionMessage) {
        this.playBtnEl.textContent = completionMessage;
        await new Promise((resolve) => setTimeout(resolve, 1400));
      }
      this.playBtnEl.innerHTML = this.getDefaultPlayButtonHtml();
      this.update();
    }
  }
}

const likedSelection = new SelectionManager("likedList", "likedSelectAll", "likedSelectionCount", "likedPlaySelected");
const historySelection = new SelectionManager("historyList", "historySelectAll", "historySelectionCount", "historyPlaySelected");
const playlistSelection = new SelectionManager("playlistDetailTracks", "playlistSelectAll", "playlistSelectionCount", "playlistPlaySelected");

// Shared song menu (Play now / Play next / Add to queue / Like / Add to playlist).
const trackMenu = createTrackMenu({
  api: { postGuildJson },
  isLiked: (track) => state.likedTrackIds.has(getTrackKey(track) || ""),
  actions: {
    refreshState,
    toggleLike: (track) => toggleTrackLike(track),
    addToPlaylist: (track) => promptAddToPlaylist(track),
    showError: (message) => setErrorBanner(message),
  },
});

const homeExtras = createHomeExtras({
  api: { fetchJson, postGuildJson },
  helpers: { buildShelfCard, createArtworkImage, createMusicNotePlaceholder, getArtworkUrl },
  callbacks: {
    refreshState,
    showError: (message) => setErrorBanner(message),
    openView: (view) => switchView(view),
    openCollection: (collection) => openCollection(collection),
  },
});

const mixesView = createMixesView({
  api: { fetchJson },
  homeExtras,
  helpers: {
    createArtworkImage,
    createEmptyState,
    createTrackMoreButton: (track, host) => trackMenu.createMoreButton(track, host),
    displayTrack,
    formatDuration,
    getArtworkUrl,
    normalizeTrack,
  },
  callbacks: { showError: (message) => setErrorBanner(message) },
});
const collectionView = createCollectionView({
  homeExtras,
  helpers: {
    createArtworkImage,
    createEmptyState,
    createTrackMoreButton: (track, host) => trackMenu.createMoreButton(track, host),
    displayTrack,
    formatDuration,
    getArtworkUrl,
    normalizeTrack,
  },
  callbacks: {
    showError: (message) => setErrorBanner(message),
    back: () => switchView(collectionReturnView),
  },
});
const browseView = createBrowseView({
  api: { fetchJson },
  callbacks: { openCollection: (collection) => openCollection(collection) },
});
const serverView = createServerView({
  elements,
  callbacks: {
    getState: () => state.lastPayload ?? null,
    openServerSettings: () => {
      switchView("settings");
      switchSettingsTab("server");
    },
  },
});
document.querySelectorAll("[data-library-go]").forEach((button) => {
  button.addEventListener("click", () => switchView(button.dataset.libraryGo));
});
homeExtras.bindEvents();

const playlistsDomain = createPlaylistsDomain({
  state,
  elements,
  api: {
    fetchJson,
    postJson,
    deleteJson,
    postGuildJson,
  },
  spotifyDraftStorage: {
    load: loadSpotifyImportDraft,
    save: saveSpotifyImportDraft,
    clear: clearSpotifyImportDraft,
  },
  helpers: {
    displayArtist,
    displayTitle,
    displayTrack,
    createEmptyState,
    formatDuration,
    getArtworkUrl,
    getTrackKey,
    normalizeTrack,
    timeAgo,
    trackToLibraryPayload,
    createCoverArt,
    createTrackMoreButton: (track, host) => trackMenu.createMoreButton(track, host),
  },
  callbacks: {
    refreshState,
    setErrorBanner,
    setPlaylistImportNotice,
    toggleTrackLike,
  },
  playlistSelection,
});

const {
  ensurePlaylistsLoaded,
  openPlaylistPicker,
  renderSpotifyStatus,
  refreshSpotifyStatus,
  openSpotifyImportModal,
  loadPlaylistsView,
  openPlaylistDetail,
  bindEvents: bindPlaylistDomainEvents,
  shouldReopenImportAfterCallback,
} = playlistsDomain;

const youtubeImport = createYouTubeImport({
  api: { postJson },
  callbacks: {
    setPlaylistImportNotice,
    async afterImport(result) {
      state.playlistsLoaded = false;
      await loadPlaylistsView();
      await openPlaylistDetail(result.playlist.id, result.playlist.name);
    },
  },
});
youtubeImport.bindEvents();

// ── Event Listeners ────────────────────────────────────────────────────
// Sidebar navigation
document.querySelectorAll(".mobile-tab[data-tab-view]").forEach((tab) => {
  tab.addEventListener("click", () => switchView(tab.dataset.tabView));
});

document.querySelectorAll(".sidebar-nav li[data-view]").forEach((li) => {
  li.addEventListener("click", () => switchView(li.dataset.view));
  // The items are list entries, so Enter and Space are wired up by hand.
  li.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      li.click();
    }
  });
});

// User profile dropdown
document.getElementById("userProfile").addEventListener("click", (e) => {
  const dropdown = document.getElementById("userDropdown");
  dropdown.classList.toggle("hidden");
  e.stopPropagation();
});
document.addEventListener("click", () => {
  document.getElementById("userDropdown").classList.add("hidden");
});

// Logout buttons
document.getElementById("logoutBtn").addEventListener("click", logout);

bindPlaylistDomainEvents();

// Search
installCarouselArrows(document.getElementById("homeShelvesContainer"));

const searchSuggest = createSearchSuggest({
  form: elements.searchForm,
  input: elements.searchInput,
  // Song titles and artists from the user's liked songs and recent plays.
  loadLibraryTerms: async () => {
    const [liked, history] = await Promise.all([
      ensureLikedLibraryLoaded().catch(() => []),
      fetchJson("/api/history").then((data) => data?.tracks ?? []).catch(() => []),
    ]);
    const tracks = [...(liked ?? []).map((item) => item.track ?? item), ...history.map((item) => item.track)];
    const terms = new Set();
    for (const track of tracks) {
      if (!track) continue;
      const shown = displayTrack(track);
      if (shown.title) terms.add(shown.title);
      if (shown.artist) terms.add(shown.artist);
    }
    return [...terms];
  },
});

elements.searchForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const query = elements.searchInput.value.trim();
  if (!query) { setFeedback("Enter a search query first.", true); return; }
  searchSuggest.remember(query);

  // Switch to home view if not already
  if (state.currentView !== "home") switchView("home", { keepSearch: true });

  // Show search results section and hide home shelves/hero
  if (elements.searchResultsSection) elements.searchResultsSection.style.display = "block";
  const shelvesContainer = document.getElementById("homeShelvesContainer");
  const homeHero = document.getElementById("homeHero");
  if (shelvesContainer) shelvesContainer.style.display = "none";
  if (homeHero) homeHero.style.display = "none";
  document.getElementById("viewHome")?.classList.add("is-searching");

  const resultsTitle = elements.searchResultsSection?.querySelector(".section-title");
  if (resultsTitle) resultsTitle.textContent = `Results for “${query}”`;
  setFeedback("");
  renderSearchArtists([]);
  elements.searchResults.replaceChildren(createEmptyState("Searching…", "grid-column: 1 / -1;"));
  try {
    const payload = await fetchJson(`/api/search?q=${encodeURIComponent(query)}`);
    state.searchResults = payload.results;
    renderSearchArtists(payload.artists);
    renderSearchResults(payload.results, query);
    setFeedback(payload.results.length ? `${payload.results.length} song${payload.results.length === 1 ? "" : "s"}` : "");
  } catch (error) {
    renderSearchResults([], query);
    setFeedback(error.message || "Search failed.", true);
  }
});
// Mobile Queue Toggle
if (elements.mobileQueueToggle && elements.queueOverlay && elements.rightSidebar) {
  elements.mobileQueueToggle.addEventListener("click", () => {
    elements.rightSidebar.classList.add("open");
    elements.queueOverlay.classList.remove("hidden");
  });

  elements.queueOverlay.addEventListener("click", () => {
    elements.rightSidebar.classList.remove("open");
    elements.queueOverlay.classList.add("hidden");
  });
}

// Mobile Nav Toggle
if (elements.mobileNavToggle && elements.navOverlay && elements.sidebar) {
  elements.mobileNavToggle.addEventListener("click", () => {
    elements.sidebar.classList.add("nav-open");
    elements.navOverlay.classList.remove("hidden");
  });

  elements.navOverlay.addEventListener("click", () => {
    elements.sidebar.classList.remove("nav-open");
    elements.navOverlay.classList.add("hidden");
  });
  
  // Close nav on navigation click (for mobile experience)
  elements.sidebar.querySelectorAll(".sidebar-nav li").forEach(li => {
    li.addEventListener("click", () => {
      elements.sidebar.classList.remove("nav-open");
      elements.navOverlay.classList.add("hidden");
    });
  });
}


// Server/voice channel selection
elements.serverSelect.addEventListener("change", async () => {
  state.selectedServerId = elements.serverSelect.value;
  renderVoiceChannels(state.voiceChannels, null);
  await refreshState();
  if (state.currentView === "home") {
    await loadHomeView();
  }
});
elements.voiceChannelSelect.addEventListener("change", () => {
  state.selectedVoiceChannelId = elements.voiceChannelSelect.value;
});

// Queue actions
elements.queueList.addEventListener("click", async (e) => {
  const btn = e.target.closest(".queue-btn");
  if (!btn) return;
  const index = btn.getAttribute("data-index");
  if (index == null) return;
  try {
    if (btn.classList.contains("move-up-btn")) await postGuildJson(`/api/queue/${index}/move-up`);
    else if (btn.classList.contains("move-down-btn")) await postGuildJson(`/api/queue/${index}/move-down`);
    else if (btn.classList.contains("delete-btn")) await deleteGuildJson(`/api/queue/${index}`);
    await refreshState();
  } catch (error) {
    setErrorBanner(error.message || "Failed to modify queue.");
  }
});

if (elements.clearQueueButton) {
  elements.clearQueueButton.addEventListener("click", async () => {
    try {
      elements.clearQueueButton.disabled = true;
      await deleteGuildJson("/api/queue");
      await refreshState();
    } catch (error) {
      setErrorBanner(error.message || "Failed to clear queue.");
    }
  });
}

// Transport controls
elements.toggleConnectionButton.addEventListener("click", async () => {
  try {
    if (state.connected) {
      await postGuildJson("/api/disconnect");
    } else {
      if (!state.selectedVoiceChannelId) return;
      await postGuildJson("/api/connect", { voiceChannelId: state.selectedVoiceChannelId });
    }
    await refreshState();
  } catch (error) {
    setErrorBanner(error.message || "Unable to toggle connection.");
  }
});

elements.playPauseButton.addEventListener("click", async () => {
  try {
    if (state.playing && !state.paused) await postGuildJson("/api/pause");
    else await postGuildJson("/api/resume");
    await refreshState();
  } catch (error) {
    setErrorBanner(error.message || "Unable to toggle playback.");
  }
});

elements.skipButton.addEventListener("click", async () => {
  try { await postGuildJson("/api/skip"); await refreshState(); }
  catch (error) { setErrorBanner(error.message || "Unable to skip."); }
});

elements.stopButton.addEventListener("click", async () => {
  try { await postGuildJson("/api/stop"); await refreshState(); }
  catch (error) { setErrorBanner(error.message || "Unable to stop."); }
});

// Settings tab switching
document.querySelectorAll(".settings-tab").forEach((tab) => {
  tab.addEventListener("click", () => switchSettingsTab(tab.dataset.settingsTab));
});

// Settings volume slider (user)
document.getElementById("settingVolume").addEventListener("input", (e) => {
  document.getElementById("settingVolumeValue").textContent = `${e.target.value}%`;
});

// Settings volume slider (server)
document.getElementById("guildSettingVolume").addEventListener("input", (e) => {
  document.getElementById("guildSettingVolumeValue").textContent = `${e.target.value}%`;
});

// Unsaved-change tracking: each tab's save bar shows only while its form differs.
const userSettingsChanges = createSettingsChanges({
  form: document.getElementById("settingsPanelUser"),
  bar: document.getElementById("userSettingsBar"),
  serialize: () => JSON.stringify([
    document.getElementById("settingVolume").value,
    getThemeChoice(),
    document.getElementById("settingSaveHistory").checked,
    readHiddenShelvesFromToggles().join(","),
  ]),
});
const serverSettingsChanges = createSettingsChanges({
  form: document.getElementById("settingsPanelServer"),
  bar: document.getElementById("serverSettingsBar"),
  serialize: () => JSON.stringify([
    settingsSelectedGuildId,
    document.getElementById("guildSettingVolume").value,
    document.getElementById("guildSettingAnnounce").checked,
    document.getElementById("guildSettingAutoplay").checked,
    document.getElementById("guildSettingTextChannel").value,
    document.getElementById("guildSettingVoiceChannel").value,
  ]),
});

// Picking a theme previews it at once; Discard or leaving unsaved puts it back on next load.
document.getElementById("settingTheme").addEventListener("change", () => applyTheme(getThemeChoice()));

document.getElementById("homeShelvesShowAll").addEventListener("click", () => {
  document.querySelectorAll("#homeShelfToggles input[type=checkbox]").forEach((input) => { input.checked = true; });
  userSettingsChanges.refresh();
});

document.querySelector("[data-settings-discard=user]").addEventListener("click", () => {
  void loadSettingsView();
});
document.querySelector("[data-settings-discard=server]").addEventListener("click", () => {
  if (settingsSelectedGuildId) void loadGuildSettings(settingsSelectedGuildId);
});

// Save user settings
document.getElementById("saveUserSettingsBtn").addEventListener("click", async () => {
  try {
    await postJson("/api/settings", {
      defaultVolume: document.getElementById("settingVolume").value,
      theme: getThemeChoice(),
      saveHistory: document.getElementById("settingSaveHistory").checked ? "true" : "false",
      homeHiddenShelves: readHiddenShelvesFromToggles().join(","),
    });
    applyTheme(getThemeChoice());
    homeExtras.setHiddenShelves(readHiddenShelvesFromToggles());
    userSettingsChanges.confirmSaved();
  } catch (err) {
    showSettingsFeedback("userSettingsFeedback", "Failed to save settings.", true);
  }
});

// Server guild picker change
document.getElementById("settingsGuildSelect").addEventListener("change", (e) => {
  settingsSelectedGuildId = e.target.value;
  const guild = settingsGuilds.find((g) => g.id === settingsSelectedGuildId);
  updateServerSettingsVisibility(guild);
});

// Save server settings
document.getElementById("saveServerSettingsBtn").addEventListener("click", async () => {
  if (!settingsSelectedGuildId) return;
  try {
    await postJson(`/api/guilds/${settingsSelectedGuildId}/settings`, {
      defaultVolume: document.getElementById("guildSettingVolume").value,
      announceTracks: document.getElementById("guildSettingAnnounce").checked ? "true" : "false",
      autoplayEnabled: document.getElementById("guildSettingAutoplay").checked ? "true" : "false",
      defaultTextChannelId: document.getElementById("guildSettingTextChannel").value,
      defaultVoiceChannelId: document.getElementById("guildSettingVoiceChannel").value,
    });
    serverSettingsChanges.confirmSaved();
  } catch (err) {
    showSettingsFeedback("serverSettingsFeedback", err.message || "Failed to save server settings.", true);
  }
});

// Quick Shuffle button
document.getElementById("homeQuickPlay").addEventListener("click", quickShufflePlay);

// ── Boot ───────────────────────────────────────────────────────────────
async function boot() {
  const authCallbackResult = consumeAuthCallbackResult();
  const authenticated = await checkAuth(authCallbackResult);
  if (!authenticated) return;

  renderSpotifyStatus();
  const spotifyCallbackResult = consumeSpotifyCallbackResult();
  if (spotifyCallbackResult) {
    setPlaylistImportNotice(spotifyCallbackResult.message, spotifyCallbackResult.isError);
  }

  initializeResponsiveLayoutShell();

  fetchJson("/api/settings")
    .then((data) => {
      applyTheme(data?.settings?.theme);
      homeExtras.setHiddenShelves(parseHiddenShelves(data?.settings?.homeHiddenShelves));
    })
    .catch(() => {});

  // Set up polling early so UI stays alive even if initial loads fail
  setInterval(refreshState, POLL_INTERVAL_MS);

  try {
    // These can run in parallel
    await Promise.allSettled([
      ensureLikedLibraryLoaded(),
      refreshVoiceChannels().then(() => refreshState()), // Refresh state immediately after server list is known
      refreshSpotifyStatus(),
    ]);
    
    renderSearchResults([]);
    updateLikedCount();
    loadHomeView();

    if (spotifyCallbackResult && shouldReopenImportAfterCallback()) {
      switchView("playlists");
      await openSpotifyImportModal({
        preserveDraft: true,
        statusMessage: spotifyCallbackResult.isError
          ? spotifyCallbackResult.message
          : "Spotify connected. Continue the playlist import when ready.",
        isError: spotifyCallbackResult.isError,
        focusInput: !spotifyCallbackResult.isError,
      });
    }
  } catch (error) {
    console.error("Boot sequence partially failed:", error);
    setErrorBanner("Dashboard loaded with some errors. Please check system status.");
  }
}

boot();
