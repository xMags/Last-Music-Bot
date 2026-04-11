import { DatabaseSync } from "node:sqlite";

import { rowToTrack } from "../libraryRepositoryShared";
import type { LikedTrackRow } from "../libraryStore";
import type { TrackSummary } from "../../types";

export class LibraryLikesRepository {
  constructor(private readonly db: DatabaseSync) {}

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

    return { id: Number(result.lastInsertRowid), alreadyLiked: false };
  }

  removeLikedTrack(userId: string, likedId: number): boolean {
    const result = this.db
      .prepare("DELETE FROM liked_tracks WHERE id = ? AND user_id = ?")
      .run(likedId, userId);

    return result.changes > 0;
  }

  getMostRecentLikedTrackByIdentifier(userId: string, identifier: string): TrackSummary | null {
    const row = this.db
      .prepare("SELECT * FROM liked_tracks WHERE user_id = ? AND identifier = ? ORDER BY added_at DESC, id DESC LIMIT 1")
      .get(userId, identifier) as LikedTrackRow | undefined;

    return row ? rowToTrack(row) : null;
  }

  removeLikedTrackByIdentifier(userId: string, identifier: string): boolean {
    const result = this.db
      .prepare("DELETE FROM liked_tracks WHERE user_id = ? AND identifier = ?")
      .run(userId, identifier);

    return result.changes > 0;
  }
}
