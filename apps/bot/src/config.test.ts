import { afterEach, describe, expect, it } from "vitest";
import { Collection } from "discord.js";

import { getOperationalWarnings, loadConfig, resolveRuntimeConfig } from "./config";

const originalEnv = { ...process.env };

describe("loadConfig", () => {
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("parses and de-duplicates allowed voice channel ids", () => {
    process.env.DISCORD_TOKEN = "token";
    process.env.PROXY_MODE = "direct";
    process.env.DISCORD_CLIENT_ID = "";
    process.env.DISCORD_GUILD_ID = "";
    process.env.DISCORD_ALLOWED_VOICE_CHANNEL_IDS = "123, 456, 123";
    process.env.LAVALINK_PASSWORD = "secret";

    const config = loadConfig();

    expect(config.allowedVoiceChannelIds).toEqual(["123", "456"]);
    expect(config.configuredDiscordClientId).toBeNull();
    expect(config.configuredGuildId).toBeNull();
  });

  it("allows voice auto-discovery when no channel ids are configured", () => {
    process.env.DISCORD_TOKEN = "token";
    process.env.PROXY_MODE = "direct";
    process.env.DISCORD_CLIENT_ID = "";
    process.env.DISCORD_GUILD_ID = "";
    process.env.DISCORD_ALLOWED_VOICE_CHANNEL_IDS = "";
    process.env.LAVALINK_PASSWORD = "secret";

    const config = loadConfig();

    expect(config.allowedVoiceChannelIds).toEqual([]);
  });

  it("parses an optional Spotify market override", () => {
    process.env.DISCORD_TOKEN = "token";
    process.env.PROXY_MODE = "direct";
    process.env.DISCORD_CLIENT_ID = "";
    process.env.DISCORD_GUILD_ID = "";
    process.env.DISCORD_ALLOWED_VOICE_CHANNEL_IDS = "";
    process.env.LAVALINK_PASSWORD = "secret";
    process.env.SPOTIFY_MARKET = "in";

    const config = loadConfig();

    expect(config.spotifyMarket).toBe("IN");
  });

  it("prefers split session and encryption keys over the legacy jwt secret", () => {
    process.env.DISCORD_TOKEN = "token";
    process.env.PROXY_MODE = "direct";
    process.env.DISCORD_CLIENT_ID = "";
    process.env.DISCORD_GUILD_ID = "";
    process.env.DISCORD_ALLOWED_VOICE_CHANNEL_IDS = "";
    process.env.LAVALINK_PASSWORD = "secret";
    process.env.JWT_SECRET = "legacy-secret";
    process.env.SESSION_SIGNING_KEY = "session-secret";
    process.env.DATA_ENCRYPTION_KEY = "data-secret";

    const config = loadConfig();

    expect(config.sessionSigningKey).toBe("session-secret");
    expect(config.dataEncryptionKey).toBe("data-secret");
    expect(config.jwtSecret).toBe("legacy-secret");
  });

  it("parses backup retention and previous-key settings", () => {
    process.env.DISCORD_TOKEN = "token";
    process.env.PROXY_MODE = "direct";
    process.env.DISCORD_CLIENT_ID = "";
    process.env.DISCORD_GUILD_ID = "";
    process.env.DISCORD_ALLOWED_VOICE_CHANNEL_IDS = "";
    process.env.LAVALINK_PASSWORD = "secret";
    process.env.SESSION_SIGNING_KEY = "session-secret";
    process.env.SESSION_SIGNING_KEY_PREVIOUS = "previous-session-secret";
    process.env.DATA_ENCRYPTION_KEY = "data-secret";
    process.env.DATA_ENCRYPTION_KEY_PREVIOUS = "previous-data-secret";
    process.env.BACKUP_ROOT = "/tmp/backups";
    process.env.BACKUP_INTERVAL_MINUTES = "30";
    process.env.BACKUP_HOURLY_RETENTION = "24";
    process.env.BACKUP_DAILY_RETENTION = "7";
    process.env.AUDIT_LOG_RETENTION_DAYS = "45";

    const config = loadConfig();

    expect(config.sessionSigningKeyPrevious).toBe("previous-session-secret");
    expect(config.dataEncryptionKeyPrevious).toBe("previous-data-secret");
    expect(config.backupRoot).toBe("/tmp/backups");
    expect(config.backupIntervalMinutes).toBe(30);
    expect(config.backupHourlyRetention).toBe(24);
    expect(config.backupDailyRetention).toBe(7);
    expect(config.auditLogRetentionDays).toBe(45);
    expect(config.auditLogRoot.endsWith("audit")).toBe(true);
  });

  it("refuses sample secrets in production, including through the legacy JWT_SECRET", () => {
    process.env.NODE_ENV = "production";
    process.env.DISCORD_TOKEN = "token";
    process.env.LAVALINK_PASSWORD = "lavalink-password";
    process.env.SESSION_SIGNING_KEY = "change-me-in-production";
    process.env.DATA_ENCRYPTION_KEY = "a".repeat(40);
    process.env.JWT_SECRET = "replace_me";

    expect(() => loadConfig()).toThrow(/SESSION_SIGNING_KEY must be set to your own secret/);

    process.env.SESSION_SIGNING_KEY = "b".repeat(40);
    process.env.DATA_ENCRYPTION_KEY = "";
    process.env.JWT_SECRET = "change_me";
    expect(() => loadConfig()).toThrow(/DATA_ENCRYPTION_KEY must be set to your own secret/);
  });

  it("ignores a sample JWT_SECRET instead of using it as a legacy key", () => {
    process.env.NODE_ENV = "production";
    process.env.DISCORD_TOKEN = "token";
    process.env.LAVALINK_PASSWORD = "lavalink-password";
    process.env.SESSION_SIGNING_KEY = "s".repeat(40);
    process.env.DATA_ENCRYPTION_KEY = "d".repeat(40);
    process.env.JWT_SECRET = "change-me-in-production";

    const config = loadConfig();

    expect(config.jwtSecret).toBeNull();
    expect(config.sessionSigningKey).toBe("s".repeat(40));
  });

  it("warns about secrets that are too short to be safe", () => {
    process.env.NODE_ENV = "production";
    process.env.DISCORD_TOKEN = "token";
    process.env.LAVALINK_PASSWORD = "lavalink-password";
    process.env.SESSION_SIGNING_KEY = "short-session";
    process.env.DATA_ENCRYPTION_KEY = "d".repeat(40);
    process.env.JWT_SECRET = "";

    const warnings = getOperationalWarnings(loadConfig());

    expect(warnings.some((warning) => warning.startsWith("SESSION_SIGNING_KEY is shorter than 32 characters"))).toBe(true);
    expect(warnings.some((warning) => warning.startsWith("DATA_ENCRYPTION_KEY is shorter"))).toBe(false);
  });

  it("reports operational warnings for deprecated and risky secret setups", () => {
    const warnings = getOperationalWarnings({
      nodeEnv: "production",
      discordToken: "token",
      proxyMode: "cloudflare_tunnel",
      configuredDiscordClientId: null,
      configuredGuildId: null,
      allowedVoiceChannelIds: [],
      lavalinkHost: "localhost",
      lavalinkPort: 2333,
      lavalinkPassword: "secret",
      spotifyClientId: null,
      spotifyClientSecret: null,
      spotifyMarket: null,
      webHost: "0.0.0.0",
      webPort: 3000,
      webUrl: "https://music.example.com",
      sqlitePath: "/tmp/player.db",
      librarySqlitePath: "/tmp/library.db",
      discordClientSecret: "",
      sessionSigningKey: "change-me-in-production",
      sessionSigningKeyPrevious: null,
      dataEncryptionKey: "change-me-in-production",
      dataEncryptionKeyPrevious: null,
      jwtSecret: "legacy-secret",
      backupRoot: "/tmp/backups",
      backupIntervalMinutes: 60,
      backupHourlyRetention: 48,
      backupDailyRetention: 14,
      auditLogRetentionDays: 30,
      auditLogRoot: "/tmp/audit",
      dashboardPath: "/tmp/dashboard",
      resumeTimeoutMs: 300_000,
    });

    expect(warnings).toEqual(expect.arrayContaining([
      "SESSION_SIGNING_KEY is still using a sample value.",
      "DATA_ENCRYPTION_KEY is still using a sample value.",
      "SESSION_SIGNING_KEY and DATA_ENCRYPTION_KEY are identical. Split them before long-term production use.",
      "JWT_SECRET is deprecated. Keep it only temporarily during secret rotation or legacy decryption migration.",
      "No previous rotation keys are configured. Set *_PREVIOUS values temporarily when rotating active secrets.",
    ]));
  });

  it("parses the proxy mode for cloudflare tunnel deployments", () => {
    process.env.DISCORD_TOKEN = "token";
    process.env.PROXY_MODE = "cloudflare_tunnel";
    process.env.DISCORD_CLIENT_ID = "";
    process.env.DISCORD_GUILD_ID = "";
    process.env.DISCORD_ALLOWED_VOICE_CHANNEL_IDS = "";
    process.env.LAVALINK_PASSWORD = "secret";

    const config = loadConfig();

    expect(config.proxyMode).toBe("cloudflare_tunnel");
  });

  it("auto-detects the only guild when DISCORD_GUILD_ID is omitted", async () => {
    process.env.DISCORD_TOKEN = "token";
    process.env.PROXY_MODE = "direct";
    process.env.DISCORD_CLIENT_ID = "";
    process.env.DISCORD_GUILD_ID = "";
    process.env.DISCORD_ALLOWED_VOICE_CHANNEL_IDS = "123";
    process.env.LAVALINK_PASSWORD = "secret";

    const config = loadConfig();
    const client = {
      user: {
        id: "client-1",
      },
      guilds: {
        fetch: async () =>
          new Collection<string, { id: string }>([["guild-1", { id: "guild-1" }]]),
      },
    } as unknown as Parameters<typeof resolveRuntimeConfig>[1];

    const runtimeConfig = await resolveRuntimeConfig(config, client);

    expect(runtimeConfig.discordClientId).toBe("client-1");
    expect(runtimeConfig.guildId).toBe("guild-1");
    expect(runtimeConfig.autoDetectedGuild).toBe(true);
  });

  it("keeps working when the bot belongs to multiple guilds", async () => {
    process.env.DISCORD_TOKEN = "token";
    process.env.PROXY_MODE = "direct";
    process.env.DISCORD_CLIENT_ID = "";
    process.env.DISCORD_GUILD_ID = "";
    process.env.DISCORD_ALLOWED_VOICE_CHANNEL_IDS = "";
    process.env.LAVALINK_PASSWORD = "secret";

    const config = loadConfig();
    const client = {
      user: {
        id: "client-1",
      },
      guilds: {
        fetch: async () =>
          new Collection<string, { id: string }>([
            ["guild-2", { id: "guild-2" }],
            ["guild-1", { id: "guild-1" }],
          ]),
      },
    } as unknown as Parameters<typeof resolveRuntimeConfig>[1];

    const runtimeConfig = await resolveRuntimeConfig(config, client);

    expect(runtimeConfig.guildId).toBe("guild-1");
    expect(runtimeConfig.autoDetectedGuild).toBe(true);
  });
});
