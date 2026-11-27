import { MessageFlags } from "discord.js";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { DiscordControlPanelController, ControlPanelSessionStore, type ControlSession } from "./controlPanel";
import {
  CARD_ACCENT_COLORS,
  DISCORD_MESSAGE_COMPONENT_LIMIT,
  DISCORD_MESSAGE_TEXT_LIMIT,
  countCardComponents,
} from "./cardDesign";
import { cardAccent, cardButton, cardButtons, cardOf, cardText, cardThumbnail, hasFlag } from "./testing/cardPayload";
import { CONTROL_PANEL_LAUNCH_BUTTON_ID } from "./controlPanelIds";
import { LibraryStore } from "../store/libraryStore";
import type { PlayerStateResponse, TrackSummary } from "../types";

const sampleTrack: TrackSummary = {
  encodedTrack: "encoded-track-1",
  identifier: "track-1",
  title: "Song Title",
  author: "Artist Name",
  durationMs: 180_000,
  uri: "https://example.com/song",
  artworkUrl: "https://example.com/song.jpg",
  sourceName: "youtube",
  isStream: false,
};

const queueTrack: TrackSummary = {
  ...sampleTrack,
  encodedTrack: "encoded-track-2",
  identifier: "track-2",
  title: "Second Song",
};

function createState(overrides: Partial<PlayerStateResponse> = {}): PlayerStateResponse {
  return {
    guildId: "guild-1",
    guildName: "Guild One",
    bot: {
      ready: true,
      userTag: "LastMusicBot",
      guildId: "guild-1",
      guildName: "Guild One",
    },
    lavalink: {
      connected: true,
      nodeId: "main",
      sessionResumed: false,
      lastError: null,
    },
    selectedVoiceChannelId: null,
    allowedVoiceChannels: [
      {
        id: "voice-1",
        guildId: "guild-1",
        guildName: "Guild One",
        name: "Music",
        type: "2",
        memberCount: 1,
      },
    ],
    connected: false,
    playing: false,
    paused: false,
    volume: 80,
    current: null,
    currentPositionMs: 0,
    queue: [],
    lastError: null,
    updatedAt: "2026-04-07T00:00:00.000Z",
    ...overrides,
  };
}

function createLogger() {
  return {
    info() {},
    warn() {},
    error() {},
  };
}

function createButtonInteraction(sessionId: string, action: string, options: {
  userId?: string;
  guildId?: string;
  channelId?: string;
  voiceChannelId?: string | null;
} = {}) {
  const interaction = {
    customId: `control:${sessionId}:${action}`,
    guildId: options.guildId ?? "guild-1",
    channelId: options.channelId ?? "text-1",
    member: {
      voice: {
        channelId: options.voiceChannelId ?? "voice-1",
      },
    },
    user: {
      id: options.userId ?? "user-a",
      username: "Alice",
      avatarURL: vi.fn().mockReturnValue(null),
    },
    deferred: false,
    replied: false,
    deferUpdate: vi.fn().mockImplementation(async () => {
      interaction.deferred = true;
    }),
    editReply: vi.fn().mockResolvedValue(undefined),
    reply: vi.fn().mockResolvedValue(undefined),
    followUp: vi.fn().mockResolvedValue(undefined),
    showModal: vi.fn().mockResolvedValue(undefined),
  };

  return interaction;
}

function createLaunchButtonInteraction(options: {
  userId?: string;
  guildId?: string;
  channelId?: string;
} = {}) {
  const interaction = {
    customId: CONTROL_PANEL_LAUNCH_BUTTON_ID,
    guildId: options.guildId ?? "guild-1",
    channelId: options.channelId ?? "text-1",
    user: {
      id: options.userId ?? "user-a",
      username: "Alice",
      avatarURL: vi.fn().mockReturnValue(null),
    },
    deferred: false,
    replied: false,
    reply: vi.fn().mockResolvedValue(undefined),
    followUp: vi.fn().mockResolvedValue(undefined),
  };

  return interaction;
}

function createSelectInteraction(sessionId: string, action: string, value: string, options: {
  voiceChannelId?: string | null;
} = {}) {
  const interaction = {
    customId: `control:${sessionId}:${action}`,
    guildId: "guild-1",
    channelId: "text-1",
    member: {
      voice: {
        channelId: options.voiceChannelId ?? "voice-1",
      },
    },
    values: [value],
    user: {
      id: "user-a",
      username: "Alice",
      avatarURL: vi.fn().mockReturnValue(null),
    },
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

function createModalInteraction(sessionId: string, action: string, values: Record<string, string>, options: {
  voiceChannelId?: string | null;
} = {}) {
  const interaction = {
    customId: `control:${sessionId}:${action}`,
    guildId: "guild-1",
    channelId: "text-1",
    member: {
      voice: {
        channelId: options.voiceChannelId ?? "voice-1",
      },
    },
    fields: {
      getTextInputValue: vi.fn((key: string) => values[key] ?? ""),
    },
    user: {
      id: "user-a",
      username: "Alice",
      avatarURL: vi.fn().mockReturnValue(null),
    },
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

/** Every panel is one private Components V2 card; optional text must appear in it. */
function expectEphemeralCard(payload: any, text?: string): void {
  expect(hasFlag(payload, MessageFlags.Ephemeral)).toBe(true);
  expect(hasFlag(payload, MessageFlags.IsComponentsV2)).toBe(true);
  if (text) {
    expect(cardText(payload)).toContain(text);
  }
}

describe("DiscordControlPanelController", () => {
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

  function createHarness(initialState: PlayerStateResponse = createState()) {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-control-panel-"));
    libraryStore = new LibraryStore(path.join(tempDir, "library.db"));
    libraryStore.initialize();

    let state = initialState;
    const manager = {
      getState: vi.fn(async () => state),
      search: vi.fn(async () => ({ results: [] as TrackSummary[] })),
      connect: vi.fn(async () => state),
      enqueue: vi.fn(async () => state),
      pause: vi.fn(async () => state),
      resume: vi.fn(async () => state),
      skip: vi.fn(async () => state),
      stop: vi.fn(async () => state),
      disconnect: vi.fn(async () => state),
      setVolume: vi.fn(async () => state),
      moveQueueItemUp: vi.fn(async () => state),
      moveQueueItemDown: vi.fn(async () => state),
      removeQueueItem: vi.fn(async () => state),
      getLibraryStore: () => libraryStore!,
      getCommandChannelId: vi.fn(() => null),
    };

    const sessionStore = new ControlPanelSessionStore();
    const controller = new DiscordControlPanelController(manager as any, createLogger() as any, sessionStore);

    return {
      controller,
      manager,
      sessionStore,
      setState(nextState: PlayerStateResponse) {
        state = nextState;
      },
    };
  }

  it("opens an ephemeral panel and stores the session owner and guild", async () => {
    const { controller, sessionStore } = createHarness();
    const createSpy = vi.spyOn(sessionStore, "create");
    const interaction = {
      guildId: "guild-1",
      user: {
        id: "user-a",
        username: "Alice",
      },
      reply: vi.fn().mockResolvedValue(undefined),
    };

    await controller.open(interaction as any);

    expect(interaction.reply).toHaveBeenCalled();
    expectEphemeralCard(interaction.reply.mock.calls[0]?.[0]);

    const session = createSpy.mock.results[0]?.value as ControlSession;
    expect(sessionStore.peek(session.sessionId)?.ownerUserId).toBe("user-a");
    expect(sessionStore.peek(session.sessionId)?.guildId).toBe("guild-1");
  });

  it("opens an ephemeral panel from the public launch button", async () => {
    const { controller, sessionStore } = createHarness();
    const createSpy = vi.spyOn(sessionStore, "create");
    const interaction = createLaunchButtonInteraction();

    const handled = await controller.handleInteraction(interaction as any);

    expect(handled).toBe(true);
    expectEphemeralCard(interaction.reply.mock.calls[0]?.[0]);

    const session = createSpy.mock.results[0]?.value as ControlSession;
    expect(sessionStore.peek(session.sessionId)?.ownerUserId).toBe("user-a");
    expect(sessionStore.peek(session.sessionId)?.guildId).toBe("guild-1");
  });

  it("enforces the command-channel lock for the public launch button", async () => {
    const { controller, manager } = createHarness();
    manager.getCommandChannelId.mockReturnValue("locked-text");
    const interaction = createLaunchButtonInteraction({ channelId: "text-1" });

    const handled = await controller.handleInteraction(interaction as any);

    expect(handled).toBe(true);
    expectEphemeralCard(interaction.reply.mock.calls[0]?.[0], "Bot controls are locked to <#locked-text>. Open the panel there instead.");
  });

  it("renders a hero-style main panel for an active session", async () => {
    const playingState = createState({
      connected: true,
      playing: true,
      selectedVoiceChannelId: "voice-1",
      current: sampleTrack,
      currentPositionMs: 85_000,
      queue: [queueTrack],
    });
    const { controller } = createHarness(playingState);
    const interaction = {
      guildId: "guild-1",
      user: {
        id: "user-a",
        username: "Alice",
      },
      reply: vi.fn().mockResolvedValue(undefined),
    };

    await controller.open(interaction as any);

    const payload = interaction.reply.mock.calls[0]?.[0];
    expectEphemeralCard(payload);
    const text = cardText(payload);
    expect(text).toContain("LAST MUSIC · NOW PLAYING");
    expect(text).toContain(`### ${sampleTrack.title}`);
    expect(text).toContain("1:25");
    expect(text).toContain("3:00");
    expect(text).toContain("**Up next**");
    expect(text).toContain(queueTrack.title);
    expect(cardThumbnail(payload)).toBe(sampleTrack.artworkUrl);
    expect(cardAccent(payload)).toBe(CARD_ACCENT_COLORS.playing);
    expect(cardButtons(payload).map((button) => button.label)).toEqual([
      "Move", "Pause", "Skip", "Stop", "Leave",
      "Search", "Queue", "Library", "Playlists", "Refresh",
    ]);
  });

  it("renders a distinct idle main panel instead of the old blank stats wall", async () => {
    const idleState = createState({
      connected: false,
      selectedVoiceChannelId: "voice-1",
      current: null,
      queue: [],
    });
    const { controller } = createHarness(idleState);
    const interaction = {
      guildId: "guild-1",
      user: {
        id: "user-a",
        username: "Alice",
      },
      reply: vi.fn().mockResolvedValue(undefined),
    };

    await controller.open(interaction as any);

    const payload = interaction.reply.mock.calls[0]?.[0];
    const text = cardText(payload);
    expect(text).toContain("### Ready for the next track");
    expect(text).toContain("Preferred room: <#voice-1>");
    expect(text).not.toContain("**Up next**");
    expect(cardThumbnail(payload)).toBeNull();
    expect(cardAccent(payload)).toBe(CARD_ACCENT_COLORS.idle);
    expect(cardButtons(payload)).toHaveLength(10);
    expect(cardButton(payload, "Pause").disabled).toBe(true);
  });

  it("rejects non-owner interactions", async () => {
    const { controller, sessionStore } = createHarness();
    const session = sessionStore.create("user-a", "guild-1");
    const interaction = createButtonInteraction(session.sessionId, "refresh", { userId: "user-b" });

    await controller.handleInteraction(interaction as any);

    expectEphemeralCard(interaction.reply.mock.calls[0]?.[0], "This control panel belongs to another user.");
  });

  it("rejects expired sessions with a refresh instruction", async () => {
    const { controller, sessionStore } = createHarness();
    const session = sessionStore.create("user-a", "guild-1");
    session.lastTouchedAt = Date.now() - (16 * 60 * 1000);
    const interaction = createButtonInteraction(session.sessionId, "refresh");

    await controller.handleInteraction(interaction as any);

    expectEphemeralCard(interaction.reply.mock.calls[0]?.[0], "This control panel expired. Run /control again.");
  });

  it("re-checks the command-channel lock for component interactions", async () => {
    const { controller, sessionStore, manager } = createHarness();
    manager.getCommandChannelId.mockReturnValue("locked-text");
    const session = sessionStore.create("user-a", "guild-1");
    const interaction = createButtonInteraction(session.sessionId, "refresh", { channelId: "text-1" });

    await controller.handleInteraction(interaction as any);

    expectEphemeralCard(interaction.reply.mock.calls[0]?.[0], "Bot controls are locked to <#locked-text>. Run /control there instead.");
  });

  it("routes the new library entry point to liked and history subviews", async () => {
    const { controller, sessionStore } = createHarness(createState({ current: sampleTrack }));
    const session = sessionStore.create("user-a", "guild-1");
    const libraryButton = createButtonInteraction(session.sessionId, "open_library");
    const likedButton = createButtonInteraction(session.sessionId, "open_liked");

    await controller.handleInteraction(libraryButton as any);
    expect(session.currentView).toBe("library");
    expect(cardText(libraryButton.editReply.mock.calls[0]?.[0])).toContain("### Your library");

    await controller.handleInteraction(likedButton as any);
    expect(session.currentView).toBe("liked");
  });

  it("handles search modal to queue-selected flow using the existing manager methods", async () => {
    const initialState = createState({
      connected: false,
      selectedVoiceChannelId: null,
    });
    const { controller, sessionStore, manager } = createHarness(initialState);
    manager.search.mockResolvedValue({ results: [sampleTrack] });

    const session = sessionStore.create("user-a", "guild-1");
    const searchModal = createModalInteraction(session.sessionId, "submit_search", { query: "Song Title" });
    const selectResult = createSelectInteraction(session.sessionId, "search_select", "0");
    const queueButton = createButtonInteraction(session.sessionId, "search_queue");

    await controller.handleInteraction(searchModal as any);
    await controller.handleInteraction(selectResult as any);
    await controller.handleInteraction(queueButton as any);

    expect(manager.search).toHaveBeenCalledWith("Song Title", "guild-1");
    expect(manager.connect).toHaveBeenCalledWith("voice-1", "guild-1");
    expect(manager.enqueue).toHaveBeenCalledWith(
      "encoded-track-1",
      "guild-1",
      expect.objectContaining({
        userId: "user-a",
        username: "Alice",
        avatar: null,
      }),
    );
  });

  it("keeps the largest views inside Discord's component and text limits", async () => {
    const longTrack = (index: number): TrackSummary => ({
      ...sampleTrack,
      encodedTrack: `encoded-long-${index}`,
      identifier: `long-${index}`,
      title: `A very long song title number ${index} with extra words, a feature credit and a remix tag`.repeat(2),
      author: `An artist with a long channel name ${index}`.repeat(2),
      artworkUrl: `https://example.com/${index}.jpg`,
    });
    const fullState = createState({
      connected: true,
      playing: true,
      selectedVoiceChannelId: "voice-1",
      current: longTrack(0),
      currentPositionMs: 30_000,
      queue: Array.from({ length: 60 }, (_, index) => longTrack(index + 1)),
    });
    const { controller, sessionStore, manager } = createHarness(fullState);
    manager.search.mockResolvedValue({ results: Array.from({ length: 20 }, (_, index) => longTrack(index + 100)) });
    const session = sessionStore.create("user-a", "guild-1");

    const queueButton = createButtonInteraction(session.sessionId, "open_queue");
    await controller.handleInteraction(queueButton as any);
    const searchModal = createModalInteraction(session.sessionId, "submit_search", { query: "long" });
    await controller.handleInteraction(searchModal as any);

    const payloads = [
      queueButton.editReply.mock.calls.at(-1)?.[0],
      (searchModal as any).editReply?.mock.calls.at(-1)?.[0] ?? (searchModal as any).reply?.mock.calls.at(-1)?.[0],
    ];
    for (const payload of payloads) {
      const card = cardOf(payload);
      expect(countCardComponents(card)).toBeLessThanOrEqual(DISCORD_MESSAGE_COMPONENT_LIMIT);
      expect(cardText(payload).length).toBeLessThanOrEqual(DISCORD_MESSAGE_TEXT_LIMIT);
    }
  });

  it("forwards the selected queue index to queue reorder actions", async () => {
    const connectedState = createState({
      connected: true,
      selectedVoiceChannelId: "voice-1",
      current: sampleTrack,
      queue: [sampleTrack, queueTrack],
    });
    const { controller, sessionStore, manager } = createHarness(connectedState);
    const session = sessionStore.create("user-a", "guild-1");
    const selectQueueItem = createSelectInteraction(session.sessionId, "queue_select", "1");
    const moveUp = createButtonInteraction(session.sessionId, "queue_move_up");

    await controller.handleInteraction(selectQueueItem as any);
    await controller.handleInteraction(moveUp as any);

    expect(manager.moveQueueItemUp).toHaveBeenCalledWith(1, "guild-1");
  });

  it("saves the pending track into the chosen playlist", async () => {
    const { controller, sessionStore } = createHarness();
    const playlistId = libraryStore!.createPlaylist("user-a", "Favorites");
    const session = sessionStore.create("user-a", "guild-1");
    session.pendingTrack = sampleTrack;
    session.currentView = "playlist_picker";

    const selectPlaylist = createSelectInteraction(session.sessionId, "picker_select", String(playlistId));
    const saveButton = createButtonInteraction(session.sessionId, "picker_save");

    await controller.handleInteraction(selectPlaylist as any);
    await controller.handleInteraction(saveButton as any);

    const tracks = libraryStore!.getPlaylistTracks("user-a", playlistId);
    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.track.encodedTrack).toBe("encoded-track-1");
  });

  it("clamps volume button actions before calling setVolume", async () => {
    const connectedState = createState({
      connected: true,
      selectedVoiceChannelId: "voice-1",
      current: sampleTrack,
      volume: 95,
    });
    const { controller, sessionStore, manager } = createHarness(connectedState);
    const session = sessionStore.create("user-a", "guild-1");
    const interaction = createButtonInteraction(session.sessionId, "volume_up");

    await controller.handleInteraction(interaction as any);

    expect(manager.setVolume).toHaveBeenCalledWith(100, "guild-1");
  });
});
