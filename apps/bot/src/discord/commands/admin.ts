import { PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";

import type { PlayerManager } from "../../player/playerManager";
import { DiscordAdminPanelController } from "../adminPanel";
import type { Command } from "./Command";

export function createAdminCommand(controller: DiscordAdminPanelController): Command {
  return {
    data: new SlashCommandBuilder()
      .setName("admin")
      .setDescription("Open the server admin panel.")
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

    async execute(interaction: ChatInputCommandInteraction, _playerManager: PlayerManager) {
      await controller.open(interaction);
    },
  };
}
