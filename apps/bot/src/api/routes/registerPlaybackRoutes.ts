import { z } from "zod";

import { HttpError } from "../errors";
import {
  asyncHandler,
  getRouteParam,
  connectSchema,
  getOptionalGuildId,
  queueBatchSchema,
  queueSchema,
  type AppRouteContext,
} from "../createAppContext";
import { AutoMixService } from "../../library/autoMixService";
import { LyricsService } from "../../lyrics/lyricsService";
import { topSearchArtists } from "../../youtube/searchArtists";
import { HOME_MOODS } from "../../youtube/youtubeDiscoveryService";

const artistMixQuerySchema = z.object({ name: z.string().trim().min(1).max(100) });
const seekSchema = z.object({ positionMs: z.coerce.number().int().min(0).max(24 * 60 * 60 * 1000) });
const volumeSchema = z.object({ volume: z.coerce.number().int().min(0).max(100) });
const queueMoveSchema = z.object({
  to: z.coerce.number().int().min(0).max(10_000),
  encodedTrack: z.string().min(1).max(20_000),
});
const repeatSchema = z.object({ mode: z.enum(["off", "all", "one"], { message: "Repeat must be off, all or one." }) });

// Mixes come from the last 90 days of plays.

export function registerPlaybackRoutes(context: AppRouteContext): void {
  const {
    app,
    options,
    controller,
    libraryStore,
    requireAuth,
    requireHealthAuth,
    requireGuildReadAccess,
    requireRequestedGuildMembership,
    requireGuildControlAccess,
    requireGuildConnectAccess,
    limitSearchRequests,
    getEffectiveGuildId,
    beginAudit,
    updateAuditEvent,
  } = context;
  // Daily auto mixes; Deep Cuts uses YouTube Music artist songs when available.
  const autoMixes = new AutoMixService(libraryStore, options.youtubeDiscovery ?? null, options.logger);
  const lyrics = options.lyrics ?? new LyricsService(options.logger);

  app.get(
    "/api/health",
    requireHealthAuth,
    asyncHandler(async (_request, response) => {
      response.json(await controller.getHealth());
    }),
  );

  app.get(
    "/api/state",
    requireAuth,
    requireGuildReadAccess,
    asyncHandler(async (request, response) => {
      response.json(await controller.getState(getEffectiveGuildId(request)));
    }),
  );

  // Lyrics for the song playing in the selected server. The dashboard asks once per song.
  app.get(
    "/api/lyrics",
    requireAuth,
    requireGuildReadAccess,
    limitSearchRequests,
    asyncHandler(async (request, response) => {
      const state = await controller.getState(getEffectiveGuildId(request));
      const current = state.current;
      if (!current) {
        response.json({ trackKey: null, lyrics: null });
        return;
      }
      response.json({ trackKey: current.identifier || current.encodedTrack, lyrics: await lyrics.getLyrics(current) });
    }),
  );

  app.get(
    "/api/voice-channels",
    requireAuth,
    requireGuildReadAccess,
    asyncHandler(async (request, response) => {
      response.json(await controller.getVoiceChannels(getEffectiveGuildId(request), request.user!.userId));
    }),
  );

  app.get(
    "/api/search",
    requireAuth,
    limitSearchRequests,
    asyncHandler(async (request, response) => {
      const query = z.string().trim().min(1).max(200).parse(request.query.q);
      const { results } = await controller.search(query);
      response.json({ results, artists: topSearchArtists(results) });
    }),
  );

  app.post(
    "/api/connect",
    beginAudit("playback.connect", {
      route: "/api/connect",
      action: "playback_connect",
    }),
    requireAuth,
    requireGuildReadAccess,
    requireGuildConnectAccess,
    asyncHandler(async (request, response) => {
      const payload = connectSchema.parse(request.body);
      updateAuditEvent(request, {
        actor: {
          userId: request.user!.userId,
          username: request.user!.username,
        },
        guildId: getEffectiveGuildId(request),
        target: {
          voiceChannelId: payload.voiceChannelId,
        },
      });
      response.json(await controller.connect(payload.voiceChannelId, getEffectiveGuildId(request)));
    }),
  );

  app.post(
    "/api/disconnect",
    beginAudit("playback.disconnect", {
      route: "/api/disconnect",
      action: "playback_disconnect",
    }),
    requireAuth,
    requireGuildControlAccess,
    asyncHandler(async (request, response) => {
      updateAuditEvent(request, {
        actor: {
          userId: request.user!.userId,
          username: request.user!.username,
        },
        guildId: getEffectiveGuildId(request),
      });
      response.json(await controller.disconnect(getEffectiveGuildId(request)));
    }),
  );

  /** Adds one song: at the end of the queue, next in line, or playing right away. */
  const createQueueHandler = (placement: "end" | "next" | "now") => asyncHandler(async (request, response) => {
    const payload = queueSchema.parse(request.body);
    const guildId = getEffectiveGuildId(request);
    updateAuditEvent(request, {
      actor: {
        userId: request.user!.userId,
        username: request.user!.username,
      },
      guildId,
      counts: {
        requestedTracks: 1,
      },
      target: {
        queueInput: payload.encodedTrack ? "encodedTrack" : "track",
        placement,
      },
    });
    const encodedTrack = payload.encodedTrack ?? payload.track ?? "";
    const actor = {
      userId: request.user!.userId,
      username: request.user!.username,
      avatar: request.user!.avatar,
    };
    if (placement === "next") {
      response.json(await controller.enqueueNext(encodedTrack, guildId, actor));
    } else if (placement === "now") {
      response.json(await controller.playNow(encodedTrack, guildId, actor));
    } else {
      response.json(await controller.enqueue(encodedTrack, guildId, actor));
    }
  });
  const handleQueue = createQueueHandler("end");

  app.post("/api/queue", beginAudit("playback.queue.add", {
    route: "/api/queue",
    action: "playback_queue_add",
  }), requireAuth, requireGuildControlAccess, handleQueue);
  app.post("/api/queue/next", beginAudit("playback.queue.add_next", {
    route: "/api/queue/next",
    action: "playback_queue_add_next",
  }), requireAuth, requireGuildControlAccess, createQueueHandler("next"));
  app.post("/api/queue/now", beginAudit("playback.queue.play_now", {
    route: "/api/queue/now",
    action: "playback_queue_play_now",
  }), requireAuth, requireGuildControlAccess, createQueueHandler("now"));
  app.post("/api/play", beginAudit("playback.queue.add", {
    route: "/api/play",
    action: "playback_play",
  }), requireAuth, requireGuildControlAccess, handleQueue);
  app.post(
    "/api/queue/batch",
    beginAudit("playback.queue.batch_add", {
      route: "/api/queue/batch",
      action: "playback_queue_batch_add",
    }),
    requireAuth,
    requireGuildControlAccess,
    asyncHandler(async (request, response) => {
      const payload = queueBatchSchema.parse(request.body);
      const guildId = getEffectiveGuildId(request);
      const actor = {
        userId: request.user!.userId,
        username: request.user!.username,
        avatar: request.user!.avatar,
      };
      updateAuditEvent(request, {
        actor: {
          userId: actor.userId,
          username: actor.username,
        },
        guildId,
        counts: {
          requestedTracks: payload.encodedTracks.length,
        },
      });
      const batchResult = await controller.enqueueMany(payload.encodedTracks, guildId, actor);

      if (batchResult.queuedTracks === 0) {
        throw new HttpError(502, batchResult.warnings[0] || "Failed to queue selected tracks.");
      }

      updateAuditEvent(request, {
        counts: {
          requestedTracks: payload.encodedTracks.length,
          queuedTracks: batchResult.queuedTracks,
          skippedTracks: batchResult.warnings.length,
          nowPlayingFromSelection: batchResult.startedPlaying ? 1 : 0,
        },
      });
      response.json({
        ok: batchResult.warnings.length === 0,
        state: batchResult.state,
        summary: {
          requestedTracks: payload.encodedTracks.length,
          queuedTracks: batchResult.queuedTracks,
          skippedTracks: batchResult.warnings.length,
          nowPlayingFromSelection: batchResult.startedPlaying ? 1 : 0,
        },
        warnings: batchResult.warnings,
      });
    }),
  );

  app.post(
    "/api/pause",
    beginAudit("playback.pause", {
      route: "/api/pause",
      action: "playback_pause",
    }),
    requireAuth,
    requireGuildControlAccess,
    asyncHandler(async (request, response) => {
      updateAuditEvent(request, {
        actor: {
          userId: request.user!.userId,
          username: request.user!.username,
        },
        guildId: getEffectiveGuildId(request),
      });
      response.json(await controller.pause(getEffectiveGuildId(request)));
    }),
  );

  app.post(
    "/api/resume",
    beginAudit("playback.resume", {
      route: "/api/resume",
      action: "playback_resume",
    }),
    requireAuth,
    requireGuildControlAccess,
    asyncHandler(async (request, response) => {
      updateAuditEvent(request, {
        actor: {
          userId: request.user!.userId,
          username: request.user!.username,
        },
        guildId: getEffectiveGuildId(request),
      });
      response.json(await controller.resume(getEffectiveGuildId(request)));
    }),
  );

  app.post(
    "/api/skip",
    beginAudit("playback.skip", {
      route: "/api/skip",
      action: "playback_skip",
    }),
    requireAuth,
    requireGuildControlAccess,
    asyncHandler(async (request, response) => {
      updateAuditEvent(request, {
        actor: {
          userId: request.user!.userId,
          username: request.user!.username,
        },
        guildId: getEffectiveGuildId(request),
      });
      response.json(await controller.skip(getEffectiveGuildId(request)));
    }),
  );

  /** A player-bar action: audited, and only for members allowed to control playback. */
  const controlRoute = (
    route: string,
    action: string,
    run: (request: Parameters<Parameters<typeof asyncHandler>[0]>[0], guildId: string) => Promise<unknown>,
  ) => {
    app.post(
      route,
      beginAudit(`playback.${action}`, { route, action: `playback_${action}` }),
      requireAuth,
      requireGuildControlAccess,
      asyncHandler(async (request, response) => {
        const guildId = getEffectiveGuildId(request);
        updateAuditEvent(request, {
          actor: { userId: request.user!.userId, username: request.user!.username },
          guildId,
        });
        response.json(await run(request, guildId));
      }),
    );
  };

  controlRoute("/api/previous", "previous", (_request, guildId) => controller.previous(guildId));
  controlRoute("/api/queue/shuffle", "queue_shuffle", (_request, guildId) => controller.shuffleQueue(guildId));
  controlRoute("/api/seek", "seek", (request, guildId) =>
    controller.seek(seekSchema.parse(request.body).positionMs, guildId));
  controlRoute("/api/volume", "volume", (request, guildId) =>
    controller.setVolume(volumeSchema.parse(request.body).volume, guildId));
  controlRoute("/api/repeat", "repeat", (request, guildId) =>
    controller.setRepeatMode(repeatSchema.parse(request.body).mode, guildId));
  controlRoute("/api/queue/:index/move", "queue_move", (request, guildId) => {
    const from = z.coerce.number().int().min(0).max(10_000).parse(getRouteParam(request, "index"));
    const body = queueMoveSchema.parse(request.body);
    return controller.moveQueueItem(from, body.to, body.encodedTrack, guildId);
  });

  app.post(
    "/api/stop",
    beginAudit("playback.stop", {
      route: "/api/stop",
      action: "playback_stop",
    }),
    requireAuth,
    requireGuildControlAccess,
    asyncHandler(async (request, response) => {
      updateAuditEvent(request, {
        actor: {
          userId: request.user!.userId,
          username: request.user!.username,
        },
        guildId: getEffectiveGuildId(request),
      });
      response.json(await controller.stop(getEffectiveGuildId(request)));
    }),
  );

  app.delete(
    "/api/queue",
    beginAudit("playback.queue.clear", {
      route: "/api/queue",
      action: "playback_queue_clear",
    }),
    requireAuth,
    requireGuildControlAccess,
    asyncHandler(async (request, response) => {
      updateAuditEvent(request, {
        actor: {
          userId: request.user!.userId,
          username: request.user!.username,
        },
        guildId: getEffectiveGuildId(request),
      });
      response.json(await controller.clearQueue(getEffectiveGuildId(request)));
    }),
  );

  app.delete(
    "/api/queue/:index",
    beginAudit("playback.queue.remove", {
      route: "/api/queue/:index",
      action: "playback_queue_remove",
    }),
    requireAuth,
    requireGuildControlAccess,
    asyncHandler(async (request, response) => {
      const index = Number.parseInt(getRouteParam(request, "index"), 10);
      updateAuditEvent(request, {
        actor: {
          userId: request.user!.userId,
          username: request.user!.username,
        },
        guildId: getEffectiveGuildId(request),
        target: {
          queueIndex: index,
        },
      });
      response.json(await controller.removeQueueItem(index, getEffectiveGuildId(request)));
    }),
  );

  app.post(
    "/api/queue/:index/move-up",
    beginAudit("playback.queue.move", {
      route: "/api/queue/:index/move-up",
      action: "playback_queue_move_up",
    }),
    requireAuth,
    requireGuildControlAccess,
    asyncHandler(async (request, response) => {
      const index = Number.parseInt(getRouteParam(request, "index"), 10);
      updateAuditEvent(request, {
        actor: {
          userId: request.user!.userId,
          username: request.user!.username,
        },
        guildId: getEffectiveGuildId(request),
        target: {
          queueIndex: index,
          direction: "up",
        },
      });
      response.json(await controller.moveQueueItemUp(index, getEffectiveGuildId(request)));
    }),
  );

  app.post(
    "/api/queue/:index/move-down",
    beginAudit("playback.queue.move", {
      route: "/api/queue/:index/move-down",
      action: "playback_queue_move_down",
    }),
    requireAuth,
    requireGuildControlAccess,
    asyncHandler(async (request, response) => {
      const index = Number.parseInt(getRouteParam(request, "index"), 10);
      updateAuditEvent(request, {
        actor: {
          userId: request.user!.userId,
          username: request.user!.username,
        },
        guildId: getEffectiveGuildId(request),
        target: {
          queueIndex: index,
          direction: "down",
        },
      });
      response.json(await controller.moveQueueItemDown(index, getEffectiveGuildId(request)));
    }),
  );

  app.get(
    "/api/home/suggestions",
    requireAuth,
    requireRequestedGuildMembership,
    asyncHandler(async (request, response) => {
      const userId = request.user!.userId;
      const guildId = getOptionalGuildId(request) ?? "";

      const liked = libraryStore.getLikedTracks(userId);

      response.json({
        jumpBackIn: libraryStore.getRecentUniqueHistory(userId, 12),
        onRotation: libraryStore.getTopTracks(userId, 12),
        rediscover: libraryStore.getRediscoverTracks(userId, 12),
        trending: guildId ? libraryStore.getServerTrending(userId, guildId, 12) : [],
        recentlyLiked: liked.slice(0, 12).map((item) => ({ track: item.track, addedAt: item.addedAt })),
        // New to the library by any route: a first play, a like or a playlist add.
        recentlyAdded: libraryStore.getRecentlyAddedTracks(userId, 24),
        likedCount: liked.length,
        mixes: autoMixes.getMixes(userId),
      });
    }),
  );

  app.get(
    "/api/home/charts",
    requireAuth,
    asyncHandler(async (_request, response) => {
      const charts = options.youtubeCharts;
      if (!charts) {
        response.json({ charts: [], genreCharts: [], artists: [] });
        return;
      }
      const [shelves, genreCharts, artists] = await Promise.all([
        charts.getCharts(),
        charts.getGenreCharts?.() ?? Promise.resolve([]),
        charts.getPopularArtists?.() ?? Promise.resolve([]),
      ]);
      response.json({ charts: shelves, genreCharts, artists });
    }),
  );

  app.get(
    "/api/home/charts/:chartId/tracks",
    requireAuth,
    limitSearchRequests,
    asyncHandler(async (request, response) => {
      if (!options.youtubeCharts?.getChartTracks) {
        throw new HttpError(503, "Charts are not available on this host.");
      }
      response.json({ tracks: await options.youtubeCharts.getChartTracks(getRouteParam(request, "chartId")) });
    }),
  );

  app.get(
    "/api/home/moods",
    requireAuth,
    asyncHandler(async (_request, response) => {
      response.json({
        moods: options.youtubeDiscovery ? HOME_MOODS.map(({ id, title, color }) => ({ id, title, color })) : [],
      });
    }),
  );

  app.get(
    "/api/home/moods/:moodId/tracks",
    requireAuth,
    limitSearchRequests,
    asyncHandler(async (request, response) => {
      if (!options.youtubeDiscovery) {
        throw new HttpError(503, "Moods are not available on this host.");
      }
      response.json(await options.youtubeDiscovery.getMoodMix(getRouteParam(request, "moodId")));
    }),
  );

  app.get(
    "/api/home/artist-mix",
    requireAuth,
    limitSearchRequests,
    asyncHandler(async (request, response) => {
      if (!options.youtubeDiscovery) {
        throw new HttpError(503, "Artist mixes are not available on this host.");
      }
      const { name } = artistMixQuerySchema.parse(request.query);
      response.json(await options.youtubeDiscovery.getArtistMix(name));
    }),
  );
}
