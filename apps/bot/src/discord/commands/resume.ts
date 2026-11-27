import { createPlaybackCommand } from "./playbackCommand";

export const resumeCommand = createPlaybackCommand({
  name: "resume",
  description: "Resume the paused track.",
  run: (playerManager, guildId) => playerManager.resume(guildId),
  successTitle: "Resumed",
  successReply: "Resumed playback.",
  successTone: "playing",
  failureTitle: "Couldn't resume",
  failureReply: "Couldn't resume right now. Try again.",
});
