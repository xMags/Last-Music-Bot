import {
  ChannelType,
  type GuildBasedChannel,
  type StageChannel,
  type VoiceChannel,
} from "discord.js";

import type { QueueActor, TrackSummary } from "../types";

export const DEFAULT_SESSION_VOLUME = 80;
export const ANNOUNCE_TRACKS_SETTING_KEY = "announceTracks";
export const AUTOPLAY_ENABLED_SETTING_KEY = "autoplayEnabled";

/** Autoplay is on unless a server turned it off; YouTube Music radio needs no setup. */
export function isAutoplaySettingOn(settings: Record<string, string>): boolean {
  return settings[AUTOPLAY_ENABLED_SETTING_KEY] !== "false";
}
export const DEFAULT_VOICE_CHANNEL_SETTING_KEY = "defaultVoiceChannelId";
export const DEFAULT_VOLUME_SETTING_KEY = "defaultVolume";
export const LAST_BOUND_TEXT_CHANNEL_SETTING_KEY = "lastBoundTextChannelId";
export const ANNOUNCEMENT_TITLE_MAX_LENGTH = 32;
export const ANNOUNCEMENT_AUTHOR_MAX_LENGTH = 24;
export const ANNOUNCEMENT_PROGRESS_SEGMENTS = 22;
export const AUTOPLAY_TAIL_TARGET = 5;
export const AUTOPLAY_REFRESH_DEBOUNCE_MS = 150;
export const ANNOUNCEMENT_DEBOUNCE_MS = 750;
export const RESTORE_RETRY_ATTEMPTS = 4;
export const RESTORE_RETRY_BACKOFF_MS = 250;
export const AUTOPLAY_SKIP_EARLY_THRESHOLD_MS = 45_000;
export const AUTOPLAY_RATE_LIMIT_COOLDOWN_MS = 5 * 60_000;
export const AUTOPLAY_SPOTIFY_SEARCH_LIMIT = 10;
export const AUTOPLAY_ARTIST_ALBUM_LIMIT = 6;
export const AUTOPLAY_ARTIST_ALBUM_TRACK_ROUNDS = 2;

const SPOTIFY_TRACK_URI_PATTERN = /(?:https?:\/\/)?open\.spotify\.com\/(?:intl-[^/]+\/)?track\/([A-Za-z0-9]+)(?:[/?].*)?$/i;

export function isVoiceChannel(channel: GuildBasedChannel | null | undefined): channel is VoiceChannel | StageChannel {
  return Boolean(
    channel &&
      (channel.type === ChannelType.GuildVoice || channel.type === ChannelType.GuildStageVoice),
  );
}

export function summarizeTrack(track: any): TrackSummary {
  const info = track?.info ?? track ?? {};

  return {
    encodedTrack: track?.encoded ?? track?.encodedTrack ?? "",
    identifier: info.identifier ?? null,
    title: info.title ?? "Unknown title",
    author: info.author ?? "Unknown author",
    durationMs: Number(info.duration ?? info.length ?? info.durationMs ?? 0),
    uri: info.uri ?? null,
    artworkUrl:
      info.artworkUrl ??
      info.thumbnail ??
      track?.pluginInfo?.artworkUrl ??
      null,
    sourceName: info.sourceName ?? null,
    isStream: Boolean(info.isStream),
  };
}

export function cloneTrack(track: TrackSummary): TrackSummary {
  return {
    ...track,
    requestedByUserId: track.requestedByUserId ?? null,
    requestedByUsername: track.requestedByUsername ?? null,
    requestedByAvatar: track.requestedByAvatar ?? null,
    queueSource: track.queueSource ?? "manual",
    autoplaySeedTrackId: track.autoplaySeedTrackId ?? null,
    recommendationReasons: [...(track.recommendationReasons ?? [])],
  };
}

export function withQueueActor(track: TrackSummary, actor?: QueueActor): TrackSummary {
  return {
    ...cloneTrack(track),
    requestedByUserId: actor?.userId ?? null,
    requestedByUsername: actor?.username ?? null,
    requestedByAvatar: actor?.avatar ?? null,
    queueSource: track.queueSource ?? "manual",
  };
}

export function normalizeSettingValue(value: string | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function parseVolumeSetting(value: string | undefined): number {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_SESSION_VOLUME;
  }

  return Math.max(0, Math.min(100, parsed));
}

export function normalizeTrackValue(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function normalizeAutoplaySearchTerm(value: string | null | undefined): string {
  if (typeof value !== "string") {
    return "";
  }

  const bracketless = value
    .replace(/\[[^\]]*]/g, " ")
    .replace(/\([^\)]*\)/g, " ");
  const strippedLeadIn = bracketless
    .replace(/^(?:the\s+)?making\s+of\s+/i, "")
    .replace(/^introduction\s+by\s+/i, "");

  return strippedLeadIn
    .replace(/\b(?:remaster(?:ed)?(?:\s+\d{4})?|live|version|edit|mono|stereo|karaoke|instrumental|deluxe|explicit|clean)\b/gi, " ")
    .replace(/[|/:;,_\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeAutoplayMatchValue(value: string | null | undefined): string {
  return normalizeTrackValue(normalizeAutoplaySearchTerm(value) || value);
}

function buildTrackMetadataKey(track: TrackSummary | null | undefined): string | null {
  if (!track) {
    return null;
  }

  const title = normalizeTrackValue(track.title);
  const author = normalizeTrackValue(track.author);
  if (!title || !author) {
    return null;
  }

  const durationMs = Number.isFinite(track.durationMs) ? Math.max(0, Math.round(track.durationMs)) : 0;
  return `meta:${title}|${author}|${durationMs}`;
}

function buildTrackLooseMatchKey(track: TrackSummary | null | undefined): string | null {
  if (!track) {
    return null;
  }

  const title = normalizeAutoplayMatchValue(track.title);
  const author = normalizeAutoplayMatchValue(track.author);
  if (!title || !author) {
    return null;
  }

  return `loose:${title}|${author}`;
}

function buildTrackSongTitleKey(track: TrackSummary | null | undefined): string | null {
  if (!track) {
    return null;
  }

  const title = normalizeAutoplayMatchValue(track.title);
  if (!title) {
    return null;
  }

  return `song:${title}`;
}

export function buildTrackIdentityKey(track: TrackSummary | null | undefined): string | null {
  if (!track) {
    return null;
  }

  const sourceName = normalizeTrackValue(track.sourceName) || "unknown";
  const identifier = normalizeTrackValue(track.identifier);
  if (identifier) {
    return `${sourceName}:${identifier}`;
  }

  const uri = normalizeTrackValue(track.uri);
  if (uri) {
    return `uri:${uri}`;
  }

  const title = normalizeTrackValue(track.title);
  const author = normalizeTrackValue(track.author);
  if (!title || !author) {
    return null;
  }

  return buildTrackMetadataKey(track);
}

export function collectTrackSessionKeys(track: TrackSummary | null | undefined): string[] {
  const keys = new Set<string>();
  const identityKey = buildTrackIdentityKey(track);
  const metadataKey = buildTrackMetadataKey(track);
  const looseMatchKey = buildTrackLooseMatchKey(track);

  if (identityKey) {
    keys.add(identityKey);
  }
  if (metadataKey) {
    keys.add(metadataKey);
  }
  if (looseMatchKey) {
    keys.add(looseMatchKey);
  }

  return [...keys];
}

export function collectAutoplaySessionKeys(track: TrackSummary | null | undefined): string[] {
  const keys = new Set<string>(collectTrackSessionKeys(track));
  const songTitleKey = buildTrackSongTitleKey(track);

  if (songTitleKey) {
    keys.add(songTitleKey);
  }

  return [...keys];
}

export function extractSpotifyTrackId(track: TrackSummary | null | undefined): string | null {
  if (!track) {
    return null;
  }

  const spotifyUriMatch = track.uri?.match(SPOTIFY_TRACK_URI_PATTERN);
  if (spotifyUriMatch?.[1]) {
    return spotifyUriMatch[1];
  }

  if (normalizeTrackValue(track.sourceName) === "spotify") {
    const identifier = normalizeTrackValue(track.identifier);
    return identifier || null;
  }

  return null;
}

export function isSpotifyTrack(track: TrackSummary | null | undefined): boolean {
  return Boolean(extractSpotifyTrackId(track));
}

export function buildSpotifyTrackUrl(trackId: string): string {
  return `https://open.spotify.com/track/${trackId}`;
}

export function extractSearchResultTracks(result: any): any[] {
  if (Array.isArray(result?.tracks)) {
    return result.tracks;
  }

  if (result?.track) {
    return [result.track];
  }

  if (Array.isArray(result?.data)) {
    return result.data;
  }

  if (result?.data && typeof result.data === "object") {
    return [result.data];
  }

  return [];
}

export function buildAutoplaySearchQuery(
  title: string | null | undefined,
  artist: string | null | undefined,
): string {
  const parts = [normalizeAutoplaySearchTerm(title), normalizeAutoplaySearchTerm(artist)].filter(Boolean);
  return parts.join(" ").trim();
}

export function truncateAnnouncementText(value: string | null | undefined, maxLength: number): string {
  const source = typeof value === "string" ? value.trim() : "";
  if (!source) {
    return "Unknown";
  }

  if (source.length <= maxLength) {
    return source;
  }

  return `${source.slice(0, Math.max(0, maxLength - 3))}...`;
}

export function formatAnnouncementDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs)) {
    return "--:--";
  }

  const totalSeconds = Math.floor(Math.max(0, durationMs) / 1_000);
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function buildAnnouncementProgressBar(positionMs: number, durationMs: number, segments = 10): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return "Live stream in progress";
  }

  const clampedRatio = Math.max(0, Math.min(1, durationMs > 0 ? positionMs / durationMs : 0));
  const cursorIndex = Math.max(0, Math.min(segments - 1, Math.round(clampedRatio * (segments - 1))));
  const bar = Array.from({ length: segments }, (_, index) => {
    if (index < cursorIndex) {
      return "▬";
    }

    return index === cursorIndex ? "●" : "─";
  }).join("");

  return `${bar} ${formatAnnouncementDuration(positionMs)} / ${formatAnnouncementDuration(durationMs)}`;
}

export function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isSpotifyRateLimitError(error: unknown): boolean {
  const message = formatErrorMessage(error).toLowerCase();
  return message.includes("spotify api request failed with status 429");
}
