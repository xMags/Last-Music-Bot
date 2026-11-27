import type { GuildChannelsResponse, MusicController } from "../../types";
import { asyncHandler, getRouteParam, type AppRouteContext } from "../createAppContext";
import { parseGuildSettingsUpdate } from "../settingsValidation";

/** The server's channels, or none when the controller cannot list them (so every channel is refused). */
async function listGuildChannels(controller: MusicController, guildId: string): Promise<GuildChannelsResponse> {
  return controller.getGuildChannels
    ? controller.getGuildChannels(guildId)
    : { textChannels: [], voiceChannels: [] };
}

export function registerGuildRoutes(context: AppRouteContext): void {
  const { app, controller, libraryStore, requireAuth, beginAudit, updateAuditEvent } = context;

  app.get(
    "/api/guilds",
    requireAuth,
    asyncHandler(async (request, response) => {
      response.json({ guilds: await controller.getSharedGuilds(request.user!.userId) });
    }),
  );

  app.get(
    "/api/guilds/:guildId/settings",
    requireAuth,
    asyncHandler(async (request, response) => {
      const guildId = getRouteParam(request, "guildId");
      const guild = (await controller.getSharedGuilds(request.user!.userId)).find((entry) => entry.id === guildId);

      if (!guild) {
        response.status(404).json({ error: "Guild not found or you are not a member." });
        return;
      }

      if (!guild.isAdmin) {
        response.status(403).json({ error: "You need Manage Server permission to view server settings." });
        return;
      }

      response.json({ settings: libraryStore.getGuildSettings(guildId) });
    }),
  );

  app.post(
    "/api/guilds/:guildId/settings",
    beginAudit("guild.settings.update", {
      route: "/api/guilds/:guildId/settings",
      action: "guild_settings_update",
    }),
    requireAuth,
    asyncHandler(async (request, response) => {
      const guildId = getRouteParam(request, "guildId");
      updateAuditEvent(request, {
        actor: {
          userId: request.user!.userId,
          username: request.user!.username,
        },
        guildId,
      });
      const guild = (await controller.getSharedGuilds(request.user!.userId)).find((entry) => entry.id === guildId);

      if (!guild) {
        updateAuditEvent(request, {
          reason: "Guild not found or you are not a member.",
        });
        response.status(404).json({ error: "Guild not found or you are not a member." });
        return;
      }

      if (!guild.isAdmin) {
        updateAuditEvent(request, {
          reason: "You need Manage Server permission to modify server settings.",
        });
        response.status(403).json({ error: "You need Manage Server permission to modify server settings." });
        return;
      }

      const settings = parseGuildSettingsUpdate(
        request.body,
        libraryStore.getGuildSettings(guildId),
        await listGuildChannels(controller, guildId),
      );
      updateAuditEvent(request, {
        counts: {
          updatedKeys: Object.keys(settings).length,
        },
      });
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
      const guildId = getRouteParam(request, "guildId");
      const guild = (await controller.getSharedGuilds(request.user!.userId)).find((entry) => entry.id === guildId);

      if (!guild) {
        response.status(404).json({ error: "Guild not found or you are not a member." });
        return;
      }

      if (!guild.isAdmin) {
        response.status(403).json({ error: "You need Manage Server permission to view channels." });
        return;
      }

      response.json(await listGuildChannels(controller, guildId));
    }),
  );
}
