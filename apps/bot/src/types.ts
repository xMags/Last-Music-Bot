export type TrackSummary = {
  encodedTrack: string;
  identifier: string | null;
  title: string;
  author: string;
  durationMs: number;
  uri: string | null;
  artworkUrl: string | null;
  sourceName: string | null;
  isStream: boolean;
  requestedByUserId?: string | null;
  requestedByUsername?: string | null;
  requestedByAvatar?: string | null;
  queueSource?: "manual" | "autoplay" | null;
  autoplaySeedTrackId?: string | null;
  recommendationReasons?: string[] | null;
};

export type QueueActor = {
  userId: string;
  username: string;
  avatar?: string | null;
};

export type VoiceChannelSummary = {
  id: string;
  guildId: string;
  guildName: string;
  name: string;
  type: string;
  memberCount: number;
};

export type VoiceChannelsResponse = {
  voiceChannels: VoiceChannelSummary[];
  viewerVoiceChannelId: string | null;
};

export type GuildInfo = {
  id: string;
  name: string;
  icon: string | null;
  isAdmin: boolean;
};

export type LavalinkStatus = {
  connected: boolean;
  nodeId: string | null;
  sessionResumed: boolean;
  lastError: string | null;
};

export type BotStatus = {
  ready: boolean;
  userTag: string | null;
  guildId: string;
  guildName: string | null;
};

export type PlayerStateResponse = {
  guildId: string;
  guildName: string | null;
  bot: BotStatus;
  lavalink: LavalinkStatus;
  selectedVoiceChannelId: string | null;
  allowedVoiceChannels: VoiceChannelSummary[];
  connected: boolean;
  playing: boolean;
  paused: boolean;
  volume: number;
  current: TrackSummary | null;
  currentPositionMs: number;
  queue: TrackSummary[];
  lastError: string | null;
  updatedAt: string;
  /** Off, repeat the whole queue, or repeat the current song. */
  repeatMode?: RepeatMode;
  /** Whether Previous has an earlier song to go to (it restarts the song otherwise). */
  canGoBack?: boolean;
};

export type RepeatMode = "off" | "all" | "one";

export type GuildPlayerState = {
  guildId: string;
  selectedVoiceChannelId: string | null;
  connected: boolean;
  playing: boolean;
  paused: boolean;
  volume: number;
  current: TrackSummary | null;
  currentPositionMs: number;
  queue: TrackSummary[];
  lastError: string | null;
  updatedAt: string;
};

export type BatchEnqueueResult = {
  state: PlayerStateResponse;
  queuedTracks: number;
  warnings: string[];
  startedPlaying: boolean;
};

export type HealthResponse = {
  ok: boolean;
  timestamp: string;
  bot: BotStatus;
  lavalink: LavalinkStatus;
};

export type PersistedSnapshot = {
  guildId: string;
  selectedVoiceChannelId: string | null;
  connected: boolean;
  paused: boolean;
  volume: number;
  current: TrackSummary | null;
  currentPositionMs: number;
  queue: TrackSummary[];
  updatedAt: string;
};

export interface MusicController {
  getHealth(): Promise<HealthResponse>;
  getState(guildId?: string): Promise<PlayerStateResponse>;
  getVoiceChannels(guildId?: string, userId?: string): Promise<VoiceChannelsResponse>;
  search(query: string, guildId?: string): Promise<{ results: TrackSummary[] }>;
  connect(voiceChannelId: string, guildId?: string): Promise<PlayerStateResponse>;
  disconnect(guildId?: string): Promise<PlayerStateResponse>;
  enqueue(encodedTrack: string, guildId?: string, actor?: QueueActor): Promise<PlayerStateResponse>;
  seek(positionMs: number, guildId?: string): Promise<PlayerStateResponse>;
  previous(guildId?: string): Promise<PlayerStateResponse>;
  shuffleQueue(guildId?: string): Promise<PlayerStateResponse>;
  setRepeatMode(mode: RepeatMode, guildId?: string): Promise<PlayerStateResponse>;
  /** Queues a song to play right after the current one. */
  enqueueNext(encodedTrack: string, guildId?: string, actor?: QueueActor): Promise<PlayerStateResponse>;
  /** Plays a song immediately in place of the current one. */
  playNow(encodedTrack: string, guildId?: string, actor?: QueueActor): Promise<PlayerStateResponse>;
  enqueueMany(encodedTracks: string[], guildId?: string, actor?: QueueActor): Promise<BatchEnqueueResult>;
  pause(guildId?: string): Promise<PlayerStateResponse>;
  resume(guildId?: string): Promise<PlayerStateResponse>;
  skip(guildId?: string): Promise<PlayerStateResponse>;
  stop(guildId?: string): Promise<PlayerStateResponse>;
  clearQueue(guildId?: string): Promise<PlayerStateResponse>;
  setVolume(volume: number, guildId?: string): Promise<PlayerStateResponse>;
  removeQueueItem(index: number, guildId?: string): Promise<PlayerStateResponse>;
  moveQueueItemUp(index: number, guildId?: string): Promise<PlayerStateResponse>;
  moveQueueItemDown(index: number, guildId?: string): Promise<PlayerStateResponse>;
  /** Drag and drop: moves the song at `from` to `to`, if it is still `encodedTrack`. */
  moveQueueItem(from: number, to: number, encodedTrack: string, guildId?: string): Promise<PlayerStateResponse>;
  setBoundTextChannelId(channelId: string, guildId?: string): Promise<void>;
  getSharedGuilds(userId: string): Promise<GuildInfo[]>;
  /** The Discord display name a user chose, or null when they have none or it can't be fetched. */
  getUserDisplayName?(userId: string): Promise<string | null>;
  /** Text and voice channels the bot can see in a server, sorted by name. */
  getGuildChannels?(guildId: string): Promise<GuildChannelsResponse>;
}

export type GuildChannelsResponse = {
  textChannels: Array<{ id: string; name: string }>;
  voiceChannels: Array<{ id: string; name: string }>;
};
