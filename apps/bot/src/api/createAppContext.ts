import { createHash, randomBytes, randomUUID } from "node:crypto";
import { isIP } from "node:net";

import express, { type CookieOptions, type ErrorRequestHandler, type Express, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import jwt, { JsonWebTokenError, type JwtPayload as StandardJwtPayload, type SignOptions, type VerifyOptions } from "jsonwebtoken";
import { ZodError, z } from "zod";

import { BadRequestError, HttpError } from "./errors";
import type { Lyrics } from "../lyrics/lyricsService";
import { JsonlAuditLogger, type AuditPrimitive } from "../audit/jsonlAuditLogger";
import type { RuntimeConfig } from "../config";
import type { Logger } from "../logger";
import type { SpotifyAuthManager } from "../spotify/spotifyAuthService";
import type { SpotifyPlaylistImporter } from "../spotify/spotifyPlaylistImportService";
import type { YouTubePlaylistImporter } from "../youtube/youtubePlaylistImportService";
import type { ChartShelf, ChartTile, PopularArtist } from "../youtube/youtubeChartsService";
import type { DiscoveryMix } from "../youtube/youtubeDiscoveryService";
import { type DashboardSessionRow, LibraryStore } from "../store/libraryStore";
import type { GuildInfo, MusicController, QueueActor, TrackSummary, VoiceChannelsResponse } from "../types";

export const AUTH_COOKIE_NAME = "lm_session";
export const SECURE_AUTH_COOKIE_NAME = "__Host-lm_session";
export const DISCORD_AUTH_STATE_COOKIE_NAME = "lm_discord_oauth_state";
export const HEALTHCHECK_TOKEN_ISSUER = "last-music-dashboard-healthcheck";
export const HEALTHCHECK_TOKEN_AUDIENCE = "last-music-dashboard-healthcheck";

const JSON_BODY_LIMIT = "64kb";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const DISCORD_STATE_TTL = "10m";
const SHARED_GUILD_CACHE_TTL_MS = 60_000;
const RATE_LIMIT_BUCKET_MAX_ENTRIES = 10_000;
const SHARED_GUILD_CACHE_MAX_ENTRIES = 2_000;

export type JwtPayload = {
  userId: string;
  username: string;
  avatar: string | null;
  discriminator: string;
};

type DashboardSessionActor = JwtPayload;

type AuthorizedGuildAccess = {
  guildId: string;
  guild: GuildInfo;
  viewerVoiceChannelId: string | null;
  selectedVoiceChannelId: string | null;
  voiceChannels: VoiceChannelsResponse["voiceChannels"] | null;
};

type SharedGuildCacheEntry = {
  guilds: GuildInfo[];
  expiresAt: number;
  lastAccessedAt: number;
};

type RateLimiterBucket = {
  count: number;
  resetAt: number;
  lastSeenAt: number;
};

type RateLimiterOptions = {
  key: (request: Request) => string | null;
  maxRequests: number;
  windowMs: number;
  maxEntries?: number;
};

type PendingAuditEvent = {
  eventType: string;
  route: string;
  action: string;
  actor: {
    userId: string | null;
    username: string | null;
  } | null;
  guildId: string | null;
  target: Record<string, AuditPrimitive>;
  counts: Record<string, number>;
  reason: string | null;
  resultOverride?: "success" | "denied" | "error";
  logged: boolean;
};

type AuditEventSeed = {
  route: string;
  action: string;
  actor?: PendingAuditEvent["actor"];
  guildId?: string | null;
  target?: Record<string, AuditPrimitive>;
  counts?: Record<string, number>;
  reason?: string | null;
};

type AuditEventUpdate = Partial<Omit<PendingAuditEvent, "eventType" | "logged">>;

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      clientIp?: string;
      user?: JwtPayload;
      guildAccess?: AuthorizedGuildAccess;
      dashboardSession?: DashboardSessionRow;
      dashboardSessionTokenHash?: string;
      auditEvent?: PendingAuditEvent;
    }
  }
}

/**
 * An absolute http(s) URL. Zod's `.url()` also accepts `javascript:`, `file:`
 * and other schemes, which must never reach an <img src> or a link, so the
 * protocol is checked explicitly.
 */
const webUrlSchema = z.string().trim().max(4_096).refine((value) => {
  try {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}, "Must be an http or https URL.");

export const trackSummarySchema = z.object({
  encodedTrack: z.string().min(1),
  identifier: z.string().trim().min(1).nullable().optional(),
  title: z.string().min(1),
  author: z.string().min(1),
  durationMs: z.coerce.number().int().nonnegative().default(0),
  uri: webUrlSchema.nullable().optional().or(z.literal("").transform(() => null)),
  artworkUrl: webUrlSchema.nullable().optional().or(z.literal("").transform(() => null)),
  sourceName: z.string().trim().nullable().optional().or(z.literal("").transform(() => null)),
  isStream: z.coerce.boolean().default(false),
  queueSource: z.enum(["manual", "autoplay"]).nullable().optional(),
  autoplaySeedTrackId: z.string().trim().min(1).nullable().optional(),
  recommendationReasons: z.array(z.string().min(1)).nullable().optional(),
});

export const likeSchema = trackSummarySchema;
export const playlistAddTrackSchema = trackSummarySchema;
export const playlistCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
});
export const spotifyPlaylistImportSchema = z.object({
  url: z.string().trim().url(),
});
export const youtubePlaylistImportSchema = z.object({
  url: z.string().trim().min(1).max(2_048),
});
export const connectSchema = z.object({
  voiceChannelId: z.string().trim().min(1),
});
export const queueSchema = z.object({
  encodedTrack: z.string().trim().min(1).optional(),
  track: z.string().trim().min(1).optional(),
}).refine((value) => Boolean(value.encodedTrack || value.track), {
  message: "encodedTrack is required.",
});
export const queueBatchSchema = z.object({
  encodedTracks: z.array(z.string().trim().min(1)).min(1).max(200),
});

export type CreateAppOptions = {
  controller: MusicController;
  config: RuntimeConfig;
  libraryStore: LibraryStore;
  spotifyAuth: SpotifyAuthManager;
  spotifyPlaylistImporter: SpotifyPlaylistImporter;
  /** Omitted where YouTube import is not offered; its route then answers 503. */
  youtubePlaylistImporter?: YouTubePlaylistImporter;
  /** YouTube Music chart shelves for Home; omitted, the shelf stays empty. */
  youtubeCharts?: {
    getCharts(): Promise<ChartShelf[]>;
    getGenreCharts?(): Promise<ChartTile[]>;
    getPopularArtists?(): Promise<PopularArtist[]>;
    getChartTracks?(playlistId: string): Promise<TrackSummary[]>;
  };
  /** Mood and artist mixes for Home Explore; omitted, those routes answer 503. */
  youtubeDiscovery?: {
    getMoodMix(id: string): Promise<DiscoveryMix>;
    getArtistMix(name: string): Promise<DiscoveryMix>;
  };
  /** Lyrics lookups; tests pass a fake, the app uses LRCLIB. */
  lyrics?: { getLyrics(track: TrackSummary): Promise<Lyrics | null> };
  logger: Logger;
  dashboardPath: string;
};

export type AppRouteContext = ReturnType<typeof createAppContext>;

export function asyncHandler(
  handler: (request: Request, response: Response, next: NextFunction) => void | Promise<void>,
): RequestHandler {
  return (request, response, next) => {
    Promise.resolve(handler(request, response, next)).catch(next);
  };
}

// Express 5 types every route param as string | string[] (arrays come only
// from wildcard segments). Named params like ":id" are single strings.
export function getRouteParam(request: Request, name: string): string {
  const value = request.params[name];
  if (typeof value !== "string" || value.length === 0) {
    throw new BadRequestError(`Missing route parameter "${name}".`);
  }

  return value;
}

export function getCookieValue(request: Request, name: string): string | null {
  const cookieHeader = request.headers.cookie;
  if (!cookieHeader) {
    return null;
  }

  for (const entry of cookieHeader.split(";")) {
    const [rawName, ...rest] = entry.split("=");
    if (rawName?.trim() !== name) {
      continue;
    }

    const value = rest.join("=").trim();
    if (!value) {
      return null;
    }

    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }

  return null;
}

export function getOptionalGuildId(request: Request): string | null {
  const rawValue = request.query.guildId;
  return typeof rawValue === "string" && rawValue.trim() ? rawValue.trim() : null;
}

export function toTrackSummary(input: z.input<typeof trackSummarySchema>): TrackSummary {
  const parsed = trackSummarySchema.parse(input);
  return {
    encodedTrack: parsed.encodedTrack,
    identifier: parsed.identifier ?? null,
    title: parsed.title,
    author: parsed.author,
    durationMs: parsed.durationMs,
    uri: parsed.uri ?? null,
    artworkUrl: parsed.artworkUrl ?? null,
    sourceName: parsed.sourceName ?? null,
    isStream: parsed.isStream,
    queueSource: parsed.queueSource ?? null,
    autoplaySeedTrackId: parsed.autoplaySeedTrackId ?? null,
    recommendationReasons: parsed.recommendationReasons ?? [],
  };
}

function normalizeIp(value: string | undefined | null): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  const normalized = trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
  return isIP(normalized) ? normalized : null;
}

function getHeaderValue(request: Request, name: string): string | null {
  const value = request.get(name);
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function resolveClientIp(request: Request, proxyMode: RuntimeConfig["proxyMode"]): string | null {
  if (proxyMode === "cloudflare_tunnel") {
    const cfConnectingIp = normalizeIp(getHeaderValue(request, "cf-connecting-ip"));
    if (cfConnectingIp) {
      return cfConnectingIp;
    }
  }

  // X-Forwarded-For is an ordinary header any client can set, so it is not
  // parsed here. `request.ip` already honours it to exactly the depth the
  // "trust proxy" setting allows (off unless a proxy mode is configured), and
  // otherwise falls back to the socket peer.
  return normalizeIp(request.ip) ?? normalizeIp(request.socket.remoteAddress) ?? null;
}

function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function parseBearerToken(request: Request): string | null {
  const authorization = getHeaderValue(request, "authorization");
  if (!authorization) {
    return null;
  }

  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

function verifyJwtWithSecrets<TPayload extends object>(
  token: string,
  secrets: string[],
  options?: VerifyOptions,
): TPayload {
  let lastError: unknown = null;
  for (const secret of [...new Set(secrets.filter(Boolean))]) {
    try {
      return jwt.verify(token, secret, options) as TPayload;
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError ?? new JsonWebTokenError("Invalid token.");
}

function pruneRateLimiterBuckets(
  buckets: Map<string, RateLimiterBucket>,
  now: number,
  maxEntries: number,
): void {
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) {
      buckets.delete(key);
    }
  }

  if (buckets.size <= maxEntries) {
    return;
  }

  const entries = [...buckets.entries()]
    .sort((a, b) => a[1].lastSeenAt - b[1].lastSeenAt);
  const overflow = buckets.size - maxEntries;
  for (let index = 0; index < overflow; index += 1) {
    const key = entries[index]?.[0];
    if (key) {
      buckets.delete(key);
    }
  }
}

function pruneSharedGuildCache(
  cache: Map<string, SharedGuildCacheEntry>,
  now: number,
  maxEntries: number,
): void {
  for (const [key, entry] of cache) {
    if (entry.expiresAt <= now) {
      cache.delete(key);
    }
  }

  if (cache.size <= maxEntries) {
    return;
  }

  const entries = [...cache.entries()]
    .sort((a, b) => a[1].lastAccessedAt - b[1].lastAccessedAt);
  const overflow = cache.size - maxEntries;
  for (let index = 0; index < overflow; index += 1) {
    const key = entries[index]?.[0];
    if (key) {
      cache.delete(key);
    }
  }
}

function createRateLimiter({
  key,
  maxRequests,
  windowMs,
  maxEntries = RATE_LIMIT_BUCKET_MAX_ENTRIES,
}: RateLimiterOptions): RequestHandler {
  const buckets = new Map<string, RateLimiterBucket>();
  let requestsSincePrune = 0;

  return (request, response, next) => {
    const bucketKey = key(request);
    if (!bucketKey) {
      next();
      return;
    }

    const now = Date.now();
    requestsSincePrune += 1;
    if (requestsSincePrune >= 32) {
      pruneRateLimiterBuckets(buckets, now, maxEntries);
      requestsSincePrune = 0;
    }

    const current = buckets.get(bucketKey);
    const bucket = current && current.resetAt > now
      ? current
      : {
          count: 0,
          resetAt: now + windowMs,
          lastSeenAt: now,
        };

    bucket.count += 1;
    bucket.lastSeenAt = now;
    buckets.set(bucketKey, bucket);
    pruneRateLimiterBuckets(buckets, now, maxEntries);

    if (bucket.count > maxRequests) {
      if (request.auditEvent) {
        request.auditEvent.reason = "Too many requests. Please wait a moment and try again.";
      }
      response.status(429).json({ error: "Too many requests. Please wait a moment and try again." });
      return;
    }

    next();
  };
}

function applyDefaultSecurityHeaders(
  response: Response,
  config: RuntimeConfig,
): void {
  const imgSrc = ["'self'", "https:", "http://127.0.0.1", "http://localhost"].join(" ");
  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "font-src 'self' https://fonts.gstatic.com",
    `img-src ${imgSrc}`,
    "object-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "connect-src 'self' https://discord.com https://accounts.spotify.com https://api.spotify.com",
  ].join("; ");

  response.setHeader("Content-Security-Policy", csp);
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");

  if (config.webUrl.startsWith("https://")) {
    response.setHeader("Strict-Transport-Security", "max-age=15552000");
  }
}

function isMutatingMethod(method: string): boolean {
  return ["POST", "PUT", "PATCH", "DELETE"].includes(method.toUpperCase());
}

function getTrustedOrigin(config: RuntimeConfig): string {
  return new URL(config.webUrl).origin;
}

function ensureTrustedOrigin(request: Request, trustedOrigin: string): void {
  const origin = getHeaderValue(request, "origin");
  if (origin) {
    if (origin !== trustedOrigin) {
      throw new HttpError(403, "Cross-origin requests are not allowed.");
    }
    return;
  }

  const referer = getHeaderValue(request, "referer");
  if (referer) {
    try {
      if (new URL(referer).origin !== trustedOrigin) {
        throw new HttpError(403, "Cross-origin requests are not allowed.");
      }
      return;
    } catch {
      throw new HttpError(403, "Cross-origin requests are not allowed.");
    }
  }

  throw new HttpError(403, "Cross-origin requests are not allowed.");
}

function buildJwtPayloadFromSession(session: DashboardSessionRow): JwtPayload {
  return {
    userId: session.user_id,
    username: session.username,
    avatar: session.avatar,
    discriminator: session.discriminator,
  };
}

export function createAppContext(options: CreateAppOptions) {
  const { config, controller, libraryStore, spotifyAuth, spotifyPlaylistImporter, logger } = options;
  const app = express();
  const secureCookies = config.webUrl.startsWith("https://");
  const authCookieName = secureCookies ? SECURE_AUTH_COOKIE_NAME : AUTH_COOKIE_NAME;
  const authCookieNames = [...new Set([authCookieName, AUTH_COOKIE_NAME])];
  const trustedOrigin = getTrustedOrigin(config);
  const sharedGuildCache = new Map<string, SharedGuildCacheEntry>();
  const sessionVerificationSecrets = [...new Set([
    config.sessionSigningKey,
    config.sessionSigningKeyPrevious,
    config.jwtSecret,
  ].filter((value): value is string => Boolean(value)))];
  const auditLogger = new JsonlAuditLogger(config.auditLogRoot, config.auditLogRetentionDays);

  app.set("trust proxy", config.proxyMode === "cloudflare_tunnel" ? 1 : false);

  const sessionCookieBaseOptions: CookieOptions = {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookies,
    path: "/",
  };
  const sessionCookieOptions: CookieOptions = {
    ...sessionCookieBaseOptions,
    maxAge: SESSION_TTL_MS,
  };
  const discordStateCookieOptions: CookieOptions = {
    ...sessionCookieBaseOptions,
    maxAge: 10 * 60 * 1000,
  };

  function setAuthCookie(response: Response, token: string): void {
    response.cookie(authCookieName, token, sessionCookieOptions);
  }

  function clearAuthCookies(response: Response): void {
    for (const cookieName of authCookieNames) {
      response.clearCookie(cookieName, sessionCookieBaseOptions);
    }
  }

  function getSessionTokenFromRequest(request: Request): string | null {
    for (const cookieName of authCookieNames) {
      const value = getCookieValue(request, cookieName);
      if (value) {
        return value;
      }
    }

    return null;
  }

  function createDiscordAuthState(): string {
    return jwt.sign(
      {
        nonce: randomBytes(12).toString("hex"),
      },
      config.sessionSigningKey,
      { expiresIn: DISCORD_STATE_TTL },
    );
  }

  function validateDiscordAuthState(state: string, stateCookie: string | null | undefined): void {
    const normalizedState = typeof state === "string" ? state.trim() : "";
    const normalizedCookie = typeof stateCookie === "string" ? stateCookie.trim() : "";
    if (!normalizedState || !normalizedCookie || normalizedState !== normalizedCookie) {
      throw new HttpError(400, "Discord sign-in expired. Please try again.");
    }

    try {
      verifyJwtWithSecrets<StandardJwtPayload>(normalizedState, sessionVerificationSecrets);
    } catch {
      throw new HttpError(400, "Discord sign-in expired. Please try again.");
    }
  }

  function createDashboardSession(user: DashboardSessionActor): string {
    const now = new Date();
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
    const token = randomBytes(32).toString("base64url");
    const tokenHash = hashSessionToken(token);

    libraryStore.deleteExpiredDashboardSessions(createdAt);
    libraryStore.createDashboardSession({
      sessionId: randomUUID(),
      tokenHash,
      userId: user.userId,
      username: user.username,
      avatar: user.avatar,
      discriminator: user.discriminator,
      createdAt,
      lastSeenAt: createdAt,
      expiresAt,
    });

    return token;
  }

  function destroyAuthenticatedSession(request: Request): void {
    const tokenHash = request.dashboardSessionTokenHash
      ?? (() => {
        const token = getSessionTokenFromRequest(request);
        return token ? hashSessionToken(token) : null;
      })();

    if (tokenHash) {
      libraryStore.deleteDashboardSessionByTokenHash(tokenHash);
    }

    request.dashboardSessionTokenHash = undefined;
    request.dashboardSession = undefined;
    request.user = undefined;
  }

  function getAuthenticatedUser(request: Request): JwtPayload | null {
    if (request.user) {
      return request.user;
    }

    const token = getSessionTokenFromRequest(request);
    if (!token) {
      return null;
    }

    const tokenHash = hashSessionToken(token);
    const session = libraryStore.getDashboardSessionByTokenHash(tokenHash);
    if (!session) {
      return null;
    }

    const now = Date.now();
    const expiresAt = Date.parse(session.expires_at);
    if (!Number.isFinite(expiresAt) || expiresAt <= now) {
      libraryStore.deleteDashboardSessionByTokenHash(tokenHash);
      return null;
    }

    request.dashboardSessionTokenHash = tokenHash;
    request.dashboardSession = session;
    request.user = buildJwtPayloadFromSession(session);

    const lastSeenAt = Date.parse(session.last_seen_at);
    if (!Number.isFinite(lastSeenAt) || now - lastSeenAt >= SESSION_TOUCH_INTERVAL_MS) {
      const touchedAtIso = new Date(now).toISOString();
      const nextExpiryIso = new Date(now + SESSION_TTL_MS).toISOString();
      libraryStore.touchDashboardSession(session.session_id, touchedAtIso, nextExpiryIso);
      request.dashboardSession = {
        ...session,
        last_seen_at: touchedAtIso,
        expires_at: nextExpiryIso,
      };
    }

    return request.user;
  }

  async function getSharedGuildsCached(userId: string): Promise<GuildInfo[]> {
    const now = Date.now();
    const cached = sharedGuildCache.get(userId);
    if (cached && cached.expiresAt > now) {
      cached.lastAccessedAt = now;
      return cached.guilds;
    }

    const guilds = await controller.getSharedGuilds(userId);
    sharedGuildCache.set(userId, {
      guilds,
      expiresAt: now + SHARED_GUILD_CACHE_TTL_MS,
      lastAccessedAt: now,
    });
    pruneSharedGuildCache(sharedGuildCache, now, SHARED_GUILD_CACHE_MAX_ENTRIES);
    return guilds;
  }

  function getEffectiveGuildId(request: Request): string {
    return getOptionalGuildId(request) ?? config.guildId;
  }

   function updateAuditEvent(request: Request, update: AuditEventUpdate): void {
    if (!request.auditEvent) {
      return;
    }

    if (update.route !== undefined) {
      request.auditEvent.route = update.route;
    }

    if (update.action !== undefined) {
      request.auditEvent.action = update.action;
    }

    if (update.actor !== undefined) {
      request.auditEvent.actor = update.actor;
    }

    if (update.guildId !== undefined) {
      request.auditEvent.guildId = update.guildId;
    }

    if (update.target) {
      request.auditEvent.target = {
        ...request.auditEvent.target,
        ...update.target,
      };
    }

    if (update.counts) {
      request.auditEvent.counts = {
        ...request.auditEvent.counts,
        ...update.counts,
      };
    }

    if (update.reason !== undefined) {
      request.auditEvent.reason = update.reason;
    }
  }

  function beginAudit(eventType: string, seed: AuditEventSeed): RequestHandler {
    return (request, response, next) => {
      request.auditEvent = {
        eventType,
        route: seed.route,
        action: seed.action,
        actor: seed.actor ?? null,
        guildId: seed.guildId ?? null,
        target: seed.target ? { ...seed.target } : {},
        counts: seed.counts ? { ...seed.counts } : {},
        reason: seed.reason ?? null,
        logged: false,
      };

      response.on("finish", () => {
        const pending = request.auditEvent;
        if (!pending || pending.logged) {
          return;
        }

        pending.logged = true;
        const actor = pending.actor ?? (request.user
          ? {
              userId: request.user.userId,
              username: request.user.username,
            }
          : null);
        const resolvedGuildId = pending.guildId
          ?? request.guildAccess?.guildId
          ?? getOptionalGuildId(request)
          ?? null;
        const result = pending.resultOverride ?? (response.statusCode >= 500
          ? "error"
          : response.statusCode >= 400
            ? "denied"
            : "success");

        auditLogger.write({
          timestamp: new Date().toISOString(),
          eventType: pending.eventType,
          requestId: request.requestId ?? null,
          clientIp: request.clientIp ?? null,
          actor,
          guildId: resolvedGuildId,
          route: pending.route,
          action: pending.action,
          result,
          statusCode: response.statusCode,
          target: Object.keys(pending.target).length > 0 ? pending.target : undefined,
          counts: Object.keys(pending.counts).length > 0 ? pending.counts : undefined,
          reason: pending.reason ?? undefined,
        });
      });

      next();
    };
  }

  async function requireGuildMembership(request: Request, guildId: string): Promise<GuildInfo> {
    const user = request.user ?? getAuthenticatedUser(request);
    if (!user) {
      throw new HttpError(401, "Authentication required.");
    }

    const guild = (await getSharedGuildsCached(user.userId)).find((entry) => entry.id === guildId);
    if (!guild) {
      throw new HttpError(403, "You do not have access to this server.");
    }

    return guild;
  }

  const requireAuth: RequestHandler = (request, response, next) => {
    const payload = getAuthenticatedUser(request);
    if (!payload) {
      updateAuditEvent(request, { reason: "Authentication required." });
      clearAuthCookies(response);
      response.status(401).json({ error: "Authentication required." });
      return;
    }

    next();
  };

  const requireHealthAuth: RequestHandler = (request, response, next) => {
    const bearerToken = parseBearerToken(request);
    if (bearerToken) {
      try {
        verifyJwtWithSecrets<StandardJwtPayload>(bearerToken, sessionVerificationSecrets, {
          issuer: HEALTHCHECK_TOKEN_ISSUER,
          audience: HEALTHCHECK_TOKEN_AUDIENCE,
        });
        request.user = {
          userId: "healthcheck",
          username: "healthcheck",
          avatar: null,
          discriminator: "0",
        };
        next();
        return;
      } catch {
        // Fall through to the normal dashboard session path.
      }
    }

    requireAuth(request, response, next);
  };

  const requireGuildReadAccess: RequestHandler = asyncHandler(async (request, _response, next) => {
    const guildId = getEffectiveGuildId(request);
    const guild = await requireGuildMembership(request, guildId);
    request.guildAccess = {
      guildId,
      guild,
      viewerVoiceChannelId: null,
      selectedVoiceChannelId: null,
      voiceChannels: null,
    };
    next();
  });

  const requireRequestedGuildMembership: RequestHandler = asyncHandler(async (request, _response, next) => {
    const guildId = getOptionalGuildId(request);
    if (!guildId) {
      next();
      return;
    }

    const guild = await requireGuildMembership(request, guildId);
    request.guildAccess = {
      guildId,
      guild,
      viewerVoiceChannelId: null,
      selectedVoiceChannelId: null,
      voiceChannels: null,
    };
    next();
  });

  const requireGuildControlAccess: RequestHandler = asyncHandler(async (request, _response, next) => {
    const guildId = getEffectiveGuildId(request);
    const guild = await requireGuildMembership(request, guildId);
    if (guild.isAdmin) {
      request.guildAccess = {
        guildId,
        guild,
        viewerVoiceChannelId: null,
        selectedVoiceChannelId: null,
        voiceChannels: null,
      };
      next();
      return;
    }

    const voiceState = await controller.getVoiceChannels(guildId, request.user!.userId);
    const playerState = await controller.getState(guildId);
    if (playerState.selectedVoiceChannelId && voiceState.viewerVoiceChannelId !== playerState.selectedVoiceChannelId) {
      throw new HttpError(403, "You must be in the active voice channel or have Manage Server permission.");
    }

    request.guildAccess = {
      guildId,
      guild,
      viewerVoiceChannelId: voiceState.viewerVoiceChannelId,
      selectedVoiceChannelId: playerState.selectedVoiceChannelId,
      voiceChannels: voiceState.voiceChannels,
    };
    next();
  });

  const requireGuildConnectAccess: RequestHandler = asyncHandler(async (request, _response, next) => {
    const guildId = getEffectiveGuildId(request);
    const guild = await requireGuildMembership(request, guildId);
    if (guild.isAdmin) {
      request.guildAccess = {
        guildId,
        guild,
        viewerVoiceChannelId: null,
        selectedVoiceChannelId: null,
        voiceChannels: null,
      };
      next();
      return;
    }

    const payload = connectSchema.parse(request.body);
    const voiceState = await controller.getVoiceChannels(guildId, request.user!.userId);
    if (!voiceState.viewerVoiceChannelId || voiceState.viewerVoiceChannelId !== payload.voiceChannelId) {
      throw new HttpError(
        403,
        "You can only connect the bot to the voice channel you're currently in unless you have Manage Server permission.",
      );
    }

    request.guildAccess = {
      guildId,
      guild,
      viewerVoiceChannelId: voiceState.viewerVoiceChannelId,
      selectedVoiceChannelId: null,
      voiceChannels: voiceState.voiceChannels,
    };
    next();
  });

  const authIpKey = (request: Request) => request.clientIp ?? resolveClientIp(request, config.proxyMode) ?? "unknown";
  const userKey = (request: Request) => {
    const user = request.user ?? getAuthenticatedUser(request);
    return user?.userId ?? request.clientIp ?? "unknown";
  };

  const limitAuthFlowRequests = createRateLimiter({
    key: authIpKey,
    maxRequests: 20,
    windowMs: 15 * 60 * 1000,
  });
  const limitSearchRequests = createRateLimiter({
    key: userKey,
    maxRequests: 40,
    windowMs: 60 * 1000,
  });
  const limitSpotifyImportRequests = createRateLimiter({
    key: userKey,
    maxRequests: 6,
    windowMs: 60 * 1000,
  });
  const limitYouTubeImportRequests = createRateLimiter({
    key: userKey,
    maxRequests: 6,
    windowMs: 60 * 1000,
  });
  const limitMutatingRequests = createRateLimiter({
    key: userKey,
    maxRequests: 60,
    windowMs: 60 * 1000,
  });

  app.use((request, response, next) => {
    request.requestId = randomUUID();
    response.setHeader("X-Request-Id", request.requestId);
    request.clientIp = resolveClientIp(request, config.proxyMode) ?? undefined;
    next();
  });

  app.use((request, response, next) => {
    applyDefaultSecurityHeaders(response, config);
    next();
  });

  app.use("/api", (_request, response, next) => {
    response.setHeader("Cache-Control", "private, no-store, max-age=0");
    response.setHeader("Pragma", "no-cache");
    next();
  });

  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  app.use("/api", (request, _response, next) => {
    if (isMutatingMethod(request.method)) {
      ensureTrustedOrigin(request, trustedOrigin);
    }
    next();
  });

  app.use("/api", (request, response, next) => {
    if (!isMutatingMethod(request.method)) {
      next();
      return;
    }

    limitMutatingRequests(request, response, next);
  });

  return {
    app,
    options,
    controller,
    config,
    libraryStore,
    spotifyAuth,
    spotifyPlaylistImporter,
    logger,
    authCookieName,
    sessionCookieBaseOptions,
    sessionCookieOptions,
    discordStateCookieOptions,
    setAuthCookie,
    clearAuthCookies,
    getAuthenticatedUser,
    createDashboardSession,
    destroyAuthenticatedSession,
    createDiscordAuthState,
    validateDiscordAuthState,
    auditLogger,
    beginAudit,
    updateAuditEvent,
    requireAuth,
    requireHealthAuth,
    requireGuildReadAccess,
    requireRequestedGuildMembership,
    requireGuildControlAccess,
    requireGuildConnectAccess,
    getEffectiveGuildId,
    limitAuthFlowRequests,
    limitSearchRequests,
    limitSpotifyImportRequests,
    limitYouTubeImportRequests,
  };
}

export function registerErrorHandler(app: Express, logger: Logger): void {
  const handler: ErrorRequestHandler = (error, request, response, _next) => {
    if (response.headersSent) {
      return;
    }

    if (error instanceof SyntaxError && "body" in error) {
      if (request.auditEvent) {
        request.auditEvent.reason = "Invalid JSON body.";
      }
      response.status(400).json({ error: "Invalid JSON body." });
      return;
    }

    if ((error as { type?: string } | null)?.type === "entity.too.large") {
      if (request.auditEvent) {
        request.auditEvent.reason = "JSON body too large.";
      }
      response.status(413).json({ error: "JSON body too large." });
      return;
    }

    if (error instanceof ZodError) {
      const message = error.issues[0]?.message || "Invalid request.";
      if (request.auditEvent) {
        request.auditEvent.reason = message;
      }
      response.status(400).json({ error: message });
      return;
    }

    if (error instanceof HttpError) {
      if (request.auditEvent) {
        request.auditEvent.reason = error.message;
      }
      response.status(error.statusCode).json({ error: error.message });
      return;
    }

    const requestId = request.requestId ?? randomUUID();
    response.setHeader("X-Request-Id", requestId);
    logger.error("Unhandled API error.", {
      requestId,
      method: request.method,
      path: request.originalUrl,
      clientIp: request.clientIp ?? null,
      userId: request.user?.userId ?? null,
      error: error instanceof Error ? error.message : String(error),
    });
    if (request.auditEvent) {
      request.auditEvent.reason = "Internal server error.";
    }
    response.status(500).json({ error: "Internal server error." });
  };

  app.use(handler);
}
