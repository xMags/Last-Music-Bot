import { GuildMember, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";

import { userFacingMessage } from "../../api/errors";
import type { PlayerManager } from "../../player/playerManager";
import type { Command } from "./Command";

function getConnectErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);

  if (message.includes("Voice channel is not")) {
    return "You must be in an allowed voice channel to use /connect.";
  }

  if (message.includes("cannot connect to that voice channel")) {
    return "I can't connect to that voice channel.";
  }

  return userFacingMessage(error, "Couldn't join the voice channel right now. Try again.");
}

export const connectCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("connect")
    .setDescription("Join your current voice channel."),

  async execute(interaction: ChatInputCommandInteraction, playerManager: PlayerManager) {
    if (!interaction.guildId) {
      await interaction.reply({ content: "This command can only be used in a server.", ephemeral: true });
      return;
    }

    const member = interaction.member as GuildMember;
    const voiceChannel = member.voice.channel;

    if (!voiceChannel) {
      await interaction.reply({ content: "You must be in a voice channel to use /connect.", ephemeral: true });
      return;
    }

    await interaction.deferReply();

    try {
      await playerManager.connect(voiceChannel.id, interaction.guildId);
      await interaction.editReply(`Connected to <#${voiceChannel.id}>.`);
    } catch (error) {
      await interaction.editReply(getConnectErrorMessage(error));
    }
  },
};
