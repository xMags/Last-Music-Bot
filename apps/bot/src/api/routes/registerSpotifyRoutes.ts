import { asyncHandler, type AppRouteContext } from "../createAppContext";

export function registerSpotifyRoutes(context: AppRouteContext): void {
  const { app, spotifyAuth, requireAuth, getAuthenticatedUser, beginAudit, updateAuditEvent } = context;

  app.post(
    "/api/spotify/disconnect",
    beginAudit("spotify.account.disconnect", {
      route: "/api/spotify/disconnect",
      action: "spotify_disconnect",
    }),
    requireAuth,
    asyncHandler(async (request, response) => {
      updateAuditEvent(request, {
        actor: {
          userId: request.user!.userId,
          username: request.user!.username,
        },
      });
      response.json({ ok: spotifyAuth.disconnect(request.user!.userId) });
    }),
  );

  app.get(
    "/api/spotify/status",
    requireAuth,
    asyncHandler(async (request, response) => {
      response.json(await spotifyAuth.getStatus(request.user!.userId));
    }),
  );

  app.get("/api/spotify/login", requireAuth, (request, response) => {
    response.redirect(spotifyAuth.createAuthorizationUrl(request.user!.userId));
  });

  app.get(
    "/api/spotify/callback",
    beginAudit("spotify.account.connect", {
      route: "/api/spotify/callback",
      action: "spotify_connect",
    }),
    asyncHandler(async (request, response) => {
      const currentUser = getAuthenticatedUser(request);
      if (currentUser) {
        updateAuditEvent(request, {
          actor: {
            userId: currentUser.userId,
            username: currentUser.username,
          },
        });
      }
      const errorCode = typeof request.query.error === "string" ? request.query.error.trim() : "";
      const errorDescription = typeof request.query.error_description === "string"
        ? request.query.error_description.trim()
        : "";
      if (errorCode) {
        const message = errorCode === "access_denied"
          ? "Spotify login was cancelled."
          : errorDescription || `Spotify login failed (${errorCode}).`;
        updateAuditEvent(request, {
          reason: message,
          resultOverride: errorCode === "access_denied" ? "denied" : "error",
          target: {
            outcome: errorCode === "access_denied" ? "cancelled" : "oauth_error",
          },
        });
        response.redirect(`/?spotify=error&message=${encodeURIComponent(message)}`);
        return;
      }

      const code = typeof request.query.code === "string" ? request.query.code.trim() : "";
      const state = typeof request.query.state === "string" ? request.query.state.trim() : "";
      if (!code || !state) {
        updateAuditEvent(request, {
          reason: "Spotify did not return a valid authorization code.",
          resultOverride: "error",
        });
        response.redirect("/?spotify=error&message=Spotify%20did%20not%20return%20a%20valid%20authorization%20code.");
        return;
      }

      try {
        await spotifyAuth.completeAuthorization(currentUser?.userId, code, state);
        updateAuditEvent(request, {
          target: {
            outcome: "success",
          },
        });
        response.redirect("/?spotify=connected");
      } catch (error) {
        const message = error instanceof Error ? error.message : "Spotify login failed.";
        updateAuditEvent(request, {
          reason: message,
          resultOverride: "error",
          target: {
            outcome: "failed",
          },
        });
        response.redirect(`/?spotify=error&message=${encodeURIComponent(message)}`);
      }
    }),
  );
}
