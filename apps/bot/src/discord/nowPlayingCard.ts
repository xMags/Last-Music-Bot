import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type ContainerBuilder } from "discord.js";

import {
  ANNOUNCEMENT_AUTHOR_MAX_LENGTH,
  ANNOUNCEMENT_PROGRESS_SEGMENTS,
  ANNOUNCEMENT_TITLE_MAX_LENGTH,
  buildAnnouncementProgressBar,
  formatAnnouncementDuration,
  truncateAnnouncementText,
} from "../player/playerServiceHelpers";
import type { TrackSummary } from "../types";
import { CARD_HEADING_AUTHOR_MAX, CardBuilder, cardSafeText } from "./cardDesign";
import { CONTROL_PANEL_LAUNCH_BUTTON_ID } from "./controlPanelIds";

export type NowPlayingCardOptions = {
  track: TrackSummary;
  positionMs: number;
  /** Where "Open Web Control" leads. */
  webUrl: string;
};

/** The public card posted to the server's text channel when a track starts. */
export function buildNowPlayingCard(options: NowPlayingCardOptions): ContainerBuilder {
  const { track, positionMs, webUrl } = options;
  const title = truncateAnnouncementText(track.title, ANNOUNCEMENT_TITLE_MAX_LENGTH);
  const author = truncateAnnouncementText(track.author, ANNOUNCEMENT_AUTHOR_MAX_LENGTH);
  const duration = track.isStream ? "LIVE" : formatAnnouncementDuration(track.durationMs);
  const progress = buildAnnouncementProgressBar(positionMs, track.durationMs, ANNOUNCEMENT_PROGRESS_SEGMENTS);

  return new CardBuilder("playing")
    .header("Now playing")
    .hero({
      title,
      lines: [`${cardSafeText(author, CARD_HEADING_AUTHOR_MAX)} · ${duration}`, progress],
      artworkUrl: track.artworkUrl,
    })
    .actions(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setLabel("Open Web Control").setStyle(ButtonStyle.Link).setURL(webUrl),
        new ButtonBuilder()
          .setCustomId(CONTROL_PANEL_LAUNCH_BUTTON_ID)
          .setLabel("Open Command Panel")
          .setStyle(ButtonStyle.Secondary),
      ),
    )
    .build();
}
