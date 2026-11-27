import http from "node:http";
import { createApp } from "./api/createApp";
import { loadConfig, logOperationalWarnings, resolveRuntimeConfig } from "./config";
import { createDiscordClient, waitForDiscordReady, registerCommands } from "./discord/client";
import { LavalinkService } from "./lavalink/lavalinkService";
import { logger } from "./logger";
import { PlayerManager } from "./player/playerManager";
import { SpotifyAuthService } from "./spotify/spotifyAuthService";
import { SpotifyCatalogService } from "./spotify/spotifyCatalogService";
import { SpotifyEmbedPlaylistService } from "./spotify/spotifyEmbedPlaylistService";
import { SpotifyPlaylistImportService } from "./spotify/spotifyPlaylistImportService";
import { YouTubePlaylistImportService } from "./youtube/youtubePlaylistImportService";
import { YouTubeChartsService } from "./youtube/youtubeChartsService";
import { YouTubeMusicMatcher } from "./youtube/youtubeMusicMatcher";
import { YouTubeChartsDirectory } from "./youtube/youtubeChartsDirectory";
import { YouTubeDiscoveryService } from "./youtube/youtubeDiscoveryService";
import { SpotifyPublicPlaylistService } from "./spotify/spotifyPublicPlaylistService";
import { PlayerStore } from "./store/playerStore";
import { LibraryStore } from "./store/libraryStore";

async function main(): Promise<void> {
  const loadedConfig = loadConfig();
  logOperationalWarnings(loadedConfig, logger);
  const discordClient = createDiscordClient();

  await discordClient.login(loadedConfig.discordToken);
  await waitForDiscordReady(discordClient);

  const config = await resolveRuntimeConfig(loadedConfig, discordClient);
  const lavalink = new LavalinkService(discordClient, config, logger);
  const store = new PlayerStore(config.sqlitePath);
  const libraryStore = new LibraryStore(config.librarySqlitePath);
  const spotifyCatalog = new SpotifyCatalogService(config, logger);
  const spotifyEmbed = new SpotifyEmbedPlaylistService(logger);
  const spotifyPublic = new SpotifyPublicPlaylistService(logger);
  store.initialize();
  libraryStore.initialize();
  const spotifyAuth = new SpotifyAuthService(config, libraryStore, logger);
  const spotifyPlaylistImporter = new SpotifyPlaylistImportService(
    spotifyCatalog,
    lavalink,
    libraryStore,
    logger,
    spotifyAuth,
    spotifyEmbed,
    spotifyPublic,
  );
  const youtubePlaylistImporter = new YouTubePlaylistImportService(lavalink, libraryStore, logger);
  const youtubeCharts = new YouTubeChartsService(
    lavalink,
    config.youtubeMusicCharts ?? [],
    logger,
    new YouTubeChartsDirectory(logger),
    Date.now,
    new YouTubeMusicMatcher(lavalink, logger),
  );
  const youtubeDiscovery = new YouTubeDiscoveryService(lavalink, logger);

  discordClient.on("raw", (packet: any) => {
    lavalink.sendRawData(packet);
  });

  if (!discordClient.user) {
    throw new Error("Discord client did not provide a logged-in user.");
  }

  lavalink.init({
    id: discordClient.user.id,
    username: discordClient.user.username,
  });

  const playerManager = new PlayerManager(discordClient, lavalink, store, libraryStore, spotifyCatalog, config, logger);
  await playerManager.initialize();

  const restoringGuildIds = playerManager.restoreSavedSessions();
  if (restoringGuildIds.length) {
    logger.info("Restoring saved voice sessions.", { guildIds: restoringGuildIds });
  }

  // Drives the leave-when-alone countdown. A move fires once with both states
  // in the same server, so the new state's server is enough.
  discordClient.on("voiceStateUpdate", (_oldState, newState) => {
    playerManager.handleVoiceStateUpdate(newState.guild.id);
  });

  await registerCommands(discordClient, playerManager, logger);

  const app = createApp({
    controller: playerManager,
    dashboardPath: config.dashboardPath,
    libraryStore,
    config,
    spotifyAuth,
    spotifyPlaylistImporter,
    youtubePlaylistImporter,
    youtubeCharts,
    youtubeDiscovery,
    logger,
  });
  const server = http.createServer(app);

  await new Promise<void>((resolve) => {
    server.listen(config.webPort, config.webHost, resolve);
  });

  logger.info("Last Music Bot is ready.", {
    initialGuildId: config.guildId,
    guildSelection: config.autoDetectedGuild ? "auto-detected" : "configured",
    webUrl: config.webUrl,
    localWebUrl: `http://${config.webHost === "0.0.0.0" ? "127.0.0.1" : config.webHost}:${config.webPort}`,
  });

  const shutdown = async (signal: string) => {
    logger.info(`Received ${signal}, shutting down.`);
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    store.close();
    libraryStore.close();
    discordClient.destroy();
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });

  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}

void main().catch((error) => {
  logger.error("Application startup failed.", {
    error: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
});
