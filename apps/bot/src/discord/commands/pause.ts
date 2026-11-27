import { createPlaybackCommand } from "./playbackCommand";

export const pauseCommand = createPlaybackCommand({
  name: "pause",
  description: "Pause the current track.",
  run: (playerManager, guildId) => playerManager.pause(guildId),
  successTitle: "Paused",
  successReply: "Paused playback. Use /resume to continue.",
  successTone: "paused",
  failureTitle: "Couldn't pause",
  failureReply: "Couldn't pause right now. Try again.",
});
