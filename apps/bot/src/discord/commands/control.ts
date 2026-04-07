import { SlashCommandBuilder, type ChatInputCommandInteraction } from "discord.js";

import { DiscordControlPanelController } from "../controlPanel";
import { type Command } from "./Command";
import { PlayerManager } from "../../player/playerManager";

export function createControlCommand(controller: DiscordControlPanelController): Command {
  return {
    data: new SlashCommandBuilder()
      .setName("control")
      .setDescription("Open a private Discord music control panel."),

    async execute(interaction: ChatInputCommandInteraction, _playerManager: PlayerManager) {
      await controller.open(interaction);
    },
  };
}
