import { describe, expect, it, vi } from "vitest";

const managerConstructor = vi.fn();

vi.mock("lavalink-client", () => ({
  // A regular function, not an arrow: the service calls this with `new`.
  LavalinkManager: vi.fn().mockImplementation(function (options: unknown) {
    managerConstructor(options);

    const node = {
      search: vi.fn(),
      decode: {
        singleTrack: vi.fn(),
      },
    };

    return {
      init: vi.fn(),
      sendRawData: vi.fn(),
      getPlayer: vi.fn(),
      createPlayer: vi.fn(),
      destroyPlayer: vi.fn(),
      useable: true,
      nodeManager: {
        on: vi.fn(),
        leastUsedNodes: vi.fn().mockReturnValue([node]),
      },
    };
  }),
}));

import { LavalinkService } from "./lavalinkService";
import type { RuntimeConfig } from "../config";
import type { Logger } from "../logger";

function createConfig(): RuntimeConfig {
  return {
    nodeEnv: "test",
    discordToken: "token",
    proxyMode: "direct",
    configuredDiscordClientId: null,
    discordClientId: "client-id",
    configuredGuildId: null,
    guildId: "guild-id",
    autoDetectedGuild: true,
    allowedVoiceChannelIds: ["voice-1"],
    lavalinkHost: "lavalink",
    lavalinkPort: 2333,
    lavalinkPassword: "secret",
    spotifyClientId: "spotify-client-id",
    spotifyClientSecret: "spotify-client-secret",
    webHost: "0.0.0.0",
    webPort: 3000,
    webUrl: "http://127.0.0.1:3000",
    sqlitePath: "C:\\temp\\player.db",
    librarySqlitePath: "C:\\temp\\library.db",
    discordClientSecret: "discord-client-secret",
    sessionSigningKey: "test-session-signing-key",
    dataEncryptionKey: "test-data-encryption-key",
    jwtSecret: "test-jwt-secret",
    dashboardPath: "C:\\temp\\dashboard",
    resumeTimeoutMs: 300_000,
  };
}

function createLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

describe("LavalinkService", () => {
  it("does not request automatic player destruction when the queue becomes empty", () => {
    managerConstructor.mockClear();

    new LavalinkService(
      {
        guilds: {
          cache: new Map(),
        },
      } as never,
      createConfig(),
      createLogger(),
    );

    const options = managerConstructor.mock.calls[0]?.[0] as {
      playerOptions?: {
        onDisconnect?: {
          autoReconnect?: boolean;
          destroyPlayer?: boolean;
        };
        onEmptyQueue?: {
          destroyAfterMs?: number;
        };
      };
    };

    expect(options.playerOptions?.onDisconnect).toEqual({
      autoReconnect: false,
      destroyPlayer: false,
    });
    expect(options.playerOptions?.onEmptyQueue?.destroyAfterMs).toBeUndefined();
  });

  it("keeps dashboard search on ytmsearch and lets raw provider queries bypass it", async () => {
    managerConstructor.mockClear();

    const service = new LavalinkService(
      {
        guilds: {
          cache: new Map(),
        },
      } as never,
      createConfig(),
      createLogger(),
    );

    const node = service.manager.nodeManager.leastUsedNodes("players")[0];

    await service.search("test song");
    await service.searchRaw("sprec:mix:track:spotify-track-id");

    expect(node.search).toHaveBeenNthCalledWith(
      1,
      { query: "test song", source: "ytmsearch" },
      { source: "dashboard" },
      false,
    );
    expect(node.search).toHaveBeenNthCalledWith(
      2,
      { query: "sprec:mix:track:spotify-track-id" },
      { source: "autoplay" },
      false,
    );
  });

  it("reports Spotify autoplay availability from config credentials", () => {
    const service = new LavalinkService(
      {
        guilds: {
          cache: new Map(),
        },
      } as never,
      createConfig(),
      createLogger(),
    );

    expect(service.isSpotifyAutoplayAvailable()).toBe(true);

    const disabledService = new LavalinkService(
      {
        guilds: {
          cache: new Map(),
        },
      } as never,
      {
        ...createConfig(),
        spotifyClientId: null,
        spotifyClientSecret: null,
      },
      createLogger(),
    );

    expect(disabledService.isSpotifyAutoplayAvailable()).toBe(false);
  });
});
