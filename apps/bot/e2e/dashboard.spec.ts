import { expect, test as base } from "@playwright/test";

import { startDashboardHarness } from "./dashboardHarness";

const test = base.extend<{
  harness: Awaited<ReturnType<typeof startDashboardHarness>>;
}>({
  harness: async ({}, use) => {
    const harness = await startDashboardHarness();
    await use(harness);
    await harness.stop();
  },
});

test.beforeEach(async ({ page, harness }) => {
  await page.context().addCookies([harness.authCookie]);
});

test("creates a playlist from search results and removes its imported track", async ({ page, harness }) => {
  await page.goto(harness.baseUrl);

  await expect(page.locator("#appLayout")).toBeVisible();
  await page.fill("#searchInput", "Night Drive");
  await page.press("#searchInput", "Enter");
  await expect(page.locator("#searchResults .track-card").first()).toBeVisible();

  await page.locator("#searchResults .track-card").first().locator(".playlist-action-btn").click();
  await expect(page.locator("#playlistPickerOverlay")).toBeVisible();
  await page.fill("#playlistPickerCreateInput", "Roadtrip");
  await page.click("#playlistPickerCreateButton");

  await page.click('.sidebar-nav li[data-view="playlists"]');
  await expect(page.locator("#playlistGrid .playlist-card")).toContainText("Roadtrip");
  await page.locator("#playlistGrid .playlist-card").first().click();

  await expect(page.locator("#playlistDetailName")).toHaveText("Roadtrip");
  await expect(page.locator("#playlistDetailTracks .history-row")).toHaveCount(1);
  await page.locator("#playlistDetailTracks .remove-playlist-item-btn").click();
  await expect(page.locator("#playlistDetailTracks .empty-state")).toContainText("This playlist is empty.");
});

test("creates a playlist with the dedicated modal", async ({ page, harness }) => {
  await page.goto(harness.baseUrl);

  await page.click('.sidebar-nav li[data-view="playlists"]');
  await page.click("#createPlaylistBtn");
  await expect(page.locator("#createPlaylistOverlay")).toBeVisible();
  await page.fill("#createPlaylistInput", "Late Night");
  await page.click("#createPlaylistSubmit");

  await expect(page.locator("#playlistDetailName")).toHaveText("Late Night");
});

test("preserves Spotify import drafts across login and completes the import flow", async ({ page, harness }) => {
  await page.goto(harness.baseUrl);

  await page.click('.sidebar-nav li[data-view="playlists"]');
  await page.click("#importSpotifyPlaylistBtn");
  await page.fill("#spotifyImportUrl", "https://example.com/not-spotify");
  await page.click("#spotifyImportSubmit");
  await expect(page.locator("#spotifyImportStatus")).toContainText("open.spotify.com");

  const playlistUrl = "https://open.spotify.com/playlist/private-demo";
  await page.fill("#spotifyImportUrl", playlistUrl);
  await page.click("#spotifyConnectBtn");

  await expect(page.locator("#spotifyImportOverlay")).toBeVisible();
  await expect(page.locator("#spotifyImportUrl")).toHaveValue(playlistUrl);
  await expect(page.locator("#spotifyImportStatus")).toContainText("Continue the playlist import");

  await page.click("#spotifyImportSubmit");
  await expect(page.locator("#playlistDetailName")).toHaveText("Imported private-demo");
  await expect(page.locator("#playlistImportNotice")).toContainText("Imported 1 track");
});

test.describe("mobile dashboard", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("opens and closes the mobile navigation drawer", async ({ page, harness }) => {
    await page.goto(harness.baseUrl);

    await page.click("#mobileNavToggle");
    await expect(page.locator("#sidebar")).toHaveClass(/nav-open/);
    await page.click("#navOverlay");
    await expect(page.locator("#sidebar")).not.toHaveClass(/nav-open/);
  });
});
