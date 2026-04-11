import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

import jwt from "jsonwebtoken";

import { BadRequestError, HttpError } from "../api/errors";
import type { RuntimeConfig } from "../config";
import type { Logger } from "../logger";
import { type SpotifyAccountInput, type SpotifyAccountRow, LibraryStore } from "../store/libraryStore";

const SPOTIFY_AUTHORIZE_ENDPOINT = "https://accounts.spotify.com/authorize";
const SPOTIFY_TOKEN_ENDPOINT = "https://accounts.spotify.com/api/token";
const SPOTIFY_IMPORT_SCOPES = ["playlist-read-private", "playlist-read-collaborative"];
const SPOTIFY_STATE_TTL = "10m";
const TOKEN_REFRESH_BUFFER_MS = 60_000;
const ENCRYPTED_TOKEN_VERSION = "v1";

type FetchLike = typeof fetch;

type SpotifyOauthState = {
  userId: string;
  nonce: string;
};

type SpotifyTokenPayload = {
  access_token?: string;
  refresh_token?: string;
  token_type?: string;
  scope?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
};

export type SpotifyAccountStatus = {
  configured: boolean;
  connected: boolean;
  account: {
    connectedAt: string;
    expiresAt: string;
    scopes: string[];
  } | null;
};

export interface SpotifyAuthManager {
  isConfigured(): boolean;
  createAuthorizationUrl(userId: string): string;
  completeAuthorization(userId: string | null | undefined, code: string, state: string): Promise<SpotifyAccountStatus>;
  getStatus(userId: string): Promise<SpotifyAccountStatus>;
  disconnect(userId: string): boolean;
  getUserAccessToken(userId: string): Promise<string | null>;
}

function normalizeScopes(scope: string): string[] {
  return [...new Set(scope.split(/\s+/).map((entry) => entry.trim()).filter(Boolean))];
}

function normalizeTokenType(value: string | undefined, fallback = "Bearer"): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || fallback;
}

export class SpotifyAuthService implements SpotifyAuthManager {
  private readonly primaryEncryptionKey: Buffer;
  private readonly fallbackEncryptionKeys: Buffer[];
  private readonly stateSecrets: string[];

  constructor(
    private readonly config: RuntimeConfig,
    private readonly libraryStore: LibraryStore,
    private readonly log: Logger,
    private readonly fetchImpl: FetchLike = fetch,
  ) {
    this.primaryEncryptionKey = createHash("sha256").update(config.dataEncryptionKey, "utf8").digest();
    this.fallbackEncryptionKeys = [...new Set([
      config.dataEncryptionKeyPrevious,
      config.jwtSecret,
    ].filter((value): value is string => Boolean(value)))]
      .filter((secret) => secret !== config.dataEncryptionKey)
      .map((secret) => createHash("sha256").update(secret, "utf8").digest());
    this.stateSecrets = [...new Set([
      config.sessionSigningKey,
      config.sessionSigningKeyPrevious,
      config.jwtSecret,
    ].filter((value): value is string => Boolean(value)))];
  }

  isConfigured(): boolean {
    return Boolean(this.config.spotifyClientId && this.config.spotifyClientSecret);
  }

  createAuthorizationUrl(userId: string): string {
    if (!this.isConfigured()) {
      throw new HttpError(503, "Spotify login is not configured.");
    }

    const state = jwt.sign(
      {
        userId,
        nonce: randomBytes(12).toString("hex"),
      } satisfies SpotifyOauthState,
      this.config.sessionSigningKey,
      { expiresIn: SPOTIFY_STATE_TTL },
    );

    const params = new URLSearchParams({
      client_id: this.config.spotifyClientId!,
      response_type: "code",
      redirect_uri: this.getRedirectUri(),
      scope: SPOTIFY_IMPORT_SCOPES.join(" "),
      state,
      show_dialog: "false",
    });

    return `${SPOTIFY_AUTHORIZE_ENDPOINT}?${params.toString()}`;
  }

  async completeAuthorization(
    userId: string | null | undefined,
    code: string,
    state: string,
  ): Promise<SpotifyAccountStatus> {
    if (!this.isConfigured()) {
      throw new HttpError(503, "Spotify login is not configured.");
    }

    const resolvedUserId = this.verifyState(userId, state);

    const tokenPayload = await this.requestToken(
      new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: this.getRedirectUri(),
      }),
      "Failed to finish Spotify login.",
    );

    const accessToken = typeof tokenPayload.access_token === "string" ? tokenPayload.access_token.trim() : "";
    const refreshToken = typeof tokenPayload.refresh_token === "string" ? tokenPayload.refresh_token.trim() : "";

    if (!accessToken || !refreshToken) {
      throw new HttpError(502, "Spotify did not return the tokens needed to keep your account linked.");
    }

    const now = new Date().toISOString();
    const expiresAt = new Date(
      Date.now() + Math.max(60_000, Number(tokenPayload.expires_in ?? 3_600) * 1_000),
    ).toISOString();
    const scope = tokenPayload.scope?.trim() || SPOTIFY_IMPORT_SCOPES.join(" ");

    const saved = this.libraryStore.saveSpotifyAccount(resolvedUserId, {
      accessTokenEncrypted: this.encryptSecret(accessToken),
      refreshTokenEncrypted: this.encryptSecret(refreshToken),
      tokenType: normalizeTokenType(tokenPayload.token_type),
      scope,
      expiresAt,
      connectedAt: now,
      updatedAt: now,
    });

    return this.toStatus(saved);
  }

  async getStatus(userId: string): Promise<SpotifyAccountStatus> {
    if (!this.isConfigured()) {
      return {
        configured: false,
        connected: false,
        account: null,
      };
    }

    const account = this.libraryStore.getSpotifyAccount(userId);
    return account ? this.toStatus(account) : this.toDisconnectedStatus();
  }

  disconnect(userId: string): boolean {
    return this.libraryStore.deleteSpotifyAccount(userId);
  }

  async getUserAccessToken(userId: string): Promise<string | null> {
    if (!this.isConfigured()) {
      return null;
    }

    const account = this.libraryStore.getSpotifyAccount(userId);
    if (!account) {
      return null;
    }

    try {
      const currentAccount = await this.refreshAccessTokenIfNeeded(userId, account);
      return this.decryptSecret(currentAccount.access_token_encrypted);
    } catch (error) {
      const shouldDisconnect = error instanceof HttpError
        ? error.statusCode === 400 || error.statusCode === 401
        : error instanceof Error && /decryp|refresh token/i.test(error.message);

      this.log.warn(
        shouldDisconnect
          ? "Linked Spotify account became invalid and was disconnected."
          : "Linked Spotify account could not be used right now.",
        {
        userId,
        error: error instanceof Error ? error.message : String(error),
        },
      );

      if (shouldDisconnect) {
        this.libraryStore.deleteSpotifyAccount(userId);
      }

      return null;
    }
  }

  private async refreshAccessTokenIfNeeded(userId: string, account: SpotifyAccountRow): Promise<SpotifyAccountRow> {
    const expiresAt = Date.parse(account.expires_at);
    if (Number.isFinite(expiresAt) && Date.now() < expiresAt - TOKEN_REFRESH_BUFFER_MS) {
      return account;
    }

    const refreshToken = this.decryptSecret(account.refresh_token_encrypted);
    if (!refreshToken) {
      throw new Error("Linked Spotify account is missing a refresh token.");
    }

    const tokenPayload = await this.requestToken(
      new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
      "Failed to refresh the linked Spotify account.",
    );

    const accessToken = typeof tokenPayload.access_token === "string" ? tokenPayload.access_token.trim() : "";
    if (!accessToken) {
      throw new Error("Spotify refresh response did not include an access token.");
    }

    const nextRefreshToken = typeof tokenPayload.refresh_token === "string" && tokenPayload.refresh_token.trim()
      ? this.encryptSecret(tokenPayload.refresh_token.trim())
      : account.refresh_token_encrypted;
    const now = new Date().toISOString();

    return this.libraryStore.saveSpotifyAccount(userId, {
      accessTokenEncrypted: this.encryptSecret(accessToken),
      refreshTokenEncrypted: nextRefreshToken,
      tokenType: normalizeTokenType(tokenPayload.token_type, account.token_type),
      scope: tokenPayload.scope?.trim() || account.scope,
      expiresAt: new Date(
        Date.now() + Math.max(60_000, Number(tokenPayload.expires_in ?? 3_600) * 1_000),
      ).toISOString(),
      connectedAt: account.connected_at,
      updatedAt: now,
    });
  }

  private async requestToken(body: URLSearchParams, fallbackMessage: string): Promise<SpotifyTokenPayload> {
    if (!this.config.spotifyClientId || !this.config.spotifyClientSecret) {
      throw new HttpError(503, "Spotify login is not configured.");
    }

    const credentials = Buffer.from(
      `${this.config.spotifyClientId}:${this.config.spotifyClientSecret}`,
      "utf8",
    ).toString("base64");

    const response = await this.fetchImpl(SPOTIFY_TOKEN_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    });

    const payload = await this.readTokenPayload(response);
    if (!response.ok) {
      const detail = payload.error_description?.trim() || payload.error?.trim() || fallbackMessage;
      throw new HttpError(response.status, detail);
    }

    return payload;
  }

  private async readTokenPayload(response: Response): Promise<SpotifyTokenPayload> {
    try {
      return (await response.json()) as SpotifyTokenPayload;
    } catch {
      return {};
    }
  }

  private verifyState(expectedUserId: string | null | undefined, state: string): string {
    if (!state.trim()) {
      throw new BadRequestError("Spotify sign-in is missing state. Please try again.");
    }

    for (const secret of this.stateSecrets) {
      try {
        const payload = jwt.verify(state, secret) as SpotifyOauthState;
        if (typeof payload.userId !== "string" || !payload.userId.trim()) {
          throw new BadRequestError("Spotify sign-in expired. Please try again.");
        }

        if (expectedUserId && payload.userId !== expectedUserId) {
          throw new BadRequestError("Spotify sign-in expired or no longer matches your Discord session.");
        }

        return payload.userId;
      } catch (error) {
        if (error instanceof BadRequestError) {
          throw error;
        }
      }
    }

    throw new BadRequestError("Spotify sign-in expired. Please try again.");
  }

  private getRedirectUri(): string {
    return `${this.config.webUrl}/api/spotify/callback`;
  }

  private toDisconnectedStatus(): SpotifyAccountStatus {
    return {
      configured: true,
      connected: false,
      account: null,
    };
  }

  private toStatus(account: SpotifyAccountRow): SpotifyAccountStatus {
    return {
      configured: true,
      connected: true,
      account: {
        connectedAt: account.connected_at,
        expiresAt: account.expires_at,
        scopes: normalizeScopes(account.scope),
      },
    };
  }

  private encryptSecret(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.primaryEncryptionKey, iv);
    const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return [
      ENCRYPTED_TOKEN_VERSION,
      iv.toString("base64url"),
      authTag.toString("base64url"),
      encrypted.toString("base64url"),
    ].join(".");
  }

  private decryptSecret(payload: string): string {
    const [version, iv, authTag, encrypted] = payload.split(".");
    if (version !== ENCRYPTED_TOKEN_VERSION || !iv || !authTag || !encrypted) {
      throw new Error("Spotify account token could not be decrypted.");
    }

    const ivBuffer = Buffer.from(iv, "base64url");
    const authTagBuffer = Buffer.from(authTag, "base64url");
    const encryptedBuffer = Buffer.from(encrypted, "base64url");

    for (const key of [this.primaryEncryptionKey, ...this.fallbackEncryptionKeys]) {
      try {
        const decipher = createDecipheriv("aes-256-gcm", key, ivBuffer);
        decipher.setAuthTag(authTagBuffer);

        const decrypted = Buffer.concat([
          decipher.update(encryptedBuffer),
          decipher.final(),
        ]);

        return decrypted.toString("utf8");
      } catch {
        // Try the next key candidate.
      }
    }

    throw new Error("Spotify account token could not be decrypted.");
  }
}
