import { SlashCommandBuilder, ChatInputCommandInteraction, EmbedBuilder, GuildMember } from "discord.js";
import { Command } from "./Command";
import { PlayerManager } from "../../player/playerManager";

export const playCommand: Command = {
  data: new SlashCommandBuilder()
    .setName("play")
    .setDescription("Play a track from YouTube, Spotify, or SoundCloud.")
    .addStringOption((option) =>
      option.setName("query").setDescription("Song name or URL").setRequired(true)
    ),

  async execute(interaction: ChatInputCommandInteraction, playerManager: PlayerManager) {
    if (!interaction.guildId) {
      await interaction.reply({ content: "This command can only be used in a server.", ephemeral: true });
      return;
    }

    const member = interaction.member as GuildMember;
    const voiceChannel = member.voice.channel;

    if (!voiceChannel) {
      await interaction.reply({ content: "You must be in a voice channel to play music!", ephemeral: true });
      return;
    }

    const query = interaction.options.getString("query", true);

    await interaction.deferReply();

    try {
      const searchResult = await playerManager.search(query, interaction.guildId);
      
      if (!searchResult.results.length) {
        await interaction.editReply("No results found for that query.");
        return;
      }

      const track = searchResult.results[0];

      try {
        await playerManager.connect(voiceChannel.id, interaction.guildId);
      } catch (err: any) {
        if (!err.message?.includes("moving to a new voice channel")) {
             // Ignoring soft errors if already connected elsewhere
        }
      }
      
      const state = await playerManager.enqueue(track.encodedTrack, interaction.guildId, {
        userId: interaction.user.id,
        username: interaction.user.username,
      });

      const embed = new EmbedBuilder()
        .setColor("#43d9bd")
        .setTitle("Added to Queue")
        .setDescription(`**${track.title}** by ${track.author}`)
        .setThumbnail(track.artworkUrl || null);

      await interaction.editReply({ embeds: [embed] });

      // If nothing is playing, we might need to manually kickstart it if the dashboard wasn't what enqueued it, 
      // but playerService automatically calls startNextTrack() if !this.current inside enqueue!
    } catch (error: any) {
      console.error(error);
      await interaction.editReply(`An error occurred: ${error.message || error}`);
    }
  },
};
