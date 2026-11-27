import { createPlaybackCommand } from "./playbackCommand";

export const disconnectCommand = createPlaybackCommand({
  name: "disconnect",
  description: "Stop the music and leave the voice channel.",
  run: (playerManager, guildId) => playerManager.disconnect(guildId),
  successTitle: "Disconnected",
  successReply: "Disconnected and cleared the queue.",
  successTone: "idle",
  failureTitle: "Couldn't leave",
  failureReply: "Couldn't leave the voice channel right now. Try again.",
});
