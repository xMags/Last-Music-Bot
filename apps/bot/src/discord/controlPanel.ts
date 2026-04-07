import { randomBytes } from "node:crypto";

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChatInputCommandInteraction,
  EmbedBuilder,
  ModalBuilder,
  ModalSubmitInteraction,
  StringSelectMenuBuilder,
  StringSelectMenuInteraction,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";

import type { Logger } from "../logger";
import { PlayerManager } from "../player/playerManager";
import type { PlaylistRow } from "../store/libraryStore";
import type { PlayerStateResponse, TrackSummary, VoiceChannelSummary } from "../types";
import { CONTROL_PANEL_LAUNCH_BUTTON_ID } from "./controlPanelIds";

const CONTROL_NAMESPACE = "control";
const SESSION_TTL_MS = 15 * 60 * 1000;
const PAGE_SIZE = 10;
const SEARCH_LIMIT = 10;
const SEARCH_QUERY_FIELD_ID = "query";
const PLAYLIST_NAME_FIELD_ID = "playlist_name";

type ControlView =
  | "main"
  | "library"
  | "search_results"
  | "queue"
  | "liked"
  | "history"
  | "playlists"
  | "playlist_tracks"
  | "playlist_picker";

type ControlInteraction = ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction;

type ControlMessagePayload = {
  embeds: EmbedBuilder[];
  components: Array<ActionRowBuilder<any>>;
};

type LikedTrackEntry = {
  id: number;
  track: TrackSummary;
  addedAt: string;
};

type HistoryTrackEntry = {
  id: number;
  track: TrackSummary;
  guildId: string;
  playedAt: string;
};

type PlaylistTrackEntry = {
  id: number;
  track: TrackSummary;
  addedAt: string;
};

type ControlContext = {
  state: PlayerStateResponse;
  allowedVoiceChannels: VoiceChannelSummary[];
  memberVoiceChannelId: string | null;
};

export type ControlSession = {
  sessionId: string;
  ownerUserId: string;
  guildId: string;
  currentView: ControlView;
  queuePage: number;
  likedPage: number;
  historyPage: number;
  playlistsPage: number;
  playlistTracksPage: number;
  playlistPickerPage: number;
  selectedSearchIndex: number | null;
  selectedQueueIndex: number | null;
  selectedLikedTrackId: number | null;
  selectedHistoryTrackId: number | null;
  selectedPlaylistId: number | null;
  selectedPlaylistTrackItemId: number | null;
  selectedPickerPlaylistId: number | null;
  searchResults: TrackSummary[];
  pendingTrack: TrackSummary | null;
  pickerReturnView: ControlView | null;
  feedback: string | null;
  lastTouchedAt: number;
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, Math.max(0, maxLength - 3))}...`;
}

function trackIdentity(track: TrackSummary): string {
  return track.identifier ?? track.encodedTrack;
}

function formatDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return "live";
  }

  const totalSeconds = Math.floor(durationMs / 1_000);
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function formatTrackSummary(track: TrackSummary): string {
  return `**${truncate(track.title, 90)}**\n${truncate(track.author, 90)} • ${formatDuration(track.durationMs)}`;
}

function formatTrackOneLiner(track: TrackSummary, maxTitle = 46, maxAuthor = 26): string {
  return `${truncate(track.title, maxTitle)} • ${truncate(track.author, maxAuthor)}`;
}

function formatQueueLine(track: TrackSummary, absoluteIndex: number, selectedIndex: number | null): string {
  const marker = selectedIndex === absoluteIndex ? ">" : " ";
  return `${marker} ${absoluteIndex + 1}. ${truncate(track.title, 48)} - ${truncate(track.author, 28)}`;
}

function formatSelectedTrackLine(track: TrackSummary, position: number, selected: boolean): string {
  const marker = selected ? "▸" : "•";
  const body = selected ? `**${truncate(track.title, 46)}**` : truncate(track.title, 46);
  return `${marker} ${position}. ${body} • ${truncate(track.author, 24)} • ${formatDuration(track.durationMs)}`;
}

function formatQueueTrackLine(track: TrackSummary, position: number, selected: boolean): string {
  const marker = selected ? "▸" : "•";
  const body = selected ? `**${truncate(track.title, 44)}**` : truncate(track.title, 44);
  const sourceTag = track.queueSource === "autoplay" ? " • ⟡ Auto" : "";
  const reasonTag =
    track.queueSource === "autoplay" && track.recommendationReasons?.length
      ? ` • ${truncate(track.recommendationReasons[0] ?? "", 18)}`
      : "";
  return `${marker} ${position}. ${body}${sourceTag} • ${truncate(track.author, 22)} • ${formatDuration(track.durationMs)}${reasonTag}`;
}

function formatProgressBar(positionMs: number, durationMs: number, segments = 10): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return "`LIVE`";
  }

  const ratio = clamp(durationMs > 0 ? positionMs / durationMs : 0, 0, 1);
  const filledSegments = clamp(Math.round(ratio * segments), 0, segments);
  const bar = `${"▰".repeat(filledSegments)}${"▱".repeat(Math.max(0, segments - filledSegments))}`;
  return `\`${bar}\` ${formatDuration(positionMs)} / ${formatDuration(durationMs)}`;
}

function formatVoiceSummary(selectedVoiceChannelId: string | null, connected: boolean): string {
  if (!selectedVoiceChannelId) {
    return "Pick a room";
  }

  return connected ? `<#${selectedVoiceChannelId}>` : `<#${selectedVoiceChannelId}> • preferred`;
}

function formatAllowedVoicePreview(voiceChannels: VoiceChannelSummary[], limit = 3): string {
  if (!voiceChannels.length) {
    return "No allowed voice rooms";
  }

  const preview = voiceChannels.slice(0, limit).map((channel) => `<#${channel.id}>`);
  const remainder = voiceChannels.length - preview.length;
  return remainder > 0 ? `${preview.join(", ")} +${remainder} more` : preview.join(", ");
}

function formatUpNextPreview(queue: TrackSummary[], selectedIndex: number | null, limit = 3): string {
  if (!queue.length) {
    return "Nothing queued yet. Search for a track to keep the room moving.";
  }

  return queue
    .slice(0, limit)
    .map((track, index) => formatQueueTrackLine(track, index + 1, selectedIndex === index))
    .join("\n");
}

function countAvailableHistoryEntries(entries: Array<unknown>, limit = 99): string {
  return entries.length > limit ? `${limit}+` : String(entries.length);
}

function createCustomId(sessionId: string, action: string): string {
  return `${CONTROL_NAMESPACE}:${sessionId}:${action}`;
}

function parseCustomId(customId: string): { sessionId: string; action: string } | null {
  const parts = customId.split(":");
  if (parts.length < 3 || parts[0] !== CONTROL_NAMESPACE) {
    return null;
  }

  return {
    sessionId: parts[1] ?? "",
    action: parts.slice(2).join(":"),
  };
}

function isSelectInteraction(interaction: ControlInteraction): interaction is StringSelectMenuInteraction {
  return "values" in interaction;
}

function isModalInteraction(interaction: ControlInteraction): interaction is ModalSubmitInteraction {
  return "fields" in interaction;
}

function isButtonInteraction(interaction: ControlInteraction): interaction is ButtonInteraction {
  return !isSelectInteraction(interaction) && !isModalInteraction(interaction);
}

function paginateItems<T>(items: T[], requestedPage: number): { page: number; totalPages: number; start: number; items: T[] } {
  const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const page = clamp(requestedPage, 0, totalPages - 1);
  const start = page * PAGE_SIZE;

  return {
    page,
    totalPages,
    start,
    items: items.slice(start, start + PAGE_SIZE),
  };
}

function createDisabledSelect(customId: string, placeholder: string): ActionRowBuilder<StringSelectMenuBuilder> {
  const menu = new StringSelectMenuBuilder()
    .setCustomId(customId)
    .setPlaceholder(placeholder)
    .setDisabled(true)
    .addOptions({
      label: "Nothing to select",
      value: "none",
    });

  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu);
}

function createTrackOption(value: string, track: TrackSummary, selected: boolean): {
  label: string;
  value: string;
  description: string;
  default: boolean;
} {
  return {
    label: truncate(track.title, 95),
    value,
    description: truncate(`${track.author} • ${formatDuration(track.durationMs)}`, 95),
    default: selected,
  };
}

export class ControlPanelSessionStore {
  private readonly sessions = new Map<string, ControlSession>();

  constructor(private readonly ttlMs = SESSION_TTL_MS) {}

  create(ownerUserId: string, guildId: string): ControlSession {
    this.pruneExpired();

    const session: ControlSession = {
      sessionId: this.createSessionId(),
      ownerUserId,
      guildId,
      currentView: "main",
      queuePage: 0,
      likedPage: 0,
      historyPage: 0,
      playlistsPage: 0,
      playlistTracksPage: 0,
      playlistPickerPage: 0,
      selectedSearchIndex: null,
      selectedQueueIndex: null,
      selectedLikedTrackId: null,
      selectedHistoryTrackId: null,
      selectedPlaylistId: null,
      selectedPlaylistTrackItemId: null,
      selectedPickerPlaylistId: null,
      searchResults: [],
      pendingTrack: null,
      pickerReturnView: null,
      feedback: null,
      lastTouchedAt: Date.now(),
    };

    this.sessions.set(session.sessionId, session);
    return session;
  }

  get(sessionId: string): ControlSession | null {
    const session = this.sessions.get(sessionId) ?? null;
    if (!session) {
      return null;
    }

    if (Date.now() - session.lastTouchedAt > this.ttlMs) {
      this.sessions.delete(sessionId);
      return null;
    }

    this.touch(session);
    return session;
  }

  peek(sessionId: string): ControlSession | null {
    return this.sessions.get(sessionId) ?? null;
  }

  touch(session: ControlSession): void {
    session.lastTouchedAt = Date.now();
  }

  delete(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [sessionId, session] of this.sessions.entries()) {
      if (now - session.lastTouchedAt > this.ttlMs) {
        this.sessions.delete(sessionId);
      }
    }
  }

  private createSessionId(): string {
    while (true) {
      const candidate = randomBytes(4).toString("hex");
      if (!this.sessions.has(candidate)) {
        return candidate;
      }
    }
  }
}

export class DiscordControlPanelController {
  constructor(
    private readonly manager: PlayerManager,
    private readonly log: Logger,
    private readonly sessions = new ControlPanelSessionStore(),
  ) {}

  getSessionStore(): ControlPanelSessionStore {
    return this.sessions;
  }

  handlesCustomId(customId: string): boolean {
    return customId === CONTROL_PANEL_LAUNCH_BUTTON_ID || customId.startsWith(`${CONTROL_NAMESPACE}:`);
  }

  async open(interaction: ChatInputCommandInteraction): Promise<void> {
    await this.openPanel(interaction);
  }

  async handleInteraction(interaction: ControlInteraction): Promise<boolean> {
    if (isButtonInteraction(interaction) && interaction.customId === CONTROL_PANEL_LAUNCH_BUTTON_ID) {
      await this.openFromLaunchButton(interaction);
      return true;
    }

    const parsed = parseCustomId(interaction.customId);
    if (!parsed) {
      return false;
    }

    const session = this.sessions.get(parsed.sessionId);
    if (!session) {
      await this.replyEphemeral(interaction, "This control panel expired. Run /control again.");
      return true;
    }

    if (session.ownerUserId !== interaction.user.id) {
      await this.replyEphemeral(interaction, "This control panel belongs to another user.");
      return true;
    }

    if (!interaction.guildId || interaction.guildId !== session.guildId) {
      await this.replyEphemeral(interaction, "This panel is no longer valid for this server.");
      return true;
    }

    const lockedChannelId = this.manager.getCommandChannelId(session.guildId);
    if (lockedChannelId && interaction.channelId !== lockedChannelId) {
      await this.replyEphemeral(
        interaction,
        `Bot controls are locked to <#${lockedChannelId}>. Run /control there instead.`,
      );
      return true;
    }

    try {
      if (isButtonInteraction(interaction)) {
        if (parsed.action === "open_search_modal") {
          await interaction.showModal(this.buildSearchModal(session));
          this.sessions.touch(session);
          return true;
        }

        if (parsed.action === "playlists_create_modal") {
          await interaction.showModal(this.buildPlaylistModal(session, "submit_create_playlist", "Create playlist"));
          this.sessions.touch(session);
          return true;
        }

        if (parsed.action === "picker_create_modal") {
          await interaction.showModal(this.buildPlaylistModal(session, "submit_create_and_save", "Create playlist"));
          this.sessions.touch(session);
          return true;
        }

        await this.deferAndRefresh(interaction, session, () => this.handleButtonAction(interaction, session, parsed.action));
        return true;
      }

      if (isSelectInteraction(interaction)) {
        await this.deferAndRefresh(interaction, session, () => this.handleSelectAction(interaction, session, parsed.action));
        return true;
      }

      await this.deferAndRefresh(interaction, session, () => this.handleModalAction(interaction, session, parsed.action));
      return true;
    } catch (error) {
      this.log.warn("Control panel interaction failed.", {
        action: parsed.action,
        error: error instanceof Error ? error.message : String(error),
        guildId: session.guildId,
      });

      session.feedback = this.getErrorMessage(error);
      this.sessions.touch(session);

      if (!interaction.deferred && !interaction.replied) {
        await this.replyEphemeral(interaction, session.feedback);
        return true;
      }

      await interaction.editReply(await this.renderPanel(session, interaction.user.id));
      return true;
    }
  }

  private async openFromLaunchButton(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.guildId) {
      await interaction.reply({
        content: "This control panel can only be opened inside a Discord server.",
        ephemeral: true,
      });
      return;
    }

    const lockedChannelId = this.manager.getCommandChannelId(interaction.guildId);
    if (lockedChannelId && interaction.channelId !== lockedChannelId) {
      await interaction.reply({
        content: `Bot controls are locked to <#${lockedChannelId}>. Open the panel there instead.`,
        ephemeral: true,
      });
      return;
    }

    await this.openPanel(interaction);
  }

  private async deferAndRefresh(
    interaction: ControlInteraction,
    session: ControlSession,
    action: () => Promise<void>,
  ): Promise<void> {
    await interaction.deferUpdate();
    await action();
    this.sessions.touch(session);
    await interaction.editReply(await this.renderPanel(session, interaction.user.id));
  }

  private async handleButtonAction(
    interaction: ButtonInteraction,
    session: ControlSession,
    action: string,
  ): Promise<void> {
    switch (action) {
      case "join_move": {
        const context = await this.getContext(interaction, session);
        const voiceChannelId = this.requireAllowedViewerVoiceChannel(context);
        await this.manager.connect(voiceChannelId, session.guildId);
        session.feedback = `Joined <#${voiceChannelId}>.`;
        return;
      }
      case "pause_resume": {
        const context = await this.getContext(interaction, session);
        this.requireSameVoiceChannel(context);
        if (context.state.paused) {
          await this.manager.resume(session.guildId);
          session.feedback = "Playback resumed.";
        } else {
          await this.manager.pause(session.guildId);
          session.feedback = "Playback paused.";
        }
        return;
      }
      case "skip": {
        const context = await this.getContext(interaction, session);
        this.requireSameVoiceChannel(context);
        await this.manager.skip(session.guildId);
        session.feedback = "Skipped the current track.";
        return;
      }
      case "stop": {
        const context = await this.getContext(interaction, session);
        this.requireSameVoiceChannel(context);
        await this.manager.stop(session.guildId);
        session.feedback = "Stopped playback and cleared the queue.";
        return;
      }
      case "disconnect": {
        const context = await this.getContext(interaction, session);
        this.requireSameVoiceChannel(context);
        await this.manager.disconnect(session.guildId);
        session.feedback = "Disconnected from voice.";
        return;
      }
      case "open_queue":
        this.changeView(session, "queue");
        return;
      case "open_library":
        this.changeView(session, "library");
        return;
      case "open_liked":
        this.changeView(session, "liked");
        return;
      case "open_history":
        this.changeView(session, "history");
        return;
      case "open_playlists":
        this.changeView(session, "playlists");
        return;
      case "toggle_current_like": {
        const state = await this.manager.getState(session.guildId);
        if (!state.current) {
          throw new Error("There is no current track to like.");
        }

        const store = this.manager.getLibraryStore();
        const identity = trackIdentity(state.current);
        if (store.isTrackLiked(interaction.user.id, identity)) {
          store.removeLikedTrackByIdentifier(interaction.user.id, identity);
          session.feedback = `Removed "${state.current.title}" from your liked tracks.`;
        } else {
          store.addLikedTrack(interaction.user.id, state.current);
          session.feedback = `Added "${state.current.title}" to your liked tracks.`;
        }
        return;
      }
      case "save_current": {
        const state = await this.manager.getState(session.guildId);
        if (!state.current) {
          throw new Error("There is no current track to save.");
        }

        this.openPlaylistPicker(
          session,
          state.current,
          session.currentView === "main" ? "library" : session.currentView,
        );
        session.feedback = `Choose a playlist for "${state.current.title}".`;
        return;
      }
      case "volume_down": {
        const context = await this.getContext(interaction, session);
        if (context.state.connected) {
          this.requireSameVoiceChannel(context);
        }
        const nextVolume = clamp(context.state.volume - 10, 0, 100);
        await this.manager.setVolume(nextVolume, session.guildId);
        session.feedback = `Volume set to ${nextVolume}%.`;
        return;
      }
      case "volume_up": {
        const context = await this.getContext(interaction, session);
        if (context.state.connected) {
          this.requireSameVoiceChannel(context);
        }
        const nextVolume = clamp(context.state.volume + 10, 0, 100);
        await this.manager.setVolume(nextVolume, session.guildId);
        session.feedback = `Volume set to ${nextVolume}%.`;
        return;
      }
      case "refresh":
        session.feedback = "Panel refreshed.";
        return;
      case "back":
        this.navigateBack(session);
        return;
      case "search_queue": {
        const track = this.getSelectedSearchTrack(session);
        if (!track) {
          throw new Error("Choose a search result first.");
        }

        const context = await this.getContext(interaction, session);
        await this.ensureQueueReady(session, context);
        await this.manager.enqueue(track.encodedTrack, session.guildId, this.createQueueActor(interaction));
        session.feedback = `Queued "${track.title}".`;
        return;
      }
      case "search_save": {
        const track = this.getSelectedSearchTrack(session);
        if (!track) {
          throw new Error("Choose a search result first.");
        }

        this.openPlaylistPicker(session, track, "search_results");
        session.feedback = `Choose a playlist for "${track.title}".`;
        return;
      }
      case "queue_move_up": {
        if (session.selectedQueueIndex === null) {
          throw new Error("Choose a queue item first.");
        }

        const context = await this.getContext(interaction, session);
        this.requireSameVoiceChannel(context);
        await this.manager.moveQueueItemUp(session.selectedQueueIndex, session.guildId);
        session.selectedQueueIndex = Math.max(0, session.selectedQueueIndex - 1);
        session.feedback = "Moved the selected queue item up.";
        return;
      }
      case "queue_move_down": {
        if (session.selectedQueueIndex === null) {
          throw new Error("Choose a queue item first.");
        }

        const context = await this.getContext(interaction, session);
        this.requireSameVoiceChannel(context);
        await this.manager.moveQueueItemDown(session.selectedQueueIndex, session.guildId);
        session.selectedQueueIndex += 1;
        session.feedback = "Moved the selected queue item down.";
        return;
      }
      case "queue_remove": {
        if (session.selectedQueueIndex === null) {
          throw new Error("Choose a queue item first.");
        }

        const context = await this.getContext(interaction, session);
        this.requireSameVoiceChannel(context);
        await this.manager.removeQueueItem(session.selectedQueueIndex, session.guildId);
        session.selectedQueueIndex = null;
        session.feedback = "Removed the selected queue item.";
        return;
      }
      case "queue_prev":
        session.queuePage = Math.max(0, session.queuePage - 1);
        session.selectedQueueIndex = null;
        return;
      case "queue_next":
        session.queuePage += 1;
        session.selectedQueueIndex = null;
        return;
      case "liked_prev":
        session.likedPage = Math.max(0, session.likedPage - 1);
        session.selectedLikedTrackId = null;
        return;
      case "liked_next":
        session.likedPage += 1;
        session.selectedLikedTrackId = null;
        return;
      case "liked_queue": {
        const likedTrack = this.getSelectedLikedTrack(interaction.user.id, session);
        if (!likedTrack) {
          throw new Error("Choose a liked track first.");
        }

        const context = await this.getContext(interaction, session);
        await this.ensureQueueReady(session, context);
        await this.manager.enqueue(likedTrack.track.encodedTrack, session.guildId, this.createQueueActor(interaction));
        session.feedback = `Queued "${likedTrack.track.title}" from your liked tracks.`;
        return;
      }
      case "liked_unlike": {
        const likedTrack = this.getSelectedLikedTrack(interaction.user.id, session);
        if (!likedTrack) {
          throw new Error("Choose a liked track first.");
        }

        this.manager.getLibraryStore().removeLikedTrack(interaction.user.id, likedTrack.id);
        session.selectedLikedTrackId = null;
        session.feedback = `Removed "${likedTrack.track.title}" from your liked tracks.`;
        return;
      }
      case "liked_save": {
        const likedTrack = this.getSelectedLikedTrack(interaction.user.id, session);
        if (!likedTrack) {
          throw new Error("Choose a liked track first.");
        }

        this.openPlaylistPicker(session, likedTrack.track, "liked");
        session.feedback = `Choose a playlist for "${likedTrack.track.title}".`;
        return;
      }
      case "history_prev":
        session.historyPage = Math.max(0, session.historyPage - 1);
        session.selectedHistoryTrackId = null;
        return;
      case "history_next":
        session.historyPage += 1;
        session.selectedHistoryTrackId = null;
        return;
      case "history_queue": {
        const historyTrack = this.getSelectedHistoryTrack(interaction.user.id, session);
        if (!historyTrack) {
          throw new Error("Choose a history item first.");
        }

        const context = await this.getContext(interaction, session);
        await this.ensureQueueReady(session, context);
        await this.manager.enqueue(historyTrack.track.encodedTrack, session.guildId, this.createQueueActor(interaction));
        session.feedback = `Queued "${historyTrack.track.title}" from your history.`;
        return;
      }
      case "history_toggle_like": {
        const historyTrack = this.getSelectedHistoryTrack(interaction.user.id, session);
        if (!historyTrack) {
          throw new Error("Choose a history item first.");
        }

        const store = this.manager.getLibraryStore();
        const identity = trackIdentity(historyTrack.track);
        if (store.isTrackLiked(interaction.user.id, identity)) {
          store.removeLikedTrackByIdentifier(interaction.user.id, identity);
          session.feedback = `Removed "${historyTrack.track.title}" from your liked tracks.`;
        } else {
          store.addLikedTrack(interaction.user.id, historyTrack.track);
          session.feedback = `Added "${historyTrack.track.title}" to your liked tracks.`;
        }
        return;
      }
      case "history_save": {
        const historyTrack = this.getSelectedHistoryTrack(interaction.user.id, session);
        if (!historyTrack) {
          throw new Error("Choose a history item first.");
        }

        this.openPlaylistPicker(session, historyTrack.track, "history");
        session.feedback = `Choose a playlist for "${historyTrack.track.title}".`;
        return;
      }
      case "playlists_prev":
        session.playlistsPage = Math.max(0, session.playlistsPage - 1);
        session.selectedPlaylistId = null;
        return;
      case "playlists_next":
        session.playlistsPage += 1;
        session.selectedPlaylistId = null;
        return;
      case "playlists_open":
        if (session.selectedPlaylistId === null) {
          throw new Error("Choose a playlist first.");
        }
        session.currentView = "playlist_tracks";
        session.playlistTracksPage = 0;
        session.selectedPlaylistTrackItemId = null;
        session.feedback = "Opened the selected playlist.";
        return;
      case "playlist_tracks_prev":
        session.playlistTracksPage = Math.max(0, session.playlistTracksPage - 1);
        session.selectedPlaylistTrackItemId = null;
        return;
      case "playlist_tracks_next":
        session.playlistTracksPage += 1;
        session.selectedPlaylistTrackItemId = null;
        return;
      case "playlist_tracks_queue": {
        const playlistTrack = this.getSelectedPlaylistTrack(interaction.user.id, session);
        if (!playlistTrack) {
          throw new Error("Choose a playlist track first.");
        }

        const context = await this.getContext(interaction, session);
        await this.ensureQueueReady(session, context);
        await this.manager.enqueue(playlistTrack.track.encodedTrack, session.guildId, this.createQueueActor(interaction));
        session.feedback = `Queued "${playlistTrack.track.title}" from the playlist.`;
        return;
      }
      case "playlist_tracks_remove": {
        const playlistTrack = this.getSelectedPlaylistTrack(interaction.user.id, session);
        if (!playlistTrack || session.selectedPlaylistId === null) {
          throw new Error("Choose a playlist track first.");
        }

        this.manager.getLibraryStore().removeTrackFromPlaylist(
          interaction.user.id,
          session.selectedPlaylistId,
          playlistTrack.id,
        );
        session.selectedPlaylistTrackItemId = null;
        session.feedback = `Removed "${playlistTrack.track.title}" from the playlist.`;
        return;
      }
      case "playlist_tracks_toggle_like": {
        const playlistTrack = this.getSelectedPlaylistTrack(interaction.user.id, session);
        if (!playlistTrack) {
          throw new Error("Choose a playlist track first.");
        }

        const store = this.manager.getLibraryStore();
        const identity = trackIdentity(playlistTrack.track);
        if (store.isTrackLiked(interaction.user.id, identity)) {
          store.removeLikedTrackByIdentifier(interaction.user.id, identity);
          session.feedback = `Removed "${playlistTrack.track.title}" from your liked tracks.`;
        } else {
          store.addLikedTrack(interaction.user.id, playlistTrack.track);
          session.feedback = `Added "${playlistTrack.track.title}" to your liked tracks.`;
        }
        return;
      }
      case "picker_prev":
        session.playlistPickerPage = Math.max(0, session.playlistPickerPage - 1);
        session.selectedPickerPlaylistId = null;
        return;
      case "picker_next":
        session.playlistPickerPage += 1;
        session.selectedPickerPlaylistId = null;
        return;
      case "picker_save": {
        if (!session.pendingTrack) {
          throw new Error("There is no pending track to save.");
        }
        if (session.selectedPickerPlaylistId === null) {
          throw new Error("Choose a playlist first.");
        }

        const itemId = this.manager
          .getLibraryStore()
          .addTrackToPlaylist(interaction.user.id, session.selectedPickerPlaylistId, session.pendingTrack);
        if (itemId === null) {
          throw new Error("Unable to save the selected track to that playlist.");
        }

        const savedTrack = session.pendingTrack;
        const returnView = session.pickerReturnView ?? "main";
        session.pendingTrack = null;
        session.selectedPickerPlaylistId = null;
        session.pickerReturnView = null;
        session.currentView = returnView;
        session.feedback = `Saved "${savedTrack.title}" to the selected playlist.`;
        return;
      }
      default:
        throw new Error("That control action is not supported yet.");
    }
  }

  private async handleSelectAction(
    interaction: StringSelectMenuInteraction,
    session: ControlSession,
    action: string,
  ): Promise<void> {
    const selectedValue = interaction.values[0] ?? "";
    switch (action) {
      case "search_select":
        session.selectedSearchIndex = this.parseIndexValue(selectedValue, session.searchResults.length - 1);
        session.feedback = session.selectedSearchIndex === null ? "No search result selected." : "Search result selected.";
        return;
      case "queue_select":
        session.selectedQueueIndex = this.parseQueueSelection(selectedValue);
        session.feedback = session.selectedQueueIndex === null ? "No queue item selected." : "Queue item selected.";
        return;
      case "liked_select":
        session.selectedLikedTrackId = this.parseNumericId(selectedValue);
        session.feedback = session.selectedLikedTrackId === null ? "No liked track selected." : "Liked track selected.";
        return;
      case "history_select":
        session.selectedHistoryTrackId = this.parseNumericId(selectedValue);
        session.feedback = session.selectedHistoryTrackId === null ? "No history item selected." : "History item selected.";
        return;
      case "playlists_select":
        session.selectedPlaylistId = this.parseNumericId(selectedValue);
        session.feedback = session.selectedPlaylistId === null ? "No playlist selected." : "Playlist selected.";
        return;
      case "playlist_tracks_select":
        session.selectedPlaylistTrackItemId = this.parseNumericId(selectedValue);
        session.feedback =
          session.selectedPlaylistTrackItemId === null ? "No playlist track selected." : "Playlist track selected.";
        return;
      case "picker_select":
        session.selectedPickerPlaylistId = this.parseNumericId(selectedValue);
        session.feedback =
          session.selectedPickerPlaylistId === null ? "No target playlist selected." : "Target playlist selected.";
        return;
      default:
        throw new Error("That selection control is not supported yet.");
    }
  }

  private async handleModalAction(
    interaction: ModalSubmitInteraction,
    session: ControlSession,
    action: string,
  ): Promise<void> {
    switch (action) {
      case "submit_search": {
        const query = interaction.fields.getTextInputValue(SEARCH_QUERY_FIELD_ID).trim();
        if (!query) {
          throw new Error("Search query must not be empty.");
        }

        const context = await this.getContext(interaction, session);
        if (!context.state.connected) {
          this.requireAllowedViewerVoiceChannel(context);
        }

        const result = await this.manager.search(query, session.guildId);
        session.searchResults = result.results.slice(0, SEARCH_LIMIT);
        session.selectedSearchIndex = null;
        session.currentView = "search_results";
        session.feedback = session.searchResults.length
          ? `Found ${session.searchResults.length} result(s) for "${query}".`
          : `No results found for "${query}".`;
        return;
      }
      case "submit_create_playlist": {
        const playlistName = interaction.fields.getTextInputValue(PLAYLIST_NAME_FIELD_ID).trim();
        if (!playlistName) {
          throw new Error("Playlist name must not be empty.");
        }

        const playlistId = this.manager.getLibraryStore().createPlaylist(interaction.user.id, playlistName);
        session.selectedPlaylistId = playlistId;
        session.currentView = "playlist_tracks";
        session.playlistTracksPage = 0;
        session.selectedPlaylistTrackItemId = null;
        session.feedback = `Created playlist "${playlistName}".`;
        return;
      }
      case "submit_create_and_save": {
        const playlistName = interaction.fields.getTextInputValue(PLAYLIST_NAME_FIELD_ID).trim();
        if (!playlistName) {
          throw new Error("Playlist name must not be empty.");
        }
        if (!session.pendingTrack) {
          throw new Error("There is no pending track to save.");
        }

        const playlistId = this.manager.getLibraryStore().createPlaylist(interaction.user.id, playlistName);
        const itemId = this.manager
          .getLibraryStore()
          .addTrackToPlaylist(interaction.user.id, playlistId, session.pendingTrack);
        if (itemId === null) {
          throw new Error("Unable to save the selected track to the new playlist.");
        }

        const savedTrack = session.pendingTrack;
        const returnView = session.pickerReturnView ?? "main";
        session.pendingTrack = null;
        session.pickerReturnView = null;
        session.selectedPickerPlaylistId = playlistId;
        session.currentView = returnView;
        session.feedback = `Created "${playlistName}" and saved "${savedTrack.title}".`;
        return;
      }
      default:
        throw new Error("That modal action is not supported yet.");
    }
  }

  private async renderPanel(session: ControlSession, userId: string): Promise<ControlMessagePayload> {
    const state = await this.manager.getState(session.guildId);
    const allowedVoiceChannels = state.allowedVoiceChannels.filter((channel) => channel.guildId === session.guildId);

    switch (session.currentView) {
      case "library":
        return this.renderLibrary(session, state, userId);
      case "search_results":
        return this.renderSearchResults(session, state);
      case "queue":
        return this.renderQueue(session, state);
      case "liked":
        return this.renderLiked(session, state, userId);
      case "history":
        return this.renderHistory(session, state, userId);
      case "playlists":
        return this.renderPlaylists(session, state, userId);
      case "playlist_tracks":
        return this.renderPlaylistTracks(session, state, userId);
      case "playlist_picker":
        return this.renderPlaylistPicker(session, state, userId);
      case "main":
      default:
        return this.renderMain(session, state, userId, allowedVoiceChannels);
    }
  }

  private renderMain(
    session: ControlSession,
    state: PlayerStateResponse,
    userId: string,
    allowedVoiceChannels: VoiceChannelSummary[],
  ): ControlMessagePayload {
    const currentTrack = state.current;
    const playbackState = state.connected
      ? state.paused
        ? "Paused"
        : state.current
          ? "Playing"
          : "Connected"
      : "Disconnected";
    const sessionMood = state.connected
      ? state.paused
        ? "Take a breath and resume when you are ready."
        : "The room is live. Jump between playback, queue, and your library."
      : "Queue up a track and the bot will join your allowed voice room automatically.";
    const descriptionLines = currentTrack
      ? [
          "### Now Spinning",
          `**${truncate(currentTrack.title, 90)}**`,
          `${truncate(currentTrack.author, 90)} • ${formatDuration(currentTrack.durationMs)}`,
          formatProgressBar(state.currentPositionMs, currentTrack.durationMs),
          "",
          `🎵 ${sessionMood}`,
        ]
      : [
          "### Ready for the next track",
          state.selectedVoiceChannelId
            ? `🎙️ Preferred room: <#${state.selectedVoiceChannelId}>`
            : "🎙️ Pick a room, then search or queue a track to get started.",
          `🔐 Allowed now: ${formatAllowedVoicePreview(allowedVoiceChannels)}`,
          "",
          "✨ Search for a song, open your queue, or dive into your library to build the next session.",
        ];

    const embed = new EmbedBuilder()
      .setColor(state.paused ? "#f5b971" : currentTrack ? "#43d9bd" : "#6b7cff")
      .setTitle("🎛️ Last Music Console")
      .setDescription(descriptionLines.join("\n"))
      .addFields(
        {
          name: "🌐 Server",
          value: state.guildName ?? session.guildId,
          inline: true,
        },
        {
          name: "🔊 Voice",
          value: formatVoiceSummary(state.selectedVoiceChannelId, state.connected),
          inline: true,
        },
        {
          name: "🎚️ Session",
          value: `${playbackState}\n📚 ${state.queue.length} queued • 🔉 ${state.volume}%`,
          inline: true,
        },
        {
          name: state.queue.length ? "⏭️ Up Next" : "🎙️ Allowed Rooms",
          value: state.queue.length
            ? formatUpNextPreview(state.queue, null)
            : formatAllowedVoicePreview(allowedVoiceChannels),
          inline: false,
        },
      )
      .setFooter({ text: "Private music console • refreshes in place • expires after 15 minutes" });

    if (currentTrack?.artworkUrl) {
      embed.setThumbnail(currentTrack.artworkUrl);
    }

    this.appendStatusFields(embed, session.feedback, state.lastError);

    return {
      embeds: [embed],
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "join_move"))
            .setLabel(state.connected ? "Move" : "Join")
            .setEmoji("🎙️")
            .setStyle(ButtonStyle.Success)
            .setDisabled(!allowedVoiceChannels.length),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "pause_resume"))
            .setLabel(state.paused ? "Resume" : "Pause")
            .setEmoji(state.paused ? "▶️" : "⏸️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(!state.connected || !state.current),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "skip"))
            .setLabel("Skip")
            .setEmoji("⏭️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(!state.current),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "stop"))
            .setLabel("Stop")
            .setEmoji("⏹️")
            .setStyle(ButtonStyle.Danger)
            .setDisabled(!state.connected),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "disconnect"))
            .setLabel("Leave")
            .setEmoji("📤")
            .setStyle(ButtonStyle.Danger)
            .setDisabled(!state.connected),
        ),
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "open_search_modal"))
            .setLabel("Search")
            .setEmoji("🔎")
            .setStyle(ButtonStyle.Primary),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "open_queue"))
            .setLabel("Queue")
            .setEmoji("📜")
            .setStyle(ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "open_library"))
            .setLabel("Library")
            .setEmoji("💿")
            .setStyle(ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "open_playlists"))
            .setLabel("Playlists")
            .setEmoji("🗂️")
            .setStyle(ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "refresh"))
            .setLabel("Refresh")
            .setEmoji("✨")
            .setStyle(ButtonStyle.Primary),
        ),
      ],
    };
  }

  private renderLibrary(session: ControlSession, state: PlayerStateResponse, userId: string): ControlMessagePayload {
    const libraryStore = this.manager.getLibraryStore();
    const currentTrack = state.current;
    const isCurrentLiked = currentTrack ? libraryStore.isTrackLiked(userId, trackIdentity(currentTrack)) : false;
    const likedTracks = libraryStore.getLikedTracks(userId);
    const history = libraryStore.getHistory(userId, 100);

    const embed = new EmbedBuilder()
      .setColor("#7a7dff")
      .setTitle("💿 Library Deck")
      .setDescription(
        [
          currentTrack
            ? `**Current track**\n${truncate(currentTrack.title, 80)} • ${truncate(currentTrack.author, 48)}`
            : "Nothing is playing right now, but your library is ready for the next session.",
          "",
          "Curate the room without crowding the main deck: open favorites, revisit history, save the current track, or tune volume.",
        ].join("\n"),
      )
      .addFields(
        {
          name: "❤️ Liked",
          value: `${countAvailableHistoryEntries(likedTracks)} tracks`,
          inline: true,
        },
        {
          name: "🕘 History",
          value: `${countAvailableHistoryEntries(history)} plays`,
          inline: true,
        },
        {
          name: "🔉 Volume",
          value: `${state.volume}%`,
          inline: true,
        },
      )
      .setFooter({ text: "Favorites, history, and session tools" });

    if (currentTrack?.artworkUrl) {
      embed.setThumbnail(currentTrack.artworkUrl);
    }

    this.appendStatusFields(embed, session.feedback, state.lastError);

    return {
      embeds: [embed],
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "open_liked"))
            .setLabel("Liked")
            .setEmoji("❤️")
            .setStyle(ButtonStyle.Primary),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "open_history"))
            .setLabel("History")
            .setEmoji("🕘")
            .setStyle(ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "toggle_current_like"))
            .setLabel(currentTrack ? (isCurrentLiked ? "Unlike" : "Like") : "Like")
            .setEmoji(isCurrentLiked ? "💔" : "❤️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(!currentTrack),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "save_current"))
            .setLabel("Save")
            .setEmoji("💾")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(!currentTrack),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "refresh"))
            .setLabel("Refresh")
            .setEmoji("✨")
            .setStyle(ButtonStyle.Primary),
        ),
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "volume_down"))
            .setLabel("-10")
            .setEmoji("🔉")
            .setStyle(ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "volume_up"))
            .setLabel("+10")
            .setEmoji("🔊")
            .setStyle(ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "back"))
            .setLabel("Back")
            .setEmoji("↩️")
            .setStyle(ButtonStyle.Secondary),
        ),
      ],
    };
  }

  private renderSearchResults(session: ControlSession, state: PlayerStateResponse): ControlMessagePayload {
    const embed = new EmbedBuilder()
      .setColor("#5f87ff")
      .setTitle("🔎 Search Results")
      .setDescription(
        session.searchResults.length
          ? session.searchResults
              .map((track, index) => {
                return formatSelectedTrackLine(track, index + 1, session.selectedSearchIndex === index);
              })
              .join("\n")
          : "Run a search from the main deck to see results here.",
      )
      .addFields({
        name: "🎵 Session",
        value: state.current ? `${formatTrackOneLiner(state.current, 50, 28)}\n📚 ${state.queue.length} queued` : "Nothing playing right now",
        inline: false,
      })
      .setFooter({ text: "Pick a result to queue it or save it into a playlist" });

    this.appendStatusFields(embed, session.feedback, state.lastError);

    const menuCustomId = createCustomId(session.sessionId, "search_select");
    const selectRow = session.searchResults.length
      ? new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(menuCustomId)
            .setPlaceholder("Select a search result")
            .addOptions(
              session.searchResults.map((track, index) =>
                createTrackOption(String(index), track, session.selectedSearchIndex === index),
              ),
            ),
        )
      : createDisabledSelect(menuCustomId, "No search results");

    return {
      embeds: [embed],
      components: [
        selectRow,
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "search_queue"))
            .setLabel("Queue")
            .setEmoji("➕")
            .setStyle(ButtonStyle.Success)
            .setDisabled(session.selectedSearchIndex === null),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "search_save"))
            .setLabel("Save")
            .setEmoji("💾")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(session.selectedSearchIndex === null),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "back"))
            .setLabel("Back")
            .setEmoji("↩️")
            .setStyle(ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "refresh"))
            .setLabel("Refresh")
            .setEmoji("✨")
            .setStyle(ButtonStyle.Primary),
        ),
      ],
    };
  }

  private renderQueue(session: ControlSession, state: PlayerStateResponse): ControlMessagePayload {
    const page = paginateItems(state.queue, session.queuePage);
    session.queuePage = page.page;

    const embed = new EmbedBuilder()
      .setColor("#4f7cff")
      .setTitle("📜 Queue Deck")
      .setDescription(
        state.current
          ? `**Now spinning**\n${truncate(state.current.title, 80)}${state.current.queueSource === "autoplay" ? " • ⟡ Auto" : ""} • ${truncate(state.current.author, 40)}\n${formatProgressBar(state.currentPositionMs, state.current.durationMs)}`
          : "Nothing is currently playing.",
      )
      .addFields({
        name: `⏭️ Up Next • page ${page.page + 1}/${page.totalPages}`,
        value: page.items.length
          ? page.items
              .map((track, index) =>
                formatQueueTrackLine(track, page.start + index + 1, session.selectedQueueIndex === page.start + index),
              )
              .join("\n")
          : "Queue is empty.",
        inline: false,
      })
      .setFooter({ text: `${state.queue.length} queued track(s) • autoplay items are removable but reorder themselves` });

    this.appendStatusFields(embed, session.feedback, state.lastError);

    const menuCustomId = createCustomId(session.sessionId, "queue_select");
    const selectRow = page.items.length
      ? new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(menuCustomId)
            .setPlaceholder("Select a queue item")
            .addOptions(
              page.items.map((track, index) =>
                createTrackOption(
                  String(page.start + index),
                  {
                    ...track,
                    title: track.queueSource === "autoplay" ? `⟡ ${track.title}` : track.title,
                    author:
                      track.queueSource === "autoplay" && track.recommendationReasons?.length
                        ? `${track.author} • ${track.recommendationReasons[0]}`
                        : track.author,
                  },
                  session.selectedQueueIndex === page.start + index,
                ),
              ),
            ),
        )
      : createDisabledSelect(menuCustomId, "Queue is empty");

    const selectedIndex = session.selectedQueueIndex;
    const selectedTrack = selectedIndex === null ? null : state.queue[selectedIndex] ?? null;
    const canMoveUp = selectedIndex !== null && selectedIndex > 0;
    const canMoveDown = selectedIndex !== null && selectedIndex < state.queue.length - 1;

    return {
      embeds: [embed],
      components: [
        selectRow,
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "queue_prev"))
            .setLabel("Prev")
            .setEmoji("⬅️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page.page === 0),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "queue_next"))
            .setLabel("Next")
            .setEmoji("➡️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page.page >= page.totalPages - 1),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "queue_move_up"))
            .setLabel("Up")
            .setEmoji("⬆️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(!canMoveUp || selectedTrack?.queueSource === "autoplay"),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "queue_move_down"))
            .setLabel("Down")
            .setEmoji("⬇️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(!canMoveDown || selectedTrack?.queueSource === "autoplay"),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "queue_remove"))
            .setLabel("Remove")
            .setEmoji("🗑️")
            .setStyle(ButtonStyle.Danger)
            .setDisabled(selectedIndex === null),
        ),
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "back"))
            .setLabel("Back")
            .setEmoji("↩️")
            .setStyle(ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "refresh"))
            .setLabel("Refresh")
            .setEmoji("✨")
            .setStyle(ButtonStyle.Primary),
        ),
      ],
    };
  }

  private renderLiked(session: ControlSession, state: PlayerStateResponse, userId: string): ControlMessagePayload {
    const likedTracks = this.manager.getLibraryStore().getLikedTracks(userId);
    const page = paginateItems(likedTracks, session.likedPage);
    session.likedPage = page.page;

    const embed = new EmbedBuilder()
      .setColor("#ff6b96")
      .setTitle("❤️ Liked Tracks")
      .setDescription(
        page.items.length
          ? page.items
              .map((item, index) => {
                return formatSelectedTrackLine(item.track, page.start + index + 1, session.selectedLikedTrackId === item.id);
              })
              .join("\n")
          : "You have not liked any tracks yet.",
      )
      .setFooter({ text: `Favorites • page ${page.page + 1}/${page.totalPages}` });

    this.appendStatusFields(embed, session.feedback, state.lastError);

    const menuCustomId = createCustomId(session.sessionId, "liked_select");
    const selectRow = page.items.length
      ? new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(menuCustomId)
            .setPlaceholder("Select a liked track")
            .addOptions(
              page.items.map((item) =>
                createTrackOption(String(item.id), item.track, session.selectedLikedTrackId === item.id),
              ),
            ),
        )
      : createDisabledSelect(menuCustomId, "No liked tracks yet");

    return {
      embeds: [embed],
      components: [
        selectRow,
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "liked_prev"))
            .setLabel("Prev")
            .setEmoji("⬅️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page.page === 0),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "liked_next"))
            .setLabel("Next")
            .setEmoji("➡️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page.page >= page.totalPages - 1),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "liked_queue"))
            .setLabel("Queue")
            .setEmoji("➕")
            .setStyle(ButtonStyle.Success)
            .setDisabled(session.selectedLikedTrackId === null),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "liked_unlike"))
            .setLabel("Unlike")
            .setEmoji("💔")
            .setStyle(ButtonStyle.Danger)
            .setDisabled(session.selectedLikedTrackId === null),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "liked_save"))
            .setLabel("Save")
            .setEmoji("💾")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(session.selectedLikedTrackId === null),
        ),
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "back"))
            .setLabel("Back")
            .setEmoji("↩️")
            .setStyle(ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "refresh"))
            .setLabel("Refresh")
            .setEmoji("✨")
            .setStyle(ButtonStyle.Primary),
        ),
      ],
    };
  }

  private renderHistory(session: ControlSession, state: PlayerStateResponse, userId: string): ControlMessagePayload {
    const history = this.manager.getLibraryStore().getHistory(userId, 100);
    const page = paginateItems(history, session.historyPage);
    session.historyPage = page.page;

    const selectedTrack = this.getSelectedHistoryTrack(userId, session);
    const likeLabel = selectedTrack
      ? this.manager.getLibraryStore().isTrackLiked(userId, trackIdentity(selectedTrack.track))
        ? "Unlike Selected"
        : "Like Selected"
      : "Like Selected";

    const embed = new EmbedBuilder()
      .setColor("#8d8bff")
      .setTitle("🕘 Listening History")
      .setDescription(
        page.items.length
          ? page.items
              .map((item, index) => {
                return formatSelectedTrackLine(item.track, page.start + index + 1, session.selectedHistoryTrackId === item.id);
              })
              .join("\n")
          : "Your listening history is empty.",
      )
      .setFooter({ text: `Recently played • page ${page.page + 1}/${page.totalPages}` });

    this.appendStatusFields(embed, session.feedback, state.lastError);

    const menuCustomId = createCustomId(session.sessionId, "history_select");
    const selectRow = page.items.length
      ? new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(menuCustomId)
            .setPlaceholder("Select a history item")
            .addOptions(
              page.items.map((item) =>
                createTrackOption(String(item.id), item.track, session.selectedHistoryTrackId === item.id),
              ),
            ),
        )
      : createDisabledSelect(menuCustomId, "No history yet");

    return {
      embeds: [embed],
      components: [
        selectRow,
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "history_prev"))
            .setLabel("Prev")
            .setEmoji("⬅️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page.page === 0),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "history_next"))
            .setLabel("Next")
            .setEmoji("➡️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page.page >= page.totalPages - 1),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "history_queue"))
            .setLabel("Queue")
            .setEmoji("➕")
            .setStyle(ButtonStyle.Success)
            .setDisabled(session.selectedHistoryTrackId === null),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "history_toggle_like"))
            .setLabel(likeLabel === "Unlike Selected" ? "Unlike" : "Like")
            .setEmoji(likeLabel === "Unlike Selected" ? "💔" : "❤️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(session.selectedHistoryTrackId === null),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "history_save"))
            .setLabel("Save")
            .setEmoji("💾")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(session.selectedHistoryTrackId === null),
        ),
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "back"))
            .setLabel("Back")
            .setEmoji("↩️")
            .setStyle(ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "refresh"))
            .setLabel("Refresh")
            .setEmoji("✨")
            .setStyle(ButtonStyle.Primary),
        ),
      ],
    };
  }

  private renderPlaylists(session: ControlSession, state: PlayerStateResponse, userId: string): ControlMessagePayload {
    const playlists = this.manager.getLibraryStore().getPlaylists(userId);
    const page = paginateItems(playlists, session.playlistsPage);
    session.playlistsPage = page.page;

    const embed = new EmbedBuilder()
      .setColor("#49a8ff")
      .setTitle("🗂️ Playlists")
      .setDescription(
        page.items.length
          ? page.items
              .map((playlist, index) => {
                const marker = session.selectedPlaylistId === playlist.id ? "▸" : "•";
                const body = session.selectedPlaylistId === playlist.id ? `**${truncate(playlist.name, 70)}**` : truncate(playlist.name, 70);
                return `${marker} ${page.start + index + 1}. ${body}`;
              })
              .join("\n")
          : "You have no playlists yet.",
      )
      .setFooter({ text: `Collections • page ${page.page + 1}/${page.totalPages}` });

    this.appendStatusFields(embed, session.feedback, state.lastError);

    const menuCustomId = createCustomId(session.sessionId, "playlists_select");
    const selectRow = page.items.length
      ? new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(menuCustomId)
            .setPlaceholder("Select a playlist")
            .addOptions(
              page.items.map((playlist) => ({
                label: truncate(playlist.name, 95),
                value: String(playlist.id),
                description: truncate(`Created ${new Date(playlist.created_at).toLocaleDateString()}`, 95),
                default: session.selectedPlaylistId === playlist.id,
              })),
            ),
        )
      : createDisabledSelect(menuCustomId, "No playlists yet");

    return {
      embeds: [embed],
      components: [
        selectRow,
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "playlists_prev"))
            .setLabel("Prev")
            .setEmoji("⬅️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page.page === 0),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "playlists_next"))
            .setLabel("Next")
            .setEmoji("➡️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page.page >= page.totalPages - 1),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "playlists_open"))
            .setLabel("Open")
            .setEmoji("📂")
            .setStyle(ButtonStyle.Success)
            .setDisabled(session.selectedPlaylistId === null),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "playlists_create_modal"))
            .setLabel("Create")
            .setEmoji("➕")
            .setStyle(ButtonStyle.Primary),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "back"))
            .setLabel("Back")
            .setEmoji("↩️")
            .setStyle(ButtonStyle.Secondary),
        ),
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "refresh"))
            .setLabel("Refresh")
            .setEmoji("✨")
            .setStyle(ButtonStyle.Primary),
        ),
      ],
    };
  }

  private renderPlaylistTracks(session: ControlSession, state: PlayerStateResponse, userId: string): ControlMessagePayload {
    const playlist = this.getSelectedPlaylist(userId, session);
    const tracks =
      session.selectedPlaylistId === null ? [] : this.manager.getLibraryStore().getPlaylistTracks(userId, session.selectedPlaylistId);
    const page = paginateItems(tracks, session.playlistTracksPage);
    session.playlistTracksPage = page.page;

    const selectedTrack = this.getSelectedPlaylistTrack(userId, session);
    const likeLabel = selectedTrack
      ? this.manager.getLibraryStore().isTrackLiked(userId, trackIdentity(selectedTrack.track))
        ? "Unlike Selected"
        : "Like Selected"
      : "Like Selected";

    const embed = new EmbedBuilder()
      .setColor("#43d9bd")
      .setTitle(`🎶 ${playlist ? truncate(playlist.name, 80) : "Playlist"}`)
      .setDescription(
        page.items.length
          ? page.items
              .map((item, index) => {
                return formatSelectedTrackLine(item.track, page.start + index + 1, session.selectedPlaylistTrackItemId === item.id);
              })
              .join("\n")
          : "This playlist has no tracks yet.",
      )
      .setFooter({ text: `Playlist tracks • page ${page.page + 1}/${page.totalPages}` });

    this.appendStatusFields(embed, session.feedback, state.lastError);

    const menuCustomId = createCustomId(session.sessionId, "playlist_tracks_select");
    const selectRow = page.items.length
      ? new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(menuCustomId)
            .setPlaceholder("Select a playlist track")
            .addOptions(
              page.items.map((item) =>
                createTrackOption(String(item.id), item.track, session.selectedPlaylistTrackItemId === item.id),
              ),
            ),
        )
      : createDisabledSelect(menuCustomId, "No tracks in this playlist");

    return {
      embeds: [embed],
      components: [
        selectRow,
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "playlist_tracks_prev"))
            .setLabel("Prev")
            .setEmoji("⬅️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page.page === 0),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "playlist_tracks_next"))
            .setLabel("Next")
            .setEmoji("➡️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page.page >= page.totalPages - 1),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "playlist_tracks_queue"))
            .setLabel("Queue")
            .setEmoji("➕")
            .setStyle(ButtonStyle.Success)
            .setDisabled(session.selectedPlaylistTrackItemId === null),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "playlist_tracks_remove"))
            .setLabel("Remove")
            .setEmoji("🗑️")
            .setStyle(ButtonStyle.Danger)
            .setDisabled(session.selectedPlaylistTrackItemId === null),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "playlist_tracks_toggle_like"))
            .setLabel(likeLabel === "Unlike Selected" ? "Unlike" : "Like")
            .setEmoji(likeLabel === "Unlike Selected" ? "💔" : "❤️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(session.selectedPlaylistTrackItemId === null),
        ),
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "back"))
            .setLabel("Back")
            .setEmoji("↩️")
            .setStyle(ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "refresh"))
            .setLabel("Refresh")
            .setEmoji("✨")
            .setStyle(ButtonStyle.Primary),
        ),
      ],
    };
  }

  private renderPlaylistPicker(session: ControlSession, state: PlayerStateResponse, userId: string): ControlMessagePayload {
    const playlists = this.manager.getLibraryStore().getPlaylists(userId);
    const page = paginateItems(playlists, session.playlistPickerPage);
    session.playlistPickerPage = page.page;

    const embed = new EmbedBuilder()
      .setColor("#43d9bd")
      .setTitle("💾 Save to Playlist")
      .setDescription(
        session.pendingTrack
          ? `**Pending track**\n${truncate(session.pendingTrack.title, 80)} • ${truncate(session.pendingTrack.author, 48)}`
          : "There is no track waiting to be saved.",
      )
      .addFields({
        name: `🗂️ Choose a playlist • page ${page.page + 1}/${page.totalPages}`,
        value: page.items.length
          ? page.items
              .map((playlist, index) => {
                const marker = session.selectedPickerPlaylistId === playlist.id ? "▸" : "•";
                const body = session.selectedPickerPlaylistId === playlist.id ? `**${truncate(playlist.name, 70)}**` : truncate(playlist.name, 70);
                return `${marker} ${page.start + index + 1}. ${body}`;
              })
              .join("\n")
          : "You have no playlists yet.",
        inline: false,
      })
      .setFooter({ text: "Choose where the selected track should land" });

    this.appendStatusFields(embed, session.feedback, state.lastError);

    const menuCustomId = createCustomId(session.sessionId, "picker_select");
    const selectRow = page.items.length
      ? new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(menuCustomId)
            .setPlaceholder("Select a target playlist")
            .addOptions(
              page.items.map((playlist) => ({
                label: truncate(playlist.name, 95),
                value: String(playlist.id),
                description: truncate(`Created ${new Date(playlist.created_at).toLocaleDateString()}`, 95),
                default: session.selectedPickerPlaylistId === playlist.id,
              })),
            ),
        )
      : createDisabledSelect(menuCustomId, "No playlists yet");

    return {
      embeds: [embed],
      components: [
        selectRow,
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "picker_prev"))
            .setLabel("Prev")
            .setEmoji("⬅️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page.page === 0),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "picker_next"))
            .setLabel("Next")
            .setEmoji("➡️")
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(page.page >= page.totalPages - 1),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "picker_save"))
            .setLabel("Save")
            .setEmoji("💾")
            .setStyle(ButtonStyle.Success)
            .setDisabled(session.pendingTrack === null || session.selectedPickerPlaylistId === null),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "picker_create_modal"))
            .setLabel("Create")
            .setEmoji("➕")
            .setStyle(ButtonStyle.Primary)
            .setDisabled(session.pendingTrack === null),
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "back"))
            .setLabel("Back")
            .setEmoji("↩️")
            .setStyle(ButtonStyle.Secondary),
        ),
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(createCustomId(session.sessionId, "refresh"))
            .setLabel("Refresh")
            .setEmoji("✨")
            .setStyle(ButtonStyle.Primary),
        ),
      ],
    };
  }

  private appendStatusFields(embed: EmbedBuilder, feedback: string | null, lastError: string | null): void {
    const callouts: string[] = [];

    if (feedback) {
      callouts.push(`> ✨ ${truncate(feedback, 900)}`);
    }

    if (lastError) {
      callouts.push(`> ⚠️ ${truncate(lastError, 900)}`);
    }

    if (!callouts.length) {
      return;
    }

    const existingDescription = embed.data.description ?? "";
    const nextDescription = existingDescription ? `${existingDescription}\n\n${callouts.join("\n")}` : callouts.join("\n");
    embed.setDescription(nextDescription);
  }

  private async getContext(interaction: ControlInteraction, session: ControlSession): Promise<ControlContext> {
    const state = await this.manager.getState(session.guildId);
    return {
      state,
      allowedVoiceChannels: state.allowedVoiceChannels.filter((channel) => channel.guildId === session.guildId),
      memberVoiceChannelId: this.getMemberVoiceChannelId(interaction),
    };
  }

  private getMemberVoiceChannelId(interaction: ControlInteraction): string | null {
    const member = interaction.member as
      | {
          voice?: {
            channelId?: string | null;
            channel?: { id: string } | null;
          };
        }
      | null;

    return member?.voice?.channelId ?? member?.voice?.channel?.id ?? null;
  }

  private requireSameVoiceChannel(context: ControlContext): void {
    if (!context.state.connected || !context.state.selectedVoiceChannelId) {
      throw new Error("The bot is not connected to a voice channel.");
    }

    if (!context.memberVoiceChannelId) {
      throw new Error("Join the bot's voice channel to use playback controls.");
    }

    if (context.memberVoiceChannelId !== context.state.selectedVoiceChannelId) {
      throw new Error("You must be in the same voice channel as the bot to use that control.");
    }
  }

  private requireAllowedViewerVoiceChannel(context: ControlContext): string {
    if (!context.memberVoiceChannelId) {
      throw new Error("Join an allowed voice channel first.");
    }

    if (!context.allowedVoiceChannels.some((channel) => channel.id === context.memberVoiceChannelId)) {
      throw new Error("You must be in an allowed voice channel for this server.");
    }

    return context.memberVoiceChannelId;
  }

  private async ensureQueueReady(session: ControlSession, context: ControlContext): Promise<void> {
    if (context.state.connected) {
      this.requireSameVoiceChannel(context);
      return;
    }

    const voiceChannelId = this.requireAllowedViewerVoiceChannel(context);
    await this.manager.connect(voiceChannelId, session.guildId);
  }

  private createQueueActor(interaction: ControlInteraction): { userId: string; username: string; avatar: string | null } {
    return {
      userId: interaction.user.id,
      username: interaction.user.username,
      avatar: interaction.user.avatarURL(),
    };
  }

  private openPlaylistPicker(session: ControlSession, track: TrackSummary, returnView: ControlView): void {
    session.pendingTrack = track;
    session.pickerReturnView = returnView;
    session.currentView = "playlist_picker";
    session.playlistPickerPage = 0;
    session.selectedPickerPlaylistId = null;
  }

  private changeView(session: ControlSession, view: ControlView): void {
    session.currentView = view;
    session.feedback = null;

    if (view === "library") {
      return;
    }

    if (view === "queue") {
      session.queuePage = 0;
      session.selectedQueueIndex = null;
    }

    if (view === "liked") {
      session.likedPage = 0;
      session.selectedLikedTrackId = null;
    }

    if (view === "history") {
      session.historyPage = 0;
      session.selectedHistoryTrackId = null;
    }

    if (view === "playlists") {
      session.playlistsPage = 0;
      session.selectedPlaylistId = null;
    }
  }

  private navigateBack(session: ControlSession): void {
    switch (session.currentView) {
      case "search_results":
      case "queue":
      case "library":
      case "playlists":
        session.currentView = "main";
        break;
      case "liked":
      case "history":
        session.currentView = "library";
        break;
      case "playlist_tracks":
        session.currentView = "playlists";
        break;
      case "playlist_picker":
        session.currentView = session.pickerReturnView ?? "main";
        session.pendingTrack = null;
        session.selectedPickerPlaylistId = null;
        session.pickerReturnView = null;
        break;
      case "main":
      default:
        session.currentView = "main";
        break;
    }
    session.feedback = null;
  }

  private getSelectedSearchTrack(session: ControlSession): TrackSummary | null {
    if (session.selectedSearchIndex === null) {
      return null;
    }

    return session.searchResults[session.selectedSearchIndex] ?? null;
  }

  private getSelectedLikedTrack(userId: string, session: ControlSession): LikedTrackEntry | null {
    if (session.selectedLikedTrackId === null) {
      return null;
    }

    return this.manager
      .getLibraryStore()
      .getLikedTracks(userId)
      .find((item) => item.id === session.selectedLikedTrackId) ?? null;
  }

  private getSelectedHistoryTrack(userId: string, session: ControlSession): HistoryTrackEntry | null {
    if (session.selectedHistoryTrackId === null) {
      return null;
    }

    return this.manager
      .getLibraryStore()
      .getHistory(userId, 100)
      .find((item) => item.id === session.selectedHistoryTrackId) ?? null;
  }

  private getSelectedPlaylist(userId: string, session: ControlSession): PlaylistRow | null {
    if (session.selectedPlaylistId === null) {
      return null;
    }

    return this.manager
      .getLibraryStore()
      .getPlaylists(userId)
      .find((playlist) => playlist.id === session.selectedPlaylistId) ?? null;
  }

  private getSelectedPlaylistTrack(userId: string, session: ControlSession): PlaylistTrackEntry | null {
    if (session.selectedPlaylistId === null || session.selectedPlaylistTrackItemId === null) {
      return null;
    }

    return this.manager
      .getLibraryStore()
      .getPlaylistTracks(userId, session.selectedPlaylistId)
      .find((item) => item.id === session.selectedPlaylistTrackItemId) ?? null;
  }

  private parseNumericId(value: string): number | null {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }

  private parseIndexValue(value: string, maxIndex: number): number | null {
    const parsed = this.parseNumericId(value);
    if (parsed === null || parsed < 0 || parsed > maxIndex) {
      return null;
    }

    return parsed;
  }

  private parseQueueSelection(value: string): number | null {
    return this.parseNumericId(value);
  }

  private buildSearchModal(session: ControlSession): ModalBuilder {
    const input = new TextInputBuilder()
      .setCustomId(SEARCH_QUERY_FIELD_ID)
      .setLabel("Search query")
      .setStyle(TextInputStyle.Short)
      .setMinLength(1)
      .setMaxLength(120)
      .setRequired(true)
      .setPlaceholder("Song name or URL");

    return new ModalBuilder()
      .setCustomId(createCustomId(session.sessionId, "submit_search"))
      .setTitle("Search Music")
      .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  }

  private buildPlaylistModal(session: ControlSession, action: string, title: string): ModalBuilder {
    const input = new TextInputBuilder()
      .setCustomId(PLAYLIST_NAME_FIELD_ID)
      .setLabel("Playlist name")
      .setStyle(TextInputStyle.Short)
      .setMinLength(1)
      .setMaxLength(80)
      .setRequired(true)
      .setPlaceholder("My Playlist");

    return new ModalBuilder()
      .setCustomId(createCustomId(session.sessionId, action))
      .setTitle(title)
      .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  }

  private getErrorMessage(error: unknown): string {
    if (error instanceof Error) {
      return error.message;
    }

    return String(error);
  }

  private async openPanel(
    interaction: Pick<ChatInputCommandInteraction | ButtonInteraction, "guildId" | "user" | "reply">,
  ): Promise<void> {
    if (!interaction.guildId) {
      await interaction.reply({
        content: "This command can only be used inside a Discord server.",
        ephemeral: true,
      });
      return;
    }

    const session = this.sessions.create(interaction.user.id, interaction.guildId);
    const payload = await this.renderPanel(session, interaction.user.id);

    await interaction.reply({
      ...payload,
      ephemeral: true,
    });
  }

  private async replyEphemeral(interaction: ControlInteraction, content: string): Promise<void> {
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp({
        content,
        ephemeral: true,
      });
      return;
    }

    await interaction.reply({
      content,
      ephemeral: true,
    });
  }
}
