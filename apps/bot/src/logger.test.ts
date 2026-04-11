import { describe, expect, it } from "vitest";

import { sanitizeLogMeta } from "./logger";

describe("sanitizeLogMeta", () => {
  it("redacts sensitive keys and token-like values", () => {
    const sanitized = sanitizeLogMeta({
      sessionSigningKey: "super-secret",
      nested: {
        access_token: "spotify-access-token",
        safe: "hello",
      },
      headers: {
        Authorization: "Bearer abc.def.ghi",
      },
      rawValue: "Bearer another-secret-token",
    }) as Record<string, unknown>;

    expect(sanitized).toEqual({
      sessionSigningKey: "[REDACTED]",
      nested: {
        access_token: "[REDACTED]",
        safe: "hello",
      },
      headers: {
        Authorization: "[REDACTED]",
      },
      rawValue: "[REDACTED]",
    });
  });
});
