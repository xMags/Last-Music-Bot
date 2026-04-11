import { DatabaseSync } from "node:sqlite";

import type { DashboardSessionInput, DashboardSessionRow } from "../libraryStore";

export class LibraryDashboardSessionRepository {
  constructor(private readonly db: DatabaseSync) {}

  getDashboardSessionByTokenHash(tokenHash: string): DashboardSessionRow | null {
    const row = this.db
      .prepare("SELECT * FROM dashboard_sessions WHERE token_hash = ? LIMIT 1")
      .get(tokenHash) as DashboardSessionRow | undefined;

    return row ?? null;
  }

  createDashboardSession(input: DashboardSessionInput): DashboardSessionRow {
    this.db
      .prepare(`
        INSERT INTO dashboard_sessions (
          session_id,
          token_hash,
          user_id,
          username,
          avatar,
          discriminator,
          created_at,
          last_seen_at,
          expires_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.sessionId,
        input.tokenHash,
        input.userId,
        input.username,
        input.avatar,
        input.discriminator,
        input.createdAt,
        input.lastSeenAt,
        input.expiresAt,
      );

    const row = this.getDashboardSessionByTokenHash(input.tokenHash);
    if (!row) {
      throw new Error("Dashboard session could not be reloaded after save.");
    }

    return row;
  }

  touchDashboardSession(sessionId: string, lastSeenAt: string, expiresAt: string): boolean {
    const result = this.db
      .prepare(`
        UPDATE dashboard_sessions
        SET last_seen_at = ?, expires_at = ?
        WHERE session_id = ?
      `)
      .run(lastSeenAt, expiresAt, sessionId);

    return result.changes > 0;
  }

  deleteDashboardSessionByTokenHash(tokenHash: string): boolean {
    const result = this.db
      .prepare("DELETE FROM dashboard_sessions WHERE token_hash = ?")
      .run(tokenHash);

    return result.changes > 0;
  }

  deleteExpiredDashboardSessions(nowIso: string): number {
    const result = this.db
      .prepare("DELETE FROM dashboard_sessions WHERE expires_at <= ?")
      .run(nowIso);

    return Number(result.changes ?? 0);
  }
}
