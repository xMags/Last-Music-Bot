import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";

import { userFacingMessage } from "../../api/errors";
import type { Logger } from "../../logger";
import type { PlayerManager } from "../../player/playerManager";
import type { Command } from "./Command";
import { requireSameVoiceChannelAsBot } from "./voiceGuard";

type PlaybackCommandOptions = {
  name: string;
  description: string;
  /** Performs the action once the member is allowed to. */
  run: (playerManager: PlayerManager, guildId: string) => Promise<unknown>;
  successReply: string;
  /** Shown when the failure has no user-facing message of its own. */
  failureReply: string;
};

/**
 * A slash command that changes playback for everyone in the voice channel.
 * The member must be in the bot's channel (or manage the server), and any
 * failure is shown as plain text while its details go to the log.
 */
export function createPlaybackCommand(options: PlaybackCommandOptions): Command {
  return {
    data: new SlashCommandBuilder().setName(options.name).setDescription(options.description),

    async execute(interaction: ChatInputCommandInteraction, playerManager: PlayerManager, log: Logger) {
      if (!interaction.guildId) return;
      await interaction.deferReply();

      try {
        await requireSameVoiceChannelAsBot(interaction, playerManager, interaction.guildId);
        await options.run(playerManager, interaction.guildId);
        await interaction.editReply(options.successReply);
      } catch (error) {
        log.warn("Slash command failed.", {
          command: options.name,
          guildId: interaction.guildId,
          error: error instanceof Error ? error.message : String(error),
        });
        await interaction.editReply(userFacingMessage(error, options.failureReply));
      }
    },
  };
}
