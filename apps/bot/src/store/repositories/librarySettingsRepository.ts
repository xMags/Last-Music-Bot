import { DatabaseSync } from "node:sqlite";

import { rowsToRecord } from "../libraryRepositoryShared";
import type { GuildSettingRow, UserSettingRow } from "../libraryStore";

export class LibrarySettingsRepository {
  constructor(private readonly db: DatabaseSync) {}

  getSettings(userId: string): Record<string, string> {
    const rows = this.db
      .prepare("SELECT key, value FROM user_settings WHERE user_id = ?")
      .all(userId) as UserSettingRow[];

    return rowsToRecord(rows);
  }

  setSetting(userId: string, key: string, value: string): void {
    this.db
      .prepare(`
        INSERT INTO user_settings (user_id, key, value) VALUES (?, ?, ?)
        ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value
      `)
      .run(userId, key, value);
  }

  getGuildSettings(guildId: string): Record<string, string> {
    const rows = this.db
      .prepare("SELECT key, value FROM guild_settings WHERE guild_id = ?")
      .all(guildId) as GuildSettingRow[];

    return rowsToRecord(rows);
  }

  setGuildSetting(guildId: string, key: string, value: string): void {
    this.db
      .prepare(`
        INSERT INTO guild_settings (guild_id, key, value) VALUES (?, ?, ?)
        ON CONFLICT(guild_id, key) DO UPDATE SET value = excluded.value
      `)
      .run(guildId, key, value);
  }
}
