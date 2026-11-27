import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelSelectMenuInteraction,
  ChannelType,
  ChatInputCommandInteraction,
  EmbedBuilder,
  PermissionFlagsBits,
} from "discord.js";

import type { Logger } from "../logger";
import { PlayerManager } from "../player/playerManager";
import { isAutoplaySettingOn } from "../player/playerServiceHelpers";

const ADMIN_PANEL_NAMESPACE = "adminpanel";
const COMMAND_CHANNEL_SETTING_KEY = "defaultTextChannelId";
const DEFAULT_VOICE_CHANNEL_SETTING_KEY = "defaultVoiceChannelId";
const ANNOUNCE_TRACKS_SETTING_KEY = "announceTracks";
const AUTOPLAY_ENABLED_SETTING_KEY = "autoplayEnabled";
const DEFAULT_VOLUME_SETTING_KEY = "defaultVolume";
const DEFAULT_VOLUME_FALLBACK = "80";

const ADMIN_PANEL_IDS = {
  setCommandChannel: `${ADMIN_PANEL_NAMESPACE}:set_command_channel`,
  setVoiceChannel: `${ADMIN_PANEL_NAMESPACE}:set_voice_channel`,
  toggleAnnounce: `${ADMIN_PANEL_NAMESPACE}:toggle_announce`,
  toggleAutoplay: `${ADMIN_PANEL_NAMESPACE}:toggle_autoplay`,
  clearCommandChannel: `${ADMIN_PANEL_NAMESPACE}:clear_command_channel`,
  clearVoiceChannel: `${ADMIN_PANEL_NAMESPACE}:clear_voice_channel`,
  refresh: `${ADMIN_PANEL_NAMESPACE}:refresh`,
} as const;

type AdminPanelInteraction = ButtonInteraction | ChannelSelectMenuInteraction;

type AdminPanelPayload = {
  embeds: EmbedBuilder[];
  components: Array<ActionRowBuilder<any>>;
};

function isChannelSelectInteraction(interaction: AdminPanelInteraction): interaction is ChannelSelectMenuInteraction {
  return "values" in interaction;
}

function hasManageGuildPermission(
  interaction: Pick<ChatInputCommandInteraction | AdminPanelInteraction, "memberPermissions">,
): boolean {
  return interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
}

function describeChannel(channelId: string | null, fallback: string): string {
  return channelId ? `<#${channelId}>` : fallback;
}

export class DiscordAdminPanelController {
  constructor(
    private readonly manager: PlayerManager,
    private readonly log: Logger,
  ) {}

  handlesCustomId(customId: string): boolean {
    return customId.startsWith(`${ADMIN_PANEL_NAMESPACE}:`);
  }

  async open(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!interaction.guildId) {
      await interaction.reply({
        content: "This command can only be used in a server.",
        ephemeral: true,
      });
      return;
    }

    if (!hasManageGuildPermission(interaction)) {
      await interaction.reply({
        content: "Manage Server permission is required to use the admin panel.",
        ephemeral: true,
      });
      return;
    }

    await interaction.reply({
      ...(await this.renderPanel(interaction.guildId)),
      ephemeral: true,
    });
  }

  async handleInteraction(interaction: AdminPanelInteraction): Promise<boolean> {
    if (!this.handlesCustomId(interaction.customId)) {
      return false;
    }

    if (!interaction.guildId) {
      await interaction.reply({
        content: "This admin panel is only available in a server.",
        ephemeral: true,
      });
      return true;
    }

    if (!hasManageGuildPermission(interaction)) {
      await interaction.reply({
        content: "Manage Server permission is required to use the admin panel.",
        ephemeral: true,
      });
      return true;
    }

    try {
      await interaction.deferUpdate();
      await this.applyInteraction(interaction);
      await interaction.editReply(await this.renderPanel(interaction.guildId));
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log.warn("Admin panel interaction failed.", {
        customId: interaction.customId,
        error: message,
        guildId: interaction.guildId,
      });

      if (interaction.deferred || interaction.replied) {
        await interaction.followUp({
          content: message,
          ephemeral: true,
        });
      } else {
        await interaction.reply({
          content: message,
          ephemeral: true,
        });
      }

      return true;
    }
  }

  private async applyInteraction(interaction: AdminPanelInteraction): Promise<void> {
    const guildId = interaction.guildId;
    if (!guildId) {
      throw new Error("Missing server context for the admin panel.");
    }

    const store = this.manager.getLibraryStore();

    switch (interaction.customId) {
      case ADMIN_PANEL_IDS.setCommandChannel: {
        if (!isChannelSelectInteraction(interaction)) {
          throw new Error("This action expects a channel selection.");
        }
        const channelId = interaction.values[0] ?? null;
        if (!channelId) {
          throw new Error("Choose a text channel first.");
        }
        store.setGuildSetting(guildId, COMMAND_CHANNEL_SETTING_KEY, channelId);
        return;
      }
      case ADMIN_PANEL_IDS.setVoiceChannel: {
        if (!isChannelSelectInteraction(interaction)) {
          throw new Error("This action expects a channel selection.");
        }
        const channelId = interaction.values[0] ?? null;
        if (!channelId) {
          throw new Error("Choose a voice channel first.");
        }
        store.setGuildSetting(guildId, DEFAULT_VOICE_CHANNEL_SETTING_KEY, channelId);
        return;
      }
      case ADMIN_PANEL_IDS.toggleAnnounce: {
        const settings = store.getGuildSettings(guildId);
        const enabled = settings[ANNOUNCE_TRACKS_SETTING_KEY] !== "false";
        store.setGuildSetting(guildId, ANNOUNCE_TRACKS_SETTING_KEY, enabled ? "false" : "true");
        return;
      }
      case ADMIN_PANEL_IDS.toggleAutoplay: {
        const settings = store.getGuildSettings(guildId);
        const enabled = isAutoplaySettingOn(settings);
        store.setGuildSetting(guildId, AUTOPLAY_ENABLED_SETTING_KEY, enabled ? "false" : "true");
        return;
      }
      case ADMIN_PANEL_IDS.clearCommandChannel:
        store.setGuildSetting(guildId, COMMAND_CHANNEL_SETTING_KEY, "");
        return;
      case ADMIN_PANEL_IDS.clearVoiceChannel:
        store.setGuildSetting(guildId, DEFAULT_VOICE_CHANNEL_SETTING_KEY, "");
        return;
      case ADMIN_PANEL_IDS.refresh:
        return;
      default:
        throw new Error("This admin action is not supported.");
    }
  }

  private async renderPanel(guildId: string): Promise<AdminPanelPayload> {
    const settings = this.manager.getLibraryStore().getGuildSettings(guildId);
    const commandChannelId = settings[COMMAND_CHANNEL_SETTING_KEY] || null;
    const voiceChannelId = settings[DEFAULT_VOICE_CHANNEL_SETTING_KEY] || null;
    const announcementsEnabled = settings[ANNOUNCE_TRACKS_SETTING_KEY] !== "false";
    const autoplayEnabled = isAutoplaySettingOn(settings);
    const defaultVolume = settings[DEFAULT_VOLUME_SETTING_KEY] || DEFAULT_VOLUME_FALLBACK;

    const embed = new EmbedBuilder()
      .setColor("#43d9bd")
      .setTitle("⚙️ Admin Panel")
      .setDescription("Manage this server's bot settings from one place.")
      .addFields(
        {
          name: "🔒 Command Channel",
          value: describeChannel(commandChannelId, "Any channel (no lock)"),
          inline: true,
        },
        {
          name: "🔊 Default Voice",
          value: describeChannel(voiceChannelId, "Not set"),
          inline: true,
        },
        {
          name: "📢 Announcements",
          value: announcementsEnabled ? "Enabled" : "Disabled",
          inline: true,
        },
        {
          name: "🪄 Autoplay",
          value: autoplayEnabled ? "Enabled" : "Disabled",
          inline: true,
        },
        {
          name: "🎚️ Default Volume",
          value: `${defaultVolume}%`,
          inline: true,
        },
      )
      .setFooter({ text: "Use the menus below to change channels instantly." });

    const commandChannelPicker = new ChannelSelectMenuBuilder()
      .setCustomId(ADMIN_PANEL_IDS.setCommandChannel)
      .setPlaceholder(commandChannelId ? "Change command channel lock" : "Select command channel lock")
      .setMinValues(1)
      .setMaxValues(1)
      .addChannelTypes(ChannelType.GuildText);

    if (commandChannelId) {
      commandChannelPicker.setDefaultChannels(commandChannelId);
    }

    const voiceChannelPicker = new ChannelSelectMenuBuilder()
      .setCustomId(ADMIN_PANEL_IDS.setVoiceChannel)
      .setPlaceholder(voiceChannelId ? "Change default voice channel" : "Select default voice channel")
      .setMinValues(1)
      .setMaxValues(1)
      .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice);

    if (voiceChannelId) {
      voiceChannelPicker.setDefaultChannels(voiceChannelId);
    }

    return {
      embeds: [embed],
      components: [
        new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(commandChannelPicker),
        new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(voiceChannelPicker),
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(ADMIN_PANEL_IDS.toggleAnnounce)
            .setLabel(announcementsEnabled ? "Announce: On" : "Announce: Off")
            .setEmoji(announcementsEnabled ? "📢" : "🔕")
            .setStyle(announcementsEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId(ADMIN_PANEL_IDS.toggleAutoplay)
            .setLabel(autoplayEnabled ? "Autoplay: On" : "Autoplay: Off")
            .setEmoji(autoplayEnabled ? "🪄" : "⏹️")
            .setStyle(autoplayEnabled ? ButtonStyle.Success : ButtonStyle.Secondary),
          new ButtonBuilder()
            .setCustomId(ADMIN_PANEL_IDS.clearCommandChannel)
            .setLabel("Clear Cmd Lock")
            .setEmoji("🧹")
            .setStyle(commandChannelId ? ButtonStyle.Danger : ButtonStyle.Secondary)
            .setDisabled(!commandChannelId),
          new ButtonBuilder()
            .setCustomId(ADMIN_PANEL_IDS.clearVoiceChannel)
            .setLabel("Clear Voice")
            .setEmoji("🎙️")
            .setStyle(voiceChannelId ? ButtonStyle.Danger : ButtonStyle.Secondary)
            .setDisabled(!voiceChannelId),
        ),
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setCustomId(ADMIN_PANEL_IDS.refresh)
            .setLabel("Refresh")
            .setEmoji("✨")
            .setStyle(ButtonStyle.Primary),
        ),
      ],
    };
  }
}
