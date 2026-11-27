import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  ContainerBuilder,
  GuildMember,
  PermissionFlagsBits,
} from "discord.js";
import { Command } from "./Command";
import { userFacingMessage } from "../../api/errors";
import type { Logger } from "../../logger";
import { PlayerManager } from "../../player/playerManager";
import { formatAnnouncementDuration } from "../../player/playerServiceHelpers";
import type { TrackSummary } from "../../types";
import { CARD_HEADING_AUTHOR_MAX, CardBuilder, buildNoticeCard, cardEdit, cardReply, cardSafeText, type CardTone } from "../cardDesign";

const PLAY_SECTION = "Play";

function playNotice(title: string, message: string, tone: CardTone = "danger"): ContainerBuilder {
  return buildNoticeCard({ section: PLAY_SECTION, title, message, tone });
}

function buildQueuedTrackCard(track: TrackSummary): ContainerBuilder {
  const duration = track.isStream ? "LIVE" : formatAnnouncementDuration(track.durationMs);
  return new CardBuilder("playing")
    .header("Added to queue")
    .hero({
      title: track.title,
      lines: [`${cardSafeText(track.author, CARD_HEADING_AUTHOR_MAX)} · ${duration}`],
      artworkUrl: track.artworkUrl,
    })
    .build();
}

export const playCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("play")
    .setDescription("Play a track from YouTube, Spotify, or SoundCloud.")
    .addStringOption((option) =>
      option.setName("query").setDescription("Song name or URL").setRequired(true)
    ),

  async execute(interaction: ChatInputCommandInteraction, playerManager: PlayerManager, log: Logger) {
    if (!interaction.guildId) {
      await interaction.reply(cardReply(playNotice("Server only", "This command can only be used in a server."), "ephemeral"));
      return;
    }

    const member = interaction.member as GuildMember;
    const voiceChannel = member.voice.channel;

    if (!voiceChannel) {
      await interaction.reply(
        cardReply(playNotice("Join a voice channel", "You must be in a voice channel to play music."), "ephemeral"),
      );
      return;
    }

    const query = interaction.options.getString("query", true);

    await interaction.deferReply();

    try {
      const searchResult = await playerManager.search(query, interaction.guildId);
      
      if (!searchResult.results.length) {
        await interaction.editReply(cardEdit(playNotice("No results", "No results found for that query.", "idle")));
        return;
      }

      const track = searchResult.results[0];

      // Connect only when needed: connecting again restarts the current song,
      // and moving channels would take the music away from people listening.
      const playerState = await playerManager.getState(interaction.guildId);
      const botChannelId = playerState.connected ? playerState.selectedVoiceChannelId : null;
      if (!botChannelId) {
        await playerManager.connect(voiceChannel.id, interaction.guildId);
      } else if (botChannelId !== voiceChannel.id) {
        if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
          await interaction.editReply(
            cardEdit(
              playNotice("Playing elsewhere", `I'm already playing in <#${botChannelId}>. Join that channel to add songs.`),
            ),
          );
          return;
        }
        await playerManager.connect(voiceChannel.id, interaction.guildId);
      }

      const state = await playerManager.enqueue(track.encodedTrack, interaction.guildId, {
        userId: interaction.user.id,
        username: interaction.user.username,
      });

      await interaction.editReply(cardEdit(buildQueuedTrackCard(track)));

      // If nothing is playing, we might need to manually kickstart it if the dashboard wasn't what enqueued it, 
      // but playerService automatically calls startNextTrack() if !this.current inside enqueue!
    } catch (error) {
      log.warn("Slash command failed.", {
        command: "play",
        guildId: interaction.guildId,
        error: error instanceof Error ? error.message : String(error),
      });
      await interaction.editReply(
        cardEdit(playNotice("Couldn't play that", userFacingMessage(error, "Couldn't play that right now. Try again."))),
      );
    }
  },
};
