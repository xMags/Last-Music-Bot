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

export function registerPlaybackRoutes(context: AppRouteContext): void {
  const {
    app,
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
      const query = z.string().min(1).parse(request.query.q);
      response.json(await controller.search(query));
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

  const handleQueue = asyncHandler(async (request, response) => {
    const payload = queueSchema.parse(request.body);
    updateAuditEvent(request, {
      actor: {
        userId: request.user!.userId,
        username: request.user!.username,
      },
      guildId: getEffectiveGuildId(request),
      counts: {
        requestedTracks: 1,
      },
      target: {
        queueInput: payload.encodedTrack ? "encodedTrack" : "track",
      },
    });
    response.json(
      await controller.enqueue(payload.encodedTrack ?? payload.track ?? "", getEffectiveGuildId(request), {
        userId: request.user!.userId,
        username: request.user!.username,
        avatar: request.user!.avatar,
      }),
    );
  });

  app.post("/api/queue", beginAudit("playback.queue.add", {
    route: "/api/queue",
    action: "playback_queue_add",
  }), requireAuth, requireGuildControlAccess, handleQueue);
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

      response.json({
        jumpBackIn: libraryStore.getRecentUniqueHistory(userId, 12),
        onRotation: libraryStore.getTopTracks(userId, 12),
        rediscover: libraryStore.getRediscoverTracks(userId, 12),
        trending: guildId ? libraryStore.getServerTrending(userId, guildId, 12) : [],
      });
    }),
  );
}
