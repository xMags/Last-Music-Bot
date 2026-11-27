import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { MessageFlags } from "discord.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DiscordAdminPanelController } from "./adminPanel";
import { cardButtons, cardSelects, cardText, hasFlag } from "./testing/cardPayload";
import { LibraryStore } from "../store/libraryStore";

function createLogger() {
  return {
    info() {},
    warn() {},
    error() {},
  };
}

function createPermissionSet(allowed = true) {
  return {
    has: vi.fn().mockReturnValue(allowed),
  };
}

function createCommandInteraction(options: { guildId?: string | null; canManage?: boolean } = {}) {
  return {
    guildId: options.guildId ?? "guild-1",
    memberPermissions: createPermissionSet(options.canManage ?? true),
    reply: vi.fn().mockResolvedValue(undefined),
  };
}

function createButtonInteraction(customId: string, options: { guildId?: string | null; canManage?: boolean } = {}) {
  const interaction = {
    customId,
    guildId: options.guildId ?? "guild-1",
    memberPermissions: createPermissionSet(options.canManage ?? true),
    deferred: false,
    replied: false,
    deferUpdate: vi.fn().mockImplementation(async () => {
      interaction.deferred = true;
    }),
    editReply: vi.fn().mockResolvedValue(undefined),
    reply: vi.fn().mockResolvedValue(undefined),
    followUp: vi.fn().mockResolvedValue(undefined),
  };

  return interaction;
}

function createChannelSelectInteraction(
  customId: string,
  value: string,
  options: { guildId?: string | null; canManage?: boolean } = {},
) {
  const interaction = {
    customId,
    guildId: options.guildId ?? "guild-1",
    values: [value],
    memberPermissions: createPermissionSet(options.canManage ?? true),
    deferred: false,
    replied: false,
    deferUpdate: vi.fn().mockImplementation(async () => {
      interaction.deferred = true;
    }),
    editReply: vi.fn().mockResolvedValue(undefined),
    reply: vi.fn().mockResolvedValue(undefined),
    followUp: vi.fn().mockResolvedValue(undefined),
  };

  return interaction;
}

describe("DiscordAdminPanelController", () => {
  let tempDir = "";
  let libraryStore: LibraryStore | null = null;

  afterEach(() => {
    libraryStore?.close();
    libraryStore = null;

    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = "";
    }
  });

  function createHarness() {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-admin-panel-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    const manager = {
      getLibraryStore: () => libraryStore!,
    };

    return {
      controller: new DiscordAdminPanelController(manager as any, createLogger() as any),
      store: libraryStore,
    };
  }

  it("opens an ephemeral admin panel from /admin", async () => {
    const { controller } = createHarness();
    const interaction = createCommandInteraction();

    await controller.open(interaction as any);

    const reply = interaction.reply.mock.calls[0]?.[0];
    expect(hasFlag(reply, MessageFlags.Ephemeral)).toBe(true);
    expect(hasFlag(reply, MessageFlags.IsComponentsV2)).toBe(true);
    expect(cardText(reply)).toContain("LAST MUSIC · SERVER SETTINGS");
    expect(cardText(reply)).toContain("### Bot settings");
    expect(cardSelects(reply).map((select) => select.customId)).toEqual(
      expect.arrayContaining(["adminpanel:set_command_channel"]),
    );
    expect(cardButtons(reply).map((button) => button.label)).toEqual([
      "Announce: On",
      "Autoplay: On",
      "Clear Cmd Lock",
      "Clear Voice",
      "Refresh",
    ]);
  });

  it("toggles announcements from the panel", async () => {
    const { controller, store } = createHarness();
    const interaction = createButtonInteraction("adminpanel:toggle_announce");

    await controller.handleInteraction(interaction as any);

    expect(store.getGuildSettings("guild-1").announceTracks).toBe("false");
    expect(interaction.editReply).toHaveBeenCalled();
  });

  it("updates the command channel from the channel picker", async () => {
    const { controller, store } = createHarness();
    const interaction = createChannelSelectInteraction("adminpanel:set_command_channel", "text-2");

    await controller.handleInteraction(interaction as any);

    expect(store.getGuildSettings("guild-1").defaultTextChannelId).toBe("text-2");
    expect(interaction.editReply).toHaveBeenCalled();
  });

  it("toggles autoplay from the panel, starting from on", async () => {
    const { controller, store } = createHarness();

    await controller.handleInteraction(createButtonInteraction("adminpanel:toggle_autoplay") as any);
    expect(store.getGuildSettings("guild-1").autoplayEnabled).toBe("false");

    const second = createButtonInteraction("adminpanel:toggle_autoplay");
    await controller.handleInteraction(second as any);
    expect(store.getGuildSettings("guild-1").autoplayEnabled).toBe("true");
    expect(second.editReply).toHaveBeenCalled();
  });

  it("clears the default voice channel from the panel", async () => {
    const { controller, store } = createHarness();
    store.setGuildSetting("guild-1", "defaultVoiceChannelId", "voice-7");
    const interaction = createButtonInteraction("adminpanel:clear_voice_channel");

    await controller.handleInteraction(interaction as any);

    expect(store.getGuildSettings("guild-1").defaultVoiceChannelId).toBe("");
  });

  it("rejects interactions without Manage Server permission", async () => {
    const { controller, store } = createHarness();
    store.setGuildSetting("guild-1", "announceTracks", "true");
    const interaction = createButtonInteraction("adminpanel:toggle_announce", { canManage: false });

    await controller.handleInteraction(interaction as any);

    expect(store.getGuildSettings("guild-1").announceTracks).toBe("true");
    const reply = interaction.reply.mock.calls[0]?.[0];
    expect(cardText(reply)).toContain("Manage Server permission is required to use the admin panel.");
    expect(hasFlag(reply, MessageFlags.Ephemeral)).toBe(true);
  });
});
