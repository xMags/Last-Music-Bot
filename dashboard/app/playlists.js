export function createPlaylistsDomain({
  state,
  elements,
  api,
  spotifyDraftStorage,
  helpers,
  callbacks,
  playlistSelection,
}) {
  let currentPlaylistId = null;

  function createArtworkImage(url, className, loading = "lazy") {
    const image = document.createElement("img");
    image.className = className;
    image.src = url;
    image.alt = "";
    image.loading = loading;
    image.referrerPolicy = "no-referrer";
    image.crossOrigin = "anonymous";
    return image;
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

  async function ensurePlaylistsLoaded(force = false) {
    if (state.playlistsLoaded && !force) {
      return state.playlists;
    }

    const data = await api.fetchJson("/api/playlists");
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
      const name = document.createElement("span");
      name.className = "playlist-picker-item-name";
      name.textContent = playlist.name;
      const meta = document.createElement("span");
      meta.className = "playlist-picker-item-meta";
      meta.textContent = `Created ${helpers.timeAgo(playlist.created_at)}`;
      button.append(name, meta);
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
    state.playlistPickerTrack = helpers.normalizeTrack(track);
    elements.playlistPickerTitle.textContent = "Add to playlist";
    elements.playlistPickerTrackMeta.textContent = `${helpers.displayTrack(track).title} • ${helpers.displayTrack(track).artist}`;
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

  function setSpotifyAccountBusy(isBusy) {
    state.spotifyAccountBusy = Boolean(isBusy);
    const spotifyConfigured = Boolean(state.spotifyStatus?.configured);
    const spotifyConnected = Boolean(state.spotifyStatus?.connected);

    elements.spotifyConnectButton.disabled = state.spotifyAccountBusy || !spotifyConfigured || spotifyConnected;
    elements.spotifyDisconnectButton.disabled = state.spotifyAccountBusy || !spotifyConnected;
  }

  function renderSpotifyStatus() {
    const spotifyConfigured = Boolean(state.spotifyStatus?.configured);
    const spotifyConnected = Boolean(state.spotifyStatus?.connected);
    const connectedAt = state.spotifyStatus?.account?.connectedAt;

    if (!spotifyConfigured) {
      elements.spotifyAccountMessage.textContent = "Spotify login is not configured on this host yet. Public playlist import can only use playlists that Spotify exposes to app credentials.";
    } else if (spotifyConnected) {
      elements.spotifyAccountMessage.textContent = connectedAt
        ? `Spotify is connected. Imports can use playlists you own or collaborate on. Public playlists still depend on what Spotify exposes. Linked ${helpers.timeAgo(connectedAt)}.`
        : "Spotify is connected. Imports can use playlists you own or collaborate on, while public playlists still depend on Spotify exposure.";
    } else {
      elements.spotifyAccountMessage.textContent = "Public playlists can work without login when Spotify exposes them to app credentials. Connect Spotify for playlists you own or collaborate on.";
    }

    elements.spotifyConnectButton.classList.toggle("hidden", spotifyConnected);
    elements.spotifyDisconnectButton.classList.toggle("hidden", !spotifyConnected);
    setSpotifyAccountBusy(state.spotifyAccountBusy);
  }

  async function refreshSpotifyStatus() {
    const status = await api.fetchJson("/api/spotify/status");
    state.spotifyStatus = {
      configured: Boolean(status?.configured),
      connected: Boolean(status?.connected),
      account: status?.account ?? null,
    };
    renderSpotifyStatus();
    return state.spotifyStatus;
  }

  function validateSpotifyPlaylistUrl(value) {
    const trimmedValue = value.trim();
    if (!trimmedValue) {
      return { valid: false, message: "Enter a Spotify playlist URL." };
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(trimmedValue);
    } catch {
      return { valid: false, message: "Enter a valid Spotify playlist URL." };
    }

    if (parsedUrl.hostname.trim().toLowerCase() !== "open.spotify.com") {
      return { valid: false, message: "Use a Spotify playlist URL from open.spotify.com." };
    }

    const pathSegments = parsedUrl.pathname
      .split("/")
      .map((segment) => segment.trim())
      .filter(Boolean);
    const normalizedSegments = pathSegments[0]?.startsWith("intl-")
      ? pathSegments.slice(1)
      : pathSegments;
    const playlistIndex = normalizedSegments.indexOf("playlist");

    if (playlistIndex === -1 || !normalizedSegments[playlistIndex + 1]) {
      if (normalizedSegments.includes("track") || normalizedSegments.includes("album")) {
        return { valid: false, message: "Spotify import currently supports playlist URLs only." };
      }

      return { valid: false, message: "Enter a Spotify playlist URL." };
    }

    return { valid: true };
  }

  function buildSpotifyImportSummary(result) {
    const skippedUnsupported = Number(result?.summary?.skippedUnsupported || 0);
    const skippedUnresolvable = Number(result?.summary?.skippedUnresolvable || 0);
    const skipped = skippedUnsupported + skippedUnresolvable;
    const imported = Number(result?.summary?.importedTracks || 0);
    const appended = Number(result?.summary?.appendedTracks || 0);

    if (!result?.created && imported === 0 && appended === 0 && skipped === 0) {
      return "Playlist is already up to date.";
    }

    const primaryMessage = !result?.created && appended > 0
      ? `Appended ${appended} new track occurrence${appended === 1 ? "" : "s"}`
      : `Imported ${imported} track${imported === 1 ? "" : "s"}`;

    if (!skipped) {
      return `${primaryMessage}.`;
    }

    const skippedParts = [];
    if (skippedUnsupported > 0) {
      skippedParts.push(`${skippedUnsupported} unsupported`);
    }
    if (skippedUnresolvable > 0) {
      skippedParts.push(`${skippedUnresolvable} unavailable`);
    }

    return `${primaryMessage}, skipped ${skippedParts.join(" and ")}.`;
  }

  function setSpotifyImportStatus(message = "", isError = false) {
    elements.spotifyImportStatus.textContent = message;
    elements.spotifyImportStatus.classList.toggle("error", isError);
  }

  function setSpotifyImportBusy(isBusy) {
    elements.spotifyImportInput.disabled = isBusy;
    elements.spotifyImportCancel.disabled = isBusy;
    elements.spotifyImportClose.disabled = isBusy;
    elements.spotifyImportSubmit.disabled = isBusy;
  }

  function syncSpotifyImportDraft(reopenAfterConnect = true) {
    spotifyDraftStorage.save({
      url: elements.spotifyImportInput.value,
      reopenAfterConnect,
    });
  }

  function shouldReopenImportAfterCallback() {
    const draft = spotifyDraftStorage.load();
    return draft?.reopenAfterConnect !== false;
  }

  function closeSpotifyImportModal(options = {}) {
    const { preserveDraft = false, reopenAfterConnect = true } = options;
    elements.spotifyImportOverlay.classList.add("hidden");
    elements.spotifyImportForm.reset();
    setSpotifyImportBusy(false);
    setSpotifyImportStatus("");
    if (preserveDraft) {
      syncSpotifyImportDraft(reopenAfterConnect);
    } else {
      spotifyDraftStorage.clear();
    }
  }

  async function openSpotifyImportModal(options = {}) {
    const { preserveDraft = false, statusMessage = "", isError = false, focusInput = true } = options;
    const draft = preserveDraft ? spotifyDraftStorage.load() : null;

    elements.spotifyImportForm.reset();
    elements.spotifyImportInput.value = draft?.url || "";
    setSpotifyImportBusy(false);
    setSpotifyImportStatus(statusMessage, isError);
    setSpotifyAccountBusy(true);
    elements.spotifyImportOverlay.classList.remove("hidden");
    if (focusInput) {
      elements.spotifyImportInput.focus();
    }

    try {
      await refreshSpotifyStatus();
    } catch (error) {
      elements.spotifyAccountMessage.textContent = error.message || "Failed to load Spotify login status.";
    } finally {
      setSpotifyAccountBusy(false);
    }
  }

  async function importSpotifyPlaylist(url) {
    const result = await api.postJson("/api/playlists/import/spotify", { url });
    const summaryMessage = buildSpotifyImportSummary(result);

    callbacks.setPlaylistImportNotice(summaryMessage, false);
    spotifyDraftStorage.clear();
    state.playlistsLoaded = false;
    await loadPlaylistsView();
    await openPlaylistDetail(result.playlist.id, result.playlist.name);
    closeSpotifyImportModal();
    return result;
  }

  async function createPlaylist(name) {
    const trimmedName = name.trim();
    if (!trimmedName) {
      throw new Error("Enter a playlist name first.");
    }

    const created = await api.postJson("/api/playlists", { name: trimmedName });
    state.playlistsLoaded = false;
    const playlists = await ensurePlaylistsLoaded(true);
    return playlists.find((playlist) => playlist.id === created.id) ?? {
      id: created.id,
      name: trimmedName,
      created_at: new Date().toISOString(),
    };
  }

  function setCreatePlaylistStatus(message = "", isError = false) {
    elements.createPlaylistStatus.textContent = message;
    elements.createPlaylistStatus.classList.toggle("error", isError);
  }

  function setCreatePlaylistBusy(isBusy) {
    elements.createPlaylistInput.disabled = isBusy;
    elements.createPlaylistCancel.disabled = isBusy;
    elements.createPlaylistClose.disabled = isBusy;
    elements.createPlaylistSubmit.disabled = isBusy;
  }

  function closeCreatePlaylistModal() {
    elements.createPlaylistOverlay.classList.add("hidden");
    elements.createPlaylistForm.reset();
    setCreatePlaylistBusy(false);
    setCreatePlaylistStatus("");
  }

  function openCreatePlaylistModal() {
    elements.createPlaylistOverlay.classList.remove("hidden");
    elements.createPlaylistForm.reset();
    setCreatePlaylistBusy(false);
    setCreatePlaylistStatus("");
    elements.createPlaylistInput.focus();
  }

  async function addTrackToPlaylist(playlist) {
    if (!state.playlistPickerTrack) {
      return;
    }

    await api.postJson(`/api/playlists/${playlist.id}/tracks`, helpers.trackToLibraryPayload(state.playlistPickerTrack));
    closePlaylistPicker();

    if (state.currentView === "playlists") {
      if (currentPlaylistId === playlist.id) {
        await openPlaylistDetail(playlist.id, playlist.name);
      } else {
        await loadPlaylistsView();
      }
    }
  }

  async function loadPlaylistsView() {
    const playlistGrid = document.getElementById("playlistGrid");
    const playlistDetail = document.getElementById("playlistDetail");
    playlistGrid.replaceChildren();
    playlistDetail.classList.add("hidden");
    playlistGrid.style.display = "";

    try {
      const playlists = await ensurePlaylistsLoaded(true);

      if (!playlists.length) {
        playlistGrid.append(helpers.createEmptyState("No playlists yet. Create one to get started!", "grid-column: 1 / -1;"));
        return;
      }

      for (const playlist of playlists) {
        const card = document.createElement("div");
        card.className = "playlist-card";
        card.innerHTML = `
          <span class="playlist-card-name"></span>
          <span class="playlist-card-meta"></span>
          <div class="playlist-card-actions">
            <button class="playlist-delete-btn" title="Delete playlist">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
            </button>
          </div>
        `;
        card.querySelector(".playlist-card-name").textContent = playlist.name;
        card.querySelector(".playlist-card-name").title = playlist.name;
        const songCount = Number(playlist.track_count) || 0;
        card.querySelector(".playlist-card-meta").textContent = `${songCount} song${songCount === 1 ? "" : "s"}`;
        card.querySelector(".playlist-card-meta").title = `Created ${helpers.timeAgo(playlist.created_at)}`;
        const cover = helpers.createCoverArt(playlist.artwork_urls, "playlist-card-art");
        if (cover) {
          card.classList.add("has-cover");
          card.prepend(cover);
        }

        card.addEventListener("click", (event) => {
          if (event.target.closest(".playlist-delete-btn")) return;
          void openPlaylistDetail(playlist.id, playlist.name);
        });

        card.querySelector(".playlist-delete-btn").addEventListener("click", async (event) => {
          event.stopPropagation();
          if (!confirm(`Delete playlist "${playlist.name}"?`)) return;
          try {
            await api.deleteJson(`/api/playlists/${playlist.id}`);
            state.playlistsLoaded = false;
            void loadPlaylistsView();
          } catch {
            callbacks.setErrorBanner("Failed to delete playlist.");
          }
        });

        playlistGrid.append(card);
      }
    } catch {
      playlistGrid.replaceChildren(helpers.createEmptyState("Failed to load playlists.", "grid-column: 1 / -1;"));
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
      const data = await api.fetchJson(`/api/playlists/${playlistId}/tracks`);
      const tracks = data.tracks;

      if (!tracks.length) {
        trackList.append(helpers.createEmptyState("This playlist is empty."));
        return;
      }

      tracks.forEach((item, index) => {
        const artworkUrl = helpers.getArtworkUrl(item.track);
        const trackKey = helpers.getTrackKey(item.track);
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
            <button class="history-btn queue-playlist-btn" title="Add to queue">
              <svg viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
            </button>
            <button class="history-btn remove-playlist-item-btn danger-icon-btn" title="Remove from playlist">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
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

        row.querySelector(".history-title").textContent = helpers.displayTrack(item.track).title;
        row.querySelector(".history-title").title = item.track.title;
        row.querySelector(".history-meta").textContent = `${helpers.displayTrack(item.track).artist} • ${helpers.formatDuration(item.track.durationMs)}`;
        row.querySelector(".history-time").textContent = helpers.timeAgo(item.addedAt);

        const likeButton = row.querySelector(".like-action-btn");
        likeButton.classList.toggle("liked", state.likedTrackIds.has(trackKey));
        likeButton.title = state.likedTrackIds.has(trackKey) ? "Unlike" : "Like";

        checkbox.addEventListener("change", () => {
          row.classList.toggle("selected", checkbox.checked);
          playlistSelection.update();
        });
        checkbox.addEventListener("click", (event) => event.stopPropagation());

        if (likeButton && trackKey) {
          likeButton.dataset.trackKey = trackKey;
          likeButton.addEventListener("click", async () => {
            try {
              await callbacks.toggleTrackLike(item.track);
            } catch (error) {
              callbacks.setErrorBanner(error.message || "Failed to update liked tracks.");
            }
          });
        }

        row.querySelector(".queue-playlist-btn").addEventListener("click", async () => {
          try {
            await api.postGuildJson("/api/queue", { encodedTrack: item.track.encodedTrack });
            await callbacks.refreshState();
          } catch {
            callbacks.setErrorBanner("Failed to queue track.");
          }
        });

        row.querySelector(".remove-playlist-item-btn").addEventListener("click", async () => {
          try {
            await api.deleteJson(`/api/playlists/${playlistId}/tracks/${item.id}`);
            await openPlaylistDetail(playlistId, name);
          } catch {
            callbacks.setErrorBanner("Failed to remove track from playlist.");
          }
        });

        row.querySelector(".history-actions").append(helpers.createTrackMoreButton(item.track, row));
        trackList.append(row);
      });
    } catch {
      trackList.replaceChildren(helpers.createEmptyState("Failed to load playlist tracks."));
    }
  }

  function closePlaylistDetail() {
    document.getElementById("playlistDetail").classList.add("hidden");
    document.getElementById("playlistGrid").style.display = "";
    currentPlaylistId = null;
  }

  function bindEvents() {
    elements.playlistPickerClose.addEventListener("click", closePlaylistPicker);
    elements.playlistPickerCancel.addEventListener("click", closePlaylistPicker);
    elements.playlistPickerOverlay.addEventListener("click", (event) => {
      if (event.target === elements.playlistPickerOverlay) {
        closePlaylistPicker();
      }
    });

    elements.spotifyImportOpenButton.addEventListener("click", () => {
      void openSpotifyImportModal({ preserveDraft: true });
    });
    elements.spotifyImportClose.addEventListener("click", () => closeSpotifyImportModal());
    elements.spotifyImportCancel.addEventListener("click", () => closeSpotifyImportModal());
    elements.spotifyConnectButton.addEventListener("click", () => {
      if (!state.spotifyStatus?.configured) {
        return;
      }

      syncSpotifyImportDraft(true);
      window.location.assign("/api/spotify/login");
    });
    elements.spotifyDisconnectButton.addEventListener("click", async () => {
      try {
        setSpotifyAccountBusy(true);
        await api.postJson("/api/spotify/disconnect");
        await refreshSpotifyStatus();
        setSpotifyImportStatus("Spotify disconnected.");
        callbacks.setPlaylistImportNotice("Spotify disconnected.", false);
      } catch (error) {
        setSpotifyImportStatus(error.message || "Failed to disconnect Spotify.", true);
      } finally {
        setSpotifyAccountBusy(false);
      }
    });
    elements.spotifyImportOverlay.addEventListener("click", (event) => {
      if (event.target === elements.spotifyImportOverlay) {
        closeSpotifyImportModal();
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !elements.spotifyImportOverlay.classList.contains("hidden")) {
        closeSpotifyImportModal();
        return;
      }

      if (event.key === "Escape" && !elements.playlistPickerOverlay.classList.contains("hidden")) {
        closePlaylistPicker();
        return;
      }

      if (event.key === "Escape" && !elements.createPlaylistOverlay.classList.contains("hidden")) {
        closeCreatePlaylistModal();
      }
    });
    elements.spotifyImportInput.addEventListener("input", () => {
      syncSpotifyImportDraft(true);
    });
    elements.playlistPickerList.addEventListener("click", async (event) => {
      const button = event.target.closest(".playlist-picker-item");
      if (!button || !state.playlistPickerTrack) return;

      const playlistId = Number.parseInt(button.dataset.playlistId || "", 10);
      const playlist = state.playlists.find((item) => item.id === playlistId);
      if (!playlist) return;

      try {
        setPlaylistPickerBusy(true);
        setPlaylistPickerStatus(`Adding to ${playlist.name}...`);
        await addTrackToPlaylist(playlist);
      } catch (error) {
        setPlaylistPickerStatus(error.message || "Failed to add track to playlist.", true);
        setPlaylistPickerBusy(false);
      }
    });
    elements.playlistPickerCreateForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!state.playlistPickerTrack) return;

      try {
        setPlaylistPickerBusy(true);
        setPlaylistPickerStatus("Creating playlist...");
        const playlist = await createPlaylist(elements.playlistPickerCreateInput.value);
        setPlaylistPickerStatus(`Adding to ${playlist.name}...`);
        await addTrackToPlaylist(playlist);
      } catch (error) {
        setPlaylistPickerStatus(error.message || "Failed to create playlist.", true);
        setPlaylistPickerBusy(false);
      }
    });
    elements.spotifyImportForm.addEventListener("submit", async (event) => {
      event.preventDefault();

      const url = elements.spotifyImportInput.value.trim();
      const validation = validateSpotifyPlaylistUrl(url);
      if (!validation.valid) {
        setSpotifyImportStatus(validation.message, true);
        return;
      }

      try {
        setSpotifyImportBusy(true);
        setSpotifyImportStatus("Importing Spotify playlist...");
        const result = await importSpotifyPlaylist(url);
        setSpotifyImportStatus(buildSpotifyImportSummary(result));
      } catch (error) {
        const message = error.message || "Failed to import Spotify playlist.";
        setSpotifyImportStatus(message, true);
        callbacks.setPlaylistImportNotice(message, true);
        setSpotifyImportBusy(false);
      }
    });

    document.getElementById("createPlaylistBtn").addEventListener("click", openCreatePlaylistModal);
    document.getElementById("playlistBackBtn").addEventListener("click", closePlaylistDetail);
    elements.createPlaylistClose.addEventListener("click", closeCreatePlaylistModal);
    elements.createPlaylistCancel.addEventListener("click", closeCreatePlaylistModal);
    elements.createPlaylistOverlay.addEventListener("click", (event) => {
      if (event.target === elements.createPlaylistOverlay) {
        closeCreatePlaylistModal();
      }
    });
    elements.createPlaylistForm.addEventListener("submit", async (event) => {
      event.preventDefault();

      try {
        setCreatePlaylistBusy(true);
        setCreatePlaylistStatus("Creating playlist...");
        const playlist = await createPlaylist(elements.createPlaylistInput.value);
        closeCreatePlaylistModal();
        state.playlistsLoaded = false;
        await loadPlaylistsView();
        await openPlaylistDetail(playlist.id, playlist.name);
      } catch (error) {
        setCreatePlaylistStatus(error.message || "Failed to create playlist.", true);
        setCreatePlaylistBusy(false);
      }
    });
  }

  return {
    ensurePlaylistsLoaded,
    openPlaylistPicker,
    renderSpotifyStatus,
    refreshSpotifyStatus,
    openSpotifyImportModal,
    loadPlaylistsView,
    openPlaylistDetail,
    bindEvents,
    shouldReopenImportAfterCallback,
  };
}
