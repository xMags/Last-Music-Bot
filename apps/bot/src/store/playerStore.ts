import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { PersistedSnapshot, TrackSummary } from "../types";

type PlayerStateRow = {
  guild_id: string;
  selected_voice_channel_id: string | null;
  connected: number;
  paused: number;
  volume: number;
  current_encoded_track: string | null;
  current_identifier: string | null;
  current_title: string | null;
  current_author: string | null;
  current_uri: string | null;
  current_artwork_url: string | null;
  current_length_ms: number | null;
  current_source_name: string | null;
  current_is_stream: number | null;
  current_requested_by_user_id: string | null;
  current_requested_by_username: string | null;
  current_requested_by_avatar: string | null;
  current_queue_source: string | null;
  current_autoplay_seed_track_id: string | null;
  current_recommendation_reasons: string | null;
  current_position_ms: number | null;
  updated_at: string;
};

type QueueRow = {
  guild_id: string;
  ordinal: number;
  encoded_track: string;
  identifier: string | null;
  title: string;
  author: string;
  uri: string | null;
  artwork_url: string | null;
  length_ms: number;
  source_name: string | null;
  is_stream: number;
  requested_by_user_id: string | null;
  requested_by_username: string | null;
  requested_by_avatar: string | null;
  queue_source: string | null;
  autoplay_seed_track_id: string | null;
  recommendation_reasons: string | null;
};

function mapCurrentTrack(row: PlayerStateRow): TrackSummary | null {
  if (!row.current_encoded_track || !row.current_title || !row.current_author || row.current_length_ms === null) {
    return null;
  }

  return {
    encodedTrack: row.current_encoded_track,
    identifier: row.current_identifier,
    title: row.current_title,
    author: row.current_author,
    durationMs: row.current_length_ms,
    uri: row.current_uri,
    artworkUrl: row.current_artwork_url,
    sourceName: row.current_source_name,
    isStream: Boolean(row.current_is_stream),
    requestedByUserId: row.current_requested_by_user_id,
    requestedByUsername: row.current_requested_by_username,
    requestedByAvatar: row.current_requested_by_avatar,
    queueSource: row.current_queue_source === "autoplay" ? "autoplay" : "manual",
    autoplaySeedTrackId: row.current_autoplay_seed_track_id,
    recommendationReasons: row.current_recommendation_reasons
      ? safeParseStringArray(row.current_recommendation_reasons)
      : [],
  };
}

function mapQueueTrack(row: QueueRow): TrackSummary {
  return {
    encodedTrack: row.encoded_track,
    identifier: row.identifier,
    title: row.title,
    author: row.author,
    durationMs: row.length_ms,
    uri: row.uri,
    artworkUrl: row.artwork_url,
    sourceName: row.source_name,
    isStream: Boolean(row.is_stream),
    requestedByUserId: row.requested_by_user_id,
    requestedByUsername: row.requested_by_username,
    requestedByAvatar: row.requested_by_avatar,
    queueSource: row.queue_source === "autoplay" ? "autoplay" : "manual",
    autoplaySeedTrackId: row.autoplay_seed_track_id,
    recommendationReasons: row.recommendation_reasons ? safeParseStringArray(row.recommendation_reasons) : [],
  };
}

function safeParseStringArray(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

export class PlayerStore {
  private readonly db: DatabaseSync;

  constructor(private readonly dbPath: string) {
    mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
  }

  private ensureColumn(tableName: string, columnName: string, definition: string): void {
    try {
      this.db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("duplicate column name")) {
        throw error;
      }
    }
  }

  initialize(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS player_state (
        guild_id TEXT PRIMARY KEY,
        selected_voice_channel_id TEXT,
        connected INTEGER NOT NULL,
        paused INTEGER NOT NULL,
        volume INTEGER NOT NULL,
        current_encoded_track TEXT,
        current_identifier TEXT,
        current_title TEXT,
        current_author TEXT,
        current_uri TEXT,
        current_artwork_url TEXT,
        current_length_ms INTEGER,
        current_source_name TEXT,
        current_is_stream INTEGER,
        current_requested_by_user_id TEXT,
        current_requested_by_username TEXT,
        current_requested_by_avatar TEXT,
        current_queue_source TEXT,
        current_autoplay_seed_track_id TEXT,
        current_recommendation_reasons TEXT,
        current_position_ms INTEGER,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS queue_entries (
        guild_id TEXT NOT NULL,
        ordinal INTEGER NOT NULL,
        encoded_track TEXT NOT NULL,
        identifier TEXT,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        uri TEXT,
        artwork_url TEXT,
        length_ms INTEGER NOT NULL,
        source_name TEXT,
        is_stream INTEGER NOT NULL,
        requested_by_user_id TEXT,
        requested_by_username TEXT,
        requested_by_avatar TEXT,
        queue_source TEXT,
        autoplay_seed_track_id TEXT,
        recommendation_reasons TEXT,
        PRIMARY KEY (guild_id, ordinal)
      );
    `);

    this.ensureColumn("player_state", "current_requested_by_user_id", "TEXT");
    this.ensureColumn("player_state", "current_requested_by_username", "TEXT");
    this.ensureColumn("player_state", "current_requested_by_avatar", "TEXT");
    this.ensureColumn("player_state", "current_queue_source", "TEXT");
    this.ensureColumn("player_state", "current_autoplay_seed_track_id", "TEXT");
    this.ensureColumn("player_state", "current_recommendation_reasons", "TEXT");
    this.ensureColumn("queue_entries", "requested_by_user_id", "TEXT");
    this.ensureColumn("queue_entries", "requested_by_username", "TEXT");
    this.ensureColumn("queue_entries", "requested_by_avatar", "TEXT");
    this.ensureColumn("queue_entries", "queue_source", "TEXT");
    this.ensureColumn("queue_entries", "autoplay_seed_track_id", "TEXT");
    this.ensureColumn("queue_entries", "recommendation_reasons", "TEXT");
  }

  loadSnapshot(guildId: string): PersistedSnapshot | null {
    const playerState = this.db
      .prepare("SELECT * FROM player_state WHERE guild_id = ?")
      .get(guildId) as PlayerStateRow | undefined;

    if (!playerState) {
      return null;
    }

    const queueRows = this.db
      .prepare("SELECT * FROM queue_entries WHERE guild_id = ? ORDER BY ordinal ASC")
      .all(guildId) as QueueRow[];

    return {
      guildId,
      selectedVoiceChannelId: playerState.selected_voice_channel_id,
      connected: Boolean(playerState.connected),
      paused: Boolean(playerState.paused),
      volume: playerState.volume,
      current: mapCurrentTrack(playerState),
      currentPositionMs: playerState.current_position_ms ?? 0,
      queue: queueRows.map(mapQueueTrack),
      updatedAt: playerState.updated_at,
    };
  }

  /** Servers whose saved session was still in a voice channel when it was last saved. */
  listConnectedGuildIds(): string[] {
    const rows = this.db
      .prepare(
        "SELECT guild_id FROM player_state WHERE connected = 1 AND selected_voice_channel_id IS NOT NULL ORDER BY guild_id",
      )
      .all() as Array<{ guild_id: string }>;
    return rows.map((row) => row.guild_id);
  }

  loadMostRecentSnapshot(): PersistedSnapshot | null {
    const row = this.db
      .prepare("SELECT guild_id FROM player_state ORDER BY updated_at DESC LIMIT 1")
      .get() as { guild_id: string } | undefined;

    if (!row) {
      return null;
    }

    return this.loadSnapshot(row.guild_id);
  }

  saveSnapshot(snapshot: PersistedSnapshot): void {
    const current = snapshot.current;

    try {
      this.db.exec("BEGIN IMMEDIATE TRANSACTION");

      this.db
        .prepare(`
          INSERT INTO player_state (
            guild_id,
            selected_voice_channel_id,
            connected,
            paused,
            volume,
            current_encoded_track,
            current_identifier,
            current_title,
            current_author,
            current_uri,
            current_artwork_url,
            current_length_ms,
            current_source_name,
            current_is_stream,
            current_requested_by_user_id,
            current_requested_by_username,
            current_requested_by_avatar,
            current_queue_source,
            current_autoplay_seed_track_id,
            current_recommendation_reasons,
            current_position_ms,
            updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(guild_id) DO UPDATE SET
            selected_voice_channel_id = excluded.selected_voice_channel_id,
            connected = excluded.connected,
            paused = excluded.paused,
            volume = excluded.volume,
            current_encoded_track = excluded.current_encoded_track,
            current_identifier = excluded.current_identifier,
            current_title = excluded.current_title,
            current_author = excluded.current_author,
            current_uri = excluded.current_uri,
            current_artwork_url = excluded.current_artwork_url,
            current_length_ms = excluded.current_length_ms,
            current_source_name = excluded.current_source_name,
            current_is_stream = excluded.current_is_stream,
            current_requested_by_user_id = excluded.current_requested_by_user_id,
            current_requested_by_username = excluded.current_requested_by_username,
            current_requested_by_avatar = excluded.current_requested_by_avatar,
            current_queue_source = excluded.current_queue_source,
            current_autoplay_seed_track_id = excluded.current_autoplay_seed_track_id,
            current_recommendation_reasons = excluded.current_recommendation_reasons,
            current_position_ms = excluded.current_position_ms,
            updated_at = excluded.updated_at
        `)
        .run(
          snapshot.guildId,
          snapshot.selectedVoiceChannelId,
          Number(snapshot.connected),
          Number(snapshot.paused),
          snapshot.volume,
          current?.encodedTrack ?? null,
          current?.identifier ?? null,
          current?.title ?? null,
          current?.author ?? null,
          current?.uri ?? null,
          current?.artworkUrl ?? null,
          current?.durationMs ?? null,
          current?.sourceName ?? null,
          current ? Number(current.isStream) : null,
          current?.requestedByUserId ?? null,
          current?.requestedByUsername ?? null,
          current?.requestedByAvatar ?? null,
          current?.queueSource ?? null,
          current?.autoplaySeedTrackId ?? null,
          JSON.stringify(current?.recommendationReasons ?? []),
          snapshot.currentPositionMs,
          snapshot.updatedAt,
        );

      this.db.prepare("DELETE FROM queue_entries WHERE guild_id = ?").run(snapshot.guildId);

      const insertQueueEntry = this.db.prepare(`
        INSERT INTO queue_entries (
          guild_id,
          ordinal,
          encoded_track,
          identifier,
          title,
          author,
          uri,
            artwork_url,
             length_ms,
             source_name,
             is_stream,
             requested_by_user_id,
             requested_by_username,
             requested_by_avatar,
             queue_source,
             autoplay_seed_track_id,
             recommendation_reasons
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

      snapshot.queue.forEach((track, index) => {
        insertQueueEntry.run(
          snapshot.guildId,
          index,
          track.encodedTrack,
          track.identifier,
          track.title,
          track.author,
          track.uri,
          track.artworkUrl,
          track.durationMs,
          track.sourceName,
          Number(track.isStream),
          track.requestedByUserId ?? null,
          track.requestedByUsername ?? null,
          track.requestedByAvatar ?? null,
          track.queueSource ?? null,
          track.autoplaySeedTrackId ?? null,
          JSON.stringify(track.recommendationReasons ?? []),
        );
      });

      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }
}
