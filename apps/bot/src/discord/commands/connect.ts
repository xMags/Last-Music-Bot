import { GuildMember, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";

import { userFacingMessage } from "../../api/errors";
import type { PlayerManager } from "../../player/playerManager";
import { buildNoticeCard, cardEdit, cardReply } from "../cardDesign";
import type { Command } from "./Command";

const VOICE_SECTION = "Voice";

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
      const notice = buildNoticeCard({
        section: VOICE_SECTION,
        title: "Server only",
        message: "This command can only be used in a server.",
        tone: "danger",
      });
      await interaction.reply(cardReply(notice, "ephemeral"));
      return;
    }

    const member = interaction.member as GuildMember;
    const voiceChannel = member.voice.channel;

    if (!voiceChannel) {
      const notice = buildNoticeCard({
        section: VOICE_SECTION,
        title: "Join a voice channel",
        message: "You must be in a voice channel to use /connect.",
        tone: "danger",
      });
      await interaction.reply(cardReply(notice, "ephemeral"));
      return;
    }

    await interaction.deferReply();

    try {
      await playerManager.connect(voiceChannel.id, interaction.guildId);
      const notice = buildNoticeCard({
        section: VOICE_SECTION,
        title: "Connected",
        message: `Connected to <#${voiceChannel.id}>.`,
        tone: "idle",
      });
      await interaction.editReply(cardEdit(notice));
    } catch (error) {
      const notice = buildNoticeCard({
        section: VOICE_SECTION,
        title: "Couldn't connect",
        message: getConnectErrorMessage(error),
        tone: "danger",
      });
      await interaction.editReply(cardEdit(notice));
    }
  },
};
