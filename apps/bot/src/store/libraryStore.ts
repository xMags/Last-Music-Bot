import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { TrackSummary } from "../types";

// ── Row types ──────────────────────────────────────────────────────────
export type LikedTrackRow = {
  id: number;
  user_id: string;
  encoded_track: string;
  identifier: string | null;
  title: string;
  author: string;
  uri: string | null;
  artwork_url: string | null;
  duration_ms: number;
  source_name: string | null;
  is_stream: number;
  added_at: string;
};

export type HistoryTrackRow = {
  id: number;
  user_id: string;
  guild_id: string;
  encoded_track: string;
  identifier: string | null;
  title: string;
  author: string;
  uri: string | null;
  artwork_url: string | null;
  duration_ms: number;
  source_name: string | null;
  is_stream: number;
  played_at: string;
};

export type PlaylistRow = {
  id: number;
  user_id: string;
  name: string;
  created_at: string;
};

export type PlaylistItemRow = {
  id: number;
  playlist_id: number;
  encoded_track: string;
  identifier: string | null;
  title: string;
  author: string;
  uri: string | null;
  artwork_url: string | null;
  duration_ms: number;
  source_name: string | null;
  is_stream: number;
  ordinal: number;
  added_at: string;
};

export type UserSettingRow = {
  user_id: string;
  key: string;
  value: string;
};

export type GuildSettingRow = {
  guild_id: string;
  key: string;
  value: string;
};

export type RecommendationEventType =
  | "queue_add_manual"
  | "queue_add_autoplay"
  | "play_start"
  | "play_complete"
  | "skip_explicit"
  | "skip_early"
  | "queue_remove"
  | "like"
  | "unlike"
  | "playlist_add"
  | "autoplay_accept"
  | "autoplay_reject";

export type RecommendationEventInput = {
  type: RecommendationEventType;
  userId?: string | null;
  guildId?: string | null;
  sessionId?: string | null;
  source?: "manual" | "autoplay" | null;
  track: TrackSummary;
  previousTrack?: TrackSummary | null;
  positionMs?: number | null;
  metadata?: Record<string, string | number | boolean | null> | null;
};

export type RecommendationEventRow = {
  id: number;
  user_id: string | null;
  guild_id: string | null;
  session_id: string | null;
  source: string | null;
  event_type: RecommendationEventType;
  track_key: string;
  identifier: string | null;
  normalized_title: string;
  normalized_author: string;
  primary_artist: string;
  title: string;
  author: string;
  uri: string | null;
  artwork_url: string | null;
  duration_ms: number;
  source_name: string | null;
  is_stream: number;
  encoded_track: string;
  previous_track_key: string | null;
  previous_primary_artist: string | null;
  position_ms: number | null;
  metadata_json: string | null;
  created_at: string;
};

type TrackTransitionRow = {
  user_id: string | null;
  guild_id: string | null;
  from_track_key: string;
  to_track_key: string;
  play_count: number;
  complete_count: number;
  early_skip_count: number;
  updated_at: string;
};

type ArtistTransitionRow = {
  user_id: string | null;
  guild_id: string | null;
  from_artist_key: string;
  to_artist_key: string;
  play_count: number;
  complete_count: number;
  early_skip_count: number;
  updated_at: string;
};

type TrackAffinityRow = {
  user_id: string;
  track_key: string;
  score: number;
  queue_adds: number;
  play_starts: number;
  completes: number;
  skips: number;
  likes: number;
  playlist_adds: number;
  updated_at: string;
};

type ArtistAffinityRow = {
  user_id: string;
  artist_key: string;
  score: number;
  play_starts: number;
  completes: number;
  skips: number;
  likes: number;
  updated_at: string;
};

type GuildTrackAffinityRow = {
  guild_id: string;
  track_key: string;
  score: number;
  play_starts: number;
  completes: number;
  skips: number;
  updated_at: string;
};

type AutoplayRejectMemoryRow = {
  user_id: string;
  guild_id: string;
  track_key: string;
  normalized_title: string;
  primary_artist: string;
  reject_count: number;
  updated_at: string;
};

export type TrackVectorRow = {
  track_key: string;
  identifier: string | null;
  encoded_track: string;
  title: string;
  author: string;
  uri: string | null;
  artwork_url: string | null;
  duration_ms: number;
  source_name: string | null;
  is_stream: number;
  normalized_title: string;
  normalized_author: string;
  primary_artist: string;
  album_name: string | null;
  vector_json: string;
  updated_at: string;
};

type TasteVectorRow = {
  vector_json: string;
  updated_at: string;
};

export type RecommendationTrackAffinity = {
  trackKey: string;
  score: number;
  queueAdds: number;
  playStarts: number;
  completes: number;
  skips: number;
  likes: number;
  playlistAdds: number;
  updatedAt: string;
  track: TrackSummary | null;
};

export type RecommendationArtistAffinity = {
  artistKey: string;
  score: number;
  playStarts: number;
  completes: number;
  skips: number;
  likes: number;
  updatedAt: string;
};

export type RecommendationTrackTransition = {
  trackKey: string;
  playCount: number;
  completeCount: number;
  earlySkipCount: number;
  weight: number;
  updatedAt: string;
  track: TrackSummary | null;
};

export type RecommendationArtistTransition = {
  artistKey: string;
  playCount: number;
  completeCount: number;
  earlySkipCount: number;
  weight: number;
  updatedAt: string;
};

export type RecommendationRejectMemory = {
  trackKey: string;
  normalizedTitle: string;
  primaryArtist: string;
  rejectCount: number;
  updatedAt: string;
};

export type TrackVectorDocument = {
  trackKey: string;
  track: TrackSummary;
  normalizedTitle: string;
  normalizedAuthor: string;
  primaryArtist: string;
  albumName: string | null;
  vector: number[];
  updatedAt: string;
};

// ── Helpers ────────────────────────────────────────────────────────────
function rowToTrack(row: LikedTrackRow | HistoryTrackRow | PlaylistItemRow): TrackSummary {
  return {
    encodedTrack: row.encoded_track,
    identifier: row.identifier,
    title: row.title,
    author: row.author,
    durationMs: row.duration_ms,
    uri: row.uri,
    artworkUrl: row.artwork_url,
    sourceName: row.source_name,
    isStream: Boolean(row.is_stream),
  };
}

export function normalizeRecommendationValue(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function normalizeRecommendationTitle(value: string | null | undefined): string {
  if (typeof value !== "string") {
    return "";
  }

  return value
    .replace(/\[[^\]]*]/g, " ")
    .replace(/\([^\)]*\)/g, " ")
    .replace(/^(?:the\s+)?making\s+of\s+/i, "")
    .replace(/^introduction\s+by\s+/i, "")
    .replace(/\b(?:remaster(?:ed)?(?:\s+\d{4})?|live|version|edit|mono|stereo|karaoke|instrumental|deluxe|explicit|clean|acoustic|solo|remix|flip|mix)\b/gi, " ")
    .replace(/[|/:;,_\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function extractPrimaryArtist(author: string | null | undefined): string {
  const source = typeof author === "string" ? author.trim() : "";
  if (!source) {
    return "unknown";
  }

  return source
    .split(/,|&|feat\.?|featuring|with/gi)[0]
    ?.trim()
    .toLowerCase() || "unknown";
}

export function buildRecommendationTrackKey(track: TrackSummary): string {
  const identifier = normalizeRecommendationValue(track.identifier);
  if (identifier) {
    return `id:${identifier}`;
  }

  const uri = normalizeRecommendationValue(track.uri);
  if (uri) {
    return `uri:${uri}`;
  }

  const title = normalizeRecommendationTitle(track.title);
  const author = normalizeRecommendationValue(track.author);
  return `meta:${title}|${author}|${Math.max(0, Math.round(track.durationMs || 0))}`;
}

export function computeAffinityDelta(eventType: RecommendationEventType): number {
  switch (eventType) {
    case "queue_add_manual":
      return 0.25;
    case "queue_add_autoplay":
      return 0.15;
    case "play_start":
      return 0.6;
    case "play_complete":
      return 2.75;
    case "skip_explicit":
      return -1.8;
    case "skip_early":
      return -3.8;
    case "queue_remove":
      return -0.75;
    case "like":
      return 4;
    case "unlike":
      return -4;
    case "playlist_add":
      return 3;
    case "autoplay_accept":
      return 1.5;
    case "autoplay_reject":
      return -2.5;
    default:
      return 0;
  }
}

export function parseVectorJson(value: string | null | undefined): number[] {
  if (!value) {
    return [];
  }

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map((entry) => Number(entry) || 0) : [];
  } catch {
    return [];
  }
}

function normalizeScopeValue(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

// ── LibraryStore ───────────────────────────────────────────────────────
export class LibraryStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
  }

  initialize(): void {
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS liked_tracks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        encoded_track TEXT NOT NULL,
        identifier TEXT,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        uri TEXT,
        artwork_url TEXT,
        duration_ms INTEGER NOT NULL,
        source_name TEXT,
        is_stream INTEGER NOT NULL DEFAULT 0,
        added_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS history_tracks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        guild_id TEXT NOT NULL,
        encoded_track TEXT NOT NULL,
        identifier TEXT,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        uri TEXT,
        artwork_url TEXT,
        duration_ms INTEGER NOT NULL,
        source_name TEXT,
        is_stream INTEGER NOT NULL DEFAULT 0,
        played_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS playlists (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS playlist_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        playlist_id INTEGER NOT NULL,
        encoded_track TEXT NOT NULL,
        identifier TEXT,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        uri TEXT,
        artwork_url TEXT,
        duration_ms INTEGER NOT NULL,
        source_name TEXT,
        is_stream INTEGER NOT NULL DEFAULT 0,
        ordinal INTEGER NOT NULL DEFAULT 0,
        added_at TEXT NOT NULL,
        FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS user_settings (
        user_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (user_id, key)
      );

      CREATE TABLE IF NOT EXISTS guild_settings (
        guild_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (guild_id, key)
      );

      CREATE TABLE IF NOT EXISTS recommendation_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT,
        guild_id TEXT,
        session_id TEXT,
        source TEXT,
        event_type TEXT NOT NULL,
        track_key TEXT NOT NULL,
        identifier TEXT,
        normalized_title TEXT NOT NULL,
        normalized_author TEXT NOT NULL,
        primary_artist TEXT NOT NULL,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        uri TEXT,
        artwork_url TEXT,
        duration_ms INTEGER NOT NULL,
        source_name TEXT,
        is_stream INTEGER NOT NULL DEFAULT 0,
        encoded_track TEXT NOT NULL,
        previous_track_key TEXT,
        previous_primary_artist TEXT,
        position_ms INTEGER,
        metadata_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS track_transition_stats (
        user_id TEXT,
        guild_id TEXT,
        from_track_key TEXT NOT NULL,
        to_track_key TEXT NOT NULL,
        play_count INTEGER NOT NULL DEFAULT 0,
        complete_count INTEGER NOT NULL DEFAULT 0,
        early_skip_count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, guild_id, from_track_key, to_track_key)
      );

      CREATE TABLE IF NOT EXISTS artist_transition_stats (
        user_id TEXT,
        guild_id TEXT,
        from_artist_key TEXT NOT NULL,
        to_artist_key TEXT NOT NULL,
        play_count INTEGER NOT NULL DEFAULT 0,
        complete_count INTEGER NOT NULL DEFAULT 0,
        early_skip_count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, guild_id, from_artist_key, to_artist_key)
      );

      CREATE TABLE IF NOT EXISTS user_track_affinity (
        user_id TEXT NOT NULL,
        track_key TEXT NOT NULL,
        score REAL NOT NULL DEFAULT 0,
        queue_adds INTEGER NOT NULL DEFAULT 0,
        play_starts INTEGER NOT NULL DEFAULT 0,
        completes INTEGER NOT NULL DEFAULT 0,
        skips INTEGER NOT NULL DEFAULT 0,
        likes INTEGER NOT NULL DEFAULT 0,
        playlist_adds INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, track_key)
      );

      CREATE TABLE IF NOT EXISTS user_artist_affinity (
        user_id TEXT NOT NULL,
        artist_key TEXT NOT NULL,
        score REAL NOT NULL DEFAULT 0,
        play_starts INTEGER NOT NULL DEFAULT 0,
        completes INTEGER NOT NULL DEFAULT 0,
        skips INTEGER NOT NULL DEFAULT 0,
        likes INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, artist_key)
      );

      CREATE TABLE IF NOT EXISTS guild_track_affinity (
        guild_id TEXT NOT NULL,
        track_key TEXT NOT NULL,
        score REAL NOT NULL DEFAULT 0,
        play_starts INTEGER NOT NULL DEFAULT 0,
        completes INTEGER NOT NULL DEFAULT 0,
        skips INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (guild_id, track_key)
      );

      CREATE TABLE IF NOT EXISTS autoplay_reject_memory (
        user_id TEXT NOT NULL,
        guild_id TEXT NOT NULL,
        track_key TEXT NOT NULL,
        normalized_title TEXT NOT NULL,
        primary_artist TEXT NOT NULL,
        reject_count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, guild_id, track_key)
      );

      CREATE TABLE IF NOT EXISTS track_vectors (
        track_key TEXT PRIMARY KEY,
        identifier TEXT,
        encoded_track TEXT NOT NULL,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        uri TEXT,
        artwork_url TEXT,
        duration_ms INTEGER NOT NULL,
        source_name TEXT,
        is_stream INTEGER NOT NULL DEFAULT 0,
        normalized_title TEXT NOT NULL,
        normalized_author TEXT NOT NULL,
        primary_artist TEXT NOT NULL,
        album_name TEXT,
        vector_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_taste_vectors (
        user_id TEXT PRIMARY KEY,
        vector_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS guild_taste_vectors (
        guild_id TEXT PRIMARY KEY,
        vector_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_liked_user ON liked_tracks(user_id);
      CREATE INDEX IF NOT EXISTS idx_history_user ON history_tracks(user_id);
      CREATE INDEX IF NOT EXISTS idx_playlists_user ON playlists(user_id);
      CREATE INDEX IF NOT EXISTS idx_recommendation_events_user ON recommendation_events(user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_recommendation_events_guild ON recommendation_events(guild_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_recommendation_events_track ON recommendation_events(track_key, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_track_transition_from ON track_transition_stats(from_track_key, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_artist_transition_from ON artist_transition_stats(from_artist_key, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_user_track_affinity_score ON user_track_affinity(user_id, score DESC);
      CREATE INDEX IF NOT EXISTS idx_user_artist_affinity_score ON user_artist_affinity(user_id, score DESC);
      CREATE INDEX IF NOT EXISTS idx_guild_track_affinity_score ON guild_track_affinity(guild_id, score DESC);
    `);

    this.db.exec(`
      DELETE FROM liked_tracks
      WHERE identifier IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM liked_tracks AS newer
          WHERE newer.user_id = liked_tracks.user_id
            AND newer.identifier = liked_tracks.identifier
            AND (
              newer.added_at > liked_tracks.added_at
              OR (newer.added_at = liked_tracks.added_at AND newer.id > liked_tracks.id)
            )
        );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_liked_user_identifier_unique
      ON liked_tracks(user_id, identifier)
      WHERE identifier IS NOT NULL;
    `);
  }

  // ── Liked Tracks ───────────────────────────────────────────────────
  getLikedTracks(userId: string): { id: number; track: TrackSummary; addedAt: string }[] {
    const rows = this.db
      .prepare("SELECT * FROM liked_tracks WHERE user_id = ? ORDER BY added_at DESC, id DESC")
      .all(userId) as LikedTrackRow[];

    return rows.map((row) => ({ id: row.id, track: rowToTrack(row), addedAt: row.added_at }));
  }

  isTrackLiked(userId: string, identifier: string): boolean {
    const row = this.db
      .prepare("SELECT id FROM liked_tracks WHERE user_id = ? AND identifier = ? LIMIT 1")
      .get(userId, identifier) as { id: number } | undefined;

    return Boolean(row);
  }

  addLikedTrack(userId: string, track: TrackSummary): { id: number; alreadyLiked: boolean } {
    const identifier = track.identifier ?? track.encodedTrack;
    const existing = this.db
      .prepare("SELECT id FROM liked_tracks WHERE user_id = ? AND identifier = ? ORDER BY added_at DESC, id DESC LIMIT 1")
      .get(userId, identifier) as { id: number } | undefined;

    if (existing) {
      return { id: existing.id, alreadyLiked: true };
    }

    const result = this.db
      .prepare(`
        INSERT INTO liked_tracks (user_id, encoded_track, identifier, title, author, uri, artwork_url, duration_ms, source_name, is_stream, added_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        userId,
        track.encodedTrack,
        identifier,
        track.title,
        track.author,
        track.uri,
        track.artworkUrl,
        track.durationMs,
        track.sourceName,
        Number(track.isStream),
        new Date().toISOString(),
      );

    this.recordRecommendationEvent({
      type: "like",
      userId,
      source: track.queueSource ?? "manual",
      track,
    });

    return { id: Number(result.lastInsertRowid), alreadyLiked: false };
  }

  removeLikedTrack(userId: string, likedId: number): boolean {
    const result = this.db
      .prepare("DELETE FROM liked_tracks WHERE id = ? AND user_id = ?")
      .run(likedId, userId);

    return result.changes > 0;
  }

  removeLikedTrackByIdentifier(userId: string, identifier: string): boolean {
    const row = this.db
      .prepare("SELECT * FROM liked_tracks WHERE user_id = ? AND identifier = ? ORDER BY added_at DESC, id DESC LIMIT 1")
      .get(userId, identifier) as LikedTrackRow | undefined;
    const result = this.db
      .prepare("DELETE FROM liked_tracks WHERE user_id = ? AND identifier = ?")
      .run(userId, identifier);

    if (result.changes > 0 && row) {
      this.recordRecommendationEvent({
        type: "unlike",
        userId,
        source: "manual",
        track: rowToTrack(row),
      });
    }

    return result.changes > 0;
  }

  // ── History ────────────────────────────────────────────────────────
  getHistory(userId: string, limit = 50): { id: number; track: TrackSummary; guildId: string; playedAt: string }[] {
    const rows = this.db
      .prepare("SELECT * FROM history_tracks WHERE user_id = ? ORDER BY played_at DESC LIMIT ?")
      .all(userId, limit) as HistoryTrackRow[];

    return rows.map((row) => ({
      id: row.id,
      track: rowToTrack(row),
      guildId: row.guild_id,
      playedAt: row.played_at,
    }));
  }

  addHistoryTrack(userId: string, guildId: string, track: TrackSummary): void {
    this.db
      .prepare(`
        INSERT INTO history_tracks (user_id, guild_id, encoded_track, identifier, title, author, uri, artwork_url, duration_ms, source_name, is_stream, played_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        userId,
        guildId,
        track.encodedTrack,
        track.identifier,
        track.title,
        track.author,
        track.uri,
        track.artworkUrl,
        track.durationMs,
        track.sourceName,
        Number(track.isStream),
        new Date().toISOString(),
      );
  }

  // ── Playlists ──────────────────────────────────────────────────────
  getPlaylists(userId: string): PlaylistRow[] {
    return this.db
      .prepare("SELECT * FROM playlists WHERE user_id = ? ORDER BY created_at DESC")
      .all(userId) as PlaylistRow[];
  }

  createPlaylist(userId: string, name: string): number {
    const result = this.db
      .prepare("INSERT INTO playlists (user_id, name, created_at) VALUES (?, ?, ?)")
      .run(userId, name, new Date().toISOString());

    return Number(result.lastInsertRowid);
  }

  deletePlaylist(userId: string, playlistId: number): boolean {
    const result = this.db
      .prepare("DELETE FROM playlists WHERE id = ? AND user_id = ?")
      .run(playlistId, userId);

    return result.changes > 0;
  }

  getPlaylistTracks(userId: string, playlistId: number): { id: number; track: TrackSummary; addedAt: string }[] {
    // Verify ownership
    const playlist = this.db
      .prepare("SELECT id FROM playlists WHERE id = ? AND user_id = ?")
      .get(playlistId, userId) as { id: number } | undefined;

    if (!playlist) return [];

    const rows = this.db
      .prepare("SELECT * FROM playlist_items WHERE playlist_id = ? ORDER BY ordinal ASC, id ASC")
      .all(playlistId) as PlaylistItemRow[];

    return rows.map((row) => ({ id: row.id, track: rowToTrack(row), addedAt: row.added_at }));
  }

  addTrackToPlaylist(userId: string, playlistId: number, track: TrackSummary): number | null {
    // Verify ownership
    const playlist = this.db
      .prepare("SELECT id FROM playlists WHERE id = ? AND user_id = ?")
      .get(playlistId, userId) as { id: number } | undefined;

    if (!playlist) return null;

    // Get next ordinal
    const maxRow = this.db
      .prepare("SELECT COALESCE(MAX(ordinal), -1) AS max_ord FROM playlist_items WHERE playlist_id = ?")
      .get(playlistId) as { max_ord: number };

    const result = this.db
      .prepare(`
        INSERT INTO playlist_items (playlist_id, encoded_track, identifier, title, author, uri, artwork_url, duration_ms, source_name, is_stream, ordinal, added_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        playlistId,
        track.encodedTrack,
        track.identifier,
        track.title,
        track.author,
        track.uri,
        track.artworkUrl,
        track.durationMs,
        track.sourceName,
        Number(track.isStream),
        maxRow.max_ord + 1,
        new Date().toISOString(),
      );

    this.recordRecommendationEvent({
      type: "playlist_add",
      userId,
      source: track.queueSource ?? "manual",
      track,
      metadata: {
        playlistId,
      },
    });

    return Number(result.lastInsertRowid);
  }

  removeTrackFromPlaylist(userId: string, playlistId: number, itemId: number): boolean {
    // Verify ownership
    const playlist = this.db
      .prepare("SELECT id FROM playlists WHERE id = ? AND user_id = ?")
      .get(playlistId, userId) as { id: number } | undefined;

    if (!playlist) return false;

    const result = this.db
      .prepare("DELETE FROM playlist_items WHERE id = ? AND playlist_id = ?")
      .run(itemId, playlistId);

    return result.changes > 0;
  }

  // ── User Settings ──────────────────────────────────────────────────
  getSettings(userId: string): Record<string, string> {
    const rows = this.db
      .prepare("SELECT key, value FROM user_settings WHERE user_id = ?")
      .all(userId) as UserSettingRow[];

    const settings: Record<string, string> = {};
    for (const row of rows) {
      settings[row.key] = row.value;
    }
    return settings;
  }

  setSetting(userId: string, key: string, value: string): void {
    this.db
      .prepare(`
        INSERT INTO user_settings (user_id, key, value) VALUES (?, ?, ?)
        ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value
      `)
      .run(userId, key, value);
  }

  // ── Guild Settings ─────────────────────────────────────────────────
  getGuildSettings(guildId: string): Record<string, string> {
    const rows = this.db
      .prepare("SELECT key, value FROM guild_settings WHERE guild_id = ?")
      .all(guildId) as GuildSettingRow[];

    const settings: Record<string, string> = {};
    for (const row of rows) {
      settings[row.key] = row.value;
    }
    return settings;
  }

  setGuildSetting(guildId: string, key: string, value: string): void {
    this.db
      .prepare(`
        INSERT INTO guild_settings (guild_id, key, value) VALUES (?, ?, ?)
        ON CONFLICT(guild_id, key) DO UPDATE SET value = excluded.value
      `)
      .run(guildId, key, value);
  }

  // ── Home Recommendations ────────────────────────────────────────────

  /** "Jump Back In" – recent unique tracks the user listened to */
  getRecentUniqueHistory(userId: string, limit = 12): { track: TrackSummary; playedAt: string }[] {
    const rows = this.db
      .prepare(`
        SELECT * FROM history_tracks
        WHERE user_id = ? AND id IN (
          SELECT MAX(id) FROM history_tracks
          WHERE user_id = ?
          GROUP BY identifier
        )
        ORDER BY played_at DESC
        LIMIT ?
      `)
      .all(userId, userId, limit) as HistoryTrackRow[];

    return rows.map((row) => ({
      track: rowToTrack(row),
      playedAt: row.played_at,
    }));
  }

  /** "On Heavy Rotation" – most-played tracks in the last 30 days */
  getTopTracks(userId: string, limit = 12): { track: TrackSummary; playCount: number }[] {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const rows = this.db
      .prepare(`
        SELECT *, COUNT(*) AS play_count FROM history_tracks
        WHERE user_id = ? AND played_at >= ?
        GROUP BY identifier
        ORDER BY play_count DESC
        LIMIT ?
      `)
      .all(userId, thirtyDaysAgo, limit) as (HistoryTrackRow & { play_count: number })[];

    return rows.map((row) => ({
      track: rowToTrack(row),
      playCount: row.play_count,
    }));
  }

  /** "Rediscover Favorites" – liked tracks not played in the past 7 days */
  getRediscoverTracks(userId: string, limit = 12): { track: TrackSummary }[] {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const rows = this.db
      .prepare(`
        SELECT l.* FROM liked_tracks l
        WHERE l.user_id = ?
          AND NOT EXISTS (
            SELECT 1 FROM history_tracks h
            WHERE h.user_id = l.user_id
              AND h.identifier = l.identifier
              AND h.played_at >= ?
          )
        ORDER BY RANDOM()
        LIMIT ?
      `)
      .all(userId, sevenDaysAgo, limit) as LikedTrackRow[];

    return rows.map((row) => ({
      track: rowToTrack(row),
    }));
  }

  /** "Server Trending" – popular tracks in a guild by OTHER users */
  getServerTrending(userId: string, guildId: string, limit = 12): { track: TrackSummary; playCount: number }[] {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const rows = this.db
      .prepare(`
        SELECT *, COUNT(*) AS play_count FROM history_tracks
        WHERE guild_id = ? AND user_id != ? AND played_at >= ?
        GROUP BY identifier
        ORDER BY play_count DESC
        LIMIT ?
      `)
      .all(guildId, userId, sevenDaysAgo, limit) as (HistoryTrackRow & { play_count: number })[];

    return rows.map((row) => ({
      track: rowToTrack(row),
      playCount: row.play_count,
    }));
  }

  recordRecommendationEvent(input: RecommendationEventInput): void {
    const now = new Date().toISOString();
    const track = { ...input.track };
    const trackKey = buildRecommendationTrackKey(track);
    const previousTrackKey = input.previousTrack ? buildRecommendationTrackKey(input.previousTrack) : null;
    const primaryArtist = extractPrimaryArtist(track.author);
    const previousPrimaryArtist = input.previousTrack ? extractPrimaryArtist(input.previousTrack.author) : null;
    const metadataJson = input.metadata ? JSON.stringify(input.metadata) : null;
    const source = input.source ?? track.queueSource ?? null;

    this.withTransaction(() => {
      this.db
        .prepare(`
          INSERT INTO recommendation_events (
            user_id,
            guild_id,
            session_id,
            source,
            event_type,
            track_key,
            identifier,
            normalized_title,
            normalized_author,
            primary_artist,
            title,
            author,
            uri,
            artwork_url,
            duration_ms,
            source_name,
            is_stream,
            encoded_track,
            previous_track_key,
            previous_primary_artist,
            position_ms,
            metadata_json,
            created_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          input.userId ?? null,
          input.guildId ?? null,
          input.sessionId ?? null,
          source,
          input.type,
          trackKey,
          track.identifier,
          normalizeRecommendationTitle(track.title),
          normalizeRecommendationValue(track.author),
          primaryArtist,
          track.title,
          track.author,
          track.uri,
          track.artworkUrl,
          Math.max(0, Math.round(track.durationMs || 0)),
          track.sourceName,
          Number(track.isStream),
          track.encodedTrack,
          previousTrackKey,
          previousPrimaryArtist,
          input.positionMs == null ? null : Math.max(0, Math.round(input.positionMs)),
          metadataJson,
          now,
        );

      this.upsertTrackVector(track, {
        albumName: typeof input.metadata?.albumName === "string" ? input.metadata.albumName : null,
        updatedAt: now,
      });

      if (input.userId) {
        this.applyUserTrackAffinity(input.userId, trackKey, input.type, now);
        this.applyUserArtistAffinity(input.userId, primaryArtist, input.type, now);
        this.refreshUserTasteVector(input.userId, now);
      }

      if (input.guildId) {
        this.applyGuildTrackAffinity(input.guildId, trackKey, input.type, now);
        this.refreshGuildTasteVector(input.guildId, now);
      }

      this.applyTransitionUpdates(
        {
          userId: input.userId ?? null,
          guildId: input.guildId ?? null,
          previousTrackKey,
          previousPrimaryArtist,
          trackKey,
          primaryArtist,
          eventType: input.type,
        },
        now,
      );

      this.applyRejectMemory(
        {
          userId: input.userId ?? null,
          guildId: input.guildId ?? null,
          trackKey,
          normalizedTitle: normalizeRecommendationTitle(track.title),
          primaryArtist,
          source,
          eventType: input.type,
        },
        now,
      );
    });
  }

  getRecentRecommendationEvents(options: {
    userId?: string | null;
    guildId?: string | null;
    limit?: number;
    types?: RecommendationEventType[];
  } = {}): RecommendationEventRow[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (options.userId) {
      clauses.push("user_id = ?");
      params.push(options.userId);
    }

    if (options.guildId) {
      clauses.push("guild_id = ?");
      params.push(options.guildId);
    }

    if (options.types?.length) {
      clauses.push(`event_type IN (${options.types.map(() => "?").join(", ")})`);
      params.push(...options.types);
    }

    const whereClause = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(500, Math.round(options.limit ?? 100)));

    return this.db
      .prepare(`
        SELECT *
        FROM recommendation_events
        ${whereClause}
        ORDER BY created_at DESC, id DESC
        LIMIT ?
      `)
      .all(...params, limit) as RecommendationEventRow[];
  }

  getRecommendationTrack(trackKey: string): TrackSummary | null {
    const normalizedTrackKey = trackKey.trim();
    if (!normalizedTrackKey) {
      return null;
    }

    const vectorRow = this.db
      .prepare("SELECT * FROM track_vectors WHERE track_key = ? LIMIT 1")
      .get(normalizedTrackKey) as TrackVectorRow | undefined;

    if (vectorRow) {
      return this.trackVectorRowToDocument(vectorRow).track;
    }

    const eventRow = this.db
      .prepare(`
        SELECT *
        FROM recommendation_events
        WHERE track_key = ?
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      `)
      .get(normalizedTrackKey) as RecommendationEventRow | undefined;

    if (!eventRow) {
      return null;
    }

    return {
      encodedTrack: eventRow.encoded_track,
      identifier: eventRow.identifier,
      title: eventRow.title,
      author: eventRow.author,
      durationMs: eventRow.duration_ms,
      uri: eventRow.uri,
      artworkUrl: eventRow.artwork_url,
      sourceName: eventRow.source_name,
      isStream: Boolean(eventRow.is_stream),
    };
  }

  getTopUserTrackAffinities(userId: string, limit = 20): RecommendationTrackAffinity[] {
    const rows = this.db
      .prepare(`
        SELECT *
        FROM user_track_affinity
        WHERE user_id = ?
        ORDER BY score DESC, updated_at DESC
        LIMIT ?
      `)
      .all(userId, Math.max(1, Math.min(250, Math.round(limit)))) as TrackAffinityRow[];

    return rows.map((row) => ({
      trackKey: row.track_key,
      score: row.score,
      queueAdds: row.queue_adds,
      playStarts: row.play_starts,
      completes: row.completes,
      skips: row.skips,
      likes: row.likes,
      playlistAdds: row.playlist_adds,
      updatedAt: row.updated_at,
      track: this.getRecommendationTrack(row.track_key),
    }));
  }

  getTopUserArtistAffinities(userId: string, limit = 20): RecommendationArtistAffinity[] {
    const rows = this.db
      .prepare(`
        SELECT *
        FROM user_artist_affinity
        WHERE user_id = ?
        ORDER BY score DESC, updated_at DESC
        LIMIT ?
      `)
      .all(userId, Math.max(1, Math.min(250, Math.round(limit)))) as ArtistAffinityRow[];

    return rows.map((row) => ({
      artistKey: row.artist_key,
      score: row.score,
      playStarts: row.play_starts,
      completes: row.completes,
      skips: row.skips,
      likes: row.likes,
      updatedAt: row.updated_at,
    }));
  }

  getTopGuildTrackAffinities(guildId: string, limit = 20): RecommendationTrackAffinity[] {
    const rows = this.db
      .prepare(`
        SELECT *
        FROM guild_track_affinity
        WHERE guild_id = ?
        ORDER BY score DESC, updated_at DESC
        LIMIT ?
      `)
      .all(guildId, Math.max(1, Math.min(250, Math.round(limit)))) as GuildTrackAffinityRow[];

    return rows.map((row) => ({
      trackKey: row.track_key,
      score: row.score,
      queueAdds: 0,
      playStarts: row.play_starts,
      completes: row.completes,
      skips: row.skips,
      likes: 0,
      playlistAdds: 0,
      updatedAt: row.updated_at,
      track: this.getRecommendationTrack(row.track_key),
    }));
  }

  getTrackTransitions(options: {
    fromTrackKey: string;
    userId?: string | null;
    guildId?: string | null;
    limit?: number;
  }): RecommendationTrackTransition[] {
    const rows = this.db
      .prepare(`
        SELECT *
        FROM track_transition_stats
        WHERE user_id = ? AND guild_id = ? AND from_track_key = ?
        ORDER BY (complete_count * 2.0 + play_count - early_skip_count * 2.0) DESC, updated_at DESC
        LIMIT ?
      `)
      .all(
        normalizeScopeValue(options.userId),
        normalizeScopeValue(options.guildId),
        options.fromTrackKey,
        Math.max(1, Math.min(250, Math.round(options.limit ?? 20))),
      ) as TrackTransitionRow[];

    return rows.map((row) => ({
      trackKey: row.to_track_key,
      playCount: row.play_count,
      completeCount: row.complete_count,
      earlySkipCount: row.early_skip_count,
      weight: row.complete_count * 2 + row.play_count - row.early_skip_count * 2,
      updatedAt: row.updated_at,
      track: this.getRecommendationTrack(row.to_track_key),
    }));
  }

  getArtistTransitions(options: {
    fromArtistKey: string;
    userId?: string | null;
    guildId?: string | null;
    limit?: number;
  }): RecommendationArtistTransition[] {
    const rows = this.db
      .prepare(`
        SELECT *
        FROM artist_transition_stats
        WHERE user_id = ? AND guild_id = ? AND from_artist_key = ?
        ORDER BY (complete_count * 2.0 + play_count - early_skip_count * 2.0) DESC, updated_at DESC
        LIMIT ?
      `)
      .all(
        normalizeScopeValue(options.userId),
        normalizeScopeValue(options.guildId),
        options.fromArtistKey,
        Math.max(1, Math.min(250, Math.round(options.limit ?? 20))),
      ) as ArtistTransitionRow[];

    return rows.map((row) => ({
      artistKey: row.to_artist_key,
      playCount: row.play_count,
      completeCount: row.complete_count,
      earlySkipCount: row.early_skip_count,
      weight: row.complete_count * 2 + row.play_count - row.early_skip_count * 2,
      updatedAt: row.updated_at,
    }));
  }

  getAutoplayRejectMemory(userId: string, guildId: string, limit = 200): RecommendationRejectMemory[] {
    const rows = this.db
      .prepare(`
        SELECT *
        FROM autoplay_reject_memory
        WHERE user_id = ? AND guild_id = ?
        ORDER BY reject_count DESC, updated_at DESC
        LIMIT ?
      `)
      .all(
        normalizeScopeValue(userId),
        normalizeScopeValue(guildId),
        Math.max(1, Math.min(500, Math.round(limit))),
      ) as AutoplayRejectMemoryRow[];

    return rows.map((row) => ({
      trackKey: row.track_key,
      normalizedTitle: row.normalized_title,
      primaryArtist: row.primary_artist,
      rejectCount: row.reject_count,
      updatedAt: row.updated_at,
    }));
  }

  getAllPlaylistTracks(
    userId: string,
    limit = 100,
  ): Array<{ playlistId: number; playlistName: string; itemId: number; track: TrackSummary; addedAt: string }> {
    const rows = this.db
      .prepare(`
        SELECT
          p.id AS playlist_id,
          p.name AS playlist_name,
          i.id AS item_id,
          i.encoded_track,
          i.identifier,
          i.title,
          i.author,
          i.uri,
          i.artwork_url,
          i.duration_ms,
          i.source_name,
          i.is_stream,
          i.added_at
        FROM playlist_items i
        INNER JOIN playlists p ON p.id = i.playlist_id
        WHERE p.user_id = ?
        ORDER BY i.added_at DESC, i.id DESC
        LIMIT ?
      `)
      .all(userId, Math.max(1, Math.min(500, Math.round(limit)))) as Array<
        PlaylistItemRow & {
          playlist_id: number;
          playlist_name: string;
          item_id: number;
        }
      >;

    return rows.map((row) => ({
      playlistId: row.playlist_id,
      playlistName: row.playlist_name,
      itemId: row.item_id,
      track: rowToTrack(row),
      addedAt: row.added_at,
    }));
  }

  getTrackVector(trackKey: string): TrackVectorDocument | null {
    const row = this.db
      .prepare("SELECT * FROM track_vectors WHERE track_key = ? LIMIT 1")
      .get(trackKey) as TrackVectorRow | undefined;

    return row ? this.trackVectorRowToDocument(row) : null;
  }

  listTrackVectors(limit = 500): TrackVectorDocument[] {
    const rows = this.db
      .prepare(`
        SELECT *
        FROM track_vectors
        ORDER BY updated_at DESC
        LIMIT ?
      `)
      .all(Math.max(1, Math.min(2_000, Math.round(limit)))) as TrackVectorRow[];

    return rows.map((row) => this.trackVectorRowToDocument(row));
  }

  getUserTasteVector(userId: string): { vector: number[]; updatedAt: string } | null {
    const row = this.db
      .prepare("SELECT * FROM user_taste_vectors WHERE user_id = ? LIMIT 1")
      .get(userId) as TasteVectorRow | undefined;

    return row
      ? {
          vector: parseVectorJson(row.vector_json),
          updatedAt: row.updated_at,
        }
      : null;
  }

  getGuildTasteVector(guildId: string): { vector: number[]; updatedAt: string } | null {
    const row = this.db
      .prepare("SELECT * FROM guild_taste_vectors WHERE guild_id = ? LIMIT 1")
      .get(guildId) as TasteVectorRow | undefined;

    return row
      ? {
          vector: parseVectorJson(row.vector_json),
          updatedAt: row.updated_at,
        }
      : null;
  }

  private withTransaction(operation: () => void): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      operation();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private applyUserTrackAffinity(
    userId: string,
    trackKey: string,
    eventType: RecommendationEventType,
    updatedAt: string,
  ): void {
    const delta = computeAffinityDelta(eventType);
    this.db
      .prepare(`
        INSERT INTO user_track_affinity (
          user_id,
          track_key,
          score,
          queue_adds,
          play_starts,
          completes,
          skips,
          likes,
          playlist_adds,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, track_key) DO UPDATE SET
          score = user_track_affinity.score + excluded.score,
          queue_adds = user_track_affinity.queue_adds + excluded.queue_adds,
          play_starts = user_track_affinity.play_starts + excluded.play_starts,
          completes = user_track_affinity.completes + excluded.completes,
          skips = user_track_affinity.skips + excluded.skips,
          likes = user_track_affinity.likes + excluded.likes,
          playlist_adds = user_track_affinity.playlist_adds + excluded.playlist_adds,
          updated_at = excluded.updated_at
      `)
      .run(
        userId,
        trackKey,
        delta,
        Number(eventType === "queue_add_manual" || eventType === "queue_add_autoplay"),
        Number(eventType === "play_start"),
        Number(eventType === "play_complete" || eventType === "autoplay_accept"),
        Number(eventType === "skip_explicit" || eventType === "skip_early" || eventType === "autoplay_reject"),
        Number(eventType === "like"),
        Number(eventType === "playlist_add"),
        updatedAt,
      );
  }

  private applyUserArtistAffinity(
    userId: string,
    artistKey: string,
    eventType: RecommendationEventType,
    updatedAt: string,
  ): void {
    this.db
      .prepare(`
        INSERT INTO user_artist_affinity (
          user_id,
          artist_key,
          score,
          play_starts,
          completes,
          skips,
          likes,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, artist_key) DO UPDATE SET
          score = user_artist_affinity.score + excluded.score,
          play_starts = user_artist_affinity.play_starts + excluded.play_starts,
          completes = user_artist_affinity.completes + excluded.completes,
          skips = user_artist_affinity.skips + excluded.skips,
          likes = user_artist_affinity.likes + excluded.likes,
          updated_at = excluded.updated_at
      `)
      .run(
        userId,
        artistKey,
        computeAffinityDelta(eventType),
        Number(eventType === "play_start"),
        Number(eventType === "play_complete" || eventType === "autoplay_accept"),
        Number(eventType === "skip_explicit" || eventType === "skip_early" || eventType === "autoplay_reject"),
        Number(eventType === "like"),
        updatedAt,
      );
  }

  private applyGuildTrackAffinity(
    guildId: string,
    trackKey: string,
    eventType: RecommendationEventType,
    updatedAt: string,
  ): void {
    this.db
      .prepare(`
        INSERT INTO guild_track_affinity (
          guild_id,
          track_key,
          score,
          play_starts,
          completes,
          skips,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(guild_id, track_key) DO UPDATE SET
          score = guild_track_affinity.score + excluded.score,
          play_starts = guild_track_affinity.play_starts + excluded.play_starts,
          completes = guild_track_affinity.completes + excluded.completes,
          skips = guild_track_affinity.skips + excluded.skips,
          updated_at = excluded.updated_at
      `)
      .run(
        guildId,
        trackKey,
        computeAffinityDelta(eventType),
        Number(eventType === "play_start"),
        Number(eventType === "play_complete" || eventType === "autoplay_accept"),
        Number(eventType === "skip_explicit" || eventType === "skip_early" || eventType === "autoplay_reject"),
        updatedAt,
      );
  }

  private applyTransitionUpdates(
    details: {
      userId: string | null;
      guildId: string | null;
      previousTrackKey: string | null;
      previousPrimaryArtist: string | null;
      trackKey: string;
      primaryArtist: string;
      eventType: RecommendationEventType;
    },
    updatedAt: string,
  ): void {
    if (!details.previousTrackKey || !details.previousPrimaryArtist) {
      return;
    }

    const playCount = Number(details.eventType === "play_start");
    const completeCount = Number(details.eventType === "play_complete" || details.eventType === "autoplay_accept");
    const earlySkipCount = Number(details.eventType === "skip_early");

    if (!playCount && !completeCount && !earlySkipCount) {
      return;
    }

    const userScope = normalizeScopeValue(details.userId);
    const guildScope = normalizeScopeValue(details.guildId);

    this.db
      .prepare(`
        INSERT INTO track_transition_stats (
          user_id,
          guild_id,
          from_track_key,
          to_track_key,
          play_count,
          complete_count,
          early_skip_count,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, guild_id, from_track_key, to_track_key) DO UPDATE SET
          play_count = track_transition_stats.play_count + excluded.play_count,
          complete_count = track_transition_stats.complete_count + excluded.complete_count,
          early_skip_count = track_transition_stats.early_skip_count + excluded.early_skip_count,
          updated_at = excluded.updated_at
      `)
      .run(
        userScope,
        guildScope,
        details.previousTrackKey,
        details.trackKey,
        playCount,
        completeCount,
        earlySkipCount,
        updatedAt,
      );

    this.db
      .prepare(`
        INSERT INTO artist_transition_stats (
          user_id,
          guild_id,
          from_artist_key,
          to_artist_key,
          play_count,
          complete_count,
          early_skip_count,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, guild_id, from_artist_key, to_artist_key) DO UPDATE SET
          play_count = artist_transition_stats.play_count + excluded.play_count,
          complete_count = artist_transition_stats.complete_count + excluded.complete_count,
          early_skip_count = artist_transition_stats.early_skip_count + excluded.early_skip_count,
          updated_at = excluded.updated_at
      `)
      .run(
        userScope,
        guildScope,
        details.previousPrimaryArtist,
        details.primaryArtist,
        playCount,
        completeCount,
        earlySkipCount,
        updatedAt,
      );
  }

  private applyRejectMemory(
    details: {
      userId: string | null;
      guildId: string | null;
      trackKey: string;
      normalizedTitle: string;
      primaryArtist: string;
      source: "manual" | "autoplay" | null;
      eventType: RecommendationEventType;
    },
    updatedAt: string,
  ): void {
    const userScope = normalizeScopeValue(details.userId);
    const guildScope = normalizeScopeValue(details.guildId);
    if (!userScope || !guildScope) {
      return;
    }

    const isNegative =
      details.source === "autoplay" &&
      (details.eventType === "autoplay_reject" ||
        details.eventType === "queue_remove" ||
        details.eventType === "skip_explicit" ||
        details.eventType === "skip_early");
    const isPositive =
      details.source === "autoplay" &&
      (details.eventType === "autoplay_accept" || details.eventType === "play_complete" || details.eventType === "like");

    if (!isNegative && !isPositive) {
      return;
    }

    this.db
      .prepare(`
        INSERT INTO autoplay_reject_memory (
          user_id,
          guild_id,
          track_key,
          normalized_title,
          primary_artist,
          reject_count,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, guild_id, track_key) DO UPDATE SET
          reject_count = MAX(0, autoplay_reject_memory.reject_count + excluded.reject_count),
          normalized_title = excluded.normalized_title,
          primary_artist = excluded.primary_artist,
          updated_at = excluded.updated_at
      `)
      .run(
        userScope,
        guildScope,
        details.trackKey,
        details.normalizedTitle,
        details.primaryArtist,
        isNegative ? 1 : -1,
        updatedAt,
      );
  }

  private upsertTrackVector(
    track: TrackSummary,
    options: {
      albumName?: string | null;
      updatedAt?: string;
    } = {},
  ): void {
    const trackKey = buildRecommendationTrackKey(track);
    const stats = this.db
      .prepare(`
        SELECT
          SUM(CASE WHEN event_type IN ('queue_add_manual', 'queue_add_autoplay') THEN 1 ELSE 0 END) AS queue_adds,
          SUM(CASE WHEN event_type = 'play_start' THEN 1 ELSE 0 END) AS play_starts,
          SUM(CASE WHEN event_type IN ('play_complete', 'autoplay_accept') THEN 1 ELSE 0 END) AS completes,
          SUM(CASE WHEN event_type IN ('skip_explicit', 'skip_early', 'autoplay_reject') THEN 1 ELSE 0 END) AS skips,
          SUM(CASE WHEN event_type = 'like' THEN 1 ELSE 0 END) AS likes,
          SUM(CASE WHEN event_type = 'playlist_add' THEN 1 ELSE 0 END) AS playlist_adds
        FROM recommendation_events
        WHERE track_key = ?
      `)
      .get(trackKey) as {
        queue_adds: number | null;
        play_starts: number | null;
        completes: number | null;
        skips: number | null;
        likes: number | null;
        playlist_adds: number | null;
      };
    const vector = this.buildTrackVector(track, {
      queueAdds: Number(stats.queue_adds ?? 0),
      playStarts: Number(stats.play_starts ?? 0),
      completes: Number(stats.completes ?? 0),
      skips: Number(stats.skips ?? 0),
      likes: Number(stats.likes ?? 0),
      playlistAdds: Number(stats.playlist_adds ?? 0),
    });

    this.db
      .prepare(`
        INSERT INTO track_vectors (
          track_key,
          identifier,
          encoded_track,
          title,
          author,
          uri,
          artwork_url,
          duration_ms,
          source_name,
          is_stream,
          normalized_title,
          normalized_author,
          primary_artist,
          album_name,
          vector_json,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(track_key) DO UPDATE SET
          identifier = excluded.identifier,
          encoded_track = excluded.encoded_track,
          title = excluded.title,
          author = excluded.author,
          uri = excluded.uri,
          artwork_url = excluded.artwork_url,
          duration_ms = excluded.duration_ms,
          source_name = excluded.source_name,
          is_stream = excluded.is_stream,
          normalized_title = excluded.normalized_title,
          normalized_author = excluded.normalized_author,
          primary_artist = excluded.primary_artist,
          album_name = COALESCE(excluded.album_name, track_vectors.album_name),
          vector_json = excluded.vector_json,
          updated_at = excluded.updated_at
      `)
      .run(
        trackKey,
        track.identifier,
        track.encodedTrack,
        track.title,
        track.author,
        track.uri,
        track.artworkUrl,
        Math.max(0, Math.round(track.durationMs || 0)),
        track.sourceName,
        Number(track.isStream),
        normalizeRecommendationTitle(track.title),
        normalizeRecommendationValue(track.author),
        extractPrimaryArtist(track.author),
        options.albumName ?? null,
        JSON.stringify(vector),
        options.updatedAt ?? new Date().toISOString(),
      );
  }

  private buildTrackVector(
    track: TrackSummary,
    stats: {
      queueAdds: number;
      playStarts: number;
      completes: number;
      skips: number;
      likes: number;
      playlistAdds: number;
    },
  ): number[] {
    const normalizedTitle = normalizeRecommendationTitle(track.title);
    const normalizedAuthor = normalizeRecommendationValue(track.author);
    const titleHash = this.hashText(normalizedTitle, 4);
    const authorHash = this.hashText(normalizedAuthor, 3);
    const durationComponent = Math.min(1, Math.max(0, track.durationMs) / 600_000);
    const playStarts = Math.min(1, stats.playStarts / 25);
    const completes = Math.min(1, stats.completes / 25);
    const skips = Math.min(1, stats.skips / 25);
    const likes = Math.min(1, stats.likes / 10);
    const playlistAdds = Math.min(1, stats.playlistAdds / 10);
    const queueAdds = Math.min(1, stats.queueAdds / 25);
    const completionRatio = stats.playStarts > 0 ? Math.min(1, stats.completes / Math.max(1, stats.playStarts)) : 0;

    return [
      ...titleHash,
      ...authorHash,
      durationComponent,
      queueAdds,
      playStarts,
      completes,
      likes,
      playlistAdds,
      1 - skips,
      completionRatio,
    ];
  }

  private hashText(value: string, dimensions: number): number[] {
    const vector = Array.from({ length: dimensions }, () => 0);
    const source = value.trim();
    if (!source) {
      return vector;
    }

    const tokens = source.split(/\s+/).filter(Boolean);
    for (const token of tokens) {
      let accumulator = 0;
      for (let index = 0; index < token.length; index += 1) {
        accumulator = (accumulator * 31 + token.charCodeAt(index)) >>> 0;
      }
      vector[accumulator % dimensions] += 1;
    }

    const max = Math.max(...vector, 1);
    return vector.map((entry) => entry / max);
  }

  private refreshUserTasteVector(userId: string, updatedAt: string): void {
    const rows = this.db
      .prepare(`
        SELECT uta.score, tv.vector_json
        FROM user_track_affinity uta
        INNER JOIN track_vectors tv ON tv.track_key = uta.track_key
        WHERE uta.user_id = ?
        ORDER BY uta.score DESC, uta.updated_at DESC
        LIMIT 24
      `)
      .all(userId) as Array<{ score: number; vector_json: string }>;

    const vector = this.averageWeightedVectors(rows.map((row) => ({ weight: Math.max(0.1, row.score + 5), vector: parseVectorJson(row.vector_json) })));
    if (!vector.length) {
      return;
    }

    this.db
      .prepare(`
        INSERT INTO user_taste_vectors (user_id, vector_json, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          vector_json = excluded.vector_json,
          updated_at = excluded.updated_at
      `)
      .run(userId, JSON.stringify(vector), updatedAt);
  }

  private refreshGuildTasteVector(guildId: string, updatedAt: string): void {
    const rows = this.db
      .prepare(`
        SELECT gta.score, tv.vector_json
        FROM guild_track_affinity gta
        INNER JOIN track_vectors tv ON tv.track_key = gta.track_key
        WHERE gta.guild_id = ?
        ORDER BY gta.score DESC, gta.updated_at DESC
        LIMIT 24
      `)
      .all(guildId) as Array<{ score: number; vector_json: string }>;

    const vector = this.averageWeightedVectors(rows.map((row) => ({ weight: Math.max(0.1, row.score + 5), vector: parseVectorJson(row.vector_json) })));
    if (!vector.length) {
      return;
    }

    this.db
      .prepare(`
        INSERT INTO guild_taste_vectors (guild_id, vector_json, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(guild_id) DO UPDATE SET
          vector_json = excluded.vector_json,
          updated_at = excluded.updated_at
      `)
      .run(guildId, JSON.stringify(vector), updatedAt);
  }

  private averageWeightedVectors(entries: Array<{ weight: number; vector: number[] }>): number[] {
    const dimension = entries.reduce((max, entry) => Math.max(max, entry.vector.length), 0);
    if (!dimension) {
      return [];
    }

    const totals = Array.from({ length: dimension }, () => 0);
    let totalWeight = 0;

    for (const entry of entries) {
      if (!entry.vector.length || entry.weight <= 0) {
        continue;
      }

      totalWeight += entry.weight;
      for (let index = 0; index < dimension; index += 1) {
        totals[index] += (entry.vector[index] ?? 0) * entry.weight;
      }
    }

    if (totalWeight <= 0) {
      return [];
    }

    return totals.map((entry) => entry / totalWeight);
  }

  private trackVectorRowToDocument(row: TrackVectorRow): TrackVectorDocument {
    return {
      trackKey: row.track_key,
      track: {
        encodedTrack: row.encoded_track,
        identifier: row.identifier,
        title: row.title,
        author: row.author,
        durationMs: row.duration_ms,
        uri: row.uri,
        artworkUrl: row.artwork_url,
        sourceName: row.source_name,
        isStream: Boolean(row.is_stream),
      },
      normalizedTitle: row.normalized_title,
      normalizedAuthor: row.normalized_author,
      primaryArtist: row.primary_artist,
      albumName: row.album_name,
      vector: parseVectorJson(row.vector_json),
      updatedAt: row.updated_at,
    };
  }

  close(): void {
    this.db.close();
  }
}
