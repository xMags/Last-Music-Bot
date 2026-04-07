import { existsSync } from "node:fs";
import path from "node:path";

import type { Client } from "discord.js";
import dotenv from "dotenv";
import { z } from "zod";

const repoRoot = path.resolve(__dirname, "../../..");

for (const envPath of [path.resolve(process.cwd(), ".env"), path.resolve(repoRoot, ".env")]) {
  if (existsSync(envPath)) {
    dotenv.config({ path: envPath, override: false });
  }
}

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  DISCORD_TOKEN: z.string().min(1),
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
  WEB_HOST: z.string().min(1).default("0.0.0.0"),
  WEB_PORT: z.coerce.number().int().positive().default(3000),
  WEB_URL: z.string().url().default("http://127.0.0.1:3000"),
  SQLITE_PATH: z.string().min(1).default(path.resolve(repoRoot, "data", "player.db")),
  LIBRARY_SQLITE_PATH: z.string().min(1).default(path.resolve(repoRoot, "data", "library.db")),
  DISCORD_CLIENT_SECRET: z.string().default(""),
  JWT_SECRET: z.string().min(1).default("change-me-in-production"),
});

function parseCsvIds(value: string): string[] {
  return [...new Set(value.split(",").map((entry) => entry.trim()).filter(Boolean))];
}

export type AppConfig = {
  nodeEnv: "development" | "production" | "test";
  discordToken: string;
  configuredDiscordClientId: string | null;
  configuredGuildId: string | null;
  allowedVoiceChannelIds: string[];
  lavalinkHost: string;
  lavalinkPort: number;
  lavalinkPassword: string;
  spotifyClientId: string | null;
  spotifyClientSecret: string | null;
  webHost: string;
  webPort: number;
  webUrl: string;
  sqlitePath: string;
  librarySqlitePath: string;
  discordClientSecret: string;
  jwtSecret: string;
  dashboardPath: string;
  resumeTimeoutMs: number;
};

export type RuntimeConfig = Omit<AppConfig, "configuredGuildId"> & {
  discordClientId: string;
  guildId: string;
  autoDetectedGuild: boolean;
};

export function loadConfig(): AppConfig {
  const env = envSchema.parse(process.env);

  if (env.NODE_ENV === "production" && env.JWT_SECRET === "change-me-in-production") {
    throw new Error("JWT_SECRET must be set to a non-default value in production.");
  }

  const allowedVoiceChannelIds = parseCsvIds(env.DISCORD_ALLOWED_VOICE_CHANNEL_IDS);

  return {
    nodeEnv: env.NODE_ENV,
    discordToken: env.DISCORD_TOKEN,
    configuredDiscordClientId: env.DISCORD_CLIENT_ID ?? null,
    configuredGuildId: env.DISCORD_GUILD_ID ?? null,
    allowedVoiceChannelIds,
    lavalinkHost: env.LAVALINK_HOST,
    lavalinkPort: env.LAVALINK_PORT,
    lavalinkPassword: env.LAVALINK_PASSWORD,
    spotifyClientId: env.SPOTIFY_CLIENT_ID ?? null,
    spotifyClientSecret: env.SPOTIFY_CLIENT_SECRET ?? null,
    webHost: env.WEB_HOST,
    webPort: env.WEB_PORT,
    webUrl: env.WEB_URL,
    sqlitePath: env.SQLITE_PATH,
    librarySqlitePath: env.LIBRARY_SQLITE_PATH,
    discordClientSecret: env.DISCORD_CLIENT_SECRET,
    jwtSecret: env.JWT_SECRET,
    dashboardPath: path.resolve(repoRoot, "dashboard"),
    resumeTimeoutMs: 300_000,
  };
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
