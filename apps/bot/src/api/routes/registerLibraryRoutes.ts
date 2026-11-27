import { z } from "zod";

import {
  asyncHandler,
  getRouteParam,
  likeSchema,
  playlistAddTrackSchema,
  playlistCreateSchema,
  spotifyPlaylistImportSchema,
  youtubePlaylistImportSchema,
  toTrackSummary,
  type AppRouteContext,
} from "../createAppContext";
import { HttpError } from "../errors";
import { parseUserSettingsUpdate } from "../settingsValidation";

// A missing or malformed limit falls back to 50; anything else is kept within 1..200.
const HISTORY_LIMIT_MAX = 200;
const historyLimitSchema = z.coerce.number().int().catch(50)
  .transform((limit) => Math.max(1, Math.min(HISTORY_LIMIT_MAX, limit)));

export function registerLibraryRoutes(context: AppRouteContext): void {
  const {
    app,
    libraryStore,
    spotifyPlaylistImporter,
    options,
    requireAuth,
    limitSpotifyImportRequests,
    limitYouTubeImportRequests,
    beginAudit,
    updateAuditEvent,
  } = context;

  app.get(
    "/api/liked",
    requireAuth,
    asyncHandler(async (request, response) => {
      response.json({ tracks: libraryStore.getLikedTracks(request.user!.userId) });
    }),
  );

  app.post(
    "/api/liked",
    requireAuth,
    asyncHandler(async (request, response) => {
      const body = likeSchema.parse(request.body);
      const result = libraryStore.addLikedTrack(request.user!.userId, toTrackSummary(body));
      response.json({ ok: true, id: result.id, alreadyLiked: result.alreadyLiked });
    }),
  );

  app.delete(
    "/api/liked/:id",
    requireAuth,
    asyncHandler(async (request, response) => {
      const id = Number.parseInt(getRouteParam(request, "id"), 10);
      response.json({ ok: libraryStore.removeLikedTrack(request.user!.userId, id) });
    }),
  );

  app.get(
    "/api/liked/check",
    requireAuth,
    asyncHandler(async (request, response) => {
      const identifier = z.string().min(1).parse(request.query.identifier);
      response.json({ liked: libraryStore.isTrackLiked(request.user!.userId, identifier) });
    }),
  );

  app.get(
    "/api/history",
    requireAuth,
    asyncHandler(async (request, response) => {
      const limit = historyLimitSchema.parse(request.query.limit ?? 50);
      response.json({ tracks: libraryStore.getHistory(request.user!.userId, limit) });
    }),
  );

  app.get(
    "/api/playlists",
    requireAuth,
    asyncHandler(async (request, response) => {
      const userId = request.user!.userId;
      const covers = libraryStore.getPlaylistCovers(userId);
      response.json({
        playlists: libraryStore.getPlaylists(userId).map((playlist) => ({
          ...playlist,
          track_count: covers.get(playlist.id)?.trackCount ?? 0,
          artwork_urls: covers.get(playlist.id)?.artworkUrls ?? [],
        })),
      });
    }),
  );

  app.post(
    "/api/playlists",
    beginAudit("playlist.create", {
      route: "/api/playlists",
      action: "playlist_create",
    }),
    requireAuth,
    asyncHandler(async (request, response) => {
      const body = playlistCreateSchema.parse(request.body);
      updateAuditEvent(request, {
        actor: {
          userId: request.user!.userId,
          username: request.user!.username,
        },
        target: {
          playlistName: body.name,
        },
      });
      const id = libraryStore.createPlaylist(request.user!.userId, body.name);
      updateAuditEvent(request, {
        target: {
          playlistId: id,
        },
      });
      response.json({ ok: true, id });
    }),
  );

  app.post(
    "/api/playlists/import/youtube",
    beginAudit("youtube.playlist.import", {
      route: "/api/playlists/import/youtube",
      action: "youtube_playlist_import",
    }),
    requireAuth,
    limitYouTubeImportRequests,
    asyncHandler(async (request, response) => {
      const importer = options.youtubePlaylistImporter;
      if (!importer) {
        throw new HttpError(503, "YouTube playlist import is not available on this host.");
      }

      const body = youtubePlaylistImportSchema.parse(request.body);
      updateAuditEvent(request, {
        actor: {
          userId: request.user!.userId,
          username: request.user!.username,
        },
        target: {
          playlistUrl: body.url,
        },
      });
      const result = await importer.importPlaylist(request.user!.userId, body.url);
      updateAuditEvent(request, {
        target: {
          playlistId: result.playlist.id,
          sourcePlaylistId: result.source.playlistId,
        },
        counts: {
          totalTracks: result.summary.totalTracks,
          importedTracks: result.summary.importedTracks,
          appendedTracks: result.summary.appendedTracks,
          skippedUnresolvable: result.summary.skippedUnresolvable,
        },
      });
      response.json(result);
    }),
  );

  app.post(
    "/api/playlists/import/spotify",
    beginAudit("spotify.playlist.import", {
      route: "/api/playlists/import/spotify",
      action: "spotify_playlist_import",
    }),
    requireAuth,
    limitSpotifyImportRequests,
    asyncHandler(async (request, response) => {
      const body = spotifyPlaylistImportSchema.parse(request.body);
      updateAuditEvent(request, {
        actor: {
          userId: request.user!.userId,
          username: request.user!.username,
        },
        target: {
          playlistUrl: body.url,
        },
      });
      const result = await spotifyPlaylistImporter.importPlaylist(request.user!.userId, body.url);
      updateAuditEvent(request, {
        target: {
          playlistId: result.playlist.id,
          sourcePlaylistId: result.source.playlistId,
        },
        counts: {
          totalTracks: result.summary.totalTracks,
          importedTracks: result.summary.importedTracks,
          appendedTracks: result.summary.appendedTracks,
          skippedUnsupported: result.summary.skippedUnsupported,
          skippedUnresolvable: result.summary.skippedUnresolvable,
        },
      });
      response.json(result);
    }),
  );

  app.delete(
    "/api/playlists/:id",
    beginAudit("playlist.delete", {
      route: "/api/playlists/:id",
      action: "playlist_delete",
    }),
    requireAuth,
    asyncHandler(async (request, response) => {
      const id = Number.parseInt(getRouteParam(request, "id"), 10);
      updateAuditEvent(request, {
        actor: {
          userId: request.user!.userId,
          username: request.user!.username,
        },
        target: {
          playlistId: id,
        },
      });
      response.json({ ok: libraryStore.deletePlaylist(request.user!.userId, id) });
    }),
  );

  app.get(
    "/api/playlists/:id/tracks",
    requireAuth,
    asyncHandler(async (request, response) => {
      const id = Number.parseInt(getRouteParam(request, "id"), 10);
      response.json({ tracks: libraryStore.getPlaylistTracks(request.user!.userId, id) });
    }),
  );

  app.post(
    "/api/playlists/:id/tracks",
    requireAuth,
    asyncHandler(async (request, response) => {
      const playlistId = Number.parseInt(getRouteParam(request, "id"), 10);
      const body = playlistAddTrackSchema.parse(request.body);
      const itemId = libraryStore.addTrackToPlaylist(request.user!.userId, playlistId, toTrackSummary(body));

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
      const playlistId = Number.parseInt(getRouteParam(request, "playlistId"), 10);
      const itemId = Number.parseInt(getRouteParam(request, "itemId"), 10);
      response.json({ ok: libraryStore.removeTrackFromPlaylist(request.user!.userId, playlistId, itemId) });
    }),
  );

  app.get(
    "/api/settings",
    requireAuth,
    asyncHandler(async (request, response) => {
      response.json({ settings: libraryStore.getSettings(request.user!.userId) });
    }),
  );

  app.post(
    "/api/settings",
    requireAuth,
    asyncHandler(async (request, response) => {
      const settings = parseUserSettingsUpdate(request.body, libraryStore.getSettings(request.user!.userId));
      for (const [key, value] of Object.entries(settings)) {
        libraryStore.setSetting(request.user!.userId, key, value);
      }
      response.json({ ok: true });
    }),
  );
}
