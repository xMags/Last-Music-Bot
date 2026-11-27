import { randomBytes } from "node:crypto";

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChatInputCommandInteraction,
  ContainerBuilder,
  Message,
  ModalBuilder,
  ModalSubmitInteraction,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  StringSelectMenuInteraction,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";

import type { Logger } from "../logger";
import { PlayerManager } from "../player/playerManager";
import { ANNOUNCEMENT_PROGRESS_SEGMENTS, buildAnnouncementProgressBar } from "../player/playerServiceHelpers";
import type { PlaylistRow } from "../store/libraryStore";
import type { PlayerStateResponse, TrackSummary, VoiceChannelSummary } from "../types";
import {
  CARD_HEADING_AUTHOR_MAX,
  CARD_HEADING_TITLE_MAX,
  CARD_LIST_AUTHOR_MAX,
  CardBuilder,
  buildNoticeCard,
  cardEdit,
  cardReply,
  cardSafeText,
  formatCardListLine,
  type CardTone,
} from "./cardDesign";
import { CONTROL_PANEL_LAUNCH_BUTTON_ID } from "./controlPanelIds";
import { assertCanControlPlayback } from "./commands/voiceGuard";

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

const CONTROL_SECTION = "Control panel";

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
  /** Manage Server members may control playback from outside the voice channel. */
  canManageGuild: boolean;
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


function formatQueueLine(track: TrackSummary, absoluteIndex: number, selectedIndex: number | null): string {
  const marker = selectedIndex === absoluteIndex ? ">" : " ";
  return `${marker} ${absoluteIndex + 1}. ${truncate(track.title, 48)} - ${truncate(track.author, 28)}`;
}

/** "Artist · 3:12", the details shown after a title in lists and under a heading. */
function formatTrackDetails(track: TrackSummary): string[] {
  return [cardSafeText(track.author, CARD_LIST_AUTHOR_MAX), formatDuration(track.durationMs)];
}

function formatTrackListLine(track: TrackSummary, position: number, selected: boolean): string {
  return formatCardListLine({ position, title: track.title, details: formatTrackDetails(track), selected });
}

/** Queue lines also say when autoplay added the track; its reason stays in the select menu. */
function formatQueueListLine(track: TrackSummary, position: number, selected: boolean): string {
  const details = formatTrackDetails(track);
  if (track.queueSource === "autoplay") {
    details.push("Auto");
  }
  return formatCardListLine({ position, title: track.title, details, selected });
}

/** A one-line reminder of the current track for views whose main content is something else. */
function formatNowLine(track: TrackSummary): string {
  return `**Now** ${cardSafeText(track.title, CARD_HEADING_TITLE_MAX)} · ${cardSafeText(track.author, CARD_LIST_AUTHOR_MAX)}`;
}

function formatProgressLine(positionMs: number, durationMs: number): string {
  return buildAnnouncementProgressBar(positionMs, durationMs, ANNOUNCEMENT_PROGRESS_SEGMENTS);
}

function formatVoiceSummary(selectedVoiceChannelId: string | null, connected: boolean): string {
  if (!selectedVoiceChannelId) {
    return "Pick a room";
  }

  return connected ? `<#${selectedVoiceChannelId}>` : `<#${selectedVoiceChannelId}> (preferred)`;
}

function formatAllowedVoicePreview(voiceChannels: VoiceChannelSummary[], limit = 3): string {
  if (!voiceChannels.length) {
    return "No allowed voice rooms";
  }

  const preview = voiceChannels.slice(0, limit).map((channel) => `<#${channel.id}>`);
  const remainder = voiceChannels.length - preview.length;
  return remainder > 0 ? `${preview.join(", ")} +${remainder} more` : preview.join(", ");
}

function formatUpNextPreview(queue: TrackSummary[], limit = 3): string[] {
  return queue.slice(0, limit).map((track, index) => formatQueueListLine(track, index + 1, false));
}

function formatPageFootnote(page: { page: number; totalPages: number }, total: number, noun: string): string {
  return `Page ${page.page + 1} of ${page.totalPages} · ${total} ${noun}`;
}

function countAvailableHistoryEntries(entries: Array<unknown>, limit = 99): string {
  return entries.length > limit ? `${limit}+` : String(entries.length);
}

function playbackTone(state: PlayerStateResponse): CardTone {
  if (state.paused) {
    return "paused";
  }

  return state.current ? "playing" : "idle";
}

function createControlButton(
  sessionId: string,
  action: string,
  label: string,
  style: ButtonStyle,
  options: { disabled?: boolean } = {},
): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(createCustomId(sessionId, action))
    .setLabel(label)
    .setStyle(style)
    .setDisabled(options.disabled ?? false);
}

function createButtonRow(...buttons: ButtonBuilder[]): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons);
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
    description: truncate(`${track.author} · ${formatDuration(track.durationMs)}`, 95),
    default: selected,
  };
}

function createPlaylistOption(playlist: PlaylistRow, selectedPlaylistId: number | null): {
  label: string;
  value: string;
  description: string;
  default: boolean;
} {
  return {
    label: truncate(playlist.name, 95),
    value: String(playlist.id),
    description: truncate(`Created ${new Date(playlist.created_at).toLocaleDateString()}`, 95),
    default: selectedPlaylistId === playlist.id,
  };
}

function formatPlaylistListLine(playlist: PlaylistRow, position: number, selectedPlaylistId: number | null): string {
  return formatCardListLine({
    position,
    title: playlist.name,
    details: [],
    selected: selectedPlaylistId === playlist.id,
  });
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
      await this.replyEphemeral(interaction, "Panel expired", "This control panel expired. Run /control again.");
      return true;
    }

    if (session.ownerUserId !== interaction.user.id) {
      await this.replyEphemeral(interaction, "Not your panel", "This control panel belongs to another user.");
      return true;
    }

    if (!interaction.guildId || interaction.guildId !== session.guildId) {
      await this.replyEphemeral(interaction, "Panel unavailable", "This panel is no longer valid for this server.");
      return true;
    }

    const lockedChannelId = this.manager.getCommandChannelId(session.guildId);
    if (lockedChannelId && interaction.channelId !== lockedChannelId) {
      await this.replyEphemeral(
        interaction,
        "Wrong channel",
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
        await this.replyEphemeral(interaction, "Couldn't do that", session.feedback);
        return true;
      }

      await this.editPanel(interaction, session);
      return true;
    }
  }

  private async openFromLaunchButton(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.guildId) {
      await this.replyEphemeral(
        interaction,
        "Server only",
        "This control panel can only be opened inside a Discord server.",
      );
      return;
    }

    const lockedChannelId = this.manager.getCommandChannelId(interaction.guildId);
    if (lockedChannelId && interaction.channelId !== lockedChannelId) {
      await this.replyEphemeral(
        interaction,
        "Wrong channel",
        `Bot controls are locked to <#${lockedChannelId}>. Open the panel there instead.`,
      );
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
    await this.editPanel(interaction, session);
  }

  /**
   * Redraws the panel in place. The message being edited is passed along so a panel
   * that is still an embed message (opened before cards existed) loses its embed.
   */
  private async editPanel(interaction: ControlInteraction, session: ControlSession): Promise<void> {
    const card = await this.renderPanel(session, interaction.user.id);
    const replacing: Message | null = interaction.message ?? null;
    await interaction.editReply(cardEdit(card, replacing));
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

  private async renderPanel(session: ControlSession, userId: string): Promise<ContainerBuilder> {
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
    _userId: string,
    allowedVoiceChannels: VoiceChannelSummary[],
  ): ContainerBuilder {
    const currentTrack = state.current;
    const playbackState = state.connected
      ? state.paused
        ? "Paused"
        : state.current
          ? "Playing"
          : "Connected"
      : "Disconnected";
    const card = new CardBuilder(playbackTone(state));

    if (currentTrack) {
      card.header("Now playing").hero({
        title: currentTrack.title,
        lines: [
          `${cardSafeText(currentTrack.author, CARD_HEADING_AUTHOR_MAX)} · ${formatDuration(currentTrack.durationMs)}`,
          formatProgressLine(state.currentPositionMs, currentTrack.durationMs),
        ],
        artworkUrl: currentTrack.artworkUrl,
      });
    } else {
      card
        .header(CONTROL_SECTION, "Ready for the next track")
        .text(
          state.selectedVoiceChannelId
            ? `Preferred room: <#${state.selectedVoiceChannelId}>`
            : "Pick a room, then search for a track to start.",
          `Allowed rooms: ${formatAllowedVoicePreview(allowedVoiceChannels)}`,
        );
    }

    card
      .divider()
      .text(
        `**Status** ${playbackState} · **Volume** ${state.volume}%`,
        `**Voice** ${formatVoiceSummary(state.selectedVoiceChannelId, state.connected)} · **Queue** ${state.queue.length}`,
      );

    if (state.queue.length) {
      card.divider().text("**Up next**", ...formatUpNextPreview(state.queue));
    }

    const id = session.sessionId;
    return card
      .divider()
      .status(session.feedback, state.lastError)
      .actions(
        createButtonRow(
          createControlButton(id, "join_move", state.connected ? "Move" : "Join", ButtonStyle.Success, {
            disabled: !allowedVoiceChannels.length,
          }),
          createControlButton(id, "pause_resume", state.paused ? "Resume" : "Pause", ButtonStyle.Secondary, {
            disabled: !state.connected || !state.current,
          }),
          createControlButton(id, "skip", "Skip", ButtonStyle.Secondary, { disabled: !state.current }),
          createControlButton(id, "stop", "Stop", ButtonStyle.Danger, { disabled: !state.connected }),
          createControlButton(id, "disconnect", "Leave", ButtonStyle.Danger, { disabled: !state.connected }),
        ),
        createButtonRow(
          createControlButton(id, "open_search_modal", "Search", ButtonStyle.Primary),
          createControlButton(id, "open_queue", "Queue", ButtonStyle.Secondary),
          createControlButton(id, "open_library", "Library", ButtonStyle.Secondary),
          createControlButton(id, "open_playlists", "Playlists", ButtonStyle.Secondary),
          createControlButton(id, "refresh", "Refresh", ButtonStyle.Primary),
        ),
      )
      .footnote(`${cardSafeText(state.guildName ?? session.guildId, 28)} · private panel · closes after 15 idle minutes`)
      .build();
  }

  private renderLibrary(session: ControlSession, state: PlayerStateResponse, userId: string): ContainerBuilder {
    const libraryStore = this.manager.getLibraryStore();
    const currentTrack = state.current;
    const isCurrentLiked = currentTrack ? libraryStore.isTrackLiked(userId, trackIdentity(currentTrack)) : false;
    const likedTracks = libraryStore.getLikedTracks(userId);
    const history = libraryStore.getHistory(userId, 100);
    const id = session.sessionId;

    return new CardBuilder("idle")
      .header("Library", "Your library")
      .text(
        currentTrack ? formatNowLine(currentTrack) : "Nothing is playing right now.",
        `**Liked** ${countAvailableHistoryEntries(likedTracks)} · **History** ${countAvailableHistoryEntries(history)} · **Volume** ${state.volume}%`,
      )
      .divider()
      .status(session.feedback, state.lastError)
      .actions(
        createButtonRow(
          createControlButton(id, "open_liked", "Liked", ButtonStyle.Primary),
          createControlButton(id, "open_history", "History", ButtonStyle.Secondary),
          createControlButton(id, "toggle_current_like", isCurrentLiked ? "Unlike" : "Like", ButtonStyle.Secondary, {
            disabled: !currentTrack,
          }),
          createControlButton(id, "save_current", "Save", ButtonStyle.Secondary, { disabled: !currentTrack }),
          createControlButton(id, "refresh", "Refresh", ButtonStyle.Primary),
        ),
        createButtonRow(
          createControlButton(id, "volume_down", "Volume -10", ButtonStyle.Secondary),
          createControlButton(id, "volume_up", "Volume +10", ButtonStyle.Secondary),
          createControlButton(id, "back", "Back", ButtonStyle.Secondary),
        ),
      )
      .footnote("Favorites, history and saving the current track")
      .build();
  }

  private renderSearchResults(session: ControlSession, state: PlayerStateResponse): ContainerBuilder {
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
    const id = session.sessionId;
    const nothingSelected = session.selectedSearchIndex === null;

    return new CardBuilder("idle")
      .header("Search", "Results")
      .text(
        ...(session.searchResults.length
          ? session.searchResults.map((track, index) =>
              formatTrackListLine(track, index + 1, session.selectedSearchIndex === index),
            )
          : ["Run a search from the main panel to see results here."]),
      )
      .divider()
      .text(state.current ? `${formatNowLine(state.current)} · ${state.queue.length} queued` : "Nothing is playing right now.")
      .status(session.feedback, state.lastError)
      .actions(
        selectRow,
        createButtonRow(
          createControlButton(id, "search_queue", "Queue", ButtonStyle.Success, { disabled: nothingSelected }),
          createControlButton(id, "search_save", "Save", ButtonStyle.Secondary, { disabled: nothingSelected }),
          createControlButton(id, "back", "Back", ButtonStyle.Secondary),
          createControlButton(id, "refresh", "Refresh", ButtonStyle.Primary),
        ),
      )
      .footnote("Pick a result to queue it or save it to a playlist")
      .build();
  }

  private renderQueue(session: ControlSession, state: PlayerStateResponse): ContainerBuilder {
    const page = paginateItems(state.queue, session.queuePage);
    session.queuePage = page.page;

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
                    title: track.queueSource === "autoplay" ? `Auto: ${track.title}` : track.title,
                    author:
                      track.queueSource === "autoplay" && track.recommendationReasons?.length
                        ? `${track.author} · ${track.recommendationReasons[0]}`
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
    const selectedIsAutoplay = selectedTrack?.queueSource === "autoplay";
    const id = session.sessionId;

    return new CardBuilder(playbackTone(state))
      .header("Queue", "Up next")
      .text(
        ...(state.current
          ? [formatNowLine(state.current), formatProgressLine(state.currentPositionMs, state.current.durationMs)]
          : ["Nothing is playing right now."]),
      )
      .divider()
      .text(
        ...(page.items.length
          ? page.items.map((track, index) =>
              formatQueueListLine(track, page.start + index + 1, session.selectedQueueIndex === page.start + index),
            )
          : ["The queue is empty."]),
      )
      .divider()
      .status(session.feedback, state.lastError)
      .actions(
        selectRow,
        createButtonRow(
          createControlButton(id, "queue_prev", "Prev", ButtonStyle.Secondary, { disabled: page.page === 0 }),
          createControlButton(id, "queue_next", "Next", ButtonStyle.Secondary, {
            disabled: page.page >= page.totalPages - 1,
          }),
          createControlButton(id, "queue_move_up", "Up", ButtonStyle.Secondary, {
            disabled: !canMoveUp || selectedIsAutoplay,
          }),
          createControlButton(id, "queue_move_down", "Down", ButtonStyle.Secondary, {
            disabled: !canMoveDown || selectedIsAutoplay,
          }),
          createControlButton(id, "queue_remove", "Remove", ButtonStyle.Danger, { disabled: selectedIndex === null }),
        ),
        createButtonRow(
          createControlButton(id, "back", "Back", ButtonStyle.Secondary),
          createControlButton(id, "refresh", "Refresh", ButtonStyle.Primary),
        ),
      )
      .footnote(`${formatPageFootnote(page, state.queue.length, "queued")} · auto tracks can't be moved`)
      .build();
  }

  private renderLiked(session: ControlSession, state: PlayerStateResponse, userId: string): ContainerBuilder {
    const likedTracks = this.manager.getLibraryStore().getLikedTracks(userId);
    const page = paginateItems(likedTracks, session.likedPage);
    session.likedPage = page.page;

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
    const id = session.sessionId;
    const nothingSelected = session.selectedLikedTrackId === null;

    return new CardBuilder("idle")
      .header("Library", "Liked tracks")
      .text(
        ...(page.items.length
          ? page.items.map((item, index) =>
              formatTrackListLine(item.track, page.start + index + 1, session.selectedLikedTrackId === item.id),
            )
          : ["You have not liked any tracks yet."]),
      )
      .divider()
      .status(session.feedback, state.lastError)
      .actions(
        selectRow,
        createButtonRow(
          createControlButton(id, "liked_prev", "Prev", ButtonStyle.Secondary, { disabled: page.page === 0 }),
          createControlButton(id, "liked_next", "Next", ButtonStyle.Secondary, {
            disabled: page.page >= page.totalPages - 1,
          }),
          createControlButton(id, "liked_queue", "Queue", ButtonStyle.Success, { disabled: nothingSelected }),
          createControlButton(id, "liked_unlike", "Unlike", ButtonStyle.Danger, { disabled: nothingSelected }),
          createControlButton(id, "liked_save", "Save", ButtonStyle.Secondary, { disabled: nothingSelected }),
        ),
        createButtonRow(
          createControlButton(id, "back", "Back", ButtonStyle.Secondary),
          createControlButton(id, "refresh", "Refresh", ButtonStyle.Primary),
        ),
      )
      .footnote(formatPageFootnote(page, likedTracks.length, "liked"))
      .build();
  }

  private renderHistory(session: ControlSession, state: PlayerStateResponse, userId: string): ContainerBuilder {
    const history = this.manager.getLibraryStore().getHistory(userId, 100);
    const page = paginateItems(history, session.historyPage);
    session.historyPage = page.page;

    const selectedTrack = this.getSelectedHistoryTrack(userId, session);
    const selectedIsLiked = selectedTrack
      ? this.manager.getLibraryStore().isTrackLiked(userId, trackIdentity(selectedTrack.track))
      : false;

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
    const id = session.sessionId;
    const nothingSelected = session.selectedHistoryTrackId === null;

    return new CardBuilder("idle")
      .header("Library", "History")
      .text(
        ...(page.items.length
          ? page.items.map((item, index) =>
              formatTrackListLine(item.track, page.start + index + 1, session.selectedHistoryTrackId === item.id),
            )
          : ["Your listening history is empty."]),
      )
      .divider()
      .status(session.feedback, state.lastError)
      .actions(
        selectRow,
        createButtonRow(
          createControlButton(id, "history_prev", "Prev", ButtonStyle.Secondary, { disabled: page.page === 0 }),
          createControlButton(id, "history_next", "Next", ButtonStyle.Secondary, {
            disabled: page.page >= page.totalPages - 1,
          }),
          createControlButton(id, "history_queue", "Queue", ButtonStyle.Success, { disabled: nothingSelected }),
          createControlButton(id, "history_toggle_like", selectedIsLiked ? "Unlike" : "Like", ButtonStyle.Secondary, {
            disabled: nothingSelected,
          }),
          createControlButton(id, "history_save", "Save", ButtonStyle.Secondary, { disabled: nothingSelected }),
        ),
        createButtonRow(
          createControlButton(id, "back", "Back", ButtonStyle.Secondary),
          createControlButton(id, "refresh", "Refresh", ButtonStyle.Primary),
        ),
      )
      .footnote(formatPageFootnote(page, history.length, "recent plays"))
      .build();
  }

  private renderPlaylists(session: ControlSession, state: PlayerStateResponse, userId: string): ContainerBuilder {
    const playlists = this.manager.getLibraryStore().getPlaylists(userId);
    const page = paginateItems(playlists, session.playlistsPage);
    session.playlistsPage = page.page;

    const menuCustomId = createCustomId(session.sessionId, "playlists_select");
    const selectRow = page.items.length
      ? new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(menuCustomId)
            .setPlaceholder("Select a playlist")
            .addOptions(page.items.map((playlist) => createPlaylistOption(playlist, session.selectedPlaylistId))),
        )
      : createDisabledSelect(menuCustomId, "No playlists yet");
    const id = session.sessionId;

    return new CardBuilder("idle")
      .header("Playlists", "Your playlists")
      .text(
        ...(page.items.length
          ? page.items.map((playlist, index) =>
              formatPlaylistListLine(playlist, page.start + index + 1, session.selectedPlaylistId),
            )
          : ["You have no playlists yet."]),
      )
      .divider()
      .status(session.feedback, state.lastError)
      .actions(
        selectRow,
        createButtonRow(
          createControlButton(id, "playlists_prev", "Prev", ButtonStyle.Secondary, { disabled: page.page === 0 }),
          createControlButton(id, "playlists_next", "Next", ButtonStyle.Secondary, {
            disabled: page.page >= page.totalPages - 1,
          }),
          createControlButton(id, "playlists_open", "Open", ButtonStyle.Success, {
            disabled: session.selectedPlaylistId === null,
          }),
          createControlButton(id, "playlists_create_modal", "Create", ButtonStyle.Primary),
          createControlButton(id, "back", "Back", ButtonStyle.Secondary),
        ),
        createButtonRow(createControlButton(id, "refresh", "Refresh", ButtonStyle.Primary)),
      )
      .footnote(formatPageFootnote(page, playlists.length, "playlists"))
      .build();
  }

  private renderPlaylistTracks(session: ControlSession, state: PlayerStateResponse, userId: string): ContainerBuilder {
    const playlist = this.getSelectedPlaylist(userId, session);
    const tracks =
      session.selectedPlaylistId === null ? [] : this.manager.getLibraryStore().getPlaylistTracks(userId, session.selectedPlaylistId);
    const page = paginateItems(tracks, session.playlistTracksPage);
    session.playlistTracksPage = page.page;

    const selectedTrack = this.getSelectedPlaylistTrack(userId, session);
    const selectedIsLiked = selectedTrack
      ? this.manager.getLibraryStore().isTrackLiked(userId, trackIdentity(selectedTrack.track))
      : false;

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
    const id = session.sessionId;
    const nothingSelected = session.selectedPlaylistTrackItemId === null;

    return new CardBuilder("idle")
      .header("Playlists", playlist ? cardSafeText(playlist.name, CARD_HEADING_TITLE_MAX) : "Playlist")
      .text(
        ...(page.items.length
          ? page.items.map((item, index) =>
              formatTrackListLine(item.track, page.start + index + 1, session.selectedPlaylistTrackItemId === item.id),
            )
          : ["This playlist has no tracks yet."]),
      )
      .divider()
      .status(session.feedback, state.lastError)
      .actions(
        selectRow,
        createButtonRow(
          createControlButton(id, "playlist_tracks_prev", "Prev", ButtonStyle.Secondary, { disabled: page.page === 0 }),
          createControlButton(id, "playlist_tracks_next", "Next", ButtonStyle.Secondary, {
            disabled: page.page >= page.totalPages - 1,
          }),
          createControlButton(id, "playlist_tracks_queue", "Queue", ButtonStyle.Success, { disabled: nothingSelected }),
          createControlButton(id, "playlist_tracks_remove", "Remove", ButtonStyle.Danger, { disabled: nothingSelected }),
          createControlButton(
            id,
            "playlist_tracks_toggle_like",
            selectedIsLiked ? "Unlike" : "Like",
            ButtonStyle.Secondary,
            { disabled: nothingSelected },
          ),
        ),
        createButtonRow(
          createControlButton(id, "back", "Back", ButtonStyle.Secondary),
          createControlButton(id, "refresh", "Refresh", ButtonStyle.Primary),
        ),
      )
      .footnote(formatPageFootnote(page, tracks.length, "tracks"))
      .build();
  }

  private renderPlaylistPicker(session: ControlSession, state: PlayerStateResponse, userId: string): ContainerBuilder {
    const playlists = this.manager.getLibraryStore().getPlaylists(userId);
    const page = paginateItems(playlists, session.playlistPickerPage);
    session.playlistPickerPage = page.page;

    const menuCustomId = createCustomId(session.sessionId, "picker_select");
    const selectRow = page.items.length
      ? new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(menuCustomId)
            .setPlaceholder("Select a target playlist")
            .addOptions(page.items.map((playlist) => createPlaylistOption(playlist, session.selectedPickerPlaylistId))),
        )
      : createDisabledSelect(menuCustomId, "No playlists yet");
    const id = session.sessionId;
    const pendingTrack = session.pendingTrack;

    return new CardBuilder("idle")
      .header("Playlists", "Save to playlist")
      .text(
        pendingTrack
          ? `**Track** ${cardSafeText(pendingTrack.title, CARD_HEADING_TITLE_MAX)} · ${cardSafeText(pendingTrack.author, CARD_LIST_AUTHOR_MAX)}`
          : "There is no track waiting to be saved.",
      )
      .divider()
      .text(
        "**Choose a playlist**",
        ...(page.items.length
          ? page.items.map((playlist, index) =>
              formatPlaylistListLine(playlist, page.start + index + 1, session.selectedPickerPlaylistId),
            )
          : ["You have no playlists yet."]),
      )
      .divider()
      .status(session.feedback, state.lastError)
      .actions(
        selectRow,
        createButtonRow(
          createControlButton(id, "picker_prev", "Prev", ButtonStyle.Secondary, { disabled: page.page === 0 }),
          createControlButton(id, "picker_next", "Next", ButtonStyle.Secondary, {
            disabled: page.page >= page.totalPages - 1,
          }),
          createControlButton(id, "picker_save", "Save", ButtonStyle.Success, {
            disabled: pendingTrack === null || session.selectedPickerPlaylistId === null,
          }),
          createControlButton(id, "picker_create_modal", "Create", ButtonStyle.Primary, {
            disabled: pendingTrack === null,
          }),
          createControlButton(id, "back", "Back", ButtonStyle.Secondary),
        ),
        createButtonRow(createControlButton(id, "refresh", "Refresh", ButtonStyle.Primary)),
      )
      .footnote(formatPageFootnote(page, playlists.length, "playlists"))
      .build();
  }

  private async getContext(interaction: ControlInteraction, session: ControlSession): Promise<ControlContext> {
    const state = await this.manager.getState(session.guildId);
    return {
      state,
      allowedVoiceChannels: state.allowedVoiceChannels.filter((channel) => channel.guildId === session.guildId),
      memberVoiceChannelId: this.getMemberVoiceChannelId(interaction),
      canManageGuild: Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)),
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
    assertCanControlPlayback(context.state, context.memberVoiceChannelId, context.canManageGuild);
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
      const notice = buildNoticeCard({
        section: CONTROL_SECTION,
        title: "Server only",
        message: "This command can only be used inside a Discord server.",
        tone: "danger",
      });
      await interaction.reply(cardReply(notice, "ephemeral"));
      return;
    }

    const session = this.sessions.create(interaction.user.id, interaction.guildId);
    const card = await this.renderPanel(session, interaction.user.id);

    await interaction.reply(cardReply(card, "ephemeral"));
  }

  /** A private refusal or error, sent as its own message so the panel stays as it was. */
  private async replyEphemeral(interaction: ControlInteraction, title: string, message: string): Promise<void> {
    const notice = buildNoticeCard({ section: CONTROL_SECTION, title, message, tone: "danger" });
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(cardReply(notice, "ephemeral"));
      return;
    }

    await interaction.reply(cardReply(notice, "ephemeral"));
  }
}
