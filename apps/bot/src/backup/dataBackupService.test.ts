import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { Logger } from "../logger";
import { DataBackupService } from "./dataBackupService";

function createLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function writeSampleDatabase(filePath: string, value: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const db = new DatabaseSync(filePath);
  db.exec("PRAGMA journal_mode=WAL;");
  db.exec("CREATE TABLE IF NOT EXISTS sample (id INTEGER PRIMARY KEY, value TEXT NOT NULL);");
  db.prepare("DELETE FROM sample").run();
  db.prepare("INSERT INTO sample (id, value) VALUES (1, ?)").run(value);
  db.close();
}

function readSampleValue(filePath: string): string {
  const db = new DatabaseSync(filePath, { readOnly: true });
  const row = db.prepare("SELECT value FROM sample WHERE id = 1").get() as { value: string } | undefined;
  db.close();
  return row?.value ?? "";
}

describe("DataBackupService", () => {
  let tempDir = "";

  afterEach(() => {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = "";
    }
  });

  it("creates hourly and daily snapshots with a manifest and latest pointer", async () => {
    tempDir = path.join(os.tmpdir(), `last-music-backup-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const dataRoot = path.join(tempDir, "data");
    const backupRoot = path.join(tempDir, "backups");
    mkdirSync(dataRoot, { recursive: true });
    writeSampleDatabase(path.join(dataRoot, "library.db"), "library-v1");
    writeSampleDatabase(path.join(dataRoot, "player.db"), "player-v1");
    writeFileSync(path.join(dataRoot, "recommendation-track-index.json"), JSON.stringify({ ok: true }), "utf8");

    const service = new DataBackupService({
      dataRoot,
      backupRoot,
      hourlyRetention: 48,
      dailyRetention: 14,
      logger: createLogger(),
    });
    const manifest = await service.createBackup({
      reason: "manual",
      now: new Date("2026-04-10T10:00:00.000Z"),
    });

    expect(manifest.backupId).toBe("2026-04-10T10-00-00.000Z");
    expect(manifest.files.map((file) => file.name).sort()).toEqual([
      "library.db",
      "player.db",
      "recommendation-track-index.json",
    ]);
    expect(existsSync(path.join(backupRoot, "hourly", manifest.backupId, "manifest.json"))).toBe(true);
    expect(existsSync(path.join(backupRoot, "daily", "2026-04-10", "library.db"))).toBe(true);
    expect(JSON.parse(readFileSync(path.join(backupRoot, "latest.json"), "utf8"))).toMatchObject({
      backupId: manifest.backupId,
      reason: "manual",
    });
  });

  it("does not promote a partial backup when snapshot creation fails", async () => {
    tempDir = path.join(os.tmpdir(), `last-music-backup-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const dataRoot = path.join(tempDir, "data");
    const backupRoot = path.join(tempDir, "backups");
    mkdirSync(dataRoot, { recursive: true });
    writeSampleDatabase(path.join(dataRoot, "library.db"), "library-v1");
    writeSampleDatabase(path.join(dataRoot, "player.db"), "player-v1");

    const service = new DataBackupService({
      dataRoot,
      backupRoot,
      hourlyRetention: 48,
      dailyRetention: 14,
      logger: createLogger(),
      snapshotDatabase: async () => {
        throw new Error("snapshot failed");
      },
    });

    await expect(service.createBackup({
      reason: "manual",
      now: new Date("2026-04-10T11:00:00.000Z"),
    })).rejects.toThrow("snapshot failed");

    expect(existsSync(path.join(backupRoot, "latest.json"))).toBe(false);
    expect(existsSync(path.join(backupRoot, "hourly", "2026-04-10T11-00-00.000Z"))).toBe(false);
  });

  it("restores a verified backup, creates a pre-restore snapshot, and removes stale wal/shm files", async () => {
    tempDir = path.join(os.tmpdir(), `last-music-backup-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const dataRoot = path.join(tempDir, "data");
    const backupRoot = path.join(tempDir, "backups");
    mkdirSync(dataRoot, { recursive: true });
    writeSampleDatabase(path.join(dataRoot, "library.db"), "library-v1");
    writeSampleDatabase(path.join(dataRoot, "player.db"), "player-v1");
    writeFileSync(path.join(dataRoot, "recommendation-track-index.json"), JSON.stringify({ version: 1 }), "utf8");

    const service = new DataBackupService({
      dataRoot,
      backupRoot,
      hourlyRetention: 48,
      dailyRetention: 14,
      logger: createLogger(),
    });
    const backup = await service.createBackup({
      reason: "manual",
      now: new Date("2026-04-10T10:00:00.000Z"),
    });

    writeSampleDatabase(path.join(dataRoot, "library.db"), "library-v2");
    writeSampleDatabase(path.join(dataRoot, "player.db"), "player-v2");
    writeFileSync(path.join(dataRoot, "recommendation-track-index.json"), JSON.stringify({ version: 2 }), "utf8");
    writeFileSync(path.join(dataRoot, "library.db-wal"), "stale", "utf8");
    writeFileSync(path.join(dataRoot, "library.db-shm"), "stale", "utf8");
    writeFileSync(path.join(dataRoot, "player.db-wal"), "stale", "utf8");
    writeFileSync(path.join(dataRoot, "player.db-shm"), "stale", "utf8");

    await service.restoreBackup(backup.backupId, new Date("2026-04-10T12:00:00.000Z"));

    expect(readSampleValue(path.join(dataRoot, "library.db"))).toBe("library-v1");
    expect(readSampleValue(path.join(dataRoot, "player.db"))).toBe("player-v1");
    expect(JSON.parse(readFileSync(path.join(dataRoot, "recommendation-track-index.json"), "utf8"))).toEqual({ version: 1 });
    expect(existsSync(path.join(dataRoot, "library.db-wal"))).toBe(false);
    expect(existsSync(path.join(dataRoot, "library.db-shm"))).toBe(false);
    expect(existsSync(path.join(dataRoot, "player.db-wal"))).toBe(false);
    expect(existsSync(path.join(dataRoot, "player.db-shm"))).toBe(false);
    expect(readdirSync(path.join(backupRoot, "hourly")).length).toBe(2);
  });

  it("rejects restore when a backup file checksum no longer matches the manifest", async () => {
    tempDir = path.join(os.tmpdir(), `last-music-backup-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const dataRoot = path.join(tempDir, "data");
    const backupRoot = path.join(tempDir, "backups");
    mkdirSync(dataRoot, { recursive: true });
    writeSampleDatabase(path.join(dataRoot, "library.db"), "library-v1");
    writeSampleDatabase(path.join(dataRoot, "player.db"), "player-v1");

    const service = new DataBackupService({
      dataRoot,
      backupRoot,
      hourlyRetention: 48,
      dailyRetention: 14,
      logger: createLogger(),
    });
    const backup = await service.createBackup({
      reason: "manual",
      now: new Date("2026-04-10T10:00:00.000Z"),
    });

    const backupLibraryPath = path.join(backupRoot, "hourly", backup.backupId, "library.db");
    const tampered = Buffer.from(readFileSync(backupLibraryPath));
    tampered[0] = tampered[0] === 0 ? 1 : 0;
    writeFileSync(backupLibraryPath, tampered);

    await expect(service.restoreBackup(backup.backupId, new Date("2026-04-10T12:00:00.000Z"))).rejects.toThrow(
      'Backup file "library.db" checksum did not match the manifest.',
    );
  });
});
