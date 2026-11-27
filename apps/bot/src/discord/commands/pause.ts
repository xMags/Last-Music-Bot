import { createPlaybackCommand } from "./playbackCommand";

export const pauseCommand = createPlaybackCommand({
  name: "pause",
  description: "Pause the current track.",
  run: (playerManager, guildId) => playerManager.pause(guildId),
  successReply: "Paused playback. ⏸️ Use /resume to continue.",
  failureReply: "Couldn't pause right now. Try again.",
});
