import { DatabaseSync } from "node:sqlite";

import type { SpotifyAccountInput, SpotifyAccountRow } from "../libraryStore";

export class LibrarySpotifyAccountRepository {
  constructor(private readonly db: DatabaseSync) {}

  getSpotifyAccount(userId: string): SpotifyAccountRow | null {
    const row = this.db
      .prepare("SELECT * FROM spotify_accounts WHERE user_id = ? LIMIT 1")
      .get(userId) as SpotifyAccountRow | undefined;

    return row ?? null;
  }

  saveSpotifyAccount(userId: string, account: SpotifyAccountInput): SpotifyAccountRow {
    const connectedAt = account.connectedAt ?? new Date().toISOString();
    const updatedAt = account.updatedAt ?? connectedAt;

    this.db
      .prepare(`
        INSERT INTO spotify_accounts (
          user_id,
          access_token_encrypted,
          refresh_token_encrypted,
          token_type,
          scope,
          expires_at,
          connected_at,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          access_token_encrypted = excluded.access_token_encrypted,
          refresh_token_encrypted = excluded.refresh_token_encrypted,
          token_type = excluded.token_type,
          scope = excluded.scope,
          expires_at = excluded.expires_at,
          connected_at = excluded.connected_at,
          updated_at = excluded.updated_at
      `)
      .run(
        userId,
        account.accessTokenEncrypted,
        account.refreshTokenEncrypted,
        account.tokenType,
        account.scope,
        account.expiresAt,
        connectedAt,
        updatedAt,
      );

    const row = this.getSpotifyAccount(userId);
    if (!row) {
      throw new Error("Spotify account could not be reloaded after save.");
    }

    return row;
  }

  deleteSpotifyAccount(userId: string): boolean {
    const result = this.db
      .prepare("DELETE FROM spotify_accounts WHERE user_id = ?")
      .run(userId);

    return result.changes > 0;
  }
}
