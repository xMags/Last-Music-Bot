import { describe, expect, it, vi } from "vitest";

import { YouTubeDiscoveryService } from "./youtubeDiscoveryService";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

function searchResult(authors: string[], extra: Array<{ id: string; author: string; isStream?: boolean }> = []) {
  const tracks = authors.map((author, index) => ({ id: `id-${index}`, author, isStream: false })).concat(extra as any);
  return {
    loadType: "search",
    tracks: tracks.map((track) => ({
      encoded: `encoded-${track.id}`,
      info: { identifier: track.id, title: `Song ${track.id}`, author: track.author, duration: 200_000, isStream: Boolean(track.isStream) },
    })),
  };
}

describe("YouTubeDiscoveryService", () => {
  it("builds a mood mix from a search, without live streams or repeats, and caches it", async () => {
    const searchRaw = vi.fn().mockResolvedValue(
      searchResult(["A", "B"], [{ id: "id-0", author: "A" }, { id: "live", author: "Radio", isStream: true }]),
    );
    const service = new YouTubeDiscoveryService({ searchRaw }, log as any);

    const mix = await service.getMoodMix("chill");
    await service.getMoodMix("chill");

    expect(mix.title).toBe("Chill");
    expect(mix.tracks.map((track) => track.identifier)).toEqual(["id-0", "id-1"]);
    expect(searchRaw).toHaveBeenCalledTimes(1);
    expect(searchRaw).toHaveBeenCalledWith("chill hits", undefined, "home-discovery");
  });

  it("leaves out hour-long mixes and short clips", async () => {
    const result = searchResult(["A", "B", "C"]);
    result.tracks[0]!.info.duration = 3_600_000;
    result.tracks[1]!.info.duration = 20_000;
    const service = new YouTubeDiscoveryService({ searchRaw: vi.fn().mockResolvedValue(result) }, log as any);

    expect((await service.getMoodMix("party")).tracks.map((track) => track.identifier)).toEqual(["id-2"]);
  });

  it("refuses unknown moods", async () => {
    const service = new YouTubeDiscoveryService({ searchRaw: vi.fn() }, log as any);
    await expect(service.getMoodMix("everything")).rejects.toThrow("Unknown mood.");
  });

  it("keeps an artist's own songs when enough come back", async () => {
    const authors = ["Aurel Vey", "Aurel Vey - Topic", "Someone Else", "Aurel Vey", "Aurel Vey", "Aurel Vey"];
    const service = new YouTubeDiscoveryService({ searchRaw: vi.fn().mockResolvedValue(searchResult(authors)) }, log as any);

    const mix = await service.getArtistMix("Aurel Vey");

    expect(mix.title).toBe("Aurel Vey");
    expect(mix.tracks).toHaveLength(5);
    expect(mix.tracks.every((track) => track.author.startsWith("Aurel Vey"))).toBe(true);
  });

  it("falls back to all results for an artist with few exact matches", async () => {
    const service = new YouTubeDiscoveryService(
      { searchRaw: vi.fn().mockResolvedValue(searchResult(["Kilo Echo", "Other", "Other 2"])) },
      log as any,
    );

    expect((await service.getArtistMix("Kilo Echo")).tracks).toHaveLength(3);
  });

  it("returns an empty mix when search fails", async () => {
    const service = new YouTubeDiscoveryService({ searchRaw: vi.fn().mockRejectedValue(new Error("down")) }, log as any);
    expect((await service.getMoodMix("focus")).tracks).toEqual([]);
  });
});
