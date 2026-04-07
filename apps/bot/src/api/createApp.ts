import path from "node:path";

import express, { type NextFunction, type Request, type Response } from "express";
import { ZodError, z } from "zod";
import jwt from "jsonwebtoken";

import { HttpError } from "./errors";
import type { MusicController, TrackSummary } from "../types";
import type { LibraryStore } from "../store/libraryStore";
import type { RuntimeConfig } from "../config";

export const AUTH_COOKIE_NAME = "lm_session";

// ── Schemas ────────────────────────────────────────────────────────────
const connectSchema = z.object({
  voiceChannelId: z.string().min(1),
});

const queueSchema = z
  .object({
    encodedTrack: z.string().min(1).optional(),
    track: z.string().min(1).optional(),
  })
  .refine((value) => Boolean(value.encodedTrack || value.track), {
    message: "Request body must include encodedTrack or track.",
  });

const likeSchema = z.object({
  encodedTrack: z.string().min(1),
  identifier: z.string().min(1),
  title: z.string().min(1),
  author: z.string().min(1),
  durationMs: z.number(),
  uri: z.string().nullable().optional(),
  artworkUrl: z.string().nullable().optional(),
  sourceName: z.string().nullable().optional(),
  isStream: z.boolean().optional(),
  queueSource: z.enum(["manual", "autoplay"]).nullable().optional(),
  autoplaySeedTrackId: z.string().nullable().optional(),
  recommendationReasons: z.array(z.string()).nullable().optional(),
});

const playlistCreateSchema = z.object({
  name: z.string().min(1).max(100),
});

const playlistAddTrackSchema = z.object({
  encodedTrack: z.string().min(1),
  identifier: z.string().min(1),
  title: z.string().min(1),
  author: z.string().min(1),
  durationMs: z.number(),
  uri: z.string().nullable().optional(),
  artworkUrl: z.string().nullable().optional(),
  sourceName: z.string().nullable().optional(),
  isStream: z.boolean().optional(),
  queueSource: z.enum(["manual", "autoplay"]).nullable().optional(),
  autoplaySeedTrackId: z.string().nullable().optional(),
  recommendationReasons: z.array(z.string()).nullable().optional(),
});

const settingsSchema = z.record(z.string(), z.string());

// ── Auth types ─────────────────────────────────────────────────────────
interface JwtPayload {
  userId: string;
  username: string;
  avatar: string | null;
  discriminator: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: JwtPayload;
    }
  }
}

// ── Helpers ────────────────────────────────────────────────────────────
function asyncHandler(
  handler: (request: Request, response: Response, next: NextFunction) => Promise<void>,
) {
  return (request: Request, response: Response, next: NextFunction): void => {
    handler(request, response, next).catch(next);
  };
}

function toTrackSummary(body: any): TrackSummary {
  return {
    encodedTrack: body.encodedTrack,
    identifier: body.identifier ?? null,
    title: body.title,
    author: body.author,
    durationMs: body.durationMs ?? 0,
    uri: body.uri ?? null,
    artworkUrl: body.artworkUrl ?? null,
    sourceName: body.sourceName ?? null,
    isStream: Boolean(body.isStream),
    queueSource: body.queueSource ?? null,
    autoplaySeedTrackId: body.autoplaySeedTrackId ?? null,
    recommendationReasons: Array.isArray(body.recommendationReasons) ? body.recommendationReasons : [],
  };
}

function getCookieValue(request: Request, name: string): string | null {
  const cookieHeader = request.headers.cookie;
  if (!cookieHeader) {
    return null;
  }

  for (const cookie of cookieHeader.split(/;\s*/)) {
    const separatorIndex = cookie.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const key = cookie.slice(0, separatorIndex);
    if (key !== name) {
      continue;
    }

    return decodeURIComponent(cookie.slice(separatorIndex + 1));
  }

  return null;
}

function getOptionalGuildId(request: Request): string | undefined {
  const guildId = request.query.guildId;
  if (typeof guildId !== "string") {
    return undefined;
  }

  const trimmed = guildId.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

// ── App Factory ────────────────────────────────────────────────────────
export function createApp(options: {
  controller: MusicController;
  dashboardPath: string;
  libraryStore: LibraryStore;
  config: RuntimeConfig;
}) {
  const app = express();
  const { controller, libraryStore, config } = options;
  const jwtSecret = config.jwtSecret;
  const webOrigin = new URL(config.webUrl).origin;
  const secureCookies = new URL(config.webUrl).protocol === "https:";
  const sessionCookieBaseOptions = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: secureCookies,
    path: "/",
  };
  const sessionCookieOptions = {
    ...sessionCookieBaseOptions,
    maxAge: 7 * 24 * 60 * 60 * 1000,
  };

  app.disable("x-powered-by");
  app.use(express.json());
  app.use("/api", (request, response, next) => {
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
      next();
      return;
    }

    const origin = request.headers.origin;
    if (origin !== webOrigin) {
      response.status(403).json({ error: "Invalid request origin." });
      return;
    }

    next();
  });

  // ── Discord OAuth2 routes (unauthenticated) ────────────────────────
  app.get("/api/auth/login", (_request, response) => {
    const clientId = config.discordClientId;
    const redirectUri = `${config.webUrl}/api/auth/callback`;
    const scope = "identify";
    const url = `https://discord.com/api/oauth2/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${scope}`;
    response.redirect(url);
  });

  app.get(
    "/api/auth/callback",
    asyncHandler(async (request, response) => {
      const code = request.query.code as string;

      if (!code) {
        response.status(400).send("Missing code parameter.");
        return;
      }

      // Exchange code for access token
      const tokenResponse = await fetch("https://discord.com/api/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: config.discordClientId,
          client_secret: config.discordClientSecret,
          grant_type: "authorization_code",
          code,
          redirect_uri: `${config.webUrl}/api/auth/callback`,
        }),
      });

      if (!tokenResponse.ok) {
        response.status(401).send("Failed to exchange code for token.");
        return;
      }

      const tokenData = (await tokenResponse.json()) as { access_token: string };

      // Fetch user info
      const userResponse = await fetch("https://discord.com/api/users/@me", {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      });

      if (!userResponse.ok) {
        response.status(401).send("Failed to fetch user info.");
        return;
      }

      const user = (await userResponse.json()) as {
        id: string;
        username: string;
        avatar: string | null;
        discriminator: string;
      };

      const token = jwt.sign(
        {
          userId: user.id,
          username: user.username,
          avatar: user.avatar,
          discriminator: user.discriminator,
        } satisfies JwtPayload,
        jwtSecret,
        { expiresIn: "7d" },
      );

      response.cookie(AUTH_COOKIE_NAME, token, sessionCookieOptions);
      response.redirect("/");
    }),
  );

  app.get("/api/auth/me", (request, response) => {
    const token = getCookieValue(request, AUTH_COOKIE_NAME);
    if (!token) {
      response.json({ authenticated: false });
      return;
    }

    try {
      const payload = jwt.verify(token, jwtSecret) as JwtPayload;
      response.json({ authenticated: true, user: payload });
    } catch {
      response.json({ authenticated: false });
    }
  });

  app.post("/api/auth/logout", (_request, response) => {
    response.clearCookie(AUTH_COOKIE_NAME, sessionCookieBaseOptions);
    response.json({ ok: true });
  });

  // ── Auth Middleware ────────────────────────────────────────────────
  function requireAuth(request: Request, response: Response, next: NextFunction): void {
    const token = getCookieValue(request, AUTH_COOKIE_NAME);
    if (!token) {
      response.status(401).json({ error: "Authentication required." });
      return;
    }

    try {
      const payload = jwt.verify(token, jwtSecret) as JwtPayload;
      request.user = payload;
      next();
    } catch {
      response.status(401).json({ error: "Invalid or expired token." });
    }
  }

  // ── Player/Music routes (protected) ────────────────────────────────
  app.get(
    "/api/health",
    requireAuth,
    asyncHandler(async (_request, response) => {
      response.json(await controller.getHealth());
    }),
  );

  app.get(
    "/api/state",
    requireAuth,
    asyncHandler(async (request, response) => {
      response.json(await controller.getState(getOptionalGuildId(request)));
    }),
  );

  app.get(
    "/api/voice-channels",
    requireAuth,
    asyncHandler(async (request, response) => {
      response.json(await controller.getVoiceChannels(undefined, request.user!.userId));
    }),
  );

  app.get(
    "/api/search",
    requireAuth,
    asyncHandler(async (request, response) => {
      const query = z.string().min(1).parse(request.query.q);
      response.json(await controller.search(query));
    }),
  );

  app.post(
    "/api/connect",
    requireAuth,
    asyncHandler(async (request, response) => {
      const payload = connectSchema.parse(request.body);
      response.json(await controller.connect(payload.voiceChannelId, getOptionalGuildId(request)));
    }),
  );

  app.post(
    "/api/disconnect",
    requireAuth,
    asyncHandler(async (request, response) => {
      response.json(await controller.disconnect(getOptionalGuildId(request)));
    }),
  );

  const handleQueue = asyncHandler(async (request, response) => {
    const payload = queueSchema.parse(request.body);
    response.json(
      await controller.enqueue(payload.encodedTrack ?? payload.track ?? "", getOptionalGuildId(request), {
        userId: request.user!.userId,
        username: request.user!.username,
        avatar: request.user!.avatar,
      }),
    );
  });

  app.post("/api/queue", requireAuth, handleQueue);
  app.post("/api/play", requireAuth, handleQueue);

  app.post(
    "/api/pause",
    requireAuth,
    asyncHandler(async (request, response) => {
      response.json(await controller.pause(getOptionalGuildId(request)));
    }),
  );

  app.post(
    "/api/resume",
    requireAuth,
    asyncHandler(async (request, response) => {
      response.json(await controller.resume(getOptionalGuildId(request)));
    }),
  );

  app.post(
    "/api/skip",
    requireAuth,
    asyncHandler(async (request, response) => {
      response.json(await controller.skip(getOptionalGuildId(request)));
    }),
  );

  app.post(
    "/api/stop",
    requireAuth,
    asyncHandler(async (request, response) => {
      response.json(await controller.stop(getOptionalGuildId(request)));
    }),
  );

  app.delete(
    "/api/queue/:index",
    requireAuth,
    asyncHandler(async (request, response) => {
      const index = parseInt(request.params.index, 10);
      response.json(await controller.removeQueueItem(index, getOptionalGuildId(request)));
    }),
  );

  app.post(
    "/api/queue/:index/move-up",
    requireAuth,
    asyncHandler(async (request, response) => {
      const index = parseInt(request.params.index, 10);
      response.json(await controller.moveQueueItemUp(index, getOptionalGuildId(request)));
    }),
  );

  app.post(
    "/api/queue/:index/move-down",
    requireAuth,
    asyncHandler(async (request, response) => {
      const index = parseInt(request.params.index, 10);
      response.json(await controller.moveQueueItemDown(index, getOptionalGuildId(request)));
    }),
  );

  // ── Liked Music routes ─────────────────────────────────────────────
  app.get(
    "/api/liked",
    requireAuth,
    asyncHandler(async (request, response) => {
      const liked = libraryStore.getLikedTracks(request.user!.userId);
      response.json({ tracks: liked });
    }),
  );

  app.post(
    "/api/liked",
    requireAuth,
    asyncHandler(async (request, response) => {
      const body = likeSchema.parse(request.body);
      const track = toTrackSummary(body);
      const result = libraryStore.addLikedTrack(request.user!.userId, track);
      response.json({ ok: true, id: result.id, alreadyLiked: result.alreadyLiked });
    }),
  );

  app.delete(
    "/api/liked/:id",
    requireAuth,
    asyncHandler(async (request, response) => {
      const id = parseInt(request.params.id, 10);
      const removed = libraryStore.removeLikedTrack(request.user!.userId, id);
      response.json({ ok: removed });
    }),
  );

  app.get(
    "/api/liked/check",
    requireAuth,
    asyncHandler(async (request, response) => {
      const identifier = z.string().min(1).parse(request.query.identifier);
      const liked = libraryStore.isTrackLiked(request.user!.userId, identifier);
      response.json({ liked });
    }),
  );

  // ── History routes ─────────────────────────────────────────────────
  app.get(
    "/api/history",
    requireAuth,
    asyncHandler(async (request, response) => {
      const limit = parseInt((request.query.limit as string) || "50", 10);
      const history = libraryStore.getHistory(request.user!.userId, limit);
      response.json({ tracks: history });
    }),
  );

  // ── Playlist routes ────────────────────────────────────────────────
  app.get(
    "/api/playlists",
    requireAuth,
    asyncHandler(async (request, response) => {
      const playlists = libraryStore.getPlaylists(request.user!.userId);
      response.json({ playlists });
    }),
  );

  app.post(
    "/api/playlists",
    requireAuth,
    asyncHandler(async (request, response) => {
      const body = playlistCreateSchema.parse(request.body);
      const id = libraryStore.createPlaylist(request.user!.userId, body.name);
      response.json({ ok: true, id });
    }),
  );

  app.delete(
    "/api/playlists/:id",
    requireAuth,
    asyncHandler(async (request, response) => {
      const id = parseInt(request.params.id, 10);
      const removed = libraryStore.deletePlaylist(request.user!.userId, id);
      response.json({ ok: removed });
    }),
  );

  app.get(
    "/api/playlists/:id/tracks",
    requireAuth,
    asyncHandler(async (request, response) => {
      const id = parseInt(request.params.id, 10);
      const tracks = libraryStore.getPlaylistTracks(request.user!.userId, id);
      response.json({ tracks });
    }),
  );

  app.post(
    "/api/playlists/:id/tracks",
    requireAuth,
    asyncHandler(async (request, response) => {
      const playlistId = parseInt(request.params.id, 10);
      const body = playlistAddTrackSchema.parse(request.body);
      const track = toTrackSummary(body);
      const itemId = libraryStore.addTrackToPlaylist(request.user!.userId, playlistId, track);

      if (itemId === null) {
        response.status(404).json({ error: "Playlist not found." });
        return;
      }

      response.json({ ok: true, id: itemId });
    }),
  );

  app.delete(
    "/api/playlists/:playlistId/tracks/:itemId",
    requireAuth,
    asyncHandler(async (request, response) => {
      const playlistId = parseInt(request.params.playlistId, 10);
      const itemId = parseInt(request.params.itemId, 10);
      const removed = libraryStore.removeTrackFromPlaylist(request.user!.userId, playlistId, itemId);
      response.json({ ok: removed });
    }),
  );

  // ── Settings routes ────────────────────────────────────────────────
  app.get(
    "/api/settings",
    requireAuth,
    asyncHandler(async (request, response) => {
      const settings = libraryStore.getSettings(request.user!.userId);
      response.json({ settings });
    }),
  );

  app.post(
    "/api/settings",
    requireAuth,
    asyncHandler(async (request, response) => {
      const settings = settingsSchema.parse(request.body);
      for (const [key, value] of Object.entries(settings)) {
        libraryStore.setSetting(request.user!.userId, key, value);
      }
      response.json({ ok: true });
    }),
  );

  // ── Guild routes ──────────────────────────────────────────────────
  app.get(
    "/api/guilds",
    requireAuth,
    asyncHandler(async (request, response) => {
      const guilds = await controller.getSharedGuilds(request.user!.userId);
      response.json({ guilds });
    }),
  );

  app.get(
    "/api/guilds/:guildId/settings",
    requireAuth,
    asyncHandler(async (request, response) => {
      const { guildId } = request.params;
      const guilds = await controller.getSharedGuilds(request.user!.userId);
      const guild = guilds.find((g) => g.id === guildId);

      if (!guild) {
        response.status(404).json({ error: "Guild not found or you are not a member." });
        return;
      }

      if (!guild.isAdmin) {
        response.status(403).json({ error: "You need Manage Server permission to view server settings." });
        return;
      }

      const settings = libraryStore.getGuildSettings(guildId);
      response.json({ settings });
    }),
  );

  app.post(
    "/api/guilds/:guildId/settings",
    requireAuth,
    asyncHandler(async (request, response) => {
      const { guildId } = request.params;
      const guilds = await controller.getSharedGuilds(request.user!.userId);
      const guild = guilds.find((g) => g.id === guildId);

      if (!guild) {
        response.status(404).json({ error: "Guild not found or you are not a member." });
        return;
      }

      if (!guild.isAdmin) {
        response.status(403).json({ error: "You need Manage Server permission to modify server settings." });
        return;
      }

      const settings = settingsSchema.parse(request.body);
      for (const [key, value] of Object.entries(settings)) {
        libraryStore.setGuildSetting(guildId, key, value);
      }
      response.json({ ok: true });
    }),
  );

  app.get(
    "/api/guilds/:guildId/channels",
    requireAuth,
    asyncHandler(async (request, response) => {
      const { guildId } = request.params;
      const guilds = await controller.getSharedGuilds(request.user!.userId);
      const guild = guilds.find((g) => g.id === guildId);

      if (!guild) {
        response.status(404).json({ error: "Guild not found or you are not a member." });
        return;
      }

      if (!guild.isAdmin) {
        response.status(403).json({ error: "You need Manage Server permission to view channels." });
        return;
      }

      // controller is PlayerManager which has getGuildChannels
      const channels = await (controller as any).getGuildChannels(guildId);
      response.json(channels);
    }),
  );

  // ── Home Suggestions ───────────────────────────────────────────────
  app.get(
    "/api/home/suggestions",
    requireAuth,
    asyncHandler(async (request, response) => {
      const userId = request.user!.userId;
      const guildId = (request.query.guildId as string) || "";

      const jumpBackIn = libraryStore.getRecentUniqueHistory(userId, 12);
      const onRotation = libraryStore.getTopTracks(userId, 12);
      const rediscover = libraryStore.getRediscoverTracks(userId, 12);
      const trending = guildId ? libraryStore.getServerTrending(userId, guildId, 12) : [];

      response.json({
        jumpBackIn,
        onRotation,
        rediscover,
        trending,
      });
    }),
  );

  // ── Static files & SPA fallback ────────────────────────────────────
  app.use(
    express.static(options.dashboardPath, {
      setHeaders: (response) => {
        response.setHeader("Cache-Control", "no-store");
      },
    }),
  );
  app.get("*", (_request, response) => {
    response.sendFile(path.join(options.dashboardPath, "index.html"));
  });

  // ── Error handler ──────────────────────────────────────────────────
  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    if (error instanceof ZodError) {
      const message = error.issues[0]?.message ?? "Invalid request payload.";
      response.status(400).json({ error: message });
      return;
    }

    if (error instanceof HttpError) {
      response.status(error.statusCode).json({ error: error.message });
      return;
    }

    if (error instanceof SyntaxError) {
      response.status(400).json({ error: "Malformed JSON body." });
      return;
    }

    const fallback = error instanceof Error ? error.message : "Internal server error.";
    response.status(500).json({ error: fallback });
  });

  return app;
}
