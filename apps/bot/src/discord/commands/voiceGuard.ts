import { PermissionFlagsBits, type ChatInputCommandInteraction, type GuildMember } from "discord.js";

import { UserFacingError } from "../../api/errors";
import type { PlayerManager } from "../../player/playerManager";

export class VoiceGuardError extends UserFacingError {}

type BotVoicePresence = { connected: boolean; selectedVoiceChannelId: string | null };

/**
 * The one rule for who may change playback from Discord: the member must be in
 * the bot's voice channel, so someone outside it cannot pause or skip for the
 * people listening. Members with Manage Server are exempt, matching the
 * dashboard, where server admins may control playback without being in voice.
 * Used by the slash commands and the control panel alike.
 */
export function assertCanControlPlayback(
  bot: BotVoicePresence,
  memberVoiceChannelId: string | null,
  canManageGuild: boolean,
): void {
  if (!bot.connected || !bot.selectedVoiceChannelId) {
    throw new VoiceGuardError("The bot is not connected to a voice channel.");
  }

  if (canManageGuild) {
    return;
  }

  if (!memberVoiceChannelId) {
    throw new VoiceGuardError("Join the bot's voice channel to control playback.");
  }

  if (memberVoiceChannelId !== bot.selectedVoiceChannelId) {
    throw new VoiceGuardError("You must be in the same voice channel as the bot to control playback.");
  }
}

export async function requireSameVoiceChannelAsBot(
  interaction: ChatInputCommandInteraction,
  playerManager: PlayerManager,
  guildId: string,
): Promise<void> {
  const state = await playerManager.getState(guildId);
  const member = interaction.member as GuildMember | null;
  assertCanControlPlayback(
    state,
    member?.voice?.channelId ?? null,
    Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)),
  );
}
