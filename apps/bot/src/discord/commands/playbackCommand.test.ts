import { describe, expect, it, vi } from "vitest";

import { MessageFlags } from "discord.js";

import { ConflictError } from "../../api/errors";
import { cardText, hasFlag } from "../testing/cardPayload";
import { pauseCommand } from "./pause";
import { resumeCommand } from "./resume";
import { skipCommand } from "./skip";

function createLog() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
}

function createManager(state: { connected: boolean; selectedVoiceChannelId: string | null }) {
  return {
    getState: vi.fn().mockResolvedValue(state),
    pause: vi.fn().mockResolvedValue({}),
    resume: vi.fn().mockResolvedValue({}),
    skip: vi.fn().mockResolvedValue({}),
  };
}

function createInteraction(options: { memberVoiceChannelId: string | null; isAdmin?: boolean }) {
  return {
    guildId: "guild-1",
    member: { voice: { channelId: options.memberVoiceChannelId } },
    memberPermissions: { has: vi.fn().mockReturnValue(options.isAdmin ?? false) },
    deferReply: vi.fn().mockResolvedValue(undefined),
    editReply: vi.fn().mockResolvedValue(undefined),
  };
}

const connected = { connected: true, selectedVoiceChannelId: "voice-1" };

describe("playback slash commands", () => {
  it("runs the action for a member in the bot's voice channel", async () => {
    const manager = createManager(connected);
    const interaction = createInteraction({ memberVoiceChannelId: "voice-1" });

    await resumeCommand.execute(interaction as any, manager as any, createLog() as any);

    expect(manager.resume).toHaveBeenCalledWith("guild-1");
    const reply = interaction.editReply.mock.calls[0]?.[0];
    expect(cardText(reply)).toContain("Resumed playback.");
    expect(hasFlag(reply, MessageFlags.IsComponentsV2)).toBe(true);
  });

  it("refuses a member who is in another voice channel", async () => {
    const manager = createManager(connected);
    const interaction = createInteraction({ memberVoiceChannelId: "voice-2" });

    await skipCommand.execute(interaction as any, manager as any, createLog() as any);

    expect(manager.skip).not.toHaveBeenCalled();
    expect(cardText(interaction.editReply.mock.calls[0]?.[0])).toContain("You must be in the same voice channel as the bot to control playback.");
  });

  it("refuses a member who is not in voice at all", async () => {
    const manager = createManager(connected);
    const interaction = createInteraction({ memberVoiceChannelId: null });

    await pauseCommand.execute(interaction as any, manager as any, createLog() as any);

    expect(manager.pause).not.toHaveBeenCalled();
    expect(cardText(interaction.editReply.mock.calls[0]?.[0])).toContain("Join the bot's voice channel to control playback.");
  });

  it("lets a server admin control playback from outside the channel", async () => {
    const manager = createManager(connected);
    const interaction = createInteraction({ memberVoiceChannelId: null, isAdmin: true });

    await skipCommand.execute(interaction as any, manager as any, createLog() as any);

    expect(manager.skip).toHaveBeenCalledWith("guild-1");
  });

  it("explains when the bot is not connected", async () => {
    const manager = createManager({ connected: false, selectedVoiceChannelId: null });
    const interaction = createInteraction({ memberVoiceChannelId: "voice-1", isAdmin: true });

    await pauseCommand.execute(interaction as any, manager as any, createLog() as any);

    expect(manager.pause).not.toHaveBeenCalled();
    expect(cardText(interaction.editReply.mock.calls[0]?.[0])).toContain("The bot is not connected to a voice channel.");
  });

  it("shows a user-facing error as is", async () => {
    const manager = createManager(connected);
    manager.resume.mockRejectedValue(new ConflictError("Nothing is currently paused."));
    const interaction = createInteraction({ memberVoiceChannelId: "voice-1" });

    await resumeCommand.execute(interaction as any, manager as any, createLog() as any);

    expect(cardText(interaction.editReply.mock.calls[0]?.[0])).toContain("Nothing is currently paused.");
  });

  it("hides internal error text and logs it instead", async () => {
    const manager = createManager(connected);
    manager.skip.mockRejectedValue(new Error("Lavalink node main returned 500 at http://lavalink:2333"));
    const interaction = createInteraction({ memberVoiceChannelId: "voice-1" });
    const log = createLog();

    await skipCommand.execute(interaction as any, manager as any, log as any);

    expect(cardText(interaction.editReply.mock.calls[0]?.[0])).toContain("Couldn't skip right now. Try again.");
    expect(log.warn).toHaveBeenCalledWith("Slash command failed.", expect.objectContaining({
      command: "skip",
      error: "Lavalink node main returned 500 at http://lavalink:2333",
    }));
  });
});
