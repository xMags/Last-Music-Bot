import { createPlaybackCommand } from "./playbackCommand";

export const disconnectCommand = createPlaybackCommand({
  name: "disconnect",
  description: "Stop the music and leave the voice channel.",
  run: (playerManager, guildId) => playerManager.disconnect(guildId),
  successReply: "Disconnected and cleared the queue. 🛑",
  failureReply: "Couldn't leave the voice channel right now. Try again.",
});
