import { Client, GatewayIntentBits, type InteractionReplyOptions } from "discord.js";

import { buildNoticeCard, cardReply } from "./cardDesign";

export function createDiscordClient(): Client {
  return new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
    // Song titles and names come from outside the bot, so no message the bot
    // sends may ping @everyone, a role, or a user.
    allowedMentions: { parse: [], repliedUser: false },
  });
}

export async function waitForDiscordReady(client: Client): Promise<void> {
  if (client.isReady()) {
    return;
  }

  await new Promise<void>((resolve) => {
    client.once("ready", () => resolve());
  });
}

import { playCommand } from "./commands/play";
import { connectCommand } from "./commands/connect";
import { disconnectCommand } from "./commands/disconnect";
import { skipCommand } from "./commands/skip";
import { pauseCommand } from "./commands/pause";
import { resumeCommand } from "./commands/resume";
import { createAdminCommand } from "./commands/admin";
import { createControlCommand } from "./commands/control";
import { DiscordAdminPanelController } from "./adminPanel";
import { DiscordControlPanelController } from "./controlPanel";
import { PlayerManager } from "../player/playerManager";
import { Logger } from "../logger";

/** A private error card for failures the command or panel did not handle itself. */
function failureReply(section: string, title: string, message: string): InteractionReplyOptions {
  return cardReply(buildNoticeCard({ section, title, message, tone: "danger" }), "ephemeral");
}

export async function registerCommands(client: Client, manager: PlayerManager, log: Logger): Promise<void> {
  if (!client.application) return;

  const adminPanel = new DiscordAdminPanelController(manager, log);
  const controlPanel = new DiscordControlPanelController(manager, log);
  const commands = [
    playCommand,
    connectCommand,
    disconnectCommand,
    skipCommand,
    pauseCommand,
    resumeCommand,
    createAdminCommand(adminPanel),
    createControlCommand(controlPanel),
  ];

  log.info("Registering slash commands...");
  try {
    const data = commands.map((cmd) => cmd.data.toJSON());
    await client.application.commands.set(data);
    log.info("Successfully registered slash commands globally!");
  } catch (error) {
    log.error("Failed to register commands.", { error });
  }

  client.on("interactionCreate", async (interaction) => {
    if (interaction.isButton() || interaction.isStringSelectMenu() || interaction.isModalSubmit()) {
      try {
        const handled = await controlPanel.handleInteraction(interaction);
        if (handled) {
          return;
        }
      } catch (error) {
        log.error("Error handling Discord control panel interaction.", { error });
        if (!interaction.replied && !interaction.deferred) {
          await interaction.reply(
            failureReply("Control panel", "Something went wrong", "An error occurred while handling the control panel."),
          );
        }
        return;
      }
    }

    if (interaction.isButton() || interaction.isChannelSelectMenu()) {
      try {
        const handled = await adminPanel.handleInteraction(interaction);
        if (handled) {
          return;
        }
      } catch (error) {
        log.error("Error handling admin panel interaction.", { error });
        if (!interaction.replied && !interaction.deferred) {
          await interaction.reply(
            failureReply("Server settings", "Something went wrong", "An error occurred while handling the admin panel."),
          );
        }
        return;
      }
    }

    if (!interaction.isChatInputCommand()) return;

    const cmd = commands.find((c) => c.data.name === interaction.commandName);
    if (!cmd) return;

    // ── Channel lock enforcement ────────────────────────────────────
    // The /admin command itself is always allowed everywhere so admins
    // can change or remove the channel lock from any channel.
    if (interaction.guildId && interaction.commandName !== "admin") {
      const lockedChannelId = manager.getCommandChannelId(interaction.guildId);
      if (lockedChannelId && interaction.channelId !== lockedChannelId) {
        await interaction.reply(
          failureReply(
            "Commands",
            "Wrong channel",
            `Bot commands are not allowed here. Please use <#${lockedChannelId}> instead.`,
          ),
        );
        return;
      }
    }

    if (interaction.guildId) {
      try {
        await manager.setBoundTextChannelId(interaction.channelId, interaction.guildId);
      } catch (error) {
        log.warn(`Failed to persist last-used text channel for ${interaction.commandName}.`, { error });
      }
    }

    try {
      await cmd.execute(interaction, manager, log);
    } catch (error) {
      log.error(`Error executing command ${interaction.commandName}`, { error });
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply(
          failureReply("Commands", "Something went wrong", "An error occurred while executing this command."),
        );
      }
    }
  });
}
