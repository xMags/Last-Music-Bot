import type { Client } from "discord.js";

export type SendableChannel = { send: (payload: unknown) => Promise<unknown> };

/**
 * Finds a channel the bot may post in on behalf of one server. Channel IDs here
 * come from stored settings, so a channel that belongs to another server is
 * refused rather than trusted: a value saved before settings were validated
 * must not let one server send the bot's messages into another.
 */
export async function fetchGuildTextChannel(
  discordClient: Client,
  channelId: string,
  guildId: string,
): Promise<SendableChannel | null> {
  let channel = discordClient.channels.cache.get(channelId) ?? null;
  if (!channel && typeof discordClient.channels.fetch === "function") {
    channel = await discordClient.channels.fetch(channelId).catch(() => null);
  }
  if (!channel || !("send" in channel) || !("guildId" in channel) || channel.guildId !== guildId) {
    return null;
  }
  return channel as unknown as SendableChannel;
}
