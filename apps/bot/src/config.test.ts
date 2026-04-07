import { afterEach, describe, expect, it } from "vitest";
import { Collection } from "discord.js";

import { loadConfig, resolveRuntimeConfig } from "./config";

const originalEnv = { ...process.env };

describe("loadConfig", () => {
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("parses and de-duplicates allowed voice channel ids", () => {
    process.env.DISCORD_TOKEN = "token";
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
    process.env.DISCORD_CLIENT_ID = "";
    process.env.DISCORD_GUILD_ID = "";
    process.env.DISCORD_ALLOWED_VOICE_CHANNEL_IDS = "";
    process.env.LAVALINK_PASSWORD = "secret";

    const config = loadConfig();

    expect(config.allowedVoiceChannelIds).toEqual([]);
  });

  it("auto-detects the only guild when DISCORD_GUILD_ID is omitted", async () => {
    process.env.DISCORD_TOKEN = "token";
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
