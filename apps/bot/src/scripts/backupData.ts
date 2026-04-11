import { createConfiguredBackupService } from "./backupScriptShared";

async function main(): Promise<void> {
  const { service } = createConfiguredBackupService();
  const reason = (process.argv[2] ?? "manual").trim() || "manual";
  const manifest = await service.createBackup({ reason });

  process.stdout.write(`${JSON.stringify({
    backupId: manifest.backupId,
    createdAt: manifest.createdAt,
    reason: manifest.reason,
    files: manifest.files.map((file) => file.name),
  }, null, 2)}\n`);
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
