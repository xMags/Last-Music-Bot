import { appendFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

export type AuditResult = "success" | "denied" | "error";

export type AuditPrimitive = string | number | boolean | null;

export type AuditLogEvent = {
  timestamp: string;
  eventType: string;
  requestId: string | null;
  clientIp: string | null;
  actor: {
    userId: string | null;
    username: string | null;
  } | null;
  guildId: string | null;
  route: string;
  action: string;
  result: AuditResult;
  statusCode: number;
  target?: Record<string, AuditPrimitive>;
  counts?: Record<string, number>;
  reason?: string | null;
};

function isAuditFilename(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}\.jsonl$/u.test(value);
}

function formatAuditFilename(now = new Date()): string {
  return `${now.toISOString().slice(0, 10)}.jsonl`;
}

export class JsonlAuditLogger {
  private lastPrunedDay: string | null = null;

  constructor(
    private readonly auditRoot: string,
    private readonly retentionDays: number,
  ) {
    mkdirSync(this.auditRoot, { recursive: true });
  }

  write(event: AuditLogEvent): void {
    mkdirSync(this.auditRoot, { recursive: true });
    this.pruneIfNeeded(event.timestamp);

    const filename = formatAuditFilename(new Date(event.timestamp));
    const targetPath = path.join(this.auditRoot, filename);
    appendFileSync(targetPath, `${JSON.stringify(event)}\n`, "utf8");
  }

  private pruneIfNeeded(timestampIso: string): void {
    const currentDay = timestampIso.slice(0, 10);
    if (this.lastPrunedDay === currentDay) {
      return;
    }

    this.lastPrunedDay = currentDay;
    const cutoff = new Date(timestampIso);
    cutoff.setUTCDate(cutoff.getUTCDate() - this.retentionDays);
    const cutoffDay = cutoff.toISOString().slice(0, 10);

    if (!existsSync(this.auditRoot)) {
      return;
    }

    for (const entry of readdirSync(this.auditRoot, { withFileTypes: true })) {
      if (!entry.isFile() || !isAuditFilename(entry.name)) {
        continue;
      }

      const entryDay = entry.name.slice(0, 10);
      if (entryDay < cutoffDay) {
        rmSync(path.join(this.auditRoot, entry.name), { force: true });
      }
    }
  }
}
