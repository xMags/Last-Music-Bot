import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { buildDiscordAvatarUrl, getArtworkUrl, resolveDiscordAvatarUrl, sanitizeImageUrl } from "../../../../dashboard/app/shared.js";

const repoRoot = path.resolve(__dirname, "../../../..");
const dashboardAppPath = path.join(repoRoot, "dashboard", "app.js");
const dashboardPlaylistsPath = path.join(repoRoot, "dashboard", "app", "playlists.js");

describe("dashboard security helpers", () => {
  it("rejects unsafe external artwork urls", () => {
    expect(sanitizeImageUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeImageUrl("ftp://example.com/image.png")).toBeNull();
    expect(sanitizeImageUrl("data:text/html,boom")).toBeNull();
    expect(sanitizeImageUrl("data:image/svg+xml,<svg></svg>")).toBeNull();
    expect(sanitizeImageUrl("blob:https://music.lastbots.online/image")).toBeNull();
    expect(sanitizeImageUrl("https://user:pass@example.com/image.png")).toBeNull();
    expect(sanitizeImageUrl("https://example.com/cover.svg")).toBeNull();
    expect(sanitizeImageUrl("https://i.scdn.co/image/abc123")).toBe("https://i.scdn.co/image/abc123");
    expect(sanitizeImageUrl("/images/cover.png")).toBe("/images/cover.png");
  });

  it("only returns safe artwork urls for rendered track metadata", () => {
    expect(
      getArtworkUrl({
        artworkUrl: "javascript:alert(1)",
        sourceName: "spotify",
        identifier: "track-1",
      }),
    ).toBeNull();
    expect(
      getArtworkUrl({
        artworkUrl: null,
        sourceName: "youtube",
        identifier: "video-123",
      }),
    ).toBe("https://img.youtube.com/vi/video-123/mqdefault.jpg");
  });

  it("only builds avatar urls for actual Discord avatar hashes", () => {
    expect(buildDiscordAvatarUrl({
      userId: "user-a",
      username: "Alice",
      avatar: null,
    })).toBeNull();
    expect(resolveDiscordAvatarUrl("user-a", "a_avatarhash", 32)).toBe("https://cdn.discordapp.com/avatars/user-a/a_avatarhash.webp?size=32");
    expect(resolveDiscordAvatarUrl("user-a", "avatarhash", 64)).toBe("https://cdn.discordapp.com/avatars/user-a/avatarhash.webp?size=64");
    expect(resolveDiscordAvatarUrl("user-a", "https://cdn.discordapp.com/avatars/user-a/avatarhash.png?size=64", 64))
      .toBe("https://cdn.discordapp.com/avatars/user-a/avatarhash.png?size=64");
  });

  it("does not interpolate untrusted track and playlist metadata into innerHTML templates", () => {
    const appJs = readFileSync(dashboardAppPath, "utf8");
    const playlistsJs = readFileSync(dashboardPlaylistsPath, "utf8");

    expect(appJs).not.toMatch(/innerHTML\s*=\s*`[^`]*\$\{[^}]*track\.title/gs);
    expect(appJs).not.toMatch(/innerHTML\s*=\s*`[^`]*\$\{[^}]*track\.author/gs);
    expect(appJs).not.toMatch(/innerHTML\s*=\s*`[^`]*\$\{[^}]*requestedByUsername/gs);
    expect(appJs).not.toMatch(/innerHTML\s*=\s*`[^`]*\$\{[^}]*artworkUrl/gs);
    expect(playlistsJs).not.toMatch(/innerHTML\s*=\s*`[^`]*\$\{[^}]*playlist\.name/gs);
    expect(playlistsJs).not.toMatch(/innerHTML\s*=\s*`[^`]*\$\{[^}]*item\.track\.title/gs);
    expect(playlistsJs).not.toMatch(/innerHTML\s*=\s*`[^`]*\$\{[^}]*item\.track\.author/gs);
    expect(playlistsJs).not.toMatch(/innerHTML\s*=\s*`[^`]*\$\{[^}]*artworkUrl/gs);
    expect(appJs).not.toContain("ui-avatars.com");
  });
});
