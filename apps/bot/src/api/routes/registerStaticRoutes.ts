import path from "node:path";

import express from "express";

import type { AppRouteContext } from "../createAppContext";

export function registerStaticRoutes(context: AppRouteContext): void {
  const { app, options } = context;

  app.use(
    express.static(options.dashboardPath, {
      setHeaders: (response) => {
        response.setHeader("Cache-Control", "no-store");
      },
    }),
  );

  app.get("/{*splat}", (_request, response) => {
    response.sendFile(path.join(options.dashboardPath, "index.html"));
  });
}
