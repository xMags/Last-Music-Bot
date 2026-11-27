import { DatabaseSync } from "node:sqlite";

import { rowToTrack } from "../libraryRepositoryShared";
import type { HistoryTrackRow, LikedTrackRow } from "../libraryStore";
import type { TrackSummary } from "../../types";

export class LibraryHistoryRepository {
  constructor(private readonly db: DatabaseSync) {}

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

  /** Every play since `sinceIso`, newest first, capped at `limit` rows. */
  getHistorySince(userId: string, sinceIso: string, limit = 5_000): { track: TrackSummary; playedAt: string }[] {
    const rows = this.db
      .prepare(`
        SELECT * FROM history_tracks
        WHERE user_id = ? AND played_at >= ?
        ORDER BY played_at DESC, id DESC
        LIMIT ?
      `)
      .all(userId, sinceIso, limit) as HistoryTrackRow[];

    return rows.map((row) => ({ track: rowToTrack(row), playedAt: row.played_at }));
  }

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

  /**
   * Songs by when they first came into the user's library, newest first:
   * the earliest of their first play, their like, and their first add to one
   * of the user's playlists. Live streams are left out.
   */
  getRecentlyAddedTracks(userId: string, limit = 24): { track: TrackSummary; addedAt: string }[] {
    const firsts = this.db
      .prepare(`
        SELECT identifier, MIN(added_at) AS addedAt FROM (
          SELECT identifier, played_at AS added_at FROM history_tracks
            WHERE user_id = ? AND identifier IS NOT NULL AND is_stream = 0
          UNION ALL
          SELECT identifier, added_at FROM liked_tracks
            WHERE user_id = ? AND identifier IS NOT NULL AND is_stream = 0
          UNION ALL
          SELECT i.identifier, i.added_at FROM playlist_items i
            INNER JOIN playlists p ON p.id = i.playlist_id
            WHERE p.user_id = ? AND i.identifier IS NOT NULL AND i.is_stream = 0
        )
        GROUP BY identifier
        ORDER BY addedAt DESC
        LIMIT ?
      `)
      .all(userId, userId, userId, limit) as Array<{ identifier: string; addedAt: string }>;

    // The song's details from its newest copy: a like, then a play, then a playlist entry.
    const fromLiked = this.db.prepare("SELECT * FROM liked_tracks WHERE user_id = ? AND identifier = ? LIMIT 1");
    const fromHistory = this.db.prepare("SELECT * FROM history_tracks WHERE user_id = ? AND identifier = ? ORDER BY id DESC LIMIT 1");
    const fromPlaylist = this.db.prepare(`
      SELECT i.* FROM playlist_items i INNER JOIN playlists p ON p.id = i.playlist_id
      WHERE p.user_id = ? AND i.identifier = ? ORDER BY i.id DESC LIMIT 1
    `);

    return firsts.flatMap(({ identifier, addedAt }) => {
      const row = (fromLiked.get(userId, identifier) ?? fromHistory.get(userId, identifier) ?? fromPlaylist.get(userId, identifier)) as
        | HistoryTrackRow
        | undefined;
      return row ? [{ track: rowToTrack(row), addedAt }] : [];
    });
  }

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
}
