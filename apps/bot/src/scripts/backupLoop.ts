import { setTimeout as delay } from "node:timers/promises";

import { logger } from "../logger";
import { createConfiguredBackupService } from "./backupScriptShared";

async function main(): Promise<void> {
  const { config, service } = createConfiguredBackupService();
  const intervalMs = Math.max(1, config.backupIntervalMinutes) * 60_000;

  logger.info("Backup sidecar is running.", {
    backupRoot: config.backupRoot,
    intervalMinutes: config.backupIntervalMinutes,
    hourlyRetention: config.backupHourlyRetention,
    dailyRetention: config.backupDailyRetention,
  });

  while (true) {
    const startedAt = Date.now();
    try {
      await service.createBackup({ reason: "scheduled" });
    } catch (error) {
      logger.error("Scheduled backup iteration failed.", {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    const elapsedMs = Date.now() - startedAt;
    await delay(Math.max(15_000, intervalMs - elapsedMs));
  }
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
