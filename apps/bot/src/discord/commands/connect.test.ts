import { describe, expect, it, vi } from "vitest";

import { MessageFlags } from "discord.js";

import { cardText, hasFlag } from "../testing/cardPayload";
import { connectCommand } from "./connect";

describe("connectCommand", () => {
  it("connects the bot to the caller's current voice channel", async () => {
    const manager = {
      connect: vi.fn().mockResolvedValue({}),
    };

    const interaction = {
      guildId: "guild-1",
      member: {
        voice: {
          channel: { id: "voice-1" },
        },
      },
      deferReply: vi.fn().mockResolvedValue(undefined),
      editReply: vi.fn().mockResolvedValue(undefined),
      reply: vi.fn().mockResolvedValue(undefined),
    };

    await connectCommand.execute(interaction as any, manager as any);

    expect(manager.connect).toHaveBeenCalledWith("voice-1", "guild-1");
    expect(cardText(interaction.editReply.mock.calls[0]?.[0])).toContain("Connected to <#voice-1>.");
  });

  it("requires the caller to already be in a voice channel", async () => {
    const manager = {
      connect: vi.fn(),
    };

    const interaction = {
      guildId: "guild-1",
      member: {
        voice: {
          channel: null,
        },
      },
      deferReply: vi.fn().mockResolvedValue(undefined),
      editReply: vi.fn().mockResolvedValue(undefined),
      reply: vi.fn().mockResolvedValue(undefined),
    };

    await connectCommand.execute(interaction as any, manager as any);

    expect(manager.connect).not.toHaveBeenCalled();
    const reply = interaction.reply.mock.calls[0]?.[0];
    expect(cardText(reply)).toContain("You must be in a voice channel to use /connect.");
    expect(hasFlag(reply, MessageFlags.Ephemeral)).toBe(true);
    expect(hasFlag(reply, MessageFlags.IsComponentsV2)).toBe(true);
  });

  it("maps disallowed-channel errors to a friendlier Discord message", async () => {
    const manager = {
      connect: vi.fn().mockRejectedValue(new Error("Voice channel is not available to this dashboard.")),
    };

    const interaction = {
      guildId: "guild-1",
      member: {
        voice: {
          channel: { id: "voice-9" },
        },
      },
      deferReply: vi.fn().mockResolvedValue(undefined),
      editReply: vi.fn().mockResolvedValue(undefined),
      reply: vi.fn().mockResolvedValue(undefined),
    };

    await connectCommand.execute(interaction as any, manager as any);

    expect(cardText(interaction.editReply.mock.calls[0]?.[0])).toContain("You must be in an allowed voice channel to use /connect.");
  });
});
