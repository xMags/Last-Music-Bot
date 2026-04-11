import { createAppContext, registerErrorHandler, type CreateAppOptions } from "./createAppContext";
import { registerAuthRoutes } from "./routes/registerAuthRoutes";
import { registerGuildRoutes } from "./routes/registerGuildRoutes";
import { registerLibraryRoutes } from "./routes/registerLibraryRoutes";
import { registerPlaybackRoutes } from "./routes/registerPlaybackRoutes";
import { registerSpotifyRoutes } from "./routes/registerSpotifyRoutes";
import { registerStaticRoutes } from "./routes/registerStaticRoutes";

export { AUTH_COOKIE_NAME } from "./createAppContext";

export function createApp(options: CreateAppOptions) {
  const context = createAppContext(options);

  registerAuthRoutes(context);
  registerPlaybackRoutes(context);
  registerLibraryRoutes(context);
  registerSpotifyRoutes(context);
  registerGuildRoutes(context);
  registerStaticRoutes(context);
  registerErrorHandler(context.app, context.logger);

  return context.app;
}
