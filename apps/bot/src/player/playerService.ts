import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";

import {
  ChannelType,
  PermissionFlagsBits,
  type Client,
  type Guild,
  type GuildBasedChannel,
  type StageChannel,
  type VoiceChannel,
  TextChannel,
} from "discord.js";

import type { RuntimeConfig } from "../config";
import { BadRequestError, ConflictError } from "../api/errors";
import { cardMessage } from "../discord/cardDesign";
import { buildNowPlayingCard } from "../discord/nowPlayingCard";
import type { Logger } from "../logger";
import { LavalinkService } from "../lavalink/lavalinkService";
import {
  ANNOUNCEMENT_DEBOUNCE_MS,
  ANNOUNCE_TRACKS_SETTING_KEY,
  AUTOPLAY_ARTIST_ALBUM_LIMIT,
  AUTOPLAY_ARTIST_ALBUM_TRACK_ROUNDS,
  isAutoplaySettingOn,
  AUTOPLAY_RATE_LIMIT_COOLDOWN_MS,
  AUTOPLAY_REFRESH_DEBOUNCE_MS,
  AUTOPLAY_SKIP_EARLY_THRESHOLD_MS,
  AUTOPLAY_SPOTIFY_SEARCH_LIMIT,
  AUTOPLAY_TAIL_TARGET,
  DEFAULT_SESSION_VOLUME,
  DEFAULT_VOLUME_SETTING_KEY,
  DEFAULT_VOICE_CHANNEL_SETTING_KEY,
  LAST_BOUND_TEXT_CHANNEL_SETTING_KEY,
  RESTORE_RETRY_ATTEMPTS,
  RESTORE_RETRY_BACKOFF_MS,
  buildAutoplaySearchQuery,
  buildSpotifyTrackUrl,
  cloneTrack,
  collectAutoplaySessionKeys,
  collectTrackSessionKeys,
  extractSearchResultTracks,
  extractSpotifyTrackId,
  formatErrorMessage,
  isSpotifyRateLimitError,
  isSpotifyTrack,
  isVoiceChannel,
  normalizeAutoplaySearchTerm,
  normalizeSettingValue,
  normalizeTrackValue,
  parseVolumeSetting,
  summarizeTrack,
  withQueueActor,
} from "./playerServiceHelpers";
import { AutoplayRecommendationService } from "../recommendation/autoplayRecommendationService";
import type { SpotifyCatalog, SpotifyCatalogAlbum, SpotifyCatalogTrack } from "../spotify/spotifyCatalogService";
import { buildRecommendationTrackKey } from "../store/libraryStore";
import { PlayerStore } from "../store/playerStore";
import type { LibraryStore } from "../store/libraryStore";
import { fetchGuildTextChannel } from "./guildTextChannel";
import { VoiceIdleMonitor } from "./voiceIdleMonitor";
import { YouTubeRadio } from "../recommendation/youtubeRadio";
import { YouTubeMusicMatcher, needsYouTubeMusicMatch } from "../youtube/youtubeMusicMatcher";
import { postVoiceIdleLeaveNotice } from "./voiceIdleNotice";
import type {
  BatchEnqueueResult,
  HealthResponse,
  GuildPlayerState,
  MusicController,
  PersistedSnapshot,
  PlayerStateResponse,
  QueueActor,
  RepeatMode,
  TrackSummary,
  VoiceChannelSummary,
} from "../types";

type ResolvedVoiceChannel = {
  guild: Guild;
  channel: VoiceChannel | StageChannel;
  summary: VoiceChannelSummary;
};

/**
 * Track-end reasons that mean the bot itself ended the track, so playback must
 * not advance because of them. Lavalink reports "replaced" when `player.play`
 * starts a track over one that is still loaded, which `connect` does whenever
 * it resumes the current song (and `/play` connects every time). Treating that
 * as a natural end would skip the song being listened to. "cleanup" is
 * reported when the player is torn down, where advancing is meaningless too.
 */
const SELF_INFLICTED_TRACK_END_REASONS = new Set(["replaced", "cleanup"]);

/**
 * How recent a saved "connected" session must be for a restart to rejoin it.
 * A playing session saves its position every few seconds, so a live one is
 * seconds old; this window covers a restart or a host reboot. An older record
 * is a session that ended without its flag being cleared, and rejoining it
 * would drop the bot into a channel, maybe resuming an old song, unasked.
 */
const RESTORE_MAX_SNAPSHOT_AGE_MS = 30 * 60 * 1000;
/** Songs one search returns. Stays under Discord's 25-option select menus. */
const SEARCH_RESULT_LIMIT = 20;
/** Queued songs whose YouTube Music versions are looked up ahead of time. */
const QUEUE_COVER_LOOKAHEAD = 15;

// Previous restarts the song once it is further in than this, like most players.
const PREVIOUS_RESTARTS_AFTER_MS = 5_000;
// How many started songs Previous can walk back through.
const STARTED_TRACKS_LIMIT = 30;

/** Shown in Discord and the dashboard when a song fails; the cause is only logged. */
const TRACK_SKIPPED_TEXT = "A song couldn't be played, so it was skipped.";
const PLAYBACK_STOPPED_AFTER_FAILURES_TEXT =
  "Several songs in a row couldn't be played, so playback stopped. Add a song to start again.";
// Songs that may fail in a row before playback stops instead of moving on.
const MAX_CONSECUTIVE_PLAYBACK_FAILURES = 5;

function isSelfInflictedTrackEnd(payload: unknown): boolean {
  const reason = (payload as { reason?: unknown } | null)?.reason;
  return typeof reason === "string" && SELF_INFLICTED_TRACK_END_REASONS.has(reason.toLowerCase());
}

export class PlayerService implements MusicController {
  private activeGuildId: string;
  private selectedVoiceChannelId: string | null = null;
  private connected = false;
  private playing = false;
  private paused = false;
  private volume = 100;
  private current: TrackSummary | null = null;
  private currentPositionMs = 0;
  private queue: TrackSummary[] = [];
  private lastError: string | null = null;
  /** The song that replaced a failed one; its start keeps the "skipped" notice. */
  private skipNoticeTrackEncoded: string | null = null;
  private updatedAt = new Date().toISOString();
  private boundTextChannelId: string | null = null;

  private readonly guilds = new Map<string, Guild>();
  private readonly searchCache = new Map<string, TrackSummary>();
  private readonly voiceChannels = new Map<string, VoiceChannelSummary>();
  private readonly sessionTrackKeys = new Set<string>();
  private readonly autoplayRecommendationService: AutoplayRecommendationService;
  private operationChain: Promise<void> = Promise.resolve();
  private lastPersistAt = 0;
  private ignoreNextTrackEnd = false;
  /** Leaves the voice channel once nobody has been listening for a while. */
  private readonly idleMonitor: VoiceIdleMonitor;
  /** Autoplay source that needs no API keys: YouTube Music radio. */
  private readonly youtubeRadio: YouTubeRadio;
  /** Songs that failed to play in a row; reset once a song produces audio. */
  private consecutivePlaybackFailures = 0;
  /** Finds YouTube Music versions of YouTube tracks, for playback and covers. */
  private readonly musicMatcher: YouTubeMusicMatcher;
  /** The YouTube version of the playing song, when its YouTube Music version is playing. */
  private playbackFallback: TrackSummary | null = null;
  private queueCoverLookupRunning = false;
  private queueCoverLookupPending = false;
  private ignoreNextTrackEndTimer: NodeJS.Timeout | null = null;
  private pendingHistoryTrackEncoded: string | null = null;
  private initializePromise: Promise<void> | null = null;
  private sessionId = randomUUID();
  private recentCompletedTracks: TrackSummary[] = [];
  /** Songs that started, oldest first (capped); Previous walks back through them. */
  private startedTracks: TrackSummary[] = [];
  private repeatMode: RepeatMode = "off";
  private recentAcceptedAutoplayTracks: TrackSummary[] = [];
  private currentTrackStartedAt = 0;
  private lastAutoplayFailureKey: string | null = null;
  private lastAutoplayFailureAt = 0;
  private autoplayRateLimitedUntil = 0;
  private autoplayRefreshTimer: NodeJS.Timeout | null = null;
  private nowPlayingAnnouncementTimer: NodeJS.Timeout | null = null;

  constructor(
    guildId: string,
    private readonly discordClient: Client,
    private readonly lavalink: LavalinkService,
    private readonly spotifyCatalog: SpotifyCatalog,
    private readonly store: PlayerStore,
    private readonly libraryStore: LibraryStore,
    private readonly config: RuntimeConfig,
    private readonly log: Logger,
  ) {
    this.activeGuildId = guildId;
    this.idleMonitor = new VoiceIdleMonitor({
      guildId,
      countListeners: () => this.countListenersInSelectedChannel(),
      onIdle: () => this.leaveIdleVoiceChannel(),
      log: this.log,
    });
    this.youtubeRadio = new YouTubeRadio(this.lavalink, this.log);
    this.musicMatcher = new YouTubeMusicMatcher(this.lavalink, this.log);
    this.autoplayRecommendationService = new AutoplayRecommendationService(
      this.libraryStore,
      this.spotifyCatalog,
      this.lavalink,
      this.config,
      this.log,
    );
    this.bindLavalinkEvents();
    void this.initialize();
  }

  async initialize(): Promise<void> {
    if (this.initializePromise) {
      return this.initializePromise;
    }

    this.initializePromise = this.performInitialize();
    return this.initializePromise;
  }

  private async performInitialize(): Promise<void> {
    await this.ensureGuildsLoaded();
    const restoredSnapshot = this.restoreInMemorySnapshot();
    if (!restoredSnapshot) {
      await this.applyIdlePreferences(this.activeGuildId);
    }
    await this.restorePlayerState();
    // A restore can rejoin a channel everyone has since left.
    this.idleMonitor.evaluate();
  }

  async getHealth(): Promise<HealthResponse> {
    await this.initialize();
    return {
      ok: this.discordClient.isReady() && this.lavalink.getStatus().connected,
      timestamp: new Date().toISOString(),
      bot: this.getBotStatus(),
      lavalink: this.lavalink.getStatus(),
    };
  }

  async getState(): Promise<PlayerStateResponse> {
    await this.initialize();
    await this.refreshAllowedVoiceChannels();
    return this.buildStateResponse();
  }

  async getVoiceChannels(_guildId?: string, userId?: string): Promise<import("../types").VoiceChannelsResponse> {
    await this.initialize();
    await this.refreshAllowedVoiceChannels();
    return {
      voiceChannels: [...this.voiceChannels.values()],
      viewerVoiceChannelId: await this.findViewerVoiceChannelId(userId),
    };
  }

  async search(query: string, _guildId?: string): Promise<{ results: TrackSummary[] }> {
    await this.initialize();
    if (!query.trim()) {
      throw new BadRequestError("Search query must not be empty.");
    }

    let result = await this.lavalink.search(query.trim(), this.activeGuildId);
    if (!(result?.tracks ?? []).length && !/^https?:\/\//i.test(query.trim())) {
      result = await this.lavalink.searchYouTube(query.trim(), this.activeGuildId);
    }
    const tracks = ((result?.tracks ?? []) as any[])
      .slice(0, SEARCH_RESULT_LIMIT)
      .map((track) => summarizeTrack(track))
      .filter((track) => track.encodedTrack);

    tracks.forEach((track) => this.cacheTrack(track));

    return { results: tracks };
  }

  async setVolume(volume: number, _guildId?: string): Promise<PlayerStateResponse> {
    await this.initialize();
    return this.runExclusive(async () => {
      const nextVolume = Math.max(0, Math.min(100, Math.round(volume)));
      this.volume = nextVolume;

      const player = this.lavalink.getPlayer(this.activeGuildId);
      if (player && this.connected) {
        await player.setVolume(this.volume, false);
      }

      await this.persistSnapshot();
      return this.buildStateResponse();
    });
  }

  /** Jumps to a point in the current song. */
  async seek(positionMs: number, _guildId?: string): Promise<PlayerStateResponse> {
    await this.initialize();
    return this.runExclusive(async () => {
      const player = this.requirePlayer(true);
      const current = this.current!;
      if (current.isStream) {
        throw new ConflictError("Live streams can't be skipped through.");
      }
      const target = Math.max(0, Math.min(Math.round(positionMs), Math.max(0, current.durationMs - 1_000)));
      await player.seek(target);
      this.currentPositionMs = target;
      await this.persistSnapshot();
      return this.buildStateResponse();
    });
  }

  /**
   * Goes back: to the start of the song when it is more than a few seconds in
   * (as most players do), otherwise to the song that played before it. The
   * song being left goes back to the front of the queue, so Next returns to it.
   */
  async previous(_guildId?: string): Promise<PlayerStateResponse> {
    await this.initialize();
    return this.runExclusive(async () => {
      const player = this.requirePlayer(true);
      const current = this.current!;
      const earlier = this.startedTracks.length >= 2 ? this.startedTracks[this.startedTracks.length - 2] : null;

      if (this.getCurrentPositionMs() > PREVIOUS_RESTARTS_AFTER_MS || !earlier || current.isStream) {
        if (current.isStream) {
          throw new ConflictError("There is no earlier song to go back to.");
        }
        await player.seek(0);
        this.currentPositionMs = 0;
        await this.persistSnapshot();
        return this.buildStateResponse();
      }

      // Drop the current entry so pressing again keeps walking back.
      this.startedTracks.pop();
      this.queue.unshift(cloneTrack(current));
      this.armIgnoreTrackEnd();
      this.pendingHistoryTrackEncoded = null;
      await this.playTrack(cloneTrack(earlier), 0);
      return this.buildStateResponse();
    });
  }

  /** Shuffles the songs people queued once; radio songs stay at the end. */
  async shuffleQueue(_guildId?: string): Promise<PlayerStateResponse> {
    await this.initialize();
    return this.runExclusive(async () => {
      const manual = this.getManualQueue();
      if (manual.length < 2) {
        throw new ConflictError("Add at least two songs to the queue to shuffle it.");
      }
      for (let index = manual.length - 1; index > 0; index -= 1) {
        const other = Math.floor(Math.random() * (index + 1));
        [manual[index], manual[other]] = [manual[other]!, manual[index]!];
      }
      this.queue = [...manual, ...this.getAutoplayQueue()];
      await this.persistSnapshot();
      return this.buildStateResponse();
    });
  }

  /** "one" replays the current song, "all" sends each finished song to the end of the queue. */
  async setRepeatMode(mode: RepeatMode, _guildId?: string): Promise<PlayerStateResponse> {
    await this.initialize();
    return this.runExclusive(async () => {
      this.repeatMode = mode;
      return this.buildStateResponse();
    });
  }

  async connect(voiceChannelId: string): Promise<PlayerStateResponse> {
    await this.initialize();
    const state = await this.runExclusive(async () => {
      const resolved = await this.requireAllowedVoiceChannel(voiceChannelId);
      const targetGuildId = resolved.guild.id;

      if (targetGuildId !== this.activeGuildId) {
        await this.switchActiveGuild(targetGuildId);
      }

      const channel = resolved.channel;
      const resumePositionMs = this.getCurrentPositionMs(targetGuildId);
      let player = this.lavalink.getPlayer(targetGuildId);

      if (player && this.selectedVoiceChannelId && this.selectedVoiceChannelId !== channel.id) {
        await player.destroy("moving to a new voice channel");
        this.lavalink.destroyPlayer(targetGuildId);
        player = null;
      }

      if (!player) {
        player = this.lavalink.createPlayer({
          guildId: targetGuildId,
          voiceChannelId: channel.id,
          volume: this.volume,
        });
      } else if (this.selectedVoiceChannelId !== channel.id) {
        await player.changeVoiceState({
          voiceChannelId: channel.id,
          selfDeaf: true,
          selfMute: false,
        });
      }

      await player.connect();
      await player.setVolume(this.volume, false);

      this.selectedVoiceChannelId = channel.id;
      this.connected = true;
      this.lastError = null;

      if (this.current && !this.paused) {
        await this.playTrack(this.current, resumePositionMs);
      } else {
        await this.persistSnapshot();
      }

      return this.buildStateResponse();
    });
    // The bot can be sent to a channel nobody is in.
    this.idleMonitor.evaluate();
    return state;
  }

  /** Called on every voice state change in this server. */
  handleVoiceStateChange(): void {
    this.idleMonitor.evaluate();
  }

  /**
   * Lavalink started a fresh session, so it no longer has this server's
   * player. The bot is still in the voice channel on Discord's side, so the
   * voice details it already holds are handed to the new session (as the
   * library does when moving a player between nodes) and the current song
   * resumes where it was. Without cached details, Discord is asked for new ones.
   */
  async recoverAfterSessionLoss(): Promise<void> {
    await this.initialize();
    await this.runExclusive(async () => {
      if (!this.connected || !this.selectedVoiceChannelId) {
        return;
      }

      const guildId = this.activeGuildId;
      const player = this.lavalink.getPlayer(guildId);
      if (!player) {
        return;
      }

      const resumePositionMs = this.getCurrentPositionMs();
      const voice = player.voice as { token?: string; endpoint?: string; sessionId?: string; channelId?: string } | undefined;
      if (voice?.token && voice.endpoint && voice.sessionId && typeof player.node?.updatePlayer === "function") {
        await player.node.updatePlayer({
          guildId,
          noReplace: false,
          playerOptions: {
            voice: {
              token: voice.token,
              endpoint: voice.endpoint,
              sessionId: voice.sessionId,
              channelId: voice.channelId ?? this.selectedVoiceChannelId,
            },
          },
        });
      } else {
        await player.connect();
      }

      if (this.current && !this.paused) {
        await this.playTrack(this.current, resumePositionMs);
      } else {
        await this.persistSnapshot();
      }

      this.log.info("Reconnected the player to a fresh Lavalink session.", {
        guildId,
        resumedTrack: Boolean(this.current && !this.paused),
      });
    });
  }

  /**
   * People in the bot's voice channel, not counting bots. Read from voice
   * states rather than `channel.members`: after a restart the gateway sends
   * voice states without member objects, and `channel.members` would skip
   * those people and report an empty channel. A voice state whose member is
   * unknown counts as a listener, so the bot errs toward staying.
   */
  private countListenersInSelectedChannel(): number | null {
    if (!this.connected || !this.selectedVoiceChannelId) {
      return null;
    }

    const voiceStates = this.guilds.get(this.activeGuildId)?.voiceStates?.cache;
    if (!voiceStates) {
      return null;
    }

    const botUserId = this.discordClient.user?.id ?? null;
    let listeners = 0;
    for (const voiceState of voiceStates.values()) {
      if (voiceState.channelId !== this.selectedVoiceChannelId || voiceState.id === botUserId) {
        continue;
      }
      if (voiceState.member?.user.bot) {
        continue;
      }
      listeners += 1;
    }
    return listeners;
  }

  /** Leaves after the idle countdown, then says why in the server's text channel. */
  private async leaveIdleVoiceChannel(): Promise<void> {
    const leftChannelId = await this.runExclusive(async () => {
      // Someone may have joined while this waited for the lock.
      const voiceChannelId = this.selectedVoiceChannelId;
      if (!voiceChannelId || this.countListenersInSelectedChannel() !== 0) {
        return null;
      }

      await this.disconnectInExclusive("left an empty voice channel");
      return voiceChannelId;
    });
    if (!leftChannelId) {
      return;
    }

    this.log.info("Left an empty voice channel after the idle timeout.", {
      guildId: this.activeGuildId,
      voiceChannelId: leftChannelId,
    });
    await postVoiceIdleLeaveNotice({
      discordClient: this.discordClient,
      guildId: this.activeGuildId,
      textChannelId: this.boundTextChannelId ?? this.getGuildLastBoundTextChannelId(this.activeGuildId),
      voiceChannelId: leftChannelId,
      log: this.log,
    });
  }

  async disconnect(): Promise<PlayerStateResponse> {
    await this.initialize();
    return this.runExclusive(() => this.disconnectInExclusive("dashboard disconnect"));
  }

  /** The body of a disconnect; the caller must hold the player lock. */
  private async disconnectInExclusive(reason: string): Promise<PlayerStateResponse> {
    this.idleMonitor.cancel();
    this.startedTracks = [];
    const guildId = this.activeGuildId;
    const player = this.lavalink.getPlayer(guildId);

    this.armIgnoreTrackEnd();
    this.connected = false;
    this.playing = false;
    this.paused = false;
    this.current = null;
    this.currentPositionMs = 0;
    this.queue = [];
    this.pendingHistoryTrackEncoded = null;
    this.lastError = null;
    this.resetAutoplaySession();

    if (player) {
      await player.stopPlaying(true, false);
      await player.destroy(reason);
      this.lavalink.destroyPlayer(guildId);
    }

    await this.applyIdlePreferences(guildId);
    await this.persistSnapshot();
    return this.buildStateResponse();
  }

  async enqueue(encodedTrack: string, _guildId?: string, actor?: QueueActor): Promise<PlayerStateResponse> {
    await this.initialize();
    return this.runExclusive(async () => {
      const player = this.requirePlayer();
      const track = withQueueActor(await this.resolveTrack(encodedTrack), actor);

      this.clearScheduledAutoplayTailRefresh();
      await this.invalidateAutoplayTail(true);
      this.queue.push(track);
      this.recordRecommendationEvent("queue_add_manual", track, {
        source: "manual",
        previousTrack: this.getAutoplaySeedTrack(),
      });

      if (!this.current) {
        await this.startNextTrack(player);
      } else {
        await this.ensureAutoplayTail();
        await this.persistSnapshot();
      }

      return this.buildStateResponse();
    });
  }

  /** Puts a song at the front of the queue, so it plays after the current one. */
  async enqueueNext(encodedTrack: string, _guildId?: string, actor?: QueueActor): Promise<PlayerStateResponse> {
    return this.insertAtFront(encodedTrack, actor, false);
  }

  /** Plays a song right away; the song that was playing is dropped, the queue is kept. */
  async playNow(encodedTrack: string, _guildId?: string, actor?: QueueActor): Promise<PlayerStateResponse> {
    return this.insertAtFront(encodedTrack, actor, true);
  }

  private async insertAtFront(encodedTrack: string, actor: QueueActor | undefined, startNow: boolean): Promise<PlayerStateResponse> {
    await this.initialize();
    return this.runExclusive(async () => {
      const player = this.requirePlayer();
      const track = withQueueActor(await this.resolveTrack(encodedTrack), actor);

      this.clearScheduledAutoplayTailRefresh();
      await this.invalidateAutoplayTail(true);
      this.queue.unshift(track);
      this.recordRecommendationEvent("queue_add_manual", track, {
        source: "manual",
        previousTrack: this.getAutoplaySeedTrack(),
      });

      if (!this.current) {
        await this.startNextTrack(player);
      } else if (startNow) {
        const replacedTrack = cloneTrack(this.current);
        this.recordSkipEvent(replacedTrack);
        this.rememberCompletedTrack(replacedTrack);
        // The old song's end is reported as "replaced", which is ignored anyway;
        // arming the flag also covers clients that report it differently.
        this.armIgnoreTrackEnd();
        await this.startNextTrack(player);
      } else {
        await this.ensureAutoplayTail();
        await this.persistSnapshot();
      }

      return this.buildStateResponse();
    });
  }

  async enqueueMany(encodedTracks: string[], _guildId?: string, actor?: QueueActor): Promise<BatchEnqueueResult> {
    await this.initialize();
    return this.runExclusive(async () => {
      const player = this.requirePlayer();
      const warnings: string[] = [];
      let queuedTracks = 0;
      const startedPlaying = !this.current;

      this.clearScheduledAutoplayTailRefresh();
      await this.invalidateAutoplayTail(true);

      for (const encodedTrack of encodedTracks) {
        try {
          const track = withQueueActor(await this.resolveTrack(encodedTrack), actor);
          this.queue.push(track);
          this.recordRecommendationEvent("queue_add_manual", track, {
            source: "manual",
            previousTrack: this.getAutoplaySeedTrack(),
          });
          queuedTracks += 1;
        } catch (error) {
          warnings.push(error instanceof Error ? error.message : String(error));
        }
      }

      if (queuedTracks > 0) {
        if (!this.current) {
          await this.startNextTrack(player, false);
        }

        await this.ensureAutoplayTail();
        await this.persistSnapshot();
      }

      return {
        state: this.buildStateResponse(),
        queuedTracks,
        warnings,
        startedPlaying: startedPlaying && queuedTracks > 0,
      };
    });
  }

  async pause(): Promise<PlayerStateResponse> {
    await this.initialize();
    return this.runExclusive(async () => {
      const player = this.requirePlayer(true);

      if (!this.current) {
        throw new ConflictError("Nothing is currently playing.");
      }

      await player.pause();
      this.playing = false;
      this.paused = true;
      this.currentPositionMs = this.getCurrentPositionMs();
      await this.persistSnapshot();

      return this.buildStateResponse();
    });
  }

  async resume(): Promise<PlayerStateResponse> {
    await this.initialize();
    return this.runExclusive(async () => {
      const player = this.requirePlayer(true);

      if (!this.current) {
        throw new ConflictError("Nothing is currently paused.");
      }

      await player.resume();
      this.playing = true;
      this.paused = false;
      await this.persistSnapshot();

      return this.buildStateResponse();
    });
  }

  async skip(): Promise<PlayerStateResponse> {
    await this.initialize();
    return this.runExclusive(async () => {
      const player = this.requirePlayer(true);

      if (!this.current) {
        throw new ConflictError("Nothing is currently playing.");
      }

      const finishedTrack = cloneTrack(this.current);
      this.recordSkipEvent(finishedTrack);

      if (!this.queue.length) {
        this.armIgnoreTrackEnd();
        await player.stopPlaying(false, false);
        await this.advancePlayback(player, finishedTrack);
        return this.buildStateResponse();
      }

      this.armIgnoreTrackEnd();
      await this.startNextTrack(player);
      return this.buildStateResponse();
    });
  }

  async stop(): Promise<PlayerStateResponse> {
    await this.initialize();
    return this.runExclusive(async () => {
      const player = this.requirePlayer(true);

      this.armIgnoreTrackEnd();
      await player.stopPlaying(true, false);

      this.current = null;
      this.currentPositionMs = 0;
      this.queue = [];
      this.playing = false;
      this.paused = false;
      this.pendingHistoryTrackEncoded = null;
      this.resetAutoplaySession();
      await this.persistSnapshot();

      return this.buildStateResponse();
    });
  }

  async clearQueue(): Promise<PlayerStateResponse> {
    await this.initialize();
    return this.runExclusive(async () => {
      const queuedTracks = this.queue.map((track) => cloneTrack(track));
      for (const queuedTrack of queuedTracks) {
        this.recordRecommendationEvent("queue_remove", queuedTrack, {
          source: queuedTrack.queueSource ?? "manual",
          previousTrack: this.current,
        });

        if (queuedTrack.queueSource === "autoplay") {
          this.recordRecommendationEvent("autoplay_reject", queuedTrack, {
            source: "autoplay",
            previousTrack: this.current,
          });
        }
      }

      this.clearScheduledAutoplayTailRefresh();
      this.queue = [];
      await this.persistSnapshot();
      return this.buildStateResponse();
    });
  }

  async removeQueueItem(index: number): Promise<PlayerStateResponse> {
    await this.initialize();
    return this.runExclusive(async () => {
      if (index < 0 || index >= this.queue.length) {
        throw new BadRequestError("Invalid queue index.");
      }
      const [removedTrack] = this.queue.splice(index, 1);
      if (removedTrack) {
        this.recordRecommendationEvent("queue_remove", removedTrack, {
          source: removedTrack.queueSource ?? "manual",
          previousTrack: this.current,
        });
        if (removedTrack.queueSource === "autoplay") {
          this.recordRecommendationEvent("autoplay_reject", removedTrack, {
            source: "autoplay",
            previousTrack: this.current,
          });
        } else {
          await this.invalidateAutoplayTail(true);
        }
      }
      await this.ensureAutoplayTail();
      await this.persistSnapshot();
      return this.buildStateResponse();
    });
  }

  async moveQueueItemUp(index: number): Promise<PlayerStateResponse> {
    await this.initialize();
    return this.runExclusive(async () => {
      if (index <= 0 || index >= this.queue.length) {
        throw new BadRequestError("Cannot move item up at this index.");
      }
      if (this.queue[index]?.queueSource === "autoplay") {
        throw new BadRequestError("Autoplay tracks cannot be reordered. Remove them or queue a manual track.");
      }
      await this.invalidateAutoplayTail(true);
      if (index <= 0 || index >= this.queue.length) {
        throw new BadRequestError("Cannot move item up at this index.");
      }
      const item = this.queue.splice(index, 1)[0];
      this.queue.splice(index - 1, 0, item);
      await this.ensureAutoplayTail();
      await this.persistSnapshot();
      return this.buildStateResponse();
    });
  }

  async moveQueueItemDown(index: number): Promise<PlayerStateResponse> {
    await this.initialize();
    return this.runExclusive(async () => {
      if (index < 0 || index >= this.queue.length - 1) {
        throw new BadRequestError("Cannot move item down at this index.");
      }
      if (this.queue[index]?.queueSource === "autoplay") {
        throw new BadRequestError("Autoplay tracks cannot be reordered. Remove them or queue a manual track.");
      }
      await this.invalidateAutoplayTail(true);
      if (index < 0 || index >= this.queue.length - 1) {
        throw new BadRequestError("Cannot move item down at this index.");
      }
      const item = this.queue.splice(index, 1)[0];
      this.queue.splice(index + 1, 0, item);
      await this.ensureAutoplayTail();
      await this.persistSnapshot();
      return this.buildStateResponse();
    });
  }

  /**
   * Moves one queued song to another place (drag and drop). `encodedTrack`
   * is the song the caller saw at `from`; if the queue changed underneath
   * them (another listener, a song ending), the move is refused rather than
   * moving a different song. Autoplay picks stay at the end.
   */
  async moveQueueItem(from: number, to: number, encodedTrack: string): Promise<PlayerStateResponse> {
    await this.initialize();
    return this.runExclusive(async () => {
      const manualLength = this.getManualQueue().length;
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0) {
        throw new BadRequestError("Invalid queue position.");
      }
      if (from >= this.queue.length || this.queue[from]?.encodedTrack !== encodedTrack) {
        throw new ConflictError("The queue changed. Try again.");
      }
      if (this.queue[from]?.queueSource === "autoplay") {
        throw new BadRequestError("Autoplay tracks cannot be reordered. Remove them or queue a manual track.");
      }
      if (to >= manualLength) {
        throw new BadRequestError("Songs can't be moved below the autoplay picks.");
      }
      if (from === to) {
        return this.buildStateResponse();
      }

      await this.invalidateAutoplayTail(true);
      const [item] = this.queue.splice(from, 1);
      this.queue.splice(to, 0, item);
      await this.ensureAutoplayTail();
      await this.persistSnapshot();
      return this.buildStateResponse();
    });
  }

  async setBoundTextChannelId(channelId: string): Promise<void> {
    await this.initialize();
    const normalizedChannelId = normalizeSettingValue(channelId);
    this.boundTextChannelId = normalizedChannelId;
    this.libraryStore.setGuildSetting(
      this.activeGuildId,
      LAST_BOUND_TEXT_CHANNEL_SETTING_KEY,
      normalizedChannelId ?? "",
    );
  }

  async getSharedGuilds(_userId: string): Promise<import("../types").GuildInfo[]> {
    // Not implemented at service level - handled by PlayerManager
    return [];
  }

  private bindLavalinkEvents(): void {
    this.lavalink.manager.on("trackStart", (player: any, track: any) => {
      if (!this.isActiveGuild(player.guildId)) {
        return;
      }

      void this.runExclusive(async () => {
        if (!this.current || this.current.encodedTrack !== (track?.encoded ?? "")) {
          this.current = summarizeTrack(track);
        }

        if (
          this.pendingHistoryTrackEncoded &&
          this.current?.encodedTrack === this.pendingHistoryTrackEncoded &&
          this.current.requestedByUserId
        ) {
          this.recordHistoryForCurrentTrack();
        }

        this.pendingHistoryTrackEncoded = null;
        this.rememberTrackForSession(this.current);
        this.rememberStartedTrack(this.current);
        if (this.current) {
          const previousTrack = this.recentCompletedTracks[this.recentCompletedTracks.length - 1] ?? null;
          this.recordRecommendationEvent("play_start", this.current, {
            source: this.current.queueSource ?? "manual",
            previousTrack,
            positionMs: 0,
          });
          if (this.current.queueSource === "autoplay") {
            this.recordRecommendationEvent("autoplay_accept", this.current, {
              source: "autoplay",
              previousTrack,
              positionMs: 0,
            });
            this.rememberAcceptedAutoplayTrack(this.current);
          }
        }
        this.connected = true;
        this.playing = true;
        this.paused = false;
        this.currentPositionMs = 0;
        this.currentTrackStartedAt = Date.now();
        // The "skipped" notice survives only the start of the song that replaced
        // the failed one; any later start (even the same song on repeat) clears it.
        const startsSkipReplacement = this.lastError === TRACK_SKIPPED_TEXT
          && this.skipNoticeTrackEncoded !== null
          && this.current?.encodedTrack === this.skipNoticeTrackEncoded;
        if (!startsSkipReplacement) {
          this.lastError = null;
        }
        this.skipNoticeTrackEncoded = null;
        await this.persistSnapshot();
        this.scheduleAutoplayTailRefresh();
        this.scheduleNowPlayingAnnouncement(this.current, 0);
      });
    });

    this.lavalink.manager.on("playerUpdate", (_oldPlayer: any, newPlayer: any) => {
      if (!this.isActiveGuild(newPlayer.guildId) || !this.current) {
        return;
      }

      // A song that is actually producing audio ends any run of failed starts.
      if (Number(newPlayer.position ?? 0) >= 1_000) {
        this.consecutivePlaybackFailures = 0;
      }

      if (Date.now() - this.lastPersistAt < 5_000) {
        return;
      }

      this.lastPersistAt = Date.now();

      void this.runExclusive(async () => {
        this.currentPositionMs = Number(newPlayer.position ?? 0);
        await this.persistSnapshot();
      });
    });

    this.lavalink.manager.on("trackEnd", (player: any, track: any, payload: any) => {
      this.handleTrackEnd(player, track, payload);
    });

    // When autoSkip is false and the library's internal queue is empty,
    // lavalink-client emits "queueEnd" instead of "trackEnd". Since we
    // manage our own queue, we must also handle this event to advance playback.
    this.lavalink.manager.on("queueEnd", (player: any, track: any, payload: any) => {
      this.handleTrackEnd(player, track, payload);
    });

    this.lavalink.manager.on("trackError", (player: any, track: any, payload: any) => {
      if (!this.isActiveGuild(player.guildId)) {
        return;
      }

      void this.runExclusive(async () => {
        if (this.isStaleTrackEvent(track)) {
          return;
        }

        if (await this.playFallbackVersion(payload?.exception?.message ?? "track error")) {
          return;
        }

        const failedTrack = this.current ? cloneTrack(this.current) : null;
        // The exception names Lavalink clients and hosts, so it only goes to the log.
        this.log.warn("Track could not be played; skipping it.", {
          guildId: this.activeGuildId,
          title: failedTrack?.title ?? null,
          error: payload?.exception?.message ?? null,
        });
        if (failedTrack && this.getCurrentPositionMs() < AUTOPLAY_SKIP_EARLY_THRESHOLD_MS) {
          this.recordRecommendationEvent("skip_early", failedTrack, {
            source: failedTrack.queueSource ?? "manual",
            previousTrack: this.recentCompletedTracks[this.recentCompletedTracks.length - 1] ?? null,
            positionMs: this.getCurrentPositionMs(),
          });
        }

        this.consecutivePlaybackFailures += 1;
        if (this.consecutivePlaybackFailures >= MAX_CONSECUTIVE_PLAYBACK_FAILURES) {
          // Past a few failures in a row the source itself is likely failing (for
          // example YouTube refusing every request), and moving on would only
          // drop the rest of the queue one song at a time. Stop and keep it.
          this.consecutivePlaybackFailures = 0;
          this.lastError = PLAYBACK_STOPPED_AFTER_FAILURES_TEXT;
          this.current = null;
          this.currentPositionMs = 0;
          this.playing = false;
          this.paused = false;
          this.pendingHistoryTrackEncoded = null;
          await this.persistSnapshot();
          return;
        }

        await this.advancePlayback(player, failedTrack);
        // Set after advancing, because starting the next song clears lastError;
        // trackStart keeps it for this replacement song only.
        this.lastError = TRACK_SKIPPED_TEXT;
        this.skipNoticeTrackEncoded = this.current?.encodedTrack ?? null;
        await this.persistSnapshot();
      });
    });

    this.lavalink.manager.on("trackStuck", (player: any) => {
      if (!this.isActiveGuild(player.guildId)) {
        return;
      }

      void this.runExclusive(async () => {
        if (await this.playFallbackVersion("track stuck")) {
          return;
        }
        this.lastError = "Track got stuck and was skipped.";
        const stuckTrack = this.current ? cloneTrack(this.current) : null;
        if (stuckTrack) {
          this.recordRecommendationEvent("skip_early", stuckTrack, {
            source: stuckTrack.queueSource ?? "manual",
            previousTrack: this.recentCompletedTracks[this.recentCompletedTracks.length - 1] ?? null,
            positionMs: this.getCurrentPositionMs(),
          });
        }
        await this.advancePlayback(player, stuckTrack);
      });
    });

    this.lavalink.manager.on("playerDisconnect", (player: any) => {
      if (!this.isActiveGuild(player.guildId)) {
        return;
      }

      void this.runExclusive(async () => {
        this.connected = false;
        this.playing = false;
        this.paused = false;
        this.current = null;
        this.currentPositionMs = 0;
        this.queue = [];
        this.pendingHistoryTrackEncoded = null;
        this.resetAutoplaySession();
        this.idleMonitor.cancel();
        await this.applyIdlePreferences(player.guildId);
        await this.persistSnapshot();
      });
    });
  }

  private async restorePlayerState(): Promise<void> {
    const snapshot = this.store.loadSnapshot(this.activeGuildId);

    if (!snapshot || !snapshot.connected || !snapshot.selectedVoiceChannelId) {
      return;
    }

    const savedAt = Date.parse(snapshot.updatedAt);
    if (!Number.isFinite(savedAt) || Date.now() - savedAt > RESTORE_MAX_SNAPSHOT_AGE_MS) {
      await this.expireStaleSession(snapshot.updatedAt);
      return;
    }

    try {
      await this.lavalink.waitForNodeConnection();
    } catch (error) {
      await this.skipRestore(formatErrorMessage(error), "Skipping restore because Lavalink never connected.");
      return;
    }

    const resolved = await this.findAllowedVoiceChannel(snapshot.selectedVoiceChannelId);

    if (!resolved) {
      this.connected = false;
      this.playing = false;
      this.paused = false;
      this.lastError = "Saved voice channel is missing, inaccessible, or no longer allowed.";
      await this.persistSnapshot();
      return;
    }

    try {
      const resumed = this.lavalink.consumeResumedPlayer(this.activeGuildId);

      if (resumed) {
        const player = this.lavalink.createPlayer({
          guildId: this.activeGuildId,
          voiceChannelId: resolved.channel.id,
          nodeId: resumed.nodeId,
          volume: this.volume,
        });

        await this.runRestoreWithRetry("connect resumed player", async () => {
          await player.connect();
        });
        this.connected = true;
        this.paused = Boolean(resumed.data?.paused ?? snapshot.paused);
        this.playing = Boolean(resumed.data?.track && !this.paused);
        this.currentPositionMs = Number(resumed.data?.state?.position ?? snapshot.currentPositionMs);

        if (!this.current && resumed.data?.track) {
          this.current = summarizeTrack(resumed.data.track);
        }

        await this.persistSnapshot();
        return;
      }

      const player = this.lavalink.createPlayer({
        guildId: this.activeGuildId,
        voiceChannelId: resolved.channel.id,
        volume: this.volume,
      });

      await this.runRestoreWithRetry("connect player", async () => {
        await player.connect();
      });
      this.connected = true;

      if (this.current) {
        await this.runRestoreWithRetry("resume track playback", async () => {
          await this.playTrack(this.current!, snapshot.currentPositionMs);
        });

        if (snapshot.paused) {
          await this.runRestoreWithRetry("restore paused state", async () => {
            await player.pause();
          });
          this.paused = true;
          this.playing = false;
          await this.persistSnapshot();
        }

        this.log.info("Restored the saved voice session.", {
          guildId: this.activeGuildId,
          paused: this.paused,
          positionMs: snapshot.currentPositionMs,
          savedAt: snapshot.updatedAt,
        });
        return;
      }

      await this.persistSnapshot();
    } catch (error) {
      await this.skipRestore(formatErrorMessage(error), "Skipping restore after restore-time player actions failed.");
    }
  }

  /**
   * Marks an old "connected" record as disconnected instead of rejoining. The
   * song and queue are kept, so an explicit connect still picks up where it
   * left off; no error is shown, because nothing failed.
   */
  private async expireStaleSession(savedAt: string): Promise<void> {
    this.connected = false;
    this.playing = false;
    this.paused = false;
    this.log.info("Not rejoining a voice session saved too long ago.", {
      guildId: this.activeGuildId,
      savedAt,
    });
    await this.persistSnapshot();
  }

  private isRetryableRestoreError(error: unknown): boolean {
    const message = formatErrorMessage(error).toLowerCase();
    return (
      message.includes("no lavalink node is currently connected") ||
      message.includes("player is not ready yet") ||
      message.includes("node is not ready yet") ||
      message.includes("session is not ready yet") ||
      message.includes("session is not ready") ||
      message.includes("node is not connected") ||
      message.includes("not ready yet")
    );
  }

  private async runRestoreWithRetry<T>(action: string, operation: () => Promise<T>): Promise<T> {
    let attempt = 0;

    while (attempt < RESTORE_RETRY_ATTEMPTS) {
      attempt += 1;

      try {
        return await operation();
      } catch (error) {
        const retryable = this.isRetryableRestoreError(error);
        if (!retryable || attempt >= RESTORE_RETRY_ATTEMPTS) {
          throw error;
        }

        this.log.warn("Restore action hit a transient Lavalink readiness race; retrying.", {
          guildId: this.activeGuildId,
          action,
          attempt,
          maxAttempts: RESTORE_RETRY_ATTEMPTS,
          error: formatErrorMessage(error),
        });
        await delay(RESTORE_RETRY_BACKOFF_MS);
      }
    }

    throw new Error(`Restore action failed unexpectedly: ${action}`);
  }

  private async skipRestore(message: string, logMessage: string): Promise<void> {
    this.connected = false;
    this.playing = false;
    this.paused = false;
    this.lastError = message;
    this.log.warn(logMessage, {
      guildId: this.activeGuildId,
      error: message,
    });
    await this.persistSnapshot();
  }

  private restoreInMemorySnapshot(): boolean {
    const snapshot = this.store.loadSnapshot(this.activeGuildId);

    if (!snapshot) {
      this.resetState(this.activeGuildId);
      return false;
    }

    this.applySnapshot(snapshot);
    return true;
  }

  private async loadGuilds(): Promise<void> {
    const guildEntries = await this.discordClient.guilds.fetch();
    const guildIds = [...guildEntries.keys()].sort();

    await Promise.all(guildIds.map(async (guildId) => this.loadGuild(guildId)));
  }

  private async loadGuild(guildId: string): Promise<Guild> {
    const guild = await this.discordClient.guilds.fetch(guildId);
    await guild.channels.fetch();
    this.guilds.set(guild.id, guild);
    return guild;
  }

  private async ensureGuildsLoaded(): Promise<void> {
    const cacheGuildIds = [...this.discordClient.guilds.cache.keys()];

    for (const guildId of cacheGuildIds) {
      if (!this.guilds.has(guildId)) {
        await this.loadGuild(guildId);
      }
    }

    for (const guildId of [...this.guilds.keys()]) {
      if (!this.discordClient.guilds.cache.has(guildId)) {
        this.guilds.delete(guildId);
      }
    }
  }

  private pickInitialGuildId(): string {
    if (!this.config.autoDetectedGuild && this.guilds.has(this.config.guildId)) {
      return this.config.guildId;
    }

    const mostRecentSnapshot = this.store.loadMostRecentSnapshot();
    if (mostRecentSnapshot && this.guilds.has(mostRecentSnapshot.guildId)) {
      return mostRecentSnapshot.guildId;
    }

    if (this.guilds.has(this.config.guildId)) {
      return this.config.guildId;
    }

    const fallbackGuildId = [...this.guilds.keys()].sort()[0];
    if (!fallbackGuildId) {
      throw new Error("Bot is not in any Discord server yet. Invite it to a server first.");
    }

    return fallbackGuildId;
  }

  private resetState(guildId: string): void {
    this.activeGuildId = guildId;
    this.selectedVoiceChannelId = null;
    this.connected = false;
    this.playing = false;
    this.paused = false;
    this.volume = DEFAULT_SESSION_VOLUME;
    this.current = null;
    this.currentPositionMs = 0;
    this.queue = [];
    this.lastError = null;
    this.boundTextChannelId = null;
    this.pendingHistoryTrackEncoded = null;
    this.resetAutoplaySession();
    this.updatedAt = new Date().toISOString();
  }

  private applySnapshot(snapshot: PersistedSnapshot): void {
    this.activeGuildId = snapshot.guildId;
    this.selectedVoiceChannelId = snapshot.selectedVoiceChannelId;
    this.connected = snapshot.connected;
    this.paused = snapshot.paused;
    this.playing = !snapshot.paused && Boolean(snapshot.current);
    this.volume = snapshot.volume;
    this.current = snapshot.current;
    this.currentPositionMs = snapshot.currentPositionMs;
    this.queue = snapshot.queue.map(cloneTrack);
    this.lastError = null;
    this.boundTextChannelId = this.getGuildLastBoundTextChannelId(snapshot.guildId);
    this.pendingHistoryTrackEncoded = null;
    this.resetAutoplaySession();
    this.updatedAt = snapshot.updatedAt;
  }

  private async refreshAllowedVoiceChannels(): Promise<void> {
    await this.ensureGuildsLoaded();
    this.voiceChannels.clear();

    const guilds = [...this.guilds.values()].sort((left, right) => left.name.localeCompare(right.name));

    for (const guild of guilds) {
      const guildSettings = this.libraryStore.getGuildSettings(guild.id);
      const lockedVoiceChannelId = normalizeSettingValue(guildSettings[DEFAULT_VOICE_CHANNEL_SETTING_KEY]);

      for (const channel of guild.channels.cache.values()) {
        if (!isVoiceChannel(channel)) {
          continue;
        }

        if (lockedVoiceChannelId && channel.id !== lockedVoiceChannelId) {
          continue;
        }

        if (this.config.allowedVoiceChannelIds.length && !this.config.allowedVoiceChannelIds.includes(channel.id)) {
          continue;
        }

        this.voiceChannels.set(channel.id, {
          id: channel.id,
          guildId: guild.id,
          guildName: guild.name,
          name: channel.name,
          type: String(channel.type),
          memberCount: channel.members.size,
        });
      }
    }
  }

  private async requireAllowedVoiceChannel(channelId: string): Promise<ResolvedVoiceChannel> {
    const resolved = await this.findAllowedVoiceChannel(channelId);

    if (!resolved) {
      if (this.config.allowedVoiceChannelIds.length) {
        throw new BadRequestError("Voice channel is not in the configured whitelist.");
      }

      throw new BadRequestError("Voice channel is not available to this dashboard.");
    }

    const me = resolved.guild.members.me ?? (await resolved.guild.members.fetchMe());
    const permissions = resolved.channel.permissionsFor(me);

    if (!permissions?.has(PermissionFlagsBits.Connect)) {
      throw new ConflictError("The bot cannot connect to that voice channel.");
    }

    return resolved;
  }

  private async findAllowedVoiceChannel(channelId: string): Promise<ResolvedVoiceChannel | null> {
    await this.refreshAllowedVoiceChannels();

    const summary = this.voiceChannels.get(channelId);
    if (!summary) {
      return null;
    }

    const guild = this.guilds.get(summary.guildId) ?? (await this.loadGuild(summary.guildId));
    const channel = guild.channels.cache.get(channelId) as VoiceChannel | StageChannel | undefined;

    if (!isVoiceChannel(channel)) {
      return null;
    }

    return {
      guild,
      channel,
      summary,
    };
  }

  private async switchActiveGuild(nextGuildId: string): Promise<void> {
    if (nextGuildId === this.activeGuildId) {
      return;
    }

    const previousGuildId = this.activeGuildId;
    const previousSnapshot = this.captureSnapshot(previousGuildId, {
      connected: false,
      paused: false,
    });

    this.resetState(nextGuildId);

    const nextSnapshot = this.store.loadSnapshot(nextGuildId);
    if (nextSnapshot) {
      this.applySnapshot(nextSnapshot);
    } else {
      await this.applyIdlePreferences(nextGuildId);
    }

    this.store.saveSnapshot(previousSnapshot);

    const previousPlayer = this.lavalink.getPlayer(previousGuildId);
    if (previousPlayer) {
      await previousPlayer.destroy("switching active guild");
      this.lavalink.destroyPlayer(previousGuildId);
    }
  }

  private captureSnapshot(
    guildId: string,
    overrides: Partial<Pick<PersistedSnapshot, "connected" | "paused">> = {},
  ): PersistedSnapshot {
    const connected = overrides.connected ?? this.connected;
    const paused = overrides.paused ?? this.paused;

    return {
      guildId,
      selectedVoiceChannelId: this.selectedVoiceChannelId,
      connected,
      paused,
      volume: this.volume,
      current: this.current,
      currentPositionMs: this.current ? this.getCurrentPositionMs(guildId) : 0,
      queue: [...this.queue],
      updatedAt: new Date().toISOString(),
    };
  }

  private async resolveTrack(encodedTrack: string): Promise<TrackSummary> {
    const cached = this.searchCache.get(encodedTrack);

    if (cached) {
      return cloneTrack(cached);
    }

    const decodedTrack = await this.lavalink.decodeTrack(encodedTrack);
    const track = summarizeTrack(decodedTrack);

    if (!track.encodedTrack) {
      throw new BadRequestError("Unable to decode the selected track.");
    }

    this.cacheTrack(track);
    return cloneTrack(track);
  }

  private cacheTrack(track: TrackSummary): void {
    const cachedTrack = {
      ...cloneTrack(track),
      requestedByUserId: null,
      requestedByUsername: null,
    };

    this.searchCache.delete(track.encodedTrack);
    this.searchCache.set(track.encodedTrack, cachedTrack);

    if (this.searchCache.size > 100) {
      const oldestKey = this.searchCache.keys().next().value;
      if (oldestKey) {
        this.searchCache.delete(oldestKey);
      }
    }
  }

  private requirePlayer(requireCurrent = false): any {
    if (!this.connected || !this.selectedVoiceChannelId) {
      throw new ConflictError("Bot is not connected to a voice channel.");
    }

    const player = this.lavalink.getPlayer(this.activeGuildId);

    if (!player) {
      throw new ConflictError("Player is not ready yet.");
    }

    if (requireCurrent && !this.current) {
      throw new ConflictError("No track is currently active.");
    }

    return player;
  }

  /**
   * Starts a song. `fallback` is the YouTube version to switch to if this one
   * (its YouTube Music version) can't be played; any earlier fallback is dropped.
   */
  private async playTrack(track: TrackSummary, startTimeMs = 0, fallback: TrackSummary | null = null): Promise<void> {
    const player = this.requirePlayer();

    this.playbackFallback = fallback;
    this.current = cloneTrack(track);
    this.currentPositionMs = Math.max(0, startTimeMs);
    this.playing = true;
    this.paused = false;
    this.connected = true;
    this.lastError = null;

    await player.setVolume(this.volume, false);
    await player.play({
      track: {
        encoded: track.encodedTrack,
      },
      position: Math.max(0, startTimeMs),
      paused: false,
    });

    await this.persistSnapshot();
  }

  private async startNextTrack(player?: any, scheduleTailRefresh = true): Promise<void> {
    const nextTrack = this.queue.shift() ?? null;

    if (!nextTrack) {
      await this.finishPlayback();
      return;
    }

    player = this.ensurePlaybackPlayer(player);

    if (!player.connected) {
      await player.connect();
    }

    // Each song tries YouTube Music first, whatever the song before it ended up playing.
    const { play, fallback } = await this.preferYouTubeMusic(nextTrack);
    this.pendingHistoryTrackEncoded = play.requestedByUserId ? play.encodedTrack : null;
    await this.playTrack(play, 0, fallback);
    if (scheduleTailRefresh) {
      this.scheduleAutoplayTailRefresh();
    }
  }

  /**
   * The version of a song to play: its YouTube Music song when the track came
   * from YouTube and a confident match exists, with the YouTube track kept as
   * the fallback if that version can't be played. Who added it, and why, carry
   * over to the version that plays.
   */
  private async preferYouTubeMusic(track: TrackSummary): Promise<{ play: TrackSummary; fallback: TrackSummary | null }> {
    if (!needsYouTubeMusicMatch(track)) {
      return { play: track, fallback: null };
    }

    const match = await this.musicMatcher.find(track);
    if (!match) {
      return { play: track, fallback: null };
    }

    return {
      play: {
        ...cloneTrack(track),
        encodedTrack: match.encodedTrack,
        identifier: match.identifier,
        title: match.title,
        author: match.author,
        durationMs: match.durationMs,
        uri: match.uri,
        artworkUrl: match.artworkUrl,
      },
      fallback: cloneTrack(track),
    };
  }

  /**
   * After the YouTube Music version of the current song failed: plays the
   * YouTube version from the same point. Returns false when there was no
   * fallback to use, so the caller handles the failure as before.
   */
  private async playFallbackVersion(reason: string): Promise<boolean> {
    const fallback = this.playbackFallback;
    this.playbackFallback = null;
    if (!fallback || !this.current) {
      return false;
    }

    const positionMs = Math.min(this.getCurrentPositionMs(), Math.max(0, fallback.durationMs - 1_000));
    this.log.info("YouTube Music version failed; playing the YouTube version instead.", {
      guildId: this.activeGuildId,
      title: fallback.title,
      reason,
    });
    this.pendingHistoryTrackEncoded = null;
    await this.playTrack(fallback, positionMs);
    return true;
  }

  /**
   * Looks up the YouTube Music versions of the next queued songs in the
   * background, outside the player lock and one at a time, so their covers
   * show in the queue (see withYouTubeMusicCover) and the lookup is already
   * cached when each song starts. The queue itself is not changed.
   */
  private scheduleQueueCoverLookup(): void {
    if (this.queueCoverLookupRunning) {
      this.queueCoverLookupPending = true;
      return;
    }

    const wanted = this.queue
      .slice(0, QUEUE_COVER_LOOKAHEAD)
      .filter((track) => needsYouTubeMusicMatch(track) && this.musicMatcher.peek(track) === undefined);
    if (!wanted.length) {
      return;
    }

    this.queueCoverLookupRunning = true;
    void (async () => {
      try {
        for (const track of wanted) {
          await this.musicMatcher.find(track);
        }
      } finally {
        this.queueCoverLookupRunning = false;
        if (this.queueCoverLookupPending) {
          this.queueCoverLookupPending = false;
          this.scheduleQueueCoverLookup();
        }
      }
    })();
  }

  /** A queued YouTube track shown with its YouTube Music cover, once that is known. */
  private withYouTubeMusicCover(track: TrackSummary): TrackSummary {
    if (!needsYouTubeMusicMatch(track)) {
      return track;
    }
    const match = this.musicMatcher.peek(track);
    return match?.artworkUrl ? { ...track, artworkUrl: match.artworkUrl } : track;
  }

  private async advancePlayback(player?: any, finishedTrack?: TrackSummary | null): Promise<void> {
    this.current = null;
    this.currentPositionMs = 0;
    this.playing = false;
    this.paused = false;

    if (this.queue.length) {
      await this.startNextTrack(player);
      return;
    }

    await this.ensureAutoplayTail({
      seedTrackOverride: finishedTrack ?? null,
    });
    if (this.queue.length) {
      await this.startNextTrack(player);
      return;
    }

    await this.finishPlayback();
  }

  private ensurePlaybackPlayer(player?: any): any {
    if (player && typeof player.connect === "function" && typeof player.play === "function") {
      return player;
    }

    return this.requirePlayer();
  }

  private async finishPlayback(): Promise<void> {
    this.playbackFallback = null;
    this.current = null;
    this.currentPositionMs = 0;
    this.playing = false;
    this.paused = false;
    this.pendingHistoryTrackEncoded = null;
    this.resetAutoplaySession();
    await this.persistSnapshot();
  }

  private async resolveAutoplayTrack(finishedTrack: TrackSummary | null): Promise<TrackSummary | null> {
    return finishedTrack ? this.resolveLegacyAutoplayTrack(finishedTrack) : null;
  }

  private getManualQueue(): TrackSummary[] {
    return this.queue.filter((track) => track.queueSource !== "autoplay").map((track) => cloneTrack(track));
  }

  private getAutoplayQueue(): TrackSummary[] {
    return this.queue.filter((track) => track.queueSource === "autoplay").map((track) => cloneTrack(track));
  }

  private getAutoplaySeedTrack(seedTrackOverride: TrackSummary | null = null): TrackSummary | null {
    const manualQueue = this.getManualQueue();
    const autoplayQueue = this.getAutoplayQueue();
    return manualQueue[manualQueue.length - 1] ?? autoplayQueue[autoplayQueue.length - 1] ?? seedTrackOverride ?? this.current;
  }

  private async buildAutoplayRecommendations(options: {
    seedTrackOverride?: TrackSummary | null;
    targetCount?: number;
  } = {}): Promise<TrackSummary[]> {
    if (!this.isAutoplayEnabled() || !this.connected || !this.selectedVoiceChannelId) {
      return [];
    }

    const seedTrack = this.getAutoplaySeedTrack(options.seedTrackOverride ?? null);
    if (!seedTrack) {
      return [];
    }

    if (Date.now() < this.autoplayRateLimitedUntil) {
      return [];
    }

    const failureKey = buildRecommendationTrackKey(seedTrack);
    if (
      this.lastAutoplayFailureKey === failureKey &&
      Date.now() - this.lastAutoplayFailureAt < 30_000
    ) {
      return [];
    }

    const requester = this.toQueueActor(seedTrack);
    if (!requester) {
      return [];
    }

    const requesterStillListening = await this.isRequesterInActiveVoiceChannel(requester.userId);
    if (!requesterStillListening) {
      return [];
    }

    try {
      const targetCount = options.targetCount ?? AUTOPLAY_TAIL_TARGET;
      // Without Spotify keys the recommender has nothing to work with, so
      // YouTube Music radio goes first; with them, radio is the fallback.
      if (!this.spotifyCatalog.isConfigured()) {
        const radioTracks = await this.buildRadioRecommendations(seedTrack, requester, targetCount);
        if (radioTracks.length) {
          this.lastAutoplayFailureKey = null;
          this.lastAutoplayFailureAt = 0;
          return radioTracks;
        }
      }

      const recommendations = await this.autoplayRecommendationService.recommendTail({
        guildId: this.activeGuildId,
        requester,
        seedTrack,
        currentTrack: this.current ? cloneTrack(this.current) : null,
        manualQueue: this.getManualQueue(),
        existingAutoplayQueue: this.getAutoplayQueue(),
        recentTracks: [...this.recentCompletedTracks],
        recentAcceptedAutoplayTracks: [...this.recentAcceptedAutoplayTracks],
        sessionTrackKeys: this.sessionTrackKeys,
        targetCount: options.targetCount ?? AUTOPLAY_TAIL_TARGET,
      });

      if (recommendations.length) {
        this.lastAutoplayFailureKey = null;
        this.lastAutoplayFailureAt = 0;
        this.autoplayRateLimitedUntil = 0;
        return recommendations;
      }

      const radioTracks = await this.buildRadioRecommendations(seedTrack, requester, targetCount);
      if (radioTracks.length) {
        this.lastAutoplayFailureKey = null;
        this.lastAutoplayFailureAt = 0;
        return radioTracks;
      }

      const fallbackTrack = await this.resolveLegacyAutoplayTrack(seedTrack);
      if (fallbackTrack) {
        this.lastAutoplayFailureKey = null;
        this.lastAutoplayFailureAt = 0;
        this.autoplayRateLimitedUntil = 0;
        return [fallbackTrack];
      }

      return [];
    } catch (error) {
      this.log.warn("Autoplay recommendation generation failed; playback will stop cleanly.", {
        guildId: this.activeGuildId,
        error: error instanceof Error ? error.message : String(error),
      });
      if (isSpotifyRateLimitError(error)) {
        this.autoplayRateLimitedUntil = Date.now() + AUTOPLAY_RATE_LIMIT_COOLDOWN_MS;
      }
      this.lastAutoplayFailureKey = failureKey;
      this.lastAutoplayFailureAt = Date.now();
      return [];
    }
  }

  private async ensureAutoplayTail(options: {
    seedTrackOverride?: TrackSummary | null;
    targetCount?: number;
  } = {}): Promise<void> {
    const manualQueue = this.getManualQueue();
    const existingAutoplay = this.getAutoplayQueue();
    const targetCount = Math.max(1, Math.min(10, Math.round(options.targetCount ?? AUTOPLAY_TAIL_TARGET)));
    const autoplayTargetCount = Math.max(0, targetCount - manualQueue.length);

    if (!this.isAutoplayEnabled()) {
      this.queue = [...manualQueue];
      return;
    }

    if (autoplayTargetCount === 0) {
      this.queue = [...manualQueue];
      return;
    }

    if (!options.seedTrackOverride && existingAutoplay.length >= autoplayTargetCount) {
      this.queue = [...manualQueue, ...existingAutoplay];
      return;
    }

    if (!options.seedTrackOverride && existingAutoplay.length > 0) {
      const recommendations = await this.buildAutoplayRecommendations({
        ...options,
        targetCount: autoplayTargetCount - existingAutoplay.length,
      });
      const nextAutoplay = [...existingAutoplay];
      const existingKeySet = new Set(existingAutoplay.map((track) => buildRecommendationTrackKey(track)));

      for (const track of recommendations) {
        const trackKey = buildRecommendationTrackKey(track);
        if (existingKeySet.has(trackKey)) {
          continue;
        }

        this.cacheTrack(track);
        nextAutoplay.push(track);
        existingKeySet.add(trackKey);
        this.recordRecommendationEvent("queue_add_autoplay", track, {
          source: "autoplay",
          previousTrack: this.current ?? options.seedTrackOverride ?? null,
        });
      }

      this.queue = [...manualQueue, ...nextAutoplay];
      return;
    }

    const recommendations = await this.buildAutoplayRecommendations({
      ...options,
      targetCount: autoplayTargetCount,
    });
    const existingKeys = existingAutoplay.map((track) => buildRecommendationTrackKey(track));
    const nextKeys = recommendations.map((track) => buildRecommendationTrackKey(track));

    if (
      existingKeys.length === nextKeys.length &&
      existingKeys.every((key, index) => key === nextKeys[index])
    ) {
      this.queue = [...manualQueue, ...existingAutoplay];
      return;
    }

    this.queue = [...manualQueue];
    const existingKeySet = new Set(existingKeys);

    for (const track of recommendations) {
      this.cacheTrack(track);
      this.queue.push(track);

      if (!existingKeySet.has(buildRecommendationTrackKey(track))) {
        this.recordRecommendationEvent("queue_add_autoplay", track, {
          source: "autoplay",
          previousTrack: this.current ?? options.seedTrackOverride ?? null,
        });
      }
    }
  }

  private async invalidateAutoplayTail(recordReject = false): Promise<TrackSummary[]> {
    const autoplayQueue = this.getAutoplayQueue();
    if (!autoplayQueue.length) {
      this.queue = this.getManualQueue();
      return [];
    }

    this.queue = this.getManualQueue();

    if (recordReject) {
      for (const track of autoplayQueue) {
        this.recordRecommendationEvent("autoplay_reject", track, {
          source: "autoplay",
          previousTrack: this.current,
        });
      }
    }

    return autoplayQueue;
  }

  private async resolveLegacyAutoplayTrack(finishedTrack: TrackSummary): Promise<TrackSummary | null> {
    if (!this.spotifyCatalog.isConfigured()) {
      return null;
    }

    const requester = this.toQueueActor(finishedTrack);
    if (!requester) {
      return null;
    }

    try {
      const seedTrack = await this.resolveLegacySpotifySeedTrack(finishedTrack);
      if (!seedTrack) {
        return null;
      }

      const seenSpotifyTrackIds = new Set<string>();
      const catalogCandidates = await this.buildLegacySpotifyAutoplayCandidates(seedTrack, finishedTrack);

      for (const catalogCandidate of catalogCandidates) {
        const spotifyTrackId = normalizeTrackValue(catalogCandidate.id);
        if (!spotifyTrackId || seenSpotifyTrackIds.has(spotifyTrackId)) {
          continue;
        }

        seenSpotifyTrackIds.add(spotifyTrackId);

        const preResolvedCandidate = this.toLegacyAutoplayCatalogTrackSummary(catalogCandidate, requester);
        if (!this.isFreshLegacyAutoplayCandidate(preResolvedCandidate, finishedTrack)) {
          continue;
        }

        const playableCandidate = await this.resolveLegacyPlayableAutoplayCandidate(catalogCandidate, requester);
        if (!playableCandidate) {
          continue;
        }

        if (!this.isFreshLegacyAutoplayCandidate(playableCandidate, finishedTrack)) {
          continue;
        }

        return playableCandidate;
      }
    } catch (error) {
      this.log.warn("Legacy autoplay fallback lookup failed; playback will stop cleanly.", {
        guildId: this.activeGuildId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    return null;
  }

  private async resolveLegacySpotifySeedTrack(track: TrackSummary): Promise<SpotifyCatalogTrack | null> {
    const directTrackId = extractSpotifyTrackId(track);
    if (directTrackId && isSpotifyTrack(track)) {
      try {
        const directTrack = await this.spotifyCatalog.getTrack(directTrackId);
        if (directTrack) {
          return directTrack;
        }
      } catch (error) {
        this.log.warn("Spotify direct track lookup failed during legacy autoplay bootstrap; falling back to search.", {
          guildId: this.activeGuildId,
          trackId: directTrackId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const query = buildAutoplaySearchQuery(track.title, track.author);
    if (!query) {
      return null;
    }

    const resolvedTracks = await this.spotifyCatalog.searchTracks(query, AUTOPLAY_SPOTIFY_SEARCH_LIMIT);
    return this.pickBestLegacySpotifyTrackMatch(track, resolvedTracks);
  }

  private async buildLegacySpotifyAutoplayCandidates(
    seedTrack: SpotifyCatalogTrack,
    finishedTrack: TrackSummary,
  ): Promise<SpotifyCatalogTrack[]> {
    const candidates: SpotifyCatalogTrack[] = [];
    const normalizedTitle = normalizeAutoplaySearchTerm(finishedTrack.title || seedTrack.name);
    const primaryArtist = seedTrack.artists[0] ?? null;
    const primaryArtistName = normalizeAutoplaySearchTerm(primaryArtist?.name ?? finishedTrack.author);

    if (normalizedTitle && primaryArtistName) {
      candidates.push(
        ...(await this.spotifyCatalog.searchTracks(
          buildAutoplaySearchQuery(normalizedTitle, primaryArtistName),
          AUTOPLAY_SPOTIFY_SEARCH_LIMIT,
        )),
      );
    }

    if (primaryArtistName) {
      candidates.push(
        ...(await this.spotifyCatalog.searchTracks(primaryArtistName, AUTOPLAY_SPOTIFY_SEARCH_LIMIT)),
      );
    }

    if (seedTrack.albumId) {
      const album = await this.spotifyCatalog.getAlbum(seedTrack.albumId);
      if (album) {
        candidates.push(...album.tracks);
      }
    }

    if (primaryArtist?.id) {
      candidates.push(...(await this.collectTracksFromLegacyArtistAlbums(primaryArtist.id, seedTrack.albumId)));
    }

    if (normalizedTitle) {
      candidates.push(
        ...(await this.spotifyCatalog.searchTracks(normalizedTitle, AUTOPLAY_SPOTIFY_SEARCH_LIMIT)),
      );
    }

    return candidates;
  }

  private async collectTracksFromLegacyArtistAlbums(
    artistId: string,
    seedAlbumId: string | null,
  ): Promise<SpotifyCatalogTrack[]> {
    const albums = await this.spotifyCatalog.getArtistAlbums(artistId, AUTOPLAY_ARTIST_ALBUM_LIMIT);
    const candidateAlbums = albums.filter((album) => album.id !== seedAlbumId).slice(0, AUTOPLAY_ARTIST_ALBUM_LIMIT);
    const populatedAlbums = (
      await Promise.all(
        candidateAlbums.map(async (album) => {
          try {
            return await this.spotifyCatalog.getAlbum(album.id);
          } catch {
            return null;
          }
        }),
      )
    ).filter(Boolean) as SpotifyCatalogAlbum[];
    const tracks: SpotifyCatalogTrack[] = [];

    for (let round = 0; round < AUTOPLAY_ARTIST_ALBUM_TRACK_ROUNDS; round += 1) {
      for (const album of populatedAlbums) {
        const track = album.tracks[round];
        if (track) {
          tracks.push(track);
        }
      }
    }

    for (const album of populatedAlbums) {
      if (album.tracks.length > AUTOPLAY_ARTIST_ALBUM_TRACK_ROUNDS) {
        tracks.push(...album.tracks.slice(AUTOPLAY_ARTIST_ALBUM_TRACK_ROUNDS));
      }
    }

    return tracks;
  }

  private pickBestLegacySpotifyTrackMatch(
    seedTrack: TrackSummary,
    candidates: SpotifyCatalogTrack[],
  ): SpotifyCatalogTrack | null {
    const normalizedSeedTitle = normalizeTrackValue(normalizeAutoplaySearchTerm(seedTrack.title) || seedTrack.title);
    const normalizedSeedAuthor = normalizeTrackValue(seedTrack.author);
    let bestMatch: { track: SpotifyCatalogTrack; score: number } | null = null;

    for (const candidate of candidates) {
      const normalizedCandidateTitle = normalizeTrackValue(
        normalizeAutoplaySearchTerm(candidate.name) || candidate.name,
      );
      const normalizedCandidateArtists = normalizeTrackValue(candidate.artists.map((artist) => artist.name).join(" "));
      let score = 0;

      if (normalizedSeedTitle && normalizedCandidateTitle) {
        if (normalizedCandidateTitle === normalizedSeedTitle) {
          score += 6;
        } else if (
          normalizedCandidateTitle.includes(normalizedSeedTitle) ||
          normalizedSeedTitle.includes(normalizedCandidateTitle)
        ) {
          score += 4;
        }
      }

      if (normalizedSeedAuthor && normalizedCandidateArtists) {
        if (normalizedCandidateArtists === normalizedSeedAuthor) {
          score += 4;
        } else if (
          normalizedCandidateArtists.includes(normalizedSeedAuthor) ||
          normalizedSeedAuthor.includes(normalizedCandidateArtists)
        ) {
          score += 2;
        }
      }

      if (!bestMatch || score > bestMatch.score) {
        bestMatch = { track: candidate, score };
      }
    }

    return bestMatch?.track ?? candidates[0] ?? null;
  }

  private toLegacyAutoplayCatalogTrackSummary(candidate: SpotifyCatalogTrack, actor: QueueActor): TrackSummary {
    return {
      encodedTrack: "",
      identifier: candidate.id,
      title: candidate.name,
      author: candidate.artists.map((artist) => artist.name).filter(Boolean).join(", ") || "Unknown artist",
      durationMs: candidate.durationMs,
      uri: buildSpotifyTrackUrl(candidate.id),
      artworkUrl: null,
      sourceName: "spotify",
      isStream: false,
      requestedByUserId: actor.userId,
      requestedByUsername: actor.username,
      requestedByAvatar: actor.avatar ?? null,
      queueSource: "autoplay",
      autoplaySeedTrackId: null,
      recommendationReasons: ["Spotify continuation fallback"],
    };
  }

  private async resolveLegacyPlayableAutoplayCandidate(
    candidate: SpotifyCatalogTrack,
    actor: QueueActor,
  ): Promise<TrackSummary | null> {
    try {
      const result = await this.lavalink.searchRaw(buildSpotifyTrackUrl(candidate.id), this.activeGuildId);
      const resolvedTrack = extractSearchResultTracks(result)
        .map((rawTrack) => summarizeTrack(rawTrack))
        .find((track) => track.encodedTrack);

      if (!resolvedTrack) {
        return null;
      }

      const autoplayTrack = withQueueActor(resolvedTrack, actor);
      autoplayTrack.queueSource = "autoplay";
      autoplayTrack.recommendationReasons = ["Spotify continuation fallback"];
      this.cacheTrack(autoplayTrack);
      return autoplayTrack;
    } catch (error) {
      this.log.warn("Legacy autoplay candidate failed to resolve through Lavalink and was skipped.", {
        guildId: this.activeGuildId,
        candidateTrackId: candidate.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private isFreshLegacyAutoplayCandidate(candidate: TrackSummary, finishedTrack: TrackSummary): boolean {
    const candidateKeys = collectAutoplaySessionKeys(candidate);
    if (!candidateKeys.length) {
      return false;
    }

    const finishedTrackKeys = collectAutoplaySessionKeys(finishedTrack);
    if (candidateKeys.some((key) => finishedTrackKeys.includes(key))) {
      return false;
    }

    if (candidateKeys.some((key) => this.sessionTrackKeys.has(key))) {
      return false;
    }

    if (this.current) {
      const currentKeys = collectAutoplaySessionKeys(this.current);
      if (candidateKeys.some((key) => currentKeys.includes(key))) {
        return false;
      }
    }

    return !this.queue.some((queuedTrack) => {
      const queuedKeys = collectAutoplaySessionKeys(queuedTrack);
      return candidateKeys.some((key) => queuedKeys.includes(key));
    });
  }

  /**
   * Up to `targetCount` songs from the seed song's YouTube Music radio that
   * have not played this session and are not already current or queued. They
   * keep the seed's requester, so history and likes stay attributed.
   */
  private async buildRadioRecommendations(
    seedTrack: TrackSummary,
    requester: QueueActor,
    targetCount: number,
  ): Promise<TrackSummary[]> {
    const related = await this.youtubeRadio.related(seedTrack);
    const picked: TrackSummary[] = [];
    const pickedKeys = new Set<string>();
    for (const track of related) {
      if (picked.length >= targetCount) break;
      if (!this.isFreshLegacyAutoplayCandidate(track, seedTrack)) continue;
      const keys = collectAutoplaySessionKeys(track);
      if (keys.some((key) => pickedKeys.has(key))) continue;
      keys.forEach((key) => pickedKeys.add(key));
      picked.push({
        ...track,
        requestedByUserId: requester.userId,
        requestedByUsername: requester.username,
        requestedByAvatar: requester.avatar ?? null,
        queueSource: "autoplay",
        autoplaySeedTrackId: seedTrack.identifier ?? null,
        recommendationReasons: ["YouTube Music radio"],
      });
    }
    return picked;
  }

  private isAutoplayEnabled(): boolean {
    return isAutoplaySettingOn(this.libraryStore.getGuildSettings(this.activeGuildId));
  }

  private async isRequesterInActiveVoiceChannel(userId: string): Promise<boolean> {
    if (!this.selectedVoiceChannelId) {
      return false;
    }

    const guild = this.guilds.get(this.activeGuildId) ?? (await this.loadGuild(this.activeGuildId));
    const member = await guild.members.fetch(userId).catch(() => null);
    return member?.voice?.channelId === this.selectedVoiceChannelId;
  }

  private toQueueActor(track: TrackSummary): QueueActor | null {
    if (!track.requestedByUserId || !track.requestedByUsername) {
      return null;
    }

    return {
      userId: track.requestedByUserId,
      username: track.requestedByUsername,
      avatar: track.requestedByAvatar ?? null,
    };
  }

  private rememberTrackForSession(track: TrackSummary | null): void {
    collectAutoplaySessionKeys(track).forEach((trackKey) => this.sessionTrackKeys.add(trackKey));
  }

  private clearSessionTrackMemory(): void {
    this.sessionTrackKeys.clear();
  }

  private rememberCompletedTrack(track: TrackSummary): void {
    this.recentCompletedTracks.push(cloneTrack(track));
    if (this.recentCompletedTracks.length > 8) {
      this.recentCompletedTracks.splice(0, this.recentCompletedTracks.length - 8);
    }
  }

  private rememberAcceptedAutoplayTrack(track: TrackSummary): void {
    this.recentAcceptedAutoplayTracks.push(cloneTrack(track));
    if (this.recentAcceptedAutoplayTracks.length > 5) {
      this.recentAcceptedAutoplayTracks.splice(0, this.recentAcceptedAutoplayTracks.length - 5);
    }
  }

  private resetAutoplaySession(): void {
    this.clearScheduledAutoplayTailRefresh();
    this.clearScheduledNowPlayingAnnouncement();
    this.clearSessionTrackMemory();
    this.recentCompletedTracks = [];
    this.recentAcceptedAutoplayTracks = [];
    this.currentTrackStartedAt = 0;
    this.lastAutoplayFailureKey = null;
    this.lastAutoplayFailureAt = 0;
    this.autoplayRateLimitedUntil = 0;
    this.sessionId = randomUUID();
  }

  private recordRecommendationEvent(
    type: import("../store/libraryStore").RecommendationEventType,
    track: TrackSummary,
    options: {
      source?: "manual" | "autoplay" | null;
      previousTrack?: TrackSummary | null;
      positionMs?: number | null;
      metadata?: Record<string, string | number | boolean | null> | null;
    } = {},
  ): void {
    try {
      this.libraryStore.recordRecommendationEvent({
        type,
        userId: track.requestedByUserId ?? null,
        guildId: this.activeGuildId,
        sessionId: this.sessionId,
        source: options.source ?? track.queueSource ?? "manual",
        track,
        previousTrack: options.previousTrack ?? null,
        positionMs: options.positionMs ?? null,
        metadata: options.metadata ?? null,
      });
    } catch (error) {
      this.log.warn("Failed to record recommendation event.", {
        guildId: this.activeGuildId,
        type,
        trackKey: buildRecommendationTrackKey(track),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private clearScheduledAutoplayTailRefresh(): void {
    if (this.autoplayRefreshTimer) {
      clearTimeout(this.autoplayRefreshTimer);
      this.autoplayRefreshTimer = null;
    }
  }

  private scheduleAutoplayTailRefresh(delayMs = AUTOPLAY_REFRESH_DEBOUNCE_MS): void {
    this.clearScheduledAutoplayTailRefresh();
    this.autoplayRefreshTimer = setTimeout(() => {
      this.autoplayRefreshTimer = null;
      void this.runExclusive(async () => {
        if (!this.connected || !this.current) {
          return;
        }

        // If something is already buffered behind the current track, keep user
        // actions like Skip responsive and refill later when the queue runs dry.
        if (this.queue.length > 0) {
          return;
        }

        await this.ensureAutoplayTail();
        await this.persistSnapshot();
      });
    }, delayMs);
  }

  private clearScheduledNowPlayingAnnouncement(): void {
    if (this.nowPlayingAnnouncementTimer) {
      clearTimeout(this.nowPlayingAnnouncementTimer);
      this.nowPlayingAnnouncementTimer = null;
    }
  }

  private scheduleNowPlayingAnnouncement(
    track: TrackSummary | null,
    positionMs: number,
    delayMs = ANNOUNCEMENT_DEBOUNCE_MS,
  ): void {
    this.clearScheduledNowPlayingAnnouncement();
    if (!track) {
      return;
    }

    const trackSnapshot = cloneTrack(track);
    const boundTextChannelId = this.boundTextChannelId;
    const guildId = this.activeGuildId;

    this.nowPlayingAnnouncementTimer = setTimeout(() => {
      this.nowPlayingAnnouncementTimer = null;
      void this.sendNowPlayingMessage(trackSnapshot, positionMs, boundTextChannelId, guildId);
    }, delayMs);
  }

  private recordSkipEvent(track: TrackSummary): void {
    const positionMs = this.getCurrentPositionMs();
    this.recordRecommendationEvent("skip_explicit", track, {
      source: track.queueSource ?? "manual",
      previousTrack: this.recentCompletedTracks[this.recentCompletedTracks.length - 1] ?? null,
      positionMs,
    });
    if (positionMs < AUTOPLAY_SKIP_EARLY_THRESHOLD_MS) {
      this.recordRecommendationEvent("skip_early", track, {
        source: track.queueSource ?? "manual",
        previousTrack: this.recentCompletedTracks[this.recentCompletedTracks.length - 1] ?? null,
        positionMs,
      });
    }
    if (track.queueSource === "autoplay") {
      this.recordRecommendationEvent("autoplay_reject", track, {
        source: "autoplay",
        previousTrack: this.recentCompletedTracks[this.recentCompletedTracks.length - 1] ?? null,
        positionMs,
      });
    }
  }

  private recordHistoryForCurrentTrack(): void {
    if (!this.current?.requestedByUserId) {
      return;
    }

    // Check if user has opted out of history saving
    try {
      const userSettings = this.libraryStore.getSettings(this.current.requestedByUserId);
      if (userSettings.saveHistory === "false") {
        return;
      }
    } catch {
      // Default to saving history
    }

    try {
      this.libraryStore.addHistoryTrack(this.current.requestedByUserId, this.activeGuildId, this.current);
    } catch (error) {
      this.log.error("Failed to write listening history.", {
        error: error instanceof Error ? error.message : String(error),
        guildId: this.activeGuildId,
        track: this.current.encodedTrack,
      });
    }
  }

  private getCurrentPositionMs(guildId = this.activeGuildId): number {
    const player = this.lavalink.getPlayer(guildId);
    if (player?.position) {
      return Number(player.position);
    }

    return this.currentPositionMs;
  }

  private async persistSnapshot(): Promise<void> {
    this.updatedAt = new Date().toISOString();
    this.lastPersistAt = Date.now();

    this.store.saveSnapshot({
      guildId: this.activeGuildId,
      selectedVoiceChannelId: this.selectedVoiceChannelId,
      connected: this.connected,
      paused: this.paused,
      volume: this.volume,
      current: this.current,
      currentPositionMs: this.current ? this.getCurrentPositionMs() : 0,
      queue: [...this.queue],
      updatedAt: this.updatedAt,
    });
    this.scheduleQueueCoverLookup();
  }

  private buildStateResponse(): PlayerStateResponse {
    const guild = this.guilds.get(this.activeGuildId) ?? null;

    return {
      guildId: this.activeGuildId,
      guildName: guild?.name ?? null,
      bot: this.getBotStatus(),
      lavalink: this.lavalink.getStatus(),
      selectedVoiceChannelId: this.selectedVoiceChannelId,
      allowedVoiceChannels: [...this.voiceChannels.values()],
      connected: this.connected,
      playing: this.playing,
      paused: this.paused,
      volume: this.volume,
      current: this.current,
      currentPositionMs: this.current ? this.getCurrentPositionMs() : 0,
      queue: this.queue.map((track) => this.withYouTubeMusicCover(track)),
      lastError: this.lastError,
      updatedAt: this.updatedAt,
      repeatMode: this.repeatMode,
      canGoBack: this.startedTracks.length >= 2,
    };
  }

  private getBotStatus() {
    const user = this.discordClient.user;
    const guild = this.guilds.get(this.activeGuildId) ?? null;

    return {
      ready: this.discordClient.isReady(),
      userTag: user ? `${user.username}${user.discriminator && user.discriminator !== "0" ? `#${user.discriminator}` : ""}` : null,
      guildId: this.activeGuildId,
      guildName: guild?.name ?? null,
    };
  }

  private isActiveGuild(guildId: string): boolean {
    return guildId === this.activeGuildId;
  }

  private runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const nextOperation = this.operationChain.then(operation, operation);
    this.operationChain = nextOperation.then(
      () => undefined,
      () => undefined,
    );
    return nextOperation;
  }

  /** Advances playback when the current song ends, unless the bot caused the end or it is stale. */
  private handleTrackEnd(player: any, track: any, payload: any): void {
    if (!this.isActiveGuild(player.guildId)) {
      return;
    }

    if (isSelfInflictedTrackEnd(payload)) {
      return;
    }

    if (this.consumeIgnoredTrackEnd()) {
      return;
    }

    void this.runExclusive(async () => {
      if (this.isStaleTrackEvent(track)) {
        return;
      }

      const finishedTrack = this.current ? cloneTrack(this.current) : null;
      if (finishedTrack) {
        this.recordRecommendationEvent("play_complete", finishedTrack, {
          source: finishedTrack.queueSource ?? "manual",
          previousTrack: this.recentCompletedTracks[this.recentCompletedTracks.length - 1] ?? null,
          positionMs: this.getCurrentPositionMs(),
        });
        this.rememberCompletedTrack(finishedTrack);

        if (this.repeatMode === "one") {
          this.pendingHistoryTrackEncoded = finishedTrack.requestedByUserId ? finishedTrack.encodedTrack : null;
          await this.playTrack(finishedTrack, 0);
          return;
        }
        if (this.repeatMode === "all") {
          // Back of the songs people queued, ahead of any radio songs.
          this.queue = [...this.getManualQueue(), finishedTrack, ...this.getAutoplayQueue()];
        }
      }
      await this.advancePlayback(player, finishedTrack);
    });
  }

  private rememberStartedTrack(track: TrackSummary | null): void {
    if (!track) return;
    const last = this.startedTracks[this.startedTracks.length - 1];
    if (last && last.encodedTrack === track.encodedTrack) return;
    this.startedTracks.push(cloneTrack(track));
    if (this.startedTracks.length > STARTED_TRACKS_LIMIT) {
      this.startedTracks.splice(0, this.startedTracks.length - STARTED_TRACKS_LIMIT);
    }
  }

  /**
   * Whether a Lavalink event is about a song other than the current one. A
   * failed load arrives as an exception and then a "loadFailed" end for the
   * same song; by the time the end is handled the exception has already moved
   * on, so acting on it again would skip the following song too. An event for
   * a named song while nothing is current (playback was stopped) is stale as
   * well. Events that name no track are treated as current.
   */
  private isStaleTrackEvent(track: any): boolean {
    const encoded = typeof track?.encoded === "string" ? track.encoded : null;
    if (!encoded) {
      return false;
    }
    return !this.current || encoded !== this.current.encodedTrack;
  }

  private armIgnoreTrackEnd(): void {
    this.ignoreNextTrackEnd = true;

    if (this.ignoreNextTrackEndTimer) {
      clearTimeout(this.ignoreNextTrackEndTimer);
    }

    this.ignoreNextTrackEndTimer = setTimeout(() => {
      this.ignoreNextTrackEnd = false;
      this.ignoreNextTrackEndTimer = null;
    }, 2_000);
  }

  private consumeIgnoredTrackEnd(): boolean {
    const shouldIgnore = this.ignoreNextTrackEnd;

    if (shouldIgnore) {
      this.ignoreNextTrackEnd = false;
      if (this.ignoreNextTrackEndTimer) {
        clearTimeout(this.ignoreNextTrackEndTimer);
        this.ignoreNextTrackEndTimer = null;
      }
    }

    return shouldIgnore;
  }

  private async sendNowPlayingMessage(
    track: TrackSummary | null = this.current ? cloneTrack(this.current) : null,
    positionMs = this.currentPositionMs,
    boundTextChannelId = this.boundTextChannelId,
    guildId = this.activeGuildId,
  ) {
    if (!boundTextChannelId || !track) return;

    const guildSettings = this.libraryStore.getGuildSettings(guildId);
    if (guildSettings[ANNOUNCE_TRACKS_SETTING_KEY] === "false") return;

    try {
      const channel = await fetchGuildTextChannel(this.discordClient, boundTextChannelId, guildId);
      if (!channel) return;

      const card = buildNowPlayingCard({
        track,
        positionMs,
        webUrl: this.config.webUrl || "http://127.0.0.1:3000",
      });
      await channel.send(cardMessage(card));
    } catch (e) {
      this.log.error("Failed to send Now Playing message.", { error: String(e) });
    }
  }

  private getGuildLastBoundTextChannelId(guildId: string): string | null {
    const settings = this.libraryStore.getGuildSettings(guildId);
    return normalizeSettingValue(settings[LAST_BOUND_TEXT_CHANNEL_SETTING_KEY]);
  }

  private async applyIdlePreferences(guildId: string): Promise<void> {
    const settings = this.libraryStore.getGuildSettings(guildId);
    this.activeGuildId = guildId;
    this.volume = parseVolumeSetting(settings[DEFAULT_VOLUME_SETTING_KEY]);
    this.boundTextChannelId = normalizeSettingValue(settings[LAST_BOUND_TEXT_CHANNEL_SETTING_KEY]);
    this.selectedVoiceChannelId = await this.resolvePreferredVoiceChannelId(
      normalizeSettingValue(settings[DEFAULT_VOICE_CHANNEL_SETTING_KEY]),
    );
  }

  private async resolvePreferredVoiceChannelId(channelId: string | null): Promise<string | null> {
    if (!channelId) {
      return null;
    }

    const resolved = await this.findAllowedVoiceChannel(channelId);
    return resolved?.channel.id ?? null;
  }

  private async findViewerVoiceChannelId(userId?: string): Promise<string | null> {
    if (!userId) {
      return null;
    }

    const guilds = [...this.guilds.values()].sort((left, right) => left.name.localeCompare(right.name));

    for (const guild of guilds) {
      const member = await guild.members.fetch(userId).catch(() => null);
      const channelId = member?.voice?.channelId ?? null;
      if (!channelId || !this.voiceChannels.has(channelId)) {
        continue;
      }

      return channelId;
    }

    return null;
  }
}
