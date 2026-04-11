import type { DatabaseSync } from "node:sqlite";

type LibraryMigration = {
  version: number;
  name: string;
  up: (db: DatabaseSync) => void;
};

const INITIAL_SCHEMA_SQL = `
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
    created_at TEXT NOT NULL,
    external_source TEXT,
    external_source_id TEXT,
    external_source_url TEXT,
    external_snapshot_id TEXT,
    last_imported_at TEXT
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
    external_source TEXT,
    external_source_playlist_id TEXT,
    external_source_track_id TEXT,
    imported_at TEXT,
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

  CREATE TABLE IF NOT EXISTS spotify_accounts (
    user_id TEXT PRIMARY KEY,
    access_token_encrypted TEXT NOT NULL,
    refresh_token_encrypted TEXT NOT NULL,
    token_type TEXT NOT NULL,
    scope TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    connected_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS dashboard_sessions (
    session_id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL,
    username TEXT NOT NULL,
    avatar TEXT,
    discriminator TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_liked_user ON liked_tracks(user_id);
  CREATE INDEX IF NOT EXISTS idx_history_user ON history_tracks(user_id);
  CREATE INDEX IF NOT EXISTS idx_playlists_user ON playlists(user_id);
  CREATE INDEX IF NOT EXISTS idx_playlist_items_playlist_ordinal ON playlist_items(playlist_id, ordinal, id);
  CREATE INDEX IF NOT EXISTS idx_recommendation_events_user ON recommendation_events(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_recommendation_events_guild ON recommendation_events(guild_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_recommendation_events_track ON recommendation_events(track_key, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_track_transition_from ON track_transition_stats(from_track_key, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_artist_transition_from ON artist_transition_stats(from_artist_key, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_user_track_affinity_score ON user_track_affinity(user_id, score DESC);
  CREATE INDEX IF NOT EXISTS idx_user_artist_affinity_score ON user_artist_affinity(user_id, score DESC);
  CREATE INDEX IF NOT EXISTS idx_guild_track_affinity_score ON guild_track_affinity(guild_id, score DESC);
  CREATE INDEX IF NOT EXISTS idx_spotify_accounts_expires_at ON spotify_accounts(expires_at);
  CREATE INDEX IF NOT EXISTS idx_dashboard_sessions_user ON dashboard_sessions(user_id, expires_at DESC);
  CREATE INDEX IF NOT EXISTS idx_dashboard_sessions_expires_at ON dashboard_sessions(expires_at);
`;

const migrations: LibraryMigration[] = [
  {
    version: 1,
    name: "initial-schema",
    up(db) {
      db.exec(INITIAL_SCHEMA_SQL);
    },
  },
  {
    version: 2,
    name: "liked-track-uniqueness",
    up(db) {
      db.exec(`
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
    },
  },
  {
    version: 3,
    name: "spotify-playlist-linkage",
    up(db) {
      ensureColumn(db, "playlists", "external_source", "TEXT");
      ensureColumn(db, "playlists", "external_source_id", "TEXT");
      ensureColumn(db, "playlists", "external_source_url", "TEXT");
      ensureColumn(db, "playlists", "external_snapshot_id", "TEXT");
      ensureColumn(db, "playlists", "last_imported_at", "TEXT");
      ensureColumn(db, "playlist_items", "external_source", "TEXT");
      ensureColumn(db, "playlist_items", "external_source_playlist_id", "TEXT");
      ensureColumn(db, "playlist_items", "external_source_track_id", "TEXT");
      ensureColumn(db, "playlist_items", "imported_at", "TEXT");
      ensureColumn(db, "spotify_accounts", "token_type", "TEXT NOT NULL DEFAULT 'Bearer'");
      ensureColumn(db, "spotify_accounts", "scope", "TEXT NOT NULL DEFAULT ''");
      ensureColumn(db, "spotify_accounts", "expires_at", "TEXT NOT NULL DEFAULT ''");
      ensureColumn(db, "spotify_accounts", "connected_at", "TEXT NOT NULL DEFAULT ''");
      ensureColumn(db, "spotify_accounts", "updated_at", "TEXT NOT NULL DEFAULT ''");

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_playlist_items_external_source
          ON playlist_items(playlist_id, external_source, external_source_playlist_id, external_source_track_id);

        CREATE UNIQUE INDEX IF NOT EXISTS idx_playlists_user_external_source_unique
          ON playlists(user_id, external_source, external_source_id)
          WHERE external_source IS NOT NULL AND external_source_id IS NOT NULL;

        CREATE INDEX IF NOT EXISTS idx_spotify_accounts_expires_at
          ON spotify_accounts(expires_at);
      `);
    },
  },
  {
    version: 4,
    name: "dashboard-sessions",
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS dashboard_sessions (
          session_id TEXT PRIMARY KEY,
          token_hash TEXT NOT NULL UNIQUE,
          user_id TEXT NOT NULL,
          username TEXT NOT NULL,
          avatar TEXT,
          discriminator TEXT NOT NULL,
          created_at TEXT NOT NULL,
          last_seen_at TEXT NOT NULL,
          expires_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_dashboard_sessions_user
          ON dashboard_sessions(user_id, expires_at DESC);

        CREATE INDEX IF NOT EXISTS idx_dashboard_sessions_expires_at
          ON dashboard_sessions(expires_at);
      `);
    },
  },
];

export function runLibraryMigrations(db: DatabaseSync): void {
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedVersions = new Set(
    (
      db.prepare("SELECT version FROM schema_migrations ORDER BY version ASC").all() as Array<{ version: number }>
    ).map((row) => Number(row.version)),
  );

  for (const migration of migrations) {
    if (appliedVersions.has(migration.version)) {
      continue;
    }

    db.exec("BEGIN IMMEDIATE TRANSACTION");
    try {
      migration.up(db);
      db.prepare(`
        INSERT INTO schema_migrations (version, name, applied_at)
        VALUES (?, ?, ?)
      `).run(migration.version, migration.name, new Date().toISOString());
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}

function ensureColumn(db: DatabaseSync, tableName: string, columnName: string, columnDefinition: string): void {
  const columns = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  if (columns.some((column) => column.name === columnName)) {
    return;
  }

  db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDefinition}`);
}
