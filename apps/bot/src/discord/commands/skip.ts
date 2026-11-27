import { createPlaybackCommand } from "./playbackCommand";

export const skipCommand = createPlaybackCommand({
  name: "skip",
  description: "Skip the current track.",
  run: (playerManager, guildId) => playerManager.skip(guildId),
  successTitle: "Skipped",
  successReply: "Skipped the track.",
  successTone: "playing",
  failureTitle: "Couldn't skip",
  failureReply: "Couldn't skip right now. Try again.",
});
