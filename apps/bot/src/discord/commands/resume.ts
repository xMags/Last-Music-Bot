import { createPlaybackCommand } from "./playbackCommand";

export const resumeCommand = createPlaybackCommand({
  name: "resume",
  description: "Resume the paused track.",
  run: (playerManager, guildId) => playerManager.resume(guildId),
  successReply: "Resumed playback. ▶️",
  failureReply: "Couldn't resume right now. Try again.",
});
