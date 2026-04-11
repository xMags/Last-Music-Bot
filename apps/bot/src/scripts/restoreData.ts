import { createConfiguredBackupService } from "./backupScriptShared";

async function main(): Promise<void> {
  const backupId = (process.argv[2] ?? "").trim();
  if (!backupId) {
    throw new Error("Usage: node dist/scripts/restoreData.js <backup-id>");
  }

  const { service } = createConfiguredBackupService();
  const manifest = await service.restoreBackup(backupId);

  process.stdout.write(`${JSON.stringify({
    restoredBackupId: backupId,
    restoredAt: new Date().toISOString(),
    files: manifest.files.map((file) => file.name),
  }, null, 2)}\n`);
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
