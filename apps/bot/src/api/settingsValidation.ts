import { z } from "zod";

import { BadRequestError } from "./errors";

/**
 * Validation for the two settings stores the dashboard writes: per user and
 * per server. Each accepts only the keys the dashboard saves, and ignores
 * unknown keys rather than rejecting them, so a dashboard that echoes back
 * extra keys it loaded keeps working.
 *
 * A value equal to the one already stored is dropped before validation, so a
 * save still works when an older stored value would no longer pass, such as a
 * default channel that has since been deleted.
 */

const settingsBodySchema = z.record(z.string().min(1).max(64), z.string().max(4_096));
const booleanSetting = z.enum(["true", "false"], { message: "Setting must be true or false." });
const discordIdSetting = z.string().regex(/^\d{1,20}$/, "Channel must be a Discord channel ID.");
const volumeSetting = z.string()
  .regex(/^\d{1,3}$/, "Volume must be a whole number from 0 to 100.")
  .refine((value) => Number(value) <= 100, "Volume must be a whole number from 0 to 100.");

const userSettingsSchema = z.object({
  saveHistory: booleanSetting.optional(),
  defaultVolume: volumeSetting.optional(),
  theme: z.enum(["dark", "midnight", "amoled"], { message: "Theme must be dark, midnight or amoled." }).optional(),
  // Home shelves the user turned off, as a comma-separated list of shelf keys.
  homeHiddenShelves: z.string()
    .regex(/^(?:[a-zA-Z]{1,32}(?:,[a-zA-Z]{1,32}){0,39})?$/, "Hidden shelves must be a list of shelf names.")
    .optional(),
});

const guildSettingsSchema = z.object({
  defaultTextChannelId: z.literal("").or(discordIdSetting).optional(),
  defaultVoiceChannelId: z.literal("").or(discordIdSetting).optional(),
  announceTracks: booleanSetting.optional(),
  autoplayEnabled: booleanSetting.optional(),
  defaultVolume: volumeSetting.optional(),
});

export type GuildChannelList = {
  textChannels: Array<{ id: string }>;
  voiceChannels: Array<{ id: string }>;
};

function withoutUnchanged(body: unknown, current: Record<string, string>): Record<string, string> {
  const settings = settingsBodySchema.parse(body);
  return Object.fromEntries(
    Object.entries(settings).filter(([key, value]) => current[key] !== value),
  );
}

function definedEntries(settings: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(settings).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

/** The user settings to write: known keys only, changed values only. */
export function parseUserSettingsUpdate(body: unknown, current: Record<string, string>): Record<string, string> {
  return definedEntries(userSettingsSchema.parse(withoutUnchanged(body, current)));
}

/**
 * The server settings to write: known keys only, changed values only. A
 * channel must belong to this server and be of the right kind, so a server's
 * admin cannot point the bot's messages or commands at another server.
 */
export function parseGuildSettingsUpdate(
  body: unknown,
  current: Record<string, string>,
  channels: GuildChannelList,
): Record<string, string> {
  const settings = definedEntries(guildSettingsSchema.parse(withoutUnchanged(body, current)));

  const textChannelId = settings.defaultTextChannelId;
  if (textChannelId && !channels.textChannels.some((channel) => channel.id === textChannelId)) {
    throw new BadRequestError("Command channel must be a text channel in this server.");
  }

  const voiceChannelId = settings.defaultVoiceChannelId;
  if (voiceChannelId && !channels.voiceChannels.some((channel) => channel.id === voiceChannelId)) {
    throw new BadRequestError("Default voice channel must be a voice channel in this server.");
  }

  return settings;
}
