import { SlashCommandBuilder, ChatInputCommandInteraction } from "discord.js";
import { Command } from "./Command";
import { PlayerManager } from "../../player/playerManager";

export const pauseCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("pause")
    .setDescription("Pause or resume the current track."),

  async execute(interaction: ChatInputCommandInteraction, playerManager: PlayerManager) {
    if (!interaction.guildId) return;
    await interaction.deferReply();

    try {
      const state = await playerManager.getState(interaction.guildId);
      if (state.paused) {
        await playerManager.resume(interaction.guildId);
        await interaction.editReply("Resumed playback! ▶️");
      } else {
        await playerManager.pause(interaction.guildId);
        await interaction.editReply("Paused playback! ⏸️");
      }
    } catch (error: any) {
      console.error(error);
      await interaction.editReply(`Failed to toggle pause: ${error.message || error}`);
    }
  },
};
