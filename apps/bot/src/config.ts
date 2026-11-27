import { existsSync } from "node:fs";
import path from "node:path";

import type { Client } from "discord.js";
import dotenv from "dotenv";
import { z } from "zod";
import type { Logger } from "./logger";
import { isYouTubeMusicChartSetting, type YouTubeMusicChartSetting } from "./youtube/youtubeChartsService";

const repoRoot = path.resolve(__dirname, "../../..");

for (const envPath of [path.resolve(process.cwd(), ".env"), path.resolve(repoRoot, ".env")]) {
  if (existsSync(envPath)) {
    dotenv.config({ path: envPath, override: false });
  }
}

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  DISCORD_TOKEN: z.string().min(1),
  PROXY_MODE: z.enum(["direct", "cloudflare_tunnel"]).default("direct"),
  SESSION_SIGNING_KEY: z.preprocess(
    (value) => {
      if (typeof value !== "string") {
        return undefined;
      }

      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    },
    z.string().min(1).optional(),
  ),
  SESSION_SIGNING_KEY_PREVIOUS: z.preprocess(
    (value) => {
      if (typeof value !== "string") {
        return undefined;
      }

      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    },
    z.string().min(1).optional(),
  ),
  DATA_ENCRYPTION_KEY: z.preprocess(
    (value) => {
      if (typeof value !== "string") {
        return undefined;
      }

      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    },
    z.string().min(1).optional(),
  ),
  DATA_ENCRYPTION_KEY_PREVIOUS: z.preprocess(
    (value) => {
      if (typeof value !== "string") {
        return undefined;
      }

      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    },
    z.string().min(1).optional(),
  ),
  DISCORD_CLIENT_ID: z.preprocess(
    (value) => {
      if (typeof value !== "string") {
        return value;
      }

      const trimmed = value.trim();
      if (!trimmed || trimmed === "replace_me") {
        return undefined;
      }

      return trimmed;
    },
    z.string().min(1).optional(),
  ),
  DISCORD_GUILD_ID: z.preprocess(
    (value) => {
      if (typeof value !== "string") {
        return value;
      }

      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    },
    z.string().min(1).optional(),
  ),
  DISCORD_ALLOWED_VOICE_CHANNEL_IDS: z.preprocess(
    (value) => {
      if (typeof value !== "string") {
        return "";
      }

      return value;
    },
    z.string().default(""),
  ),
  LAVALINK_HOST: z.string().min(1).default("lavalink"),
  LAVALINK_PORT: z.coerce.number().int().positive().default(2333),
  LAVALINK_PASSWORD: z.string().min(1),
  SPOTIFY_CLIENT_ID: z.preprocess(
    (value) => {
      if (typeof value !== "string") {
        return undefined;
      }

      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    },
    z.string().min(1).optional(),
  ),
  SPOTIFY_CLIENT_SECRET: z.preprocess(
    (value) => {
      if (typeof value !== "string") {
        return undefined;
      }

      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    },
    z.string().min(1).optional(),
  ),
  SPOTIFY_MARKET: z.preprocess(
    (value) => {
      if (typeof value !== "string") {
        return undefined;
      }

      const trimmed = value.trim().toUpperCase();
      return trimmed.length > 0 ? trimmed : undefined;
    },
    z.string().regex(/^[A-Z]{2}$/).optional(),
  ),
  WEB_HOST: z.string().min(1).default("0.0.0.0"),
  WEB_PORT: z.coerce.number().int().positive().default(3000),
  WEB_URL: z.string().url().default("http://127.0.0.1:3000"),
  SQLITE_PATH: z.string().min(1).default(path.resolve(repoRoot, "data", "player.db")),
  LIBRARY_SQLITE_PATH: z.string().min(1).default(path.resolve(repoRoot, "data", "library.db")),
  BACKUP_ROOT: z.string().min(1).default(path.resolve(repoRoot, "backups")),
  BACKUP_INTERVAL_MINUTES: z.coerce.number().int().positive().default(60),
  BACKUP_HOURLY_RETENTION: z.coerce.number().int().nonnegative().default(48),
  BACKUP_DAILY_RETENTION: z.coerce.number().int().nonnegative().default(14),
  AUDIT_LOG_RETENTION_DAYS: z.coerce.number().int().positive().default(30),
  // Comma-separated YouTube Music charts for the Home page; see youtubeChartsService.
  YOUTUBE_MUSIC_CHARTS: z.string().default("global,auto"),
  DISCORD_CLIENT_SECRET: z.string().default(""),
  JWT_SECRET: z.preprocess(
    (value) => {
      if (typeof value !== "string") {
        return undefined;
      }

      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    },
    z.string().min(1).optional(),
  ),
});

function parseCsvIds(value: string): string[] {
  return [...new Set(value.split(",").map((entry) => entry.trim()).filter(Boolean))];
}

export type AppConfig = {
  nodeEnv: "development" | "production" | "test";
  discordToken: string;
  proxyMode: "direct" | "cloudflare_tunnel";
  configuredDiscordClientId: string | null;
  configuredGuildId: string | null;
  allowedVoiceChannelIds: string[];
  lavalinkHost: string;
  lavalinkPort: number;
  lavalinkPassword: string;
  spotifyClientId: string | null;
  spotifyClientSecret: string | null;
  spotifyMarket?: string | null;
  /** YouTube Music charts shown on Home, in order. Empty hides the shelf. */
  youtubeMusicCharts?: YouTubeMusicChartSetting[];
  /** Names in YOUTUBE_MUSIC_CHARTS that are not known charts. */
  unknownYouTubeMusicCharts?: string[];
  webHost: string;
  webPort: number;
  webUrl: string;
  sqlitePath: string;
  librarySqlitePath: string;
  discordClientSecret: string;
  sessionSigningKey: string;
  sessionSigningKeyPrevious: string | null;
  dataEncryptionKey: string;
  dataEncryptionKeyPrevious: string | null;
  jwtSecret: string | null;
  backupRoot: string;
  backupIntervalMinutes: number;
  backupHourlyRetention: number;
  backupDailyRetention: number;
  auditLogRetentionDays: number;
  auditLogRoot: string;
  dashboardPath: string;
  resumeTimeoutMs: number;
};

export type RuntimeConfig = Omit<AppConfig, "configuredGuildId"> & {
  discordClientId: string;
  guildId: string;
  autoDetectedGuild: boolean;
};

/** Splits the setting into known chart names and unknown ones (reported as a warning). */
function parseYouTubeMusicCharts(value: string): { known: YouTubeMusicChartSetting[]; unknown: string[] } {
  const names = [...new Set(value.split(",").map((name) => name.trim().toLowerCase()).filter(Boolean))];
  return {
    known: names.filter(isYouTubeMusicChartSetting),
    unknown: names.filter((name) => !isYouTubeMusicChartSetting(name)),
  };
}

/** Secrets shorter than this are accepted with a warning, not refused, so existing installs keep starting. */
export const RECOMMENDED_SECRET_LENGTH = 32;
const GENERATE_SECRET_HINT = "Generate one with `openssl rand -hex 32`.";

/** Sample values from docs and .env templates; a secret set to one of these counts as unset. */
const PLACEHOLDER_SECRETS = new Set([
  "change-me-in-production",
  "change_me_in_production",
  "change-me",
  "change_me",
  "changeme",
  "replace_me",
  "replace-me",
  "change_this_password",
  "change_this_cipher_token",
  "secret",
  "password",
]);

export function isPlaceholderSecret(value: string | null | undefined): boolean {
  return Boolean(value) && PLACEHOLDER_SECRETS.has(String(value).trim().toLowerCase());
}

/** A secret, or null when it is missing or still a sample value. */
function realSecret(value: string | undefined): string | null {
  return value && !isPlaceholderSecret(value) ? value : null;
}

export function loadConfig(): AppConfig {
  const env = envSchema.parse(process.env);
  const youtubeMusicCharts = parseYouTubeMusicCharts(env.YOUTUBE_MUSIC_CHARTS);
  // A sample value is never used as a key: anyone who has read the template knows it.
  const legacyJwtSecret = realSecret(env.JWT_SECRET);
  const configuredSessionKey = realSecret(env.SESSION_SIGNING_KEY) ?? legacyJwtSecret;
  const configuredDataKey = realSecret(env.DATA_ENCRYPTION_KEY) ?? legacyJwtSecret;
  const auditLogRoot = path.resolve(path.dirname(env.LIBRARY_SQLITE_PATH), "audit");

  if (env.NODE_ENV === "production" && !configuredSessionKey) {
    throw new Error(`SESSION_SIGNING_KEY must be set to your own secret in production (it is missing or a sample value). ${GENERATE_SECRET_HINT}`);
  }

  if (env.NODE_ENV === "production" && !configuredDataKey) {
    throw new Error(`DATA_ENCRYPTION_KEY must be set to your own secret in production (it is missing or a sample value). ${GENERATE_SECRET_HINT}`);
  }

  // Outside production (local development) a fixed sample key is allowed, with a warning.
  const sessionSigningKey = configuredSessionKey ?? "change-me-in-production";
  const dataEncryptionKey = configuredDataKey ?? "change-me-in-production";

  const allowedVoiceChannelIds = parseCsvIds(env.DISCORD_ALLOWED_VOICE_CHANNEL_IDS);

  return {
    nodeEnv: env.NODE_ENV,
    discordToken: env.DISCORD_TOKEN,
    proxyMode: env.PROXY_MODE,
    configuredDiscordClientId: env.DISCORD_CLIENT_ID ?? null,
    configuredGuildId: env.DISCORD_GUILD_ID ?? null,
    allowedVoiceChannelIds,
    lavalinkHost: env.LAVALINK_HOST,
    lavalinkPort: env.LAVALINK_PORT,
    lavalinkPassword: env.LAVALINK_PASSWORD,
    spotifyClientId: env.SPOTIFY_CLIENT_ID ?? null,
    spotifyClientSecret: env.SPOTIFY_CLIENT_SECRET ?? null,
    spotifyMarket: env.SPOTIFY_MARKET ?? null,
    youtubeMusicCharts: youtubeMusicCharts.known,
    unknownYouTubeMusicCharts: youtubeMusicCharts.unknown,
    webHost: env.WEB_HOST,
    webPort: env.WEB_PORT,
    webUrl: env.WEB_URL,
    sqlitePath: env.SQLITE_PATH,
    librarySqlitePath: env.LIBRARY_SQLITE_PATH,
    discordClientSecret: env.DISCORD_CLIENT_SECRET,
    sessionSigningKey,
    sessionSigningKeyPrevious: realSecret(env.SESSION_SIGNING_KEY_PREVIOUS),
    dataEncryptionKey,
    dataEncryptionKeyPrevious: realSecret(env.DATA_ENCRYPTION_KEY_PREVIOUS),
    jwtSecret: legacyJwtSecret,
    backupRoot: env.BACKUP_ROOT,
    backupIntervalMinutes: env.BACKUP_INTERVAL_MINUTES,
    backupHourlyRetention: env.BACKUP_HOURLY_RETENTION,
    backupDailyRetention: env.BACKUP_DAILY_RETENTION,
    auditLogRetentionDays: env.AUDIT_LOG_RETENTION_DAYS,
    auditLogRoot,
    dashboardPath: path.resolve(repoRoot, "dashboard"),
    resumeTimeoutMs: 300_000,
  };
}

export function getOperationalWarnings(config: AppConfig): string[] {
  const warnings: string[] = [];

  if (config.unknownYouTubeMusicCharts?.length) {
    warnings.push(`YOUTUBE_MUSIC_CHARTS has unknown names, ignored: ${config.unknownYouTubeMusicCharts.join(", ")}.`);
  }

  if (isPlaceholderSecret(config.sessionSigningKey)) {
    warnings.push("SESSION_SIGNING_KEY is still using a sample value.");
  } else if (config.sessionSigningKey.length < RECOMMENDED_SECRET_LENGTH) {
    warnings.push(`SESSION_SIGNING_KEY is shorter than ${RECOMMENDED_SECRET_LENGTH} characters and could be guessed. ${GENERATE_SECRET_HINT}`);
  }

  if (isPlaceholderSecret(config.dataEncryptionKey)) {
    warnings.push("DATA_ENCRYPTION_KEY is still using a sample value.");
  } else if (config.dataEncryptionKey.length < RECOMMENDED_SECRET_LENGTH) {
    warnings.push(`DATA_ENCRYPTION_KEY is shorter than ${RECOMMENDED_SECRET_LENGTH} characters and could be guessed. ${GENERATE_SECRET_HINT}`);
  }

  if (isPlaceholderSecret(config.lavalinkPassword)) {
    warnings.push("LAVALINK_PASSWORD is still using a sample value. It is only reachable inside the Docker network by default, but set your own.");
  }

  if (config.sessionSigningKey === config.dataEncryptionKey) {
    warnings.push("SESSION_SIGNING_KEY and DATA_ENCRYPTION_KEY are identical. Split them before long-term production use.");
  }

  if (config.jwtSecret) {
    warnings.push("JWT_SECRET is deprecated. Keep it only temporarily during secret rotation or legacy decryption migration.");
  }

  if (!config.sessionSigningKeyPrevious && !config.dataEncryptionKeyPrevious && config.nodeEnv === "production") {
    warnings.push("No previous rotation keys are configured. Set *_PREVIOUS values temporarily when rotating active secrets.");
  }

  return warnings;
}

export function logOperationalWarnings(config: AppConfig, logger: Logger): void {
  for (const warning of getOperationalWarnings(config)) {
    logger.warn(warning, {
      webUrl: config.webUrl,
      proxyMode: config.proxyMode,
    });
  }
}

export async function resolveRuntimeConfig(
  config: AppConfig,
  discordClient: Client,
): Promise<RuntimeConfig> {
  const discordClientId = config.configuredDiscordClientId ?? discordClient.user?.id ?? null;

  if (!discordClientId) {
    throw new Error("Unable to resolve the Discord client ID from the logged-in bot.");
  }

  if (config.configuredGuildId) {
    const guild = await discordClient.guilds.fetch(config.configuredGuildId).catch(() => null);

    if (!guild) {
      throw new Error(
        `Bot is not in the configured guild ${config.configuredGuildId}. Update DISCORD_GUILD_ID or invite the bot there first.`,
      );
    }

    return {
      ...config,
      discordClientId,
      guildId: config.configuredGuildId,
      autoDetectedGuild: false,
    };
  }

  const guilds = await discordClient.guilds.fetch();
  const guildIds = [...guilds.keys()].sort();

  if (guildIds.length === 0) {
    throw new Error("Bot is not in any Discord server yet. Invite it to your server first.");
  }

  return {
    ...config,
    discordClientId,
    guildId: guildIds[0],
    autoDetectedGuild: true,
  };
}
