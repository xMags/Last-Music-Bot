import { SlashCommandBuilder, ChatInputCommandInteraction } from "discord.js";
import { Command } from "./Command";
import { PlayerManager } from "../../player/playerManager";

export const skipCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("skip")
    .setDescription("Skips the currently playing track."),

  async execute(interaction: ChatInputCommandInteraction, playerManager: PlayerManager) {
    if (!interaction.guildId) return;
    await interaction.deferReply();

    try {
      await playerManager.skip(interaction.guildId);
      await interaction.editReply("Skipped the track! ⏭️");
    } catch (error: any) {
      console.error(error);
      await interaction.editReply(`Failed to skip: ${error.message || error}`);
    }
  },
};
