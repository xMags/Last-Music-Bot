import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

import type { JsonlAuditLogger } from "../audit/jsonlAuditLogger";
import type { Logger } from "../logger";

const BACKUP_BUSY_RETRY_ATTEMPTS = 5;
const BACKUP_BUSY_RETRY_DELAY_MS = 250;

type SnapshotTargetName = "library.db" | "player.db";
type BackupFileName = SnapshotTargetName | "recommendation-track-index.json";

export type BackupManifestFile = {
  name: BackupFileName;
  sourcePath: string;
  relativePath: string;
  sizeBytes: number;
  sha256: string;
};

export type BackupManifest = {
  backupId: string;
  createdAt: string;
  reason: string;
  files: BackupManifestFile[];
  source: {
    libraryDbPath: string;
    playerDbPath: string;
    recommendationIndexPath: string;
  };
};

export type CreateBackupOptions = {
  reason?: string;
  now?: Date;
};

type BackupSnapshotFunction = (sourcePath: string, destinationPath: string) => Promise<void>;

type DataBackupServiceOptions = {
  dataRoot: string;
  backupRoot: string;
  hourlyRetention: number;
  dailyRetention: number;
  logger: Logger;
  auditLogger?: JsonlAuditLogger;
  snapshotDatabase?: BackupSnapshotFunction;
};

function toBackupId(now: Date): string {
  return now.toISOString().replace(/:/g, "-");
}

function computeSha256(filePath: string): string {
  const hash = createHash("sha256");
  hash.update(readFileSync(filePath));
  return hash.digest("hex");
}

function escapeSqlLiteral(value: string): string {
  return value.replace(/\\/g, "/").replace(/'/g, "''");
}

function isBusyError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /busy|locked/i.test(message);
}

async function sqliteVacuumSnapshot(sourcePath: string, destinationPath: string): Promise<void> {
  let attempt = 0;

  while (attempt < BACKUP_BUSY_RETRY_ATTEMPTS) {
    attempt += 1;
    const database = new DatabaseSync(sourcePath, {
      readOnly: true,
      timeout: 5_000,
    });

    try {
      database.exec(`VACUUM INTO '${escapeSqlLiteral(destinationPath)}'`);
      return;
    } catch (error) {
      database.close();
      rmSync(destinationPath, { force: true });
      if (!isBusyError(error) || attempt >= BACKUP_BUSY_RETRY_ATTEMPTS) {
        throw error;
      }

      await delay(BACKUP_BUSY_RETRY_DELAY_MS);
      continue;
    } finally {
      try {
        database.close();
      } catch {
        // Ignore duplicate close during retry handling.
      }
    }
  }
}

export class DataBackupService {
  private readonly sourcePaths: Record<BackupFileName, string>;
  private readonly snapshotDatabase: BackupSnapshotFunction;

  constructor(private readonly options: DataBackupServiceOptions) {
    this.sourcePaths = {
      "library.db": path.join(options.dataRoot, "library.db"),
      "player.db": path.join(options.dataRoot, "player.db"),
      "recommendation-track-index.json": path.join(options.dataRoot, "recommendation-track-index.json"),
    };
    this.snapshotDatabase = options.snapshotDatabase ?? sqliteVacuumSnapshot;
  }

  async createBackup({ reason = "manual", now = new Date() }: CreateBackupOptions = {}): Promise<BackupManifest> {
    const backupId = toBackupId(now);
    const hourlyRoot = path.join(this.options.backupRoot, "hourly");
    const dailyRoot = path.join(this.options.backupRoot, "daily");
    const stagingRoot = path.join(this.options.backupRoot, ".staging");
    const stagingPath = path.join(stagingRoot, `${backupId}-${randomUUID()}`);
    const hourlyDestination = path.join(hourlyRoot, backupId);
    const dailyDestination = path.join(dailyRoot, now.toISOString().slice(0, 10));

    mkdirSync(stagingPath, { recursive: true });
    mkdirSync(hourlyRoot, { recursive: true });
    mkdirSync(dailyRoot, { recursive: true });

    try {
      await this.snapshotDatabase(this.sourcePaths["library.db"], path.join(stagingPath, "library.db"));
      await this.snapshotDatabase(this.sourcePaths["player.db"], path.join(stagingPath, "player.db"));

      if (existsSync(this.sourcePaths["recommendation-track-index.json"])) {
        copyFileSync(
          this.sourcePaths["recommendation-track-index.json"],
          path.join(stagingPath, "recommendation-track-index.json"),
        );
      }

      const manifest = this.buildManifest(backupId, now.toISOString(), reason, stagingPath);
      writeFileSync(path.join(stagingPath, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

      rmSync(hourlyDestination, { recursive: true, force: true });
      renameSync(stagingPath, hourlyDestination);
      this.writeLatestPointer(manifest);
      this.refreshDailySnapshot(hourlyDestination, dailyDestination);
      this.pruneRetainedDirectories(hourlyRoot, this.options.hourlyRetention);
      this.pruneRetainedDirectories(dailyRoot, this.options.dailyRetention);

      this.options.logger.info("Data backup completed.", {
        backupId,
        reason,
        backupRoot: this.options.backupRoot,
      });
      this.options.auditLogger?.write({
        timestamp: now.toISOString(),
        eventType: "backup.create",
        requestId: null,
        clientIp: null,
        actor: null,
        guildId: null,
        route: "cli",
        action: "backup_create",
        result: "success",
        statusCode: 200,
        target: {
          backupId,
          reason,
        },
        counts: {
          files: manifest.files.length,
        },
      });

      return manifest;
    } catch (error) {
      rmSync(stagingPath, { recursive: true, force: true });
      this.options.logger.error("Data backup failed.", {
        backupId,
        reason,
        error: error instanceof Error ? error.message : String(error),
      });
      this.options.auditLogger?.write({
        timestamp: now.toISOString(),
        eventType: "backup.create",
        requestId: null,
        clientIp: null,
        actor: null,
        guildId: null,
        route: "cli",
        action: "backup_create",
        result: "error",
        statusCode: 500,
        target: {
          backupId,
          reason,
        },
        reason: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  async restoreBackup(backupId: string, now = new Date()): Promise<BackupManifest> {
    try {
      const backupPath = path.join(this.options.backupRoot, "hourly", backupId);
      const manifestPath = path.join(backupPath, "manifest.json");

      if (!existsSync(manifestPath)) {
        throw new Error(`Backup "${backupId}" was not found.`);
      }

      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as BackupManifest;
      this.verifyManifest(backupPath, manifest);

      await this.createBackup({
        reason: `pre_restore:${backupId}`,
        now,
      });

      for (const file of manifest.files) {
        const sourcePath = path.join(backupPath, file.relativePath);
        const destinationPath = this.sourcePaths[file.name];

        mkdirSync(path.dirname(destinationPath), { recursive: true });
        copyFileSync(sourcePath, destinationPath);
      }

      for (const staleFile of [
        `${this.sourcePaths["library.db"]}-wal`,
        `${this.sourcePaths["library.db"]}-shm`,
        `${this.sourcePaths["player.db"]}-wal`,
        `${this.sourcePaths["player.db"]}-shm`,
      ]) {
        rmSync(staleFile, { force: true });
      }

      this.options.logger.warn("Backup restore completed.", {
        backupId,
        restoredAt: now.toISOString(),
      });
      this.options.auditLogger?.write({
        timestamp: now.toISOString(),
        eventType: "backup.restore",
        requestId: null,
        clientIp: null,
        actor: null,
        guildId: null,
        route: "cli",
        action: "backup_restore",
        result: "success",
        statusCode: 200,
        target: {
          backupId,
        },
        counts: {
          files: manifest.files.length,
        },
      });

      return manifest;
    } catch (error) {
      this.options.logger.error("Backup restore failed.", {
        backupId,
        error: error instanceof Error ? error.message : String(error),
      });
      this.options.auditLogger?.write({
        timestamp: now.toISOString(),
        eventType: "backup.restore",
        requestId: null,
        clientIp: null,
        actor: null,
        guildId: null,
        route: "cli",
        action: "backup_restore",
        result: "error",
        statusCode: 500,
        target: {
          backupId,
        },
        reason: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  private buildManifest(
    backupId: string,
    createdAt: string,
    reason: string,
    backupDirectory: string,
  ): BackupManifest {
    const files: BackupManifestFile[] = [];

    for (const [name, sourcePath] of Object.entries(this.sourcePaths) as Array<[BackupFileName, string]>) {
      const backupPath = path.join(backupDirectory, name);
      if (!existsSync(backupPath)) {
        continue;
      }

      files.push({
        name,
        sourcePath,
        relativePath: name,
        sizeBytes: statSync(backupPath).size,
        sha256: computeSha256(backupPath),
      });
    }

    return {
      backupId,
      createdAt,
      reason,
      files,
      source: {
        libraryDbPath: this.sourcePaths["library.db"],
        playerDbPath: this.sourcePaths["player.db"],
        recommendationIndexPath: this.sourcePaths["recommendation-track-index.json"],
      },
    };
  }

  private verifyManifest(backupPath: string, manifest: BackupManifest): void {
    for (const file of manifest.files) {
      const filePath = path.join(backupPath, file.relativePath);
      if (!existsSync(filePath)) {
        throw new Error(`Backup file "${file.relativePath}" is missing.`);
      }

      const stats = statSync(filePath);
      if (stats.size !== file.sizeBytes) {
        throw new Error(`Backup file "${file.relativePath}" size did not match the manifest.`);
      }

      const checksum = computeSha256(filePath);
      if (checksum !== file.sha256) {
        throw new Error(`Backup file "${file.relativePath}" checksum did not match the manifest.`);
      }
    }
  }

  private writeLatestPointer(manifest: BackupManifest): void {
    mkdirSync(this.options.backupRoot, { recursive: true });
    writeFileSync(
      path.join(this.options.backupRoot, "latest.json"),
      JSON.stringify({
        backupId: manifest.backupId,
        createdAt: manifest.createdAt,
        reason: manifest.reason,
      }, null, 2),
      "utf8",
    );
  }

  private refreshDailySnapshot(hourlySource: string, dailyDestination: string): void {
    rmSync(dailyDestination, { recursive: true, force: true });
    mkdirSync(dailyDestination, { recursive: true });

    for (const entry of readdirSync(hourlySource, { withFileTypes: true })) {
      if (!entry.isFile()) {
        continue;
      }

      copyFileSync(path.join(hourlySource, entry.name), path.join(dailyDestination, entry.name));
    }
  }

  private pruneRetainedDirectories(rootPath: string, maxEntries: number): void {
    if (maxEntries <= 0 || !existsSync(rootPath)) {
      return;
    }

    const directories = readdirSync(rootPath, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    const overflow = directories.length - maxEntries;
    if (overflow <= 0) {
      return;
    }

    for (const name of directories.slice(0, overflow)) {
      rmSync(path.join(rootPath, name), { recursive: true, force: true });
    }
  }
}
