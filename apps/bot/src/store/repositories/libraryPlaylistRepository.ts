import { DatabaseSync } from "node:sqlite";

import { rowToTrack } from "../libraryRepositoryShared";
import type {
  PlaylistExternalSource,
  PlaylistItemRow,
  PlaylistItemSourceMetadataInput,
  PlaylistRow,
  PlaylistSourceMetadataInput,
} from "../libraryStore";
import type { TrackSummary } from "../../types";

export type PlaylistCovers = { trackCount: number; artworkUrls: string[] };

export class LibraryPlaylistRepository {
  constructor(private readonly db: DatabaseSync) {}

  getPlaylists(userId: string): PlaylistRow[] {
    return this.db
      .prepare("SELECT * FROM playlists WHERE user_id = ? ORDER BY created_at DESC")
      .all(userId) as PlaylistRow[];
  }

  /**
   * Song count and up to `maxCovers` different covers (in playlist order) for
   * each of the user's playlists, for cover collages. One query per kind,
   * whatever the number of playlists.
   */
  getPlaylistCovers(userId: string, maxCovers = 4): Map<number, PlaylistCovers> {
    const covers = new Map<number, PlaylistCovers>();
    const counts = this.db
      .prepare(`
        SELECT i.playlist_id AS playlistId, COUNT(*) AS trackCount
        FROM playlist_items i
        INNER JOIN playlists p ON p.id = i.playlist_id
        WHERE p.user_id = ?
        GROUP BY i.playlist_id
      `)
      .all(userId) as Array<{ playlistId: number; trackCount: number }>;
    for (const row of counts) {
      covers.set(Number(row.playlistId), { trackCount: Number(row.trackCount), artworkUrls: [] });
    }

    // A few spare rows per playlist, so repeated covers can be skipped.
    const artwork = this.db
      .prepare(`
        SELECT playlistId, artworkUrl FROM (
          SELECT i.playlist_id AS playlistId,
                 i.artwork_url AS artworkUrl,
                 ROW_NUMBER() OVER (PARTITION BY i.playlist_id ORDER BY i.ordinal, i.id) AS position
          FROM playlist_items i
          INNER JOIN playlists p ON p.id = i.playlist_id
          WHERE p.user_id = ? AND i.artwork_url IS NOT NULL AND i.artwork_url <> ''
        )
        WHERE position <= ?
        ORDER BY playlistId, position
      `)
      .all(userId, maxCovers * 3) as Array<{ playlistId: number; artworkUrl: string }>;
    for (const row of artwork) {
      const entry = covers.get(Number(row.playlistId));
      if (!entry || entry.artworkUrls.length >= maxCovers || entry.artworkUrls.includes(row.artworkUrl)) continue;
      entry.artworkUrls.push(row.artworkUrl);
    }
    return covers;
  }

  getPlaylist(userId: string, playlistId: number): PlaylistRow | null {
    const row = this.db
      .prepare("SELECT * FROM playlists WHERE id = ? AND user_id = ?")
      .get(playlistId, userId) as PlaylistRow | undefined;

    return row ?? null;
  }

  findLinkedPlaylist(
    userId: string,
    externalSource: PlaylistExternalSource,
    externalSourceId: string,
  ): PlaylistRow | null {
    const row = this.db
      .prepare(`
        SELECT *
        FROM playlists
        WHERE user_id = ?
          AND external_source = ?
          AND external_source_id = ?
        LIMIT 1
      `)
      .get(userId, externalSource, externalSourceId) as PlaylistRow | undefined;

    return row ?? null;
  }

  createPlaylist(userId: string, name: string, source: PlaylistSourceMetadataInput = {}): number {
    const createdAt = new Date().toISOString();
    const result = this.db
      .prepare(`
        INSERT INTO playlists (
          user_id,
          name,
          created_at,
          external_source,
          external_source_id,
          external_source_url,
          external_snapshot_id,
          last_imported_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        userId,
        name,
        createdAt,
        source.externalSource ?? null,
        source.externalSourceId ?? null,
        source.externalSourceUrl ?? null,
        source.externalSnapshotId ?? null,
        source.lastImportedAt ?? null,
      );

    return Number(result.lastInsertRowid);
  }

  updatePlaylistSourceMetadata(
    userId: string,
    playlistId: number,
    source: PlaylistSourceMetadataInput,
  ): PlaylistRow | null {
    const existing = this.getPlaylist(userId, playlistId);
    if (!existing) {
      return null;
    }

    const result = this.db
      .prepare(`
        UPDATE playlists
        SET
          external_source = ?,
          external_source_id = ?,
          external_source_url = ?,
          external_snapshot_id = ?,
          last_imported_at = ?
        WHERE id = ? AND user_id = ?
      `)
      .run(
        source.externalSource !== undefined ? source.externalSource : existing.external_source,
        source.externalSourceId !== undefined ? source.externalSourceId : existing.external_source_id,
        source.externalSourceUrl !== undefined ? source.externalSourceUrl : existing.external_source_url,
        source.externalSnapshotId !== undefined ? source.externalSnapshotId : existing.external_snapshot_id,
        source.lastImportedAt !== undefined ? source.lastImportedAt : existing.last_imported_at,
        playlistId,
        userId,
      );

    if (result.changes === 0) {
      return null;
    }

    return this.getPlaylist(userId, playlistId);
  }

  resolveImportedPlaylistName(userId: string, baseName: string, sourceLabel = "Spotify"): string {
    const trimmedBaseName = baseName.trim() || `${sourceLabel} Playlist`;
    const existingNames = this.db
      .prepare("SELECT name FROM playlists WHERE user_id = ?")
      .all(userId) as Array<{ name: string }>;
    const nameSet = new Set(existingNames.map((row) => row.name));

    if (!nameSet.has(trimmedBaseName)) {
      return trimmedBaseName;
    }

    const importedBaseName = `${trimmedBaseName} (${sourceLabel})`;
    if (!nameSet.has(importedBaseName)) {
      return importedBaseName;
    }

    let suffix = 2;
    while (nameSet.has(`${importedBaseName} ${suffix}`)) {
      suffix += 1;
    }

    return `${importedBaseName} ${suffix}`;
  }

  countImportedTrackOccurrences(
    userId: string,
    playlistId: number,
    externalSource: PlaylistExternalSource,
    externalSourcePlaylistId: string,
  ): Map<string, number> {
    const playlist = this.getPlaylist(userId, playlistId);
    if (!playlist) {
      return new Map();
    }

    const rows = this.db
      .prepare(`
        SELECT external_source_track_id, COUNT(*) AS track_count
        FROM playlist_items
        WHERE playlist_id = ?
          AND external_source = ?
          AND external_source_playlist_id = ?
          AND external_source_track_id IS NOT NULL
        GROUP BY external_source_track_id
      `)
      .all(playlistId, externalSource, externalSourcePlaylistId) as Array<{
      external_source_track_id: string;
      track_count: number;
    }>;

    return new Map(
      rows
        .filter((row) => typeof row.external_source_track_id === "string" && row.external_source_track_id.trim())
        .map((row) => [row.external_source_track_id, Number(row.track_count ?? 0)]),
    );
  }

  deletePlaylist(userId: string, playlistId: number): boolean {
    const result = this.db
      .prepare("DELETE FROM playlists WHERE id = ? AND user_id = ?")
      .run(playlistId, userId);

    return result.changes > 0;
  }

  getPlaylistTracks(userId: string, playlistId: number): { id: number; track: TrackSummary; addedAt: string }[] {
    if (!this.hasOwnedPlaylist(userId, playlistId)) {
      return [];
    }

    const rows = this.db
      .prepare("SELECT * FROM playlist_items WHERE playlist_id = ? ORDER BY ordinal ASC, id ASC")
      .all(playlistId) as PlaylistItemRow[];

    return rows.map((row) => ({ id: row.id, track: rowToTrack(row), addedAt: row.added_at }));
  }

  addTrackToPlaylist(
    userId: string,
    playlistId: number,
    track: TrackSummary,
    source: PlaylistItemSourceMetadataInput = {},
  ): number | null {
    if (!this.hasOwnedPlaylist(userId, playlistId)) {
      return null;
    }

    const maxRow = this.db
      .prepare("SELECT COALESCE(MAX(ordinal), -1) AS max_ord FROM playlist_items WHERE playlist_id = ?")
      .get(playlistId) as { max_ord: number };

    const addedAt = source.addedAt ?? new Date().toISOString();
    const result = this.db
      .prepare(`
        INSERT INTO playlist_items (
          playlist_id,
          encoded_track,
          identifier,
          title,
          author,
          uri,
          artwork_url,
          duration_ms,
          source_name,
          is_stream,
          ordinal,
          added_at,
          external_source,
          external_source_playlist_id,
          external_source_track_id,
          imported_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        addedAt,
        source.externalSource ?? null,
        source.externalSourcePlaylistId ?? null,
        source.externalSourceTrackId ?? null,
        source.importedAt ?? null,
      );

    return Number(result.lastInsertRowid);
  }

  removeTrackFromPlaylist(userId: string, playlistId: number, itemId: number): boolean {
    if (!this.hasOwnedPlaylist(userId, playlistId)) {
      return false;
    }

    const result = this.db
      .prepare("DELETE FROM playlist_items WHERE id = ? AND playlist_id = ?")
      .run(itemId, playlistId);

    return result.changes > 0;
  }

  private hasOwnedPlaylist(userId: string, playlistId: number): boolean {
    const playlist = this.db
      .prepare("SELECT id FROM playlists WHERE id = ? AND user_id = ?")
      .get(playlistId, userId) as { id: number } | undefined;

    return Boolean(playlist);
  }
}
