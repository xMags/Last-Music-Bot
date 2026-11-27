import {
  DISCORD_AUTH_STATE_COOKIE_NAME,
  asyncHandler,
  getCookieValue,
  type AppRouteContext,
} from "../createAppContext";

export function registerAuthRoutes(context: AppRouteContext): void {
  const {
    app,
    controller,
    config,
    sessionCookieBaseOptions,
    discordStateCookieOptions,
    setAuthCookie,
    clearAuthCookies,
    getAuthenticatedUser,
    createDashboardSession,
    destroyAuthenticatedSession,
    createDiscordAuthState,
    validateDiscordAuthState,
    beginAudit,
    updateAuditEvent,
    limitAuthFlowRequests,
  } = context;
  const NO_SHARED_GUILD_MESSAGE = "You do not share any server with this bot yet.";

  app.get("/api/auth/login", beginAudit("auth.discord.login.start", {
    route: "/api/auth/login",
    action: "discord_login_start",
  }), limitAuthFlowRequests, (_request, response) => {
    const clientId = config.discordClientId;
    const redirectUri = `${config.webUrl}/api/auth/callback`;
    const scope = "identify";
    const state = createDiscordAuthState();
    const url = new URL("https://discord.com/api/oauth2/authorize");

    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", scope);
    url.searchParams.set("state", state);

    response.cookie(DISCORD_AUTH_STATE_COOKIE_NAME, state, discordStateCookieOptions);
    response.redirect(url.toString());
  });

  app.get(
    "/api/auth/callback",
    beginAudit("auth.discord.login", {
      route: "/api/auth/callback",
      action: "discord_login",
    }),
    limitAuthFlowRequests,
    asyncHandler(async (request, response) => {
      const errorCode = typeof request.query.error === "string" ? request.query.error.trim() : "";
      if (errorCode) {
        updateAuditEvent(request, {
          reason: errorCode === "access_denied" ? "Discord login was cancelled." : "Discord login failed.",
          resultOverride: errorCode === "access_denied" ? "denied" : "error",
          target: {
            outcome: errorCode === "access_denied" ? "cancelled" : "oauth_error",
          },
        });
        response.clearCookie(DISCORD_AUTH_STATE_COOKIE_NAME, sessionCookieBaseOptions);
        response.status(400).send(errorCode === "access_denied" ? "Discord login was cancelled." : "Discord login failed.");
        return;
      }

      const code = typeof request.query.code === "string" ? request.query.code.trim() : "";
      const state = typeof request.query.state === "string" ? request.query.state.trim() : "";
      const stateCookie = getCookieValue(request, DISCORD_AUTH_STATE_COOKIE_NAME);

      if (!code) {
        updateAuditEvent(request, {
          reason: "Missing code parameter.",
          resultOverride: "error",
        });
        response.clearCookie(DISCORD_AUTH_STATE_COOKIE_NAME, sessionCookieBaseOptions);
        response.status(400).send("Missing code parameter.");
        return;
      }

      response.clearCookie(DISCORD_AUTH_STATE_COOKIE_NAME, sessionCookieBaseOptions);
      validateDiscordAuthState(state, stateCookie);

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
      updateAuditEvent(request, {
        actor: {
          userId: user.id,
          username: user.username,
        },
      });
      const sharedGuilds = await controller.getSharedGuilds(user.id);

      if (!sharedGuilds.length) {
        updateAuditEvent(request, {
          reason: NO_SHARED_GUILD_MESSAGE,
          resultOverride: "denied",
          counts: {
            sharedGuilds: 0,
          },
          target: {
            outcome: "no_shared_guild",
          },
        });
        const params = new URLSearchParams({
          auth: "error",
          message: NO_SHARED_GUILD_MESSAGE,
        });

        clearAuthCookies(response);
        response.redirect(`/?${params.toString()}`);
        return;
      }

      updateAuditEvent(request, {
        counts: {
          sharedGuilds: sharedGuilds.length,
        },
        target: {
          outcome: "success",
        },
      });
      const token = createDashboardSession({
        userId: user.id,
        username: user.username,
        avatar: user.avatar,
        discriminator: user.discriminator,
      });

      setAuthCookie(response, token);
      response.redirect("/");
    }),
  );

  app.get(
    "/api/auth/me",
    asyncHandler(async (request, response) => {
      const payload = getAuthenticatedUser(request);
      if (!payload) {
        response.json({ authenticated: false });
        return;
      }

      const sharedGuilds = await controller.getSharedGuilds(payload.userId);
      if (!sharedGuilds.length) {
        destroyAuthenticatedSession(request);
        clearAuthCookies(response);
        response.json({ authenticated: false });
        return;
      }

      // Discord's display name, so the dashboard can greet people the way their friends see them.
      const displayName = (await controller.getUserDisplayName?.(payload.userId)) ?? null;
      response.json({ authenticated: true, user: { ...payload, displayName } });
    }),
  );

  app.post("/api/auth/logout", beginAudit("auth.discord.logout", {
    route: "/api/auth/logout",
    action: "discord_logout",
  }), (request, response) => {
    const actor = request.user ?? getAuthenticatedUser(request);
    updateAuditEvent(request, {
      actor: actor
        ? {
            userId: actor.userId,
            username: actor.username,
          }
        : null,
    });
    destroyAuthenticatedSession(request);
    clearAuthCookies(response);
    response.clearCookie(DISCORD_AUTH_STATE_COOKIE_NAME, sessionCookieBaseOptions);
    response.setHeader("Clear-Site-Data", "\"cache\", \"cookies\", \"storage\"");
    response.json({ ok: true });
  });
}
