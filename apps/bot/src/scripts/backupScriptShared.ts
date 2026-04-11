import path from "node:path";

import { JsonlAuditLogger } from "../audit/jsonlAuditLogger";
import { DataBackupService } from "../backup/dataBackupService";
import { type AppConfig, loadConfig, logOperationalWarnings } from "../config";
import { logger } from "../logger";

export function resolveBackupDataRoot(config: AppConfig): string {
  const roots = [...new Set([
    path.dirname(config.sqlitePath),
    path.dirname(config.librarySqlitePath),
  ])];

  if (roots.length !== 1) {
    throw new Error("Backup tooling expects SQLITE_PATH and LIBRARY_SQLITE_PATH to be in the same data directory.");
  }

  return roots[0]!;
}

export function createConfiguredBackupService(): {
  config: AppConfig;
  service: DataBackupService;
} {
  const config = loadConfig();
  logOperationalWarnings(config, logger);
  const auditLogger = new JsonlAuditLogger(config.auditLogRoot, config.auditLogRetentionDays);
  const service = new DataBackupService({
    dataRoot: resolveBackupDataRoot(config),
    backupRoot: config.backupRoot,
    hourlyRetention: config.backupHourlyRetention,
    dailyRetention: config.backupDailyRetention,
    logger,
    auditLogger,
  });

  return {
    config,
    service,
  };
}
