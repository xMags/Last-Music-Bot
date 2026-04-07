import { describe, expect, it, vi } from "vitest";

import { playCommand } from "./play";

describe("playCommand", () => {
  it("passes the Discord user through as the queue actor", async () => {
    const enqueue = vi.fn().mockResolvedValue({});
    const manager = {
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
      enqueue,
    };

    const interaction = {
      guildId: "guild-1",
      channelId: "text-1",
      member: {
        voice: {
          channel: { id: "voice-1" },
        },
      },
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

    await playCommand.execute(interaction as any, manager as any);

    expect(enqueue).toHaveBeenCalledWith("encoded-track", "guild-1", {
      userId: "user-a",
      username: "Alice",
    });
  });
});
