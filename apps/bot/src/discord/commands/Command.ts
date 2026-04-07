import { SlashCommandBuilder, ChatInputCommandInteraction } from "discord.js";
import { PlayerManager } from "../../player/playerManager";

export interface Command {
  data: any; // Allow any builder permutation (SlashCommandSubcommandsOnlyBuilder, SlashCommandOptionsOnlyBuilder)
  execute(interaction: ChatInputCommandInteraction, playerManager: PlayerManager): Promise<void>;
}
