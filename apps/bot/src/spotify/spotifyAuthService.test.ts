import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { RuntimeConfig } from "../config";
import type { Logger } from "../logger";
import { LibraryStore } from "../store/libraryStore";
import { SpotifyAuthService } from "./spotifyAuthService";

function createConfig(overrides: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return {
    nodeEnv: "test",
    discordToken: "token",
    proxyMode: "direct",
    configuredDiscordClientId: null,
    discordClientId: "client-id",
    guildId: "guild-id",
    autoDetectedGuild: true,
    allowedVoiceChannelIds: [],
    lavalinkHost: "localhost",
    lavalinkPort: 2333,
    lavalinkPassword: "secret",
    spotifyClientId: "spotify-client-id",
    spotifyClientSecret: "spotify-client-secret",
    spotifyMarket: null,
    webHost: "127.0.0.1",
    webPort: 3000,
    webUrl: "http://127.0.0.1:3000",
    sqlitePath: "C:\\temp\\player.db",
    librarySqlitePath: "C:\\temp\\library.db",
    discordClientSecret: "discord-client-secret",
    sessionSigningKey: "session-signing-key",
    sessionSigningKeyPrevious: null,
    dataEncryptionKey: "data-encryption-key",
    dataEncryptionKeyPrevious: null,
    jwtSecret: "jwt-secret",
    backupRoot: "C:\\temp\\backups",
    backupIntervalMinutes: 60,
    backupHourlyRetention: 48,
    backupDailyRetention: 14,
    auditLogRetentionDays: 30,
    auditLogRoot: "C:\\temp\\audit",
    dashboardPath: "C:\\temp\\dashboard",
    resumeTimeoutMs: 300_000,
    ...overrides,
  };
}

function createLogger(): Logger {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
    },
  });
}

describe("SpotifyAuthService", () => {
  let tempDir = "";
  let store: LibraryStore | null = null;

  afterEach(() => {
    store?.close();
    store = null;

    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = "";
    }
  });

  it("stores encrypted Spotify tokens after the authorization callback", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-auth-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        access_token: "spotify-access-token",
        refresh_token: "spotify-refresh-token",
        token_type: "Bearer",
        scope: "playlist-read-private playlist-read-collaborative",
        expires_in: 3600,
      }),
    );
    const service = new SpotifyAuthService(createConfig(), store, createLogger(), fetchMock as typeof fetch);
    const loginUrl = new URL(service.createAuthorizationUrl("user-a"));
    const state = loginUrl.searchParams.get("state");
    const scopes = loginUrl.searchParams.get("scope");

    expect(state).toBeTruthy();
    expect(scopes).toBe("playlist-read-private playlist-read-collaborative");

    const status = await service.completeAuthorization("user-a", "spotify-code", state ?? "");
    const savedAccount = store.getSpotifyAccount("user-a");

    expect(status).toEqual({
      configured: true,
      connected: true,
      account: {
        connectedAt: expect.any(String),
        expiresAt: expect.any(String),
        scopes: ["playlist-read-private", "playlist-read-collaborative"],
      },
    });
    expect(savedAccount?.access_token_encrypted).not.toContain("spotify-access-token");
    expect(savedAccount?.refresh_token_encrypted).not.toContain("spotify-refresh-token");
    expect(await service.getUserAccessToken("user-a")).toBe("spotify-access-token");
  });

  it("can finish Spotify authorization from the signed state without a live Discord session user id", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-auth-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        access_token: "spotify-access-token",
        refresh_token: "spotify-refresh-token",
        token_type: "Bearer",
        scope: "playlist-read-private playlist-read-collaborative",
        expires_in: 3600,
      }),
    );
    const service = new SpotifyAuthService(createConfig(), store, createLogger(), fetchMock as typeof fetch);
    const loginUrl = new URL(service.createAuthorizationUrl("user-a"));
    const state = loginUrl.searchParams.get("state");

    expect(state).toBeTruthy();

    const status = await service.completeAuthorization(undefined, "spotify-code", state ?? "");

    expect(status.connected).toBe(true);
    expect(store.getSpotifyAccount("user-a")).not.toBeNull();
  });

  it("rejects Spotify authorization when the signed state belongs to a different Discord user", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-auth-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const service = new SpotifyAuthService(createConfig(), store, createLogger(), vi.fn() as typeof fetch);
    const loginUrl = new URL(service.createAuthorizationUrl("user-a"));
    const state = loginUrl.searchParams.get("state");

    await expect(service.completeAuthorization("user-b", "spotify-code", state ?? "")).rejects.toMatchObject({
      statusCode: 400,
      message: "Spotify sign-in expired or no longer matches your Discord session.",
    });
  });

  it("refreshes expired linked Spotify tokens before importing", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-auth-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          access_token: "spotify-access-token-1",
          refresh_token: "spotify-refresh-token-1",
          token_type: "Bearer",
          scope: "playlist-read-private playlist-read-collaborative",
          expires_in: 3600,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          access_token: "spotify-access-token-2",
          token_type: "Bearer",
          scope: "playlist-read-private playlist-read-collaborative",
          expires_in: 3600,
        }),
      );
    const service = new SpotifyAuthService(createConfig(), store, createLogger(), fetchMock as typeof fetch);
    const loginUrl = new URL(service.createAuthorizationUrl("user-a"));
    const state = loginUrl.searchParams.get("state");

    await service.completeAuthorization("user-a", "spotify-code", state ?? "");

    const existingAccount = store.getSpotifyAccount("user-a");
    expect(existingAccount).not.toBeNull();

    store.saveSpotifyAccount("user-a", {
      accessTokenEncrypted: existingAccount!.access_token_encrypted,
      refreshTokenEncrypted: existingAccount!.refresh_token_encrypted,
      tokenType: existingAccount!.token_type,
      scope: existingAccount!.scope,
      expiresAt: "2000-01-01T00:00:00.000Z",
      connectedAt: existingAccount!.connected_at,
      updatedAt: existingAccount!.updated_at,
    });

    const accessToken = await service.getUserAccessToken("user-a");
    const refreshedAccount = store.getSpotifyAccount("user-a");

    expect(accessToken).toBe("spotify-access-token-2");
    expect(refreshedAccount?.access_token_encrypted).not.toBe(existingAccount?.access_token_encrypted);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("decrypts legacy Spotify tokens after a compat-migration key split", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-auth-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const legacyFetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        access_token: "legacy-access-token",
        refresh_token: "legacy-refresh-token",
        token_type: "Bearer",
        scope: "playlist-read-private playlist-read-collaborative",
        expires_in: 3600,
      }),
    );
    const legacyService = new SpotifyAuthService(
      createConfig({
        sessionSigningKey: "legacy-secret",
        dataEncryptionKey: "legacy-secret",
        jwtSecret: "legacy-secret",
      }),
      store,
      createLogger(),
      legacyFetchMock as typeof fetch,
    );
    const loginUrl = new URL(legacyService.createAuthorizationUrl("user-a"));
    const state = loginUrl.searchParams.get("state");

    await legacyService.completeAuthorization("user-a", "spotify-code", state ?? "");

    const migratedService = new SpotifyAuthService(
      createConfig({
        sessionSigningKey: "new-session-secret",
        dataEncryptionKey: "new-data-secret",
        jwtSecret: "legacy-secret",
      }),
      store,
      createLogger(),
      vi.fn() as typeof fetch,
    );

    await expect(migratedService.getUserAccessToken("user-a")).resolves.toBe("legacy-access-token");
  });

  it("accepts Spotify OAuth state signed with the previous session key during rotation", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-auth-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const legacyService = new SpotifyAuthService(
      createConfig({
        sessionSigningKey: "previous-session-secret",
        dataEncryptionKey: "data-secret",
        jwtSecret: null,
      }),
      store,
      createLogger(),
      vi.fn() as typeof fetch,
    );
    const state = new URL(legacyService.createAuthorizationUrl("user-a")).searchParams.get("state");

    const rotatedFetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        access_token: "spotify-access-token",
        refresh_token: "spotify-refresh-token",
        token_type: "Bearer",
        scope: "playlist-read-private playlist-read-collaborative",
        expires_in: 3600,
      }),
    );
    const rotatedService = new SpotifyAuthService(
      createConfig({
        sessionSigningKey: "new-session-secret",
        sessionSigningKeyPrevious: "previous-session-secret",
        dataEncryptionKey: "data-secret",
        jwtSecret: null,
      }),
      store,
      createLogger(),
      rotatedFetchMock as typeof fetch,
    );

    await expect(rotatedService.completeAuthorization(undefined, "spotify-code", state ?? "")).resolves.toMatchObject({
      connected: true,
    });
  });

  it("decrypts Spotify tokens with the configured previous data-encryption key", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-auth-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const legacyFetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        access_token: "legacy-access-token",
        refresh_token: "legacy-refresh-token",
        token_type: "Bearer",
        scope: "playlist-read-private playlist-read-collaborative",
        expires_in: 3600,
      }),
    );
    const legacyService = new SpotifyAuthService(
      createConfig({
        sessionSigningKey: "session-secret",
        dataEncryptionKey: "previous-data-secret",
        jwtSecret: null,
      }),
      store,
      createLogger(),
      legacyFetchMock as typeof fetch,
    );
    const state = new URL(legacyService.createAuthorizationUrl("user-a")).searchParams.get("state");

    await legacyService.completeAuthorization("user-a", "spotify-code", state ?? "");

    const rotatedService = new SpotifyAuthService(
      createConfig({
        sessionSigningKey: "session-secret",
        dataEncryptionKey: "new-data-secret",
        dataEncryptionKeyPrevious: "previous-data-secret",
        jwtSecret: null,
      }),
      store,
      createLogger(),
      vi.fn() as typeof fetch,
    );

    await expect(rotatedService.getUserAccessToken("user-a")).resolves.toBe("legacy-access-token");
  });

  it("re-encrypts refreshed Spotify tokens with the new data-encryption key", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-spotify-auth-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();

    const legacyFetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        access_token: "legacy-access-token",
        refresh_token: "legacy-refresh-token",
        token_type: "Bearer",
        scope: "playlist-read-private playlist-read-collaborative",
        expires_in: 3600,
      }),
    );
    const legacyService = new SpotifyAuthService(
      createConfig({
        sessionSigningKey: "legacy-secret",
        dataEncryptionKey: "legacy-secret",
        jwtSecret: "legacy-secret",
      }),
      store,
      createLogger(),
      legacyFetchMock as typeof fetch,
    );
    const loginUrl = new URL(legacyService.createAuthorizationUrl("user-a"));
    const state = loginUrl.searchParams.get("state");

    await legacyService.completeAuthorization("user-a", "spotify-code", state ?? "");

    const existingAccount = store.getSpotifyAccount("user-a");
    expect(existingAccount).not.toBeNull();

    store.saveSpotifyAccount("user-a", {
      accessTokenEncrypted: existingAccount!.access_token_encrypted,
      refreshTokenEncrypted: existingAccount!.refresh_token_encrypted,
      tokenType: existingAccount!.token_type,
      scope: existingAccount!.scope,
      expiresAt: "2000-01-01T00:00:00.000Z",
      connectedAt: existingAccount!.connected_at,
      updatedAt: existingAccount!.updated_at,
    });

    const refreshFetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        access_token: "migrated-access-token",
        refresh_token: "migrated-refresh-token",
        token_type: "Bearer",
        scope: "playlist-read-private playlist-read-collaborative",
        expires_in: 3600,
      }),
    );
    const migratedService = new SpotifyAuthService(
      createConfig({
        sessionSigningKey: "new-session-secret",
        dataEncryptionKey: "new-data-secret",
        jwtSecret: "legacy-secret",
      }),
      store,
      createLogger(),
      refreshFetchMock as typeof fetch,
    );

    await expect(migratedService.getUserAccessToken("user-a")).resolves.toBe("migrated-access-token");

    const newKeyOnlyService = new SpotifyAuthService(
      createConfig({
        sessionSigningKey: "new-session-secret",
        dataEncryptionKey: "new-data-secret",
        jwtSecret: null,
      }),
      store,
      createLogger(),
      vi.fn() as typeof fetch,
    );

    await expect(newKeyOnlyService.getUserAccessToken("user-a")).resolves.toBe("migrated-access-token");
  });
});
