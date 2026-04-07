const POLL_INTERVAL_MS = 2000;

// ── Auth ───────────────────────────────────────────────────────────────
function clearLegacySessionStorage() {
  localStorage.removeItem("lm_token");
  localStorage.removeItem("lm_user");
}

function handleUnauthorized() {
  clearLegacySessionStorage();
  window.location.reload();
}

async function logout() {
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

// ── State ──────────────────────────────────────────────────────────────
const state = {
  voiceChannels: [],
  selectedVoiceChannelId: "",
  selectedServerId: "",
  viewerVoiceChannelId: "",
  searchResults: [],
  playing: false,
  paused: false,
  currentView: "home",
  user: null,
  likedTracks: [],
  likedTrackIds: new Map(),
  likedLoaded: false,
  playlists: [],
  playlistsLoaded: false,
  playlistPickerTrack: null,
};

// ── Boot decision: show login or app ──────────────────────────────────
async function checkAuth() {
  try {
    const res = await fetch("/api/auth/me", {
      credentials: "same-origin",
    });
    const data = await res.json();
    if (!data.authenticated) {
      clearLegacySessionStorage();
      document.getElementById("loginOverlay").classList.remove("hidden");
      document.getElementById("appLayout").classList.add("hidden");
      return false;
    }
    state.user = data.user;
  } catch {
    document.getElementById("loginOverlay").classList.remove("hidden");
    document.getElementById("appLayout").classList.add("hidden");
    return false;
  }

  clearLegacySessionStorage();
  document.getElementById("loginOverlay").classList.add("hidden");
  document.getElementById("appLayout").classList.remove("hidden");

  // Set user avatar
  const avatarUrl = state.user.avatar
    ? `https://cdn.discordapp.com/avatars/${state.user.userId}/${state.user.avatar}.png?size=64`
    : `https://ui-avatars.com/api/?name=${encodeURIComponent(state.user.username)}&background=43d9bd&color=121212`;

  document.getElementById("userAvatar").src = avatarUrl;
  document.getElementById("dropdownUsername").textContent = state.user.username;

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
  skipButton: document.getElementById("skipButton"),
  stopButton: document.getElementById("stopButton"),
  thumb: document.querySelector(".squgl-player-container .thumb"),
  timeCurrent: document.querySelector(".time-current"),
  timeTotal: document.getElementById("totalTime"),
  trackRowTemplate: document.getElementById("trackRowTemplate"),
  voiceChannelSelect: document.getElementById("voiceChannelSelect"),
  voiceDetail: document.getElementById("voiceDetail"),
  voiceStatus: document.getElementById("voiceStatus"),
};

let playerBarResizeObserver = null;
let playerBarResizeRaf = 0;
let responsiveLayoutReady = false;

// ── Helpers ────────────────────────────────────────────────────────────
function formatDuration(durationMs) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return "Live";
  }
  const totalSeconds = Math.floor(durationMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function timeAgo(dateStr) {
  const diff = Date.now() - new Date(dateStr).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function setFeedback(message = "", isError = false) {
  elements.searchFeedback.textContent = message;
  elements.searchFeedback.style.color = isError ? "var(--danger)" : "var(--muted)";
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

function setErrorBanner(message) {
  if (!message) {
    elements.errorBanner.classList.add("hidden");
    elements.errorBanner.textContent = "";
    return;
  }
  elements.errorBanner.textContent = message;
  elements.errorBanner.classList.remove("hidden");
}

function getArtworkUrl(track) {
  if (track.artworkUrl) return track.artworkUrl;
  if (track.sourceName === "youtube" && track.identifier) {
    return `https://img.youtube.com/vi/${track.identifier}/mqdefault.jpg`;
  }
  return null;
}

function getTrackKey(track) {
  return track.identifier || track.encodedTrack || "";
}

function normalizeTrack(track) {
  return {
    encodedTrack: track.encodedTrack,
    identifier: getTrackKey(track),
    title: track.title,
    author: track.author,
    durationMs: track.durationMs,
    uri: track.uri ?? null,
    artworkUrl: track.artworkUrl ?? null,
    sourceName: track.sourceName ?? null,
    isStream: Boolean(track.isStream),
    queueSource: track.queueSource ?? null,
    autoplaySeedTrackId: track.autoplaySeedTrackId ?? null,
    recommendationReasons: Array.isArray(track.recommendationReasons) ? [...track.recommendationReasons] : [],
  };
}

function trackToLibraryPayload(track) {
  const normalized = normalizeTrack(track);
  return {
    encodedTrack: normalized.encodedTrack,
    identifier: normalized.identifier,
    title: normalized.title,
    author: normalized.author,
    durationMs: normalized.durationMs,
    uri: normalized.uri,
    artworkUrl: normalized.artworkUrl,
    sourceName: normalized.sourceName,
    isStream: normalized.isStream,
    queueSource: normalized.queueSource,
    autoplaySeedTrackId: normalized.autoplaySeedTrackId,
    recommendationReasons: normalized.recommendationReasons,
  };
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
  document.querySelectorAll(".like-action-btn[data-track-key]").forEach((button) => {
    const isLiked = state.likedTrackIds.has(button.dataset.trackKey || "");
    button.classList.toggle("liked", isLiked);
    button.title = isLiked ? "Unlike" : "Like";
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
    likedList.innerHTML =
      '<div class="empty-state" style="grid-column: 1 / -1;">No liked tracks yet. Like songs from search results!</div>';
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

async function ensurePlaylistsLoaded(force = false) {
  if (state.playlistsLoaded && !force) {
    return state.playlists;
  }

  const data = await fetchJson("/api/playlists");
  if (!data) {
    return state.playlists;
  }

  state.playlists = data.playlists;
  state.playlistsLoaded = true;
  return state.playlists;
}

function setPlaylistPickerStatus(message = "", isError = false) {
  elements.playlistPickerStatus.textContent = message;
  elements.playlistPickerStatus.classList.toggle("error", isError);
}

function setPlaylistPickerBusy(isBusy) {
  elements.playlistPickerCreateButton.disabled = isBusy;
  elements.playlistPickerCreateInput.disabled = isBusy;
  elements.playlistPickerList
    .querySelectorAll(".playlist-picker-item")
    .forEach((button) => {
      button.disabled = isBusy;
    });
}

function renderPlaylistPickerList() {
  elements.playlistPickerList.replaceChildren();

  if (!state.playlists.length) {
    elements.playlistPickerEmpty.classList.remove("hidden");
    return;
  }

  elements.playlistPickerEmpty.classList.add("hidden");

  state.playlists.forEach((playlist) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "playlist-picker-item";
    button.dataset.playlistId = String(playlist.id);
    button.innerHTML = `
      <span class="playlist-picker-item-name">${playlist.name}</span>
      <span class="playlist-picker-item-meta">Created ${timeAgo(playlist.created_at)}</span>
    `;
    elements.playlistPickerList.append(button);
  });
}

function closePlaylistPicker() {
  state.playlistPickerTrack = null;
  elements.playlistPickerOverlay.classList.add("hidden");
  elements.playlistPickerCreateForm.reset();
  setPlaylistPickerBusy(false);
  setPlaylistPickerStatus("");
}

function openPlaylistPicker(track) {
  state.playlistPickerTrack = normalizeTrack(track);
  elements.playlistPickerTitle.textContent = "Add to playlist";
  elements.playlistPickerTrackMeta.textContent = `${track.title} • ${track.author}`;
  elements.playlistPickerCreateForm.reset();
  renderPlaylistPickerList();
  setPlaylistPickerStatus("");
  setPlaylistPickerBusy(false);
  elements.playlistPickerOverlay.classList.remove("hidden");

  const firstPlaylistButton = elements.playlistPickerList.querySelector(".playlist-picker-item");
  if (firstPlaylistButton) {
    firstPlaylistButton.focus();
  } else {
    elements.playlistPickerCreateInput.focus();
  }
}

async function createPlaylist(name) {
  const trimmedName = name.trim();
  if (!trimmedName) {
    throw new Error("Enter a playlist name first.");
  }

  const created = await postJson("/api/playlists", { name: trimmedName });
  state.playlistsLoaded = false;
  const playlists = await ensurePlaylistsLoaded(true);
  return playlists.find((playlist) => playlist.id === created.id) ?? {
    id: created.id,
    name: trimmedName,
    created_at: new Date().toISOString(),
  };
}

async function addTrackToPlaylist(playlist) {
  if (!state.playlistPickerTrack) {
    return;
  }

  await postJson(`/api/playlists/${playlist.id}/tracks`, trackToLibraryPayload(state.playlistPickerTrack));
  closePlaylistPicker();

  if (state.currentView === "playlists") {
    if (currentPlaylistId === playlist.id) {
      await openPlaylistDetail(playlist.id, playlist.name);
    } else {
      await loadPlaylistsView();
    }
  }
}

// ── Fetch wrappers (with auth) ─────────────────────────────────────────
async function fetchJson(url) {
  const response = await fetch(url, {
    credentials: "same-origin",
  });
  if (response.status === 401) {
    handleUnauthorized();
    throw new Error("Unauthorized");
  }
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Request failed");
  return payload;
}

async function postJson(url, body = {}) {
  const response = await fetch(url, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.status === 401) {
    handleUnauthorized();
    throw new Error("Unauthorized");
  }
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Request failed");
  return payload;
}

async function deleteJson(url) {
  const response = await fetch(url, {
    method: "DELETE",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
  });
  if (response.status === 401) {
    handleUnauthorized();
    throw new Error("Unauthorized");
  }
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Request failed");
  return payload;
}

function getSelectedGuildId() {
  if (typeof state.selectedServerId !== "string" || state.selectedServerId === "undefined") {
    return "";
  }

  return state.selectedServerId;
}

function buildGuildScopedUrl(url, guildId = getSelectedGuildId()) {
  if (!guildId) {
    return url;
  }

  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}guildId=${encodeURIComponent(guildId)}`;
}

async function fetchGuildJson(url, guildId) {
  return fetchJson(buildGuildScopedUrl(url, guildId));
}

async function postGuildJson(url, body = {}, guildId) {
  return postJson(buildGuildScopedUrl(url, guildId), body);
}

async function deleteGuildJson(url, guildId) {
  return deleteJson(buildGuildScopedUrl(url, guildId));
}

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
  const playBtn = fragment.querySelector(".play-action-btn");
  const likeBtn = fragment.querySelector(".like-action-btn");
  const playlistBtn = fragment.querySelector(".playlist-action-btn");
  const artContainer = fragment.querySelector(".track-card-art");
  const trackKey = getTrackKey(track);

  title.textContent = track.title;
  title.title = track.title;

  const artworkUrl = getArtworkUrl(track);
  if (artworkUrl) {
    artContainer.style.backgroundImage = `url('${artworkUrl}')`;
    artContainer.style.backgroundSize = "cover";
    artContainer.style.backgroundPosition = "center";
    const svgIcon = artContainer.querySelector(":scope > svg");
    if (svgIcon) svgIcon.remove();
  }

  const metaText = [track.author, formatDuration(track.durationMs)]
    .filter(Boolean)
    .join(" • ");
  meta.textContent = metaText;
  meta.title = metaText;

  playBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    actionHandler(track);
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

function buildShelfCard(track, badge) {
  const card = document.createElement("div");
  card.className = "shelf-card";

  const artworkUrl = getArtworkUrl(track);
  const artHtml = artworkUrl
    ? `<img src="${artworkUrl}" alt="" loading="lazy" />`
    : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="width:32px;height:32px"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg>`;

  card.innerHTML = `
    <div class="shelf-card-art">
      ${artHtml}
      <div class="shelf-play-overlay">
        <button type="button" class="shelf-play-btn" title="Add to queue">
          <svg viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
        </button>
      </div>
    </div>
    <div class="shelf-card-info">
      <span class="shelf-card-title" title="${track.title}">${track.title}</span>
      <span class="shelf-card-meta" title="${track.author}">${track.author}</span>
      ${badge ? `<span class="shelf-card-badge">${badge}</span>` : ""}
    </div>
  `;

  // Click play button → append to queue
  const playBtn = card.querySelector(".shelf-play-btn");
  playBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    try {
      await postGuildJson("/api/queue", { encodedTrack: track.encodedTrack });
      await refreshState();
    } catch (err) {
      setErrorBanner(err.message || "Failed to queue track.");
    }
  });

  // Click card itself → also queue
  card.addEventListener("click", async () => {
    try {
      await postGuildJson("/api/queue", { encodedTrack: track.encodedTrack });
      await refreshState();
    } catch (err) {
      setErrorBanner(err.message || "Failed to queue track.");
    }
  });

  return card;
}

function populateShelf(carouselId, shelfId, items, mapFn) {
  const carousel = document.getElementById(carouselId);
  const shelf = document.getElementById(shelfId);
  carousel.replaceChildren();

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

async function loadHomeView() {
  // Restore home shelves and hero (may have been hidden by search)
  const shelvesContainer = document.getElementById("homeShelvesContainer");
  const homeHero = document.getElementById("homeHero");
  if (shelvesContainer) shelvesContainer.style.display = "";
  if (homeHero) homeHero.style.display = "";

  // Hide search results section
  if (elements.searchResultsSection) {
    elements.searchResultsSection.style.display = "none";
  }

  // Clear search input and results when returning to Home
  if (elements.searchInput) elements.searchInput.value = "";
  if (elements.searchFeedback) elements.searchFeedback.textContent = "";
  renderSearchResults([]);

  // Set greeting
  const greetingEl = document.getElementById("homeGreeting");
  const name = state.user?.username || "";
  greetingEl.textContent = `${getTimeGreeting()}${name ? ", " + name : ""}`;

  // Fetch suggestions
  try {
    const data = await fetchGuildJson("/api/home/suggestions");

    populateShelf("carouselJumpBackIn", "shelfJumpBackIn", data.jumpBackIn, (item) => ({
      track: item.track,
      badge: null,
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
      setErrorBanner("No tracks to shuffle — listen to some music first!");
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
function renderSearchResults(results) {
  elements.searchResults.replaceChildren();
  if (!results.length) {
    elements.searchResults.innerHTML =
      '<div class="empty-state" style="grid-column: 1 / -1;">No tracks found yet. Run a search above.</div>';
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

function renderQueue(queue) {
  elements.queueList.replaceChildren();
  if (!queue.length) {
    elements.queueList.innerHTML =
      '<li class="empty-state">Queue is empty. Add a track from search.</li>';
    return;
  }
  queue.forEach((track, index) => {
    const artworkUrl = getArtworkUrl(track);
    const isAutoplay = track.queueSource === "autoplay";
    const autoplayReasons = Array.isArray(track.recommendationReasons) && track.recommendationReasons.length
      ? ` • ${track.recommendationReasons.slice(0, 2).join(" · ")}`
      : "";
    const avatarHash = track.requestedByAvatar
      || (state.user && track.requestedByUserId === state.user.userId ? state.user.avatar : null);
    const requesterAvatar = track.requestedByUserId && avatarHash
      ? `https://cdn.discordapp.com/avatars/${track.requestedByUserId}/${avatarHash}.png?size=32`
      : null;
    const item = document.createElement("li");
    item.className = "queue-row";
    item.innerHTML = `
      <div class="queue-index">${index + 1}</div>
      ${artworkUrl ? `<img src="${artworkUrl}" class="queue-art" alt="" />` : `<div class="queue-art-placeholder"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="width: 20px; height: 20px; color: rgba(255,255,255,0.2);"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg></div>`}
      <div class="queue-track-info">
        <div class="queue-title-row">
          <strong class="queue-track-title truncate" title="${track.title}">${track.title}</strong>
          ${isAutoplay ? '<span class="queue-source-pill">Autoplay</span>' : ""}
        </div>
        <span class="queue-track-meta truncate" title="${track.author}">${track.author} • ${formatDuration(track.durationMs)}${isAutoplay ? autoplayReasons : ""}</span>
      </div>
      ${requesterAvatar ? `<img src="${requesterAvatar}" class="queue-requester" alt="${track.requestedByUsername || ''}" title="Added by ${track.requestedByUsername || 'Unknown'}" />` : `<div></div>`}
      <div class="queue-actions">
        <button class="queue-btn move-up-btn" data-index="${index}" title="${isAutoplay ? "Autoplay tracks reorder automatically" : "Move Up"}" ${isAutoplay ? "disabled" : ""}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="18 15 12 9 6 15"></polyline></svg>
        </button>
        <button class="queue-btn move-down-btn" data-index="${index}" title="${isAutoplay ? "Autoplay tracks reorder automatically" : "Move Down"}" ${isAutoplay ? "disabled" : ""}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
        </button>
        <button class="queue-btn delete-btn" data-index="${index}" title="Remove">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
        </button>
      </div>
    `;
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
    option.textContent = `${channel.name} (${channel.memberCount} listeners)`;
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
    if (elements.currentTitle) elements.currentTitle.textContent = payload.current.title;
    if (elements.currentMeta) {
      elements.currentMeta.textContent = `${payload.current.author} • ${formatDuration(payload.current.durationMs)}`;
    }
    if (elements.timeTotal) elements.timeTotal.textContent = formatDuration(payload.current.durationMs);
    if (elements.timeCurrent) elements.timeCurrent.textContent = formatDuration(payload.currentPositionMs);
    
    if (elements.progressWave && elements.thumb) {
      if (payload.current.durationMs > 0) {
        const percentage = Math.min((payload.currentPositionMs / payload.current.durationMs) * 100, 100);
        elements.progressWave.style.width = `${percentage}%`;
        elements.thumb.style.left = `calc(${percentage}% - 6px)`;
      } else {
        elements.progressWave.style.width = "100%";
        elements.thumb.style.left = `calc(100% - 6px)`;
      }
    }
    
    const artworkUrl = getArtworkUrl(payload.current);
    if (elements.albumArt) {
      if (artworkUrl) {
        elements.albumArt.style.backgroundImage = `url('${artworkUrl}')`;
        elements.albumArt.style.backgroundSize = "cover";
        elements.albumArt.style.backgroundPosition = "center";
        elements.albumArt.textContent = "";
      } else {
        elements.albumArt.style.backgroundImage = "none";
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
      elements.thumb.style.left = "-6px";
    }
    if (elements.albumArt) {
      elements.albumArt.style.backgroundImage = "none";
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

  setErrorBanner(payload.lastError);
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
  
  state.connected = payload.connected;
  state.paused = payload.paused;
  state.playing = payload.playing;

  if (payload.playing && !payload.paused) {
    elements.playPauseButton.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>';
    elements.playPauseButton.title = "Pause";
  } else {
    elements.playPauseButton.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>';
    elements.playPauseButton.title = "Play";
  }

  elements.skipButton.disabled = !payload.connected || !payload.current;
  elements.stopButton.disabled = !payload.connected || (!payload.current && !payload.queue.length);
}

// ── Liked Music View ───────────────────────────────────────────────────
async function loadLikedView() {
  try {
    await ensureLikedLibraryLoaded();
    renderLikedTracks();
  } catch (err) {
    document.getElementById("likedList").innerHTML =
      '<div class="empty-state" style="grid-column: 1 / -1;">Failed to load liked tracks.</div>';
  }
}

// ── History View ───────────────────────────────────────────────────────
async function loadHistoryView() {
  const historyList = document.getElementById("historyList");
  historyList.replaceChildren();
  historySelection.reset();

  try {
    const data = await fetchJson("/api/history");
    const tracks = data.tracks;

    if (!tracks.length) {
      historyList.innerHTML = '<div class="empty-state">No listening history yet. Start playing some music!</div>';
      return;
    }

    tracks.forEach((item, index) => {
      const artworkUrl = getArtworkUrl(item.track);
      const trackKey = getTrackKey(item.track);
      const row = document.createElement("li");
      row.className = "history-row";
      row.innerHTML = `
        <input type="checkbox" class="track-select-checkbox" data-encoded-track="${item.track.encodedTrack}" />
        <span class="history-index">${index + 1}</span>
        ${artworkUrl ? `<img src="${artworkUrl}" class="history-art" />` : `<div class="history-art" style="display: grid; place-items: center;"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="width: 24px; height: 24px; color: rgba(255,255,255,0.2);"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg></div>`}
        <div class="history-info">
          <span class="history-title">${item.track.title}</span>
          <span class="history-meta">${item.track.author} • ${formatDuration(item.track.durationMs)}</span>
        </div>
        <span class="history-time">${timeAgo(item.playedAt)}</span>
        <div class="history-actions">
          <button class="history-btn like-action-btn ${state.likedTrackIds.has(trackKey) ? "liked" : ""}" title="${state.likedTrackIds.has(trackKey) ? "Unlike" : "Like"}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
          </button>
          <button class="history-btn queue-history-btn" title="Add to queue">
            <svg viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
          </button>
        </div>
      `;

      const checkbox = row.querySelector(".track-select-checkbox");
      checkbox.addEventListener("change", () => {
        row.classList.toggle("selected", checkbox.checked);
        historySelection.update();
      });
      checkbox.addEventListener("click", (e) => e.stopPropagation());

      const likeButton = row.querySelector(".like-action-btn");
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

      row.querySelector(".queue-history-btn").addEventListener("click", async () => {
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
    historyList.innerHTML = '<div class="empty-state">Failed to load history.</div>';
  }
}

// ── Playlists View ─────────────────────────────────────────────────────
let currentPlaylistId = null;

async function loadPlaylistsView() {
  const playlistGrid = document.getElementById("playlistGrid");
  const playlistDetail = document.getElementById("playlistDetail");
  playlistGrid.replaceChildren();
  playlistDetail.classList.add("hidden");
  playlistGrid.style.display = "";

  try {
    const playlists = await ensurePlaylistsLoaded(true);

    if (!playlists.length) {
      playlistGrid.innerHTML = '<div class="empty-state" style="grid-column: 1 / -1;">No playlists yet. Create one to get started!</div>';
      return;
    }

    for (const playlist of playlists) {
      const card = document.createElement("div");
      card.className = "playlist-card";
      card.innerHTML = `
        <span class="playlist-card-name">${playlist.name}</span>
        <span class="playlist-card-meta">Created ${timeAgo(playlist.created_at)}</span>
        <div class="playlist-card-actions">
          <button class="playlist-delete-btn" title="Delete playlist">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
          </button>
        </div>
      `;

      card.addEventListener("click", (e) => {
        if (e.target.closest(".playlist-delete-btn")) return;
        openPlaylistDetail(playlist.id, playlist.name);
      });

      card.querySelector(".playlist-delete-btn").addEventListener("click", async (e) => {
        e.stopPropagation();
        if (!confirm(`Delete playlist "${playlist.name}"?`)) return;
        try {
          await deleteJson(`/api/playlists/${playlist.id}`);
          state.playlistsLoaded = false;
          loadPlaylistsView();
        } catch (err) {
          setErrorBanner("Failed to delete playlist.");
        }
      });

      playlistGrid.append(card);
    }
  } catch (err) {
    playlistGrid.innerHTML = '<div class="empty-state" style="grid-column: 1 / -1;">Failed to load playlists.</div>';
  }
}

async function openPlaylistDetail(playlistId, name) {
  const playlistGrid = document.getElementById("playlistGrid");
  const playlistDetail = document.getElementById("playlistDetail");
  const trackList = document.getElementById("playlistDetailTracks");
  const nameEl = document.getElementById("playlistDetailName");

  currentPlaylistId = playlistId;
  playlistGrid.style.display = "none";
  playlistDetail.classList.remove("hidden");
  nameEl.textContent = name;
  trackList.replaceChildren();
  playlistSelection.reset();

  try {
    const data = await fetchJson(`/api/playlists/${playlistId}/tracks`);
    const tracks = data.tracks;

    if (!tracks.length) {
      trackList.innerHTML = '<div class="empty-state">This playlist is empty.</div>';
      return;
    }

    tracks.forEach((item, index) => {
      const artworkUrl = getArtworkUrl(item.track);
      const trackKey = getTrackKey(item.track);
      const row = document.createElement("li");
      row.className = "history-row";
      row.innerHTML = `
        <input type="checkbox" class="track-select-checkbox" data-encoded-track="${item.track.encodedTrack}" />
        <span class="history-index">${index + 1}</span>
        ${artworkUrl ? `<img src="${artworkUrl}" class="history-art" />` : `<div class="history-art" style="display: grid; place-items: center;"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="width: 24px; height: 24px; color: rgba(255,255,255,0.2);"><path d="M9 18V5l12-2v13"></path><circle cx="6" cy="18" r="3"></circle><circle cx="18" cy="16" r="3"></circle></svg></div>`}
        <div class="history-info">
          <span class="history-title">${item.track.title}</span>
          <span class="history-meta">${item.track.author} • ${formatDuration(item.track.durationMs)}</span>
        </div>
        <span class="history-time">${timeAgo(item.addedAt)}</span>
        <div class="history-actions">
          <button class="history-btn like-action-btn ${state.likedTrackIds.has(trackKey) ? "liked" : ""}" title="${state.likedTrackIds.has(trackKey) ? "Unlike" : "Like"}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
          </button>
          <button class="history-btn queue-playlist-btn" title="Add to queue">
            <svg viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
          </button>
          <button class="history-btn remove-playlist-item-btn" title="Remove from playlist" style="color: #ff5252;">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        </div>
      `;

      const checkbox = row.querySelector(".track-select-checkbox");
      checkbox.addEventListener("change", () => {
        row.classList.toggle("selected", checkbox.checked);
        playlistSelection.update();
      });
      checkbox.addEventListener("click", (e) => e.stopPropagation());

      const likeButton = row.querySelector(".like-action-btn");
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

      row.querySelector(".queue-playlist-btn").addEventListener("click", async () => {
        try {
          await postGuildJson("/api/queue", { encodedTrack: item.track.encodedTrack });
          await refreshState();
        } catch (err) {
          setErrorBanner("Failed to queue track.");
        }
      });

      row.querySelector(".remove-playlist-item-btn").addEventListener("click", async () => {
        try {
          await deleteJson(`/api/playlists/${playlistId}/tracks/${item.id}`);
          openPlaylistDetail(playlistId, name);
        } catch (err) {
          setErrorBanner("Failed to remove track from playlist.");
        }
      });

      trackList.append(row);
    });
  } catch (err) {
    trackList.innerHTML = '<div class="empty-state">Failed to load playlist tracks.</div>';
  }
}

// ── Settings View ──────────────────────────────────────────────────────
let settingsGuilds = [];
let settingsSelectedGuildId = null;

async function loadSettingsView() {
  // Load user settings
  try {
    const data = await fetchJson("/api/settings");
    const settings = data.settings;
    const volumeEl = document.getElementById("settingVolume");
    const themeEl = document.getElementById("settingTheme");
    const saveHistoryEl = document.getElementById("settingSaveHistory");

    if (settings.defaultVolume) volumeEl.value = settings.defaultVolume;
    if (settings.theme) themeEl.value = settings.theme;
    if (settings.saveHistory !== undefined) saveHistoryEl.checked = settings.saveHistory !== "false";
    document.getElementById("settingVolumeValue").textContent = `${volumeEl.value}%`;
  } catch {
    // Defaults are fine
  }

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
    roleEl.innerHTML = `<span class="admin-badge is-admin">⚡ Admin</span> You can manage settings for this server`;
    contentEl.classList.remove("hidden");
    lockedEl.classList.add("hidden");
    loadGuildSettings(guild.id);
  } else {
    roleEl.innerHTML = `<span class="admin-badge not-admin">🔒 Member</span> View-only access`;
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
    autoplayEl.checked = settings.autoplayEnabled === "true";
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
function switchView(viewName) {
  state.currentView = viewName;

  // Update sidebar active state
  document.querySelectorAll(".sidebar-nav li[data-view]").forEach((li) => {
    li.classList.toggle("active", li.dataset.view === viewName);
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
  };

  const targetId = viewMap[viewName];
  if (targetId) {
    document.getElementById(targetId).classList.add("active");
  }

  // Load data for the view
  if (viewName === "home") loadHomeView();
  if (viewName === "liked") loadLikedView();
  if (viewName === "history") loadHistoryView();
  if (viewName === "playlists") loadPlaylistsView();
  if (viewName === "settings") loadSettingsView();
}

// ── Refresh ────────────────────────────────────────────────────────────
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
    const tracks = [...boxes].filter((cb) => cb.checked).map((cb) => cb.dataset.encodedTrack);
    if (!tracks.length) return;

    this.playBtnEl.disabled = true;
    this.playBtnEl.textContent = `Queueing ${tracks.length}...`;
    try {
      for (const encodedTrack of tracks) {
        await postGuildJson("/api/queue", { encodedTrack });
      }
      await refreshState();
      this.toggleAll(false);
    } catch (err) {
      setErrorBanner("Failed to queue selected tracks.");
    }
    this.playBtnEl.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" style="width:16px;height:16px"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg> Play Selected';
    this.update();
  }
}

const likedSelection = new SelectionManager("likedList", "likedSelectAll", "likedSelectionCount", "likedPlaySelected");
const historySelection = new SelectionManager("historyList", "historySelectAll", "historySelectionCount", "historyPlaySelected");
const playlistSelection = new SelectionManager("playlistDetailTracks", "playlistSelectAll", "playlistSelectionCount", "playlistPlaySelected");

// ── Event Listeners ────────────────────────────────────────────────────
// Sidebar navigation
document.querySelectorAll(".sidebar-nav li[data-view]").forEach((li) => {
  li.addEventListener("click", () => switchView(li.dataset.view));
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

// Playlist picker
elements.playlistPickerClose.addEventListener("click", closePlaylistPicker);
elements.playlistPickerCancel.addEventListener("click", closePlaylistPicker);
elements.playlistPickerOverlay.addEventListener("click", (e) => {
  if (e.target === elements.playlistPickerOverlay) {
    closePlaylistPicker();
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !elements.playlistPickerOverlay.classList.contains("hidden")) {
    closePlaylistPicker();
  }
});
elements.playlistPickerList.addEventListener("click", async (e) => {
  const button = e.target.closest(".playlist-picker-item");
  if (!button || !state.playlistPickerTrack) return;

  const playlistId = Number.parseInt(button.dataset.playlistId || "", 10);
  const playlist = state.playlists.find((item) => item.id === playlistId);
  if (!playlist) return;

  try {
    setPlaylistPickerBusy(true);
    setPlaylistPickerStatus(`Adding to ${playlist.name}...`);
    await addTrackToPlaylist(playlist);
  } catch (err) {
    setPlaylistPickerStatus(err.message || "Failed to add track to playlist.", true);
    setPlaylistPickerBusy(false);
  }
});
elements.playlistPickerCreateForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!state.playlistPickerTrack) return;

  try {
    setPlaylistPickerBusy(true);
    setPlaylistPickerStatus("Creating playlist...");
    const playlist = await createPlaylist(elements.playlistPickerCreateInput.value);
    setPlaylistPickerStatus(`Adding to ${playlist.name}...`);
    await addTrackToPlaylist(playlist);
  } catch (err) {
    setPlaylistPickerStatus(err.message || "Failed to create playlist.", true);
    setPlaylistPickerBusy(false);
  }
});

// Search
elements.searchForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const query = elements.searchInput.value.trim();
  if (!query) { setFeedback("Enter a search query first.", true); return; }

  // Switch to home view if not already
  if (state.currentView !== "home") switchView("home");

  // Show search results section and hide home shelves/hero
  if (elements.searchResultsSection) elements.searchResultsSection.style.display = "block";
  const shelvesContainer = document.getElementById("homeShelvesContainer");
  const homeHero = document.getElementById("homeHero");
  if (shelvesContainer) shelvesContainer.style.display = "none";
  if (homeHero) homeHero.style.display = "none";

  setFeedback("Searching...");
  try {
    const payload = await fetchJson(`/api/search?q=${encodeURIComponent(query)}`);
    state.searchResults = payload.results;
    renderSearchResults(payload.results);
    setFeedback(`${payload.results.length} result(s) ready.`);
  } catch (error) {
    renderSearchResults([]);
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

// Create playlist
document.getElementById("createPlaylistBtn").addEventListener("click", async () => {
  const name = prompt("Playlist name:");
  if (!name?.trim()) return;
  try {
    await createPlaylist(name);
    await loadPlaylistsView();
  } catch (err) {
    setErrorBanner(err.message || "Failed to create playlist.");
  }
});

// Playlist back button
document.getElementById("playlistBackBtn").addEventListener("click", () => {
  document.getElementById("playlistDetail").classList.add("hidden");
  document.getElementById("playlistGrid").style.display = "";
  currentPlaylistId = null;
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

// Save user settings
document.getElementById("saveUserSettingsBtn").addEventListener("click", async () => {
  try {
    await postJson("/api/settings", {
      defaultVolume: document.getElementById("settingVolume").value,
      theme: document.getElementById("settingTheme").value,
      saveHistory: document.getElementById("settingSaveHistory").checked ? "true" : "false",
    });
    showSettingsFeedback("userSettingsFeedback", "✓ Settings saved!");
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
    showSettingsFeedback("serverSettingsFeedback", "✓ Server settings saved!");
  } catch (err) {
    showSettingsFeedback("serverSettingsFeedback", err.message || "Failed to save server settings.", true);
  }
});

// Quick Shuffle button
document.getElementById("homeQuickPlay").addEventListener("click", quickShufflePlay);

// ── Boot ───────────────────────────────────────────────────────────────
async function boot() {
  const authenticated = await checkAuth();
  if (!authenticated) return;

  initializeResponsiveLayoutShell();

  // Set up polling early so UI stays alive even if initial loads fail
  setInterval(refreshState, POLL_INTERVAL_MS);

  try {
    // These can run in parallel
    await Promise.allSettled([
      ensureLikedLibraryLoaded(),
      refreshVoiceChannels().then(() => refreshState()), // Refresh state immediately after server list is known
    ]);
    
    renderSearchResults([]);
    updateLikedCount();
    loadHomeView();
  } catch (error) {
    console.error("Boot sequence partially failed:", error);
    setErrorBanner("Dashboard loaded with some errors. Please check system status.");
  }
}

boot();
