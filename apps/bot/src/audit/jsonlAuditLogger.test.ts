import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { JsonlAuditLogger } from "./jsonlAuditLogger";

describe("JsonlAuditLogger", () => {
  let tempDir = "";

  afterEach(() => {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = "";
    }
  });

  it("appends JSONL audit events to the current UTC day file", () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-audit-"));
    const logger = new JsonlAuditLogger(tempDir, 30);

    logger.write({
      timestamp: "2026-04-10T10:00:00.000Z",
      eventType: "playlist.create",
      requestId: "req-1",
      clientIp: "127.0.0.1",
      actor: {
        userId: "user-a",
        username: "Alice",
      },
      guildId: null,
      route: "/api/playlists",
      action: "playlist_create",
      result: "success",
      statusCode: 200,
      target: {
        playlistName: "Favorites",
      },
    });

    const lines = readFileSync(path.join(tempDir, "2026-04-10.jsonl"), "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      eventType: "playlist.create",
      actor: {
        userId: "user-a",
      },
      statusCode: 200,
    });
  });

  it("prunes expired daily log files based on retention days", () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-audit-"));
    writeFileSync(path.join(tempDir, "2026-02-01.jsonl"), "{}\n", "utf8");
    writeFileSync(path.join(tempDir, "2026-04-01.jsonl"), "{}\n", "utf8");
    const logger = new JsonlAuditLogger(tempDir, 30);

    logger.write({
      timestamp: "2026-04-10T10:00:00.000Z",
      eventType: "playlist.create",
      requestId: null,
      clientIp: null,
      actor: null,
      guildId: null,
      route: "cli",
      action: "test",
      result: "success",
      statusCode: 200,
    });

    expect(() => readFileSync(path.join(tempDir, "2026-02-01.jsonl"), "utf8")).toThrow();
    expect(readFileSync(path.join(tempDir, "2026-04-01.jsonl"), "utf8")).toContain("{}");
    expect(readFileSync(path.join(tempDir, "2026-04-10.jsonl"), "utf8")).toContain("\"eventType\":\"playlist.create\"");
  });
});
