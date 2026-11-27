import type { Client } from "discord.js";

import { buildNoticeCard, cardMessage } from "../discord/cardDesign";
import type { Logger } from "../logger";
import { fetchGuildTextChannel } from "./guildTextChannel";
import { VOICE_IDLE_LEAVE_MS } from "./voiceIdleMonitor";

type VoiceIdleNoticeOptions = {
  discordClient: Client;
  guildId: string;
  /** Where the bot last talked in this server; nothing is posted when it has none. */
  textChannelId: string | null;
  voiceChannelId: string;
  log: Logger;
};

/** Tells the server why the bot left; an unexplained disconnect looks like a crash. */
export async function postVoiceIdleLeaveNotice(options: VoiceIdleNoticeOptions): Promise<void> {
  const { discordClient, guildId, textChannelId, voiceChannelId, log } = options;
  if (!textChannelId) {
    return;
  }

  try {
    const channel = await fetchGuildTextChannel(discordClient, textChannelId, guildId);
    if (!channel) {
      return;
    }

    const minutes = Math.round(VOICE_IDLE_LEAVE_MS / 60_000);
    const notice = buildNoticeCard({
      section: "Voice",
      title: "Left the voice channel",
      message: [
        `Nobody was listening in <#${voiceChannelId}> for ${minutes} minutes.`,
        "Use /connect to bring me back.",
      ].join("\n"),
      tone: "idle",
    });
    await channel.send(cardMessage(notice));
  } catch (error) {
    log.error("Failed to post the inactivity leave notice.", {
      guildId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
