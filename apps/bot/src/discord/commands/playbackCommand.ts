import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";

import { userFacingMessage } from "../../api/errors";
import type { Logger } from "../../logger";
import type { PlayerManager } from "../../player/playerManager";
import { buildNoticeCard, cardEdit, type CardTone } from "../cardDesign";
import type { Command } from "./Command";
import { requireSameVoiceChannelAsBot } from "./voiceGuard";

const PLAYBACK_SECTION = "Playback";

type PlaybackCommandOptions = {
  name: string;
  description: string;
  /** Performs the action once the member is allowed to. */
  run: (playerManager: PlayerManager, guildId: string) => Promise<unknown>;
  /** Heading of the success card, such as "Paused". */
  successTitle: string;
  successReply: string;
  /** Accent of the success card: the playback state the action leaves behind. */
  successTone: CardTone;
  /** Heading of the failure card, such as "Couldn't pause". */
  failureTitle: string;
  /** Shown when the failure has no user-facing message of its own. */
  failureReply: string;
};

/**
 * A slash command that changes playback for everyone in the voice channel.
 * The member must be in the bot's channel (or manage the server), and any
 * failure is shown as a short card while its details go to the log.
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
        await interaction.editReply(
          cardEdit(
            buildNoticeCard({
              section: PLAYBACK_SECTION,
              title: options.successTitle,
              message: options.successReply,
              tone: options.successTone,
            }),
          ),
        );
      } catch (error) {
        log.warn("Slash command failed.", {
          command: options.name,
          guildId: interaction.guildId,
          error: error instanceof Error ? error.message : String(error),
        });
        await interaction.editReply(
          cardEdit(
            buildNoticeCard({
              section: PLAYBACK_SECTION,
              title: options.failureTitle,
              message: userFacingMessage(error, options.failureReply),
              tone: "danger",
            }),
          ),
        );
      }
    },
  };
}
