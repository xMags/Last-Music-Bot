import { randomBytes } from "node:crypto";

function generateSecret(): string {
  return randomBytes(32).toString("base64url");
}

function main(): void {
  const nextSessionSigningKey = generateSecret();
  const nextDataEncryptionKey = generateSecret();

  process.stdout.write([
    "# Last Music Bot secret rotation helper",
    "",
    "Generate and copy these values into your .env manually:",
    `SESSION_SIGNING_KEY=${nextSessionSigningKey}`,
    `DATA_ENCRYPTION_KEY=${nextDataEncryptionKey}`,
    "",
    "Recommended rollout order:",
    "1. Move the current SESSION_SIGNING_KEY into SESSION_SIGNING_KEY_PREVIOUS.",
    "2. Move the current DATA_ENCRYPTION_KEY into DATA_ENCRYPTION_KEY_PREVIOUS.",
    "3. Set SESSION_SIGNING_KEY and DATA_ENCRYPTION_KEY to the new values above.",
    "4. Keep JWT_SECRET only if you still need legacy compatibility during migration.",
    "5. Restart the bot and backup sidecar.",
    "6. Expect a one-time dashboard re-login after session-signing rotation.",
    "7. After old sessions and linked-account refresh windows are no longer needed, remove the *_PREVIOUS values.",
    "",
    "Backups cover runtime user data only. They do not include your .env or secret files.",
  ].join("\n"));
  process.stdout.write("\n");
}

main();
