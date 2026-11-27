import { createPlaybackCommand } from "./playbackCommand";

export const skipCommand = createPlaybackCommand({
  name: "skip",
  description: "Skip the current track.",
  run: (playerManager, guildId) => playerManager.skip(guildId),
  successReply: "Skipped the track. ⏭️",
  failureReply: "Couldn't skip right now. Try again.",
});
