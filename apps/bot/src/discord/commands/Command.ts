import { ChatInputCommandInteraction } from "discord.js";
import type { Logger } from "../../logger";
import { PlayerManager } from "../../player/playerManager";

export interface Command {
  data: any; // Allow any builder permutation (SlashCommandSubcommandsOnlyBuilder, SlashCommandOptionsOnlyBuilder)
  execute(interaction: ChatInputCommandInteraction, playerManager: PlayerManager, log: Logger): Promise<void>;
}
