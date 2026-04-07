import { SlashCommandBuilder, ChatInputCommandInteraction } from "discord.js";
import { Command } from "./Command";
import { PlayerManager } from "../../player/playerManager";

export const disconnectCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("disconnect")
    .setDescription("Stop the music and leave the voice channel."),

  async execute(interaction: ChatInputCommandInteraction, playerManager: PlayerManager) {
    if (!interaction.guildId) return;

    await interaction.deferReply();

    try {
      await playerManager.disconnect(interaction.guildId);
      await interaction.editReply("Disconnected and cleared the queue! 🛑");
    } catch (error: any) {
      console.error(error);
      await interaction.editReply(`Failed to disconnect: ${error.message || error}`);
    }
  },
};
