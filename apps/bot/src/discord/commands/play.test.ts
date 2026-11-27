import { describe, expect, it, vi } from "vitest";

import { cardText, cardThumbnail } from "../testing/cardPayload";
import { playCommand } from "./play";

function createManager(state: { connected: boolean; selectedVoiceChannelId: string | null }) {
  return {
    getState: vi.fn().mockResolvedValue(state),
    search: vi.fn().mockResolvedValue({
      results: [
        {
          encodedTrack: "encoded-track",
          identifier: "track-1",
          title: "Song Title",
          author: "Artist Name",
          durationMs: 180_000,
          uri: "https://example.com/song",
          artworkUrl: "https://example.com/song.jpg",
          sourceName: "youtube",
          isStream: false,
        },
      ],
    }),
    setBoundTextChannelId: vi.fn().mockResolvedValue(undefined),
    connect: vi.fn().mockResolvedValue({}),
    enqueue: vi.fn().mockResolvedValue({}),
  };
}

function createInteraction(options: { voiceChannelId: string; isAdmin?: boolean }) {
  return {
    guildId: "guild-1",
    channelId: "text-1",
    member: {
      voice: {
        channel: { id: options.voiceChannelId },
      },
    },
    memberPermissions: { has: vi.fn().mockReturnValue(options.isAdmin ?? false) },
    user: {
      id: "user-a",
      username: "Alice",
    },
    options: {
      getString: vi.fn().mockReturnValue("Song Title"),
    },
    deferReply: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue(undefined),
    reply: vi.fn().mockResolvedValue(undefined),
  };
}

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

describe("playCommand", () => {
  it("connects when idle and passes the Discord user through as the queue actor", async () => {
    const manager = createManager({ connected: false, selectedVoiceChannelId: null });
    const interaction = createInteraction({ voiceChannelId: "voice-1" });

    await playCommand.execute(interaction as any, manager as any, log as any);

    expect(manager.connect).toHaveBeenCalledWith("voice-1", "guild-1");
    expect(manager.enqueue).toHaveBeenCalledWith("encoded-track", "guild-1", {
      userId: "user-a",
      username: "Alice",
    });
  });

  it("does not reconnect when the bot is already in the member's channel", async () => {
    const manager = createManager({ connected: true, selectedVoiceChannelId: "voice-1" });
    const interaction = createInteraction({ voiceChannelId: "voice-1" });

    await playCommand.execute(interaction as any, manager as any, log as any);

    expect(manager.connect).not.toHaveBeenCalled();
    expect(manager.enqueue).toHaveBeenCalled();
  });

  it("will not pull the bot away from another channel", async () => {
    const manager = createManager({ connected: true, selectedVoiceChannelId: "voice-2" });
    const interaction = createInteraction({ voiceChannelId: "voice-1" });

    await playCommand.execute(interaction as any, manager as any, log as any);

    expect(manager.connect).not.toHaveBeenCalled();
    expect(manager.enqueue).not.toHaveBeenCalled();
    expect(cardText(interaction.editReply.mock.calls[0]?.[0])).toContain(
      "I'm already playing in <#voice-2>. Join that channel to add songs.",
    );
  });

  it("lets a server admin move the bot to their channel", async () => {
    const manager = createManager({ connected: true, selectedVoiceChannelId: "voice-2" });
    const interaction = createInteraction({ voiceChannelId: "voice-1", isAdmin: true });

    await playCommand.execute(interaction as any, manager as any, log as any);

    expect(manager.connect).toHaveBeenCalledWith("voice-1", "guild-1");
    expect(manager.enqueue).toHaveBeenCalled();
    const reply = interaction.editReply.mock.calls.at(-1)?.[0];
    expect(cardText(reply)).toContain("Song Title");
    expect(cardText(reply)).toContain("Artist Name");
    expect(cardThumbnail(reply)).toBe("https://example.com/song.jpg");
  });
});
