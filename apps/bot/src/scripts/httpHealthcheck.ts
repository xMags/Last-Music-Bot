import http from "node:http";
import https from "node:https";

import jwt from "jsonwebtoken";

import { HEALTHCHECK_TOKEN_AUDIENCE, HEALTHCHECK_TOKEN_ISSUER } from "../api/createAppContext";

type JsonValue = Record<string, unknown> | null;

function requestJson(target: URL, headers: Record<string, string> = {}): Promise<JsonValue> {
  const transport = target.protocol === "https:" ? https : http;

  return new Promise<JsonValue>((resolve, reject) => {
    const request = transport.request(
      target,
      {
        method: "GET",
        headers,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        response.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          if ((response.statusCode ?? 500) >= 400) {
            reject(new Error(`Health request failed with status ${response.statusCode ?? 500}.`));
            return;
          }

          try {
            resolve(body ? JSON.parse(body) as JsonValue : null);
          } catch (error) {
            reject(error);
          }
        });
      },
    );

    request.on("error", reject);
    request.end();
  });
}

async function main(): Promise<void> {
  const mode = (process.argv[2] ?? "bot").trim().toLowerCase();
  if (mode !== "bot") {
    throw new Error(`Unsupported healthcheck mode "${mode}".`);
  }

  const sessionSigningKey = process.env.SESSION_SIGNING_KEY?.trim() || process.env.JWT_SECRET?.trim();
  if (!sessionSigningKey) {
    throw new Error("SESSION_SIGNING_KEY or JWT_SECRET is required for the bot healthcheck.");
  }

  const webPort = process.env.WEB_PORT?.trim() || "3000";
  const healthBaseUrl = process.env.HEALTHCHECK_URL?.trim() || `http://127.0.0.1:${webPort}`;
  const healthUrl = new URL("/api/health", healthBaseUrl);
  const sessionToken = jwt.sign({}, sessionSigningKey, {
    expiresIn: "5m",
    issuer: HEALTHCHECK_TOKEN_ISSUER,
    audience: HEALTHCHECK_TOKEN_AUDIENCE,
    subject: "healthcheck",
  });

  const payload = await requestJson(healthUrl, {
    Authorization: `Bearer ${sessionToken}`,
  });

  if (!payload || payload.ok !== true) {
    throw new Error("The bot health endpoint reported an unhealthy state.");
  }
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
