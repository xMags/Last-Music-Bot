import { PermissionFlagsBits, type ChatInputCommandInteraction, type GuildMember } from "discord.js";

import { UserFacingError } from "../../api/errors";
import type { PlayerManager } from "../../player/playerManager";

export class VoiceGuardError extends UserFacingError {}

/**
 * Lets a member control playback only from the bot's own voice channel, so
 * someone outside it cannot pause or skip for the people listening. Members
 * with Manage Server are exempt, matching the dashboard, where server admins
 * may control playback without being in voice.
 */
export async function requireSameVoiceChannelAsBot(
  interaction: ChatInputCommandInteraction,
  playerManager: PlayerManager,
  guildId: string,
): Promise<void> {
  const state = await playerManager.getState(guildId);
  if (!state.connected || !state.selectedVoiceChannelId) {
    throw new VoiceGuardError("The bot is not connected to a voice channel.");
  }

  if (interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    return;
  }

  const member = interaction.member as GuildMember | null;
  const memberVoiceChannelId = member?.voice?.channelId ?? null;
  if (!memberVoiceChannelId) {
    throw new VoiceGuardError("Join the bot's voice channel to use that command.");
  }

  if (memberVoiceChannelId !== state.selectedVoiceChannelId) {
    throw new VoiceGuardError("You must be in the same voice channel as the bot to use that command.");
  }
}
