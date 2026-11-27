import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { HttpError } from "../api/errors";
import { LibraryStore } from "../store/libraryStore";
import { parseYouTubePlaylistUrl, YouTubePlaylistImportService } from "./youtubePlaylistImportService";

function rawTrack(id: string, title = `Song ${id}`) {
  return {
    encoded: `encoded-${id}`,
    info: {
      identifier: id,
      title,
      author: "Artist",
      length: 200_000,
      uri: `https://www.youtube.com/watch?v=${id}`,
      artworkUrl: `https://i.ytimg.com/vi/${id}/hq.jpg`,
      sourceName: "youtube",
      isStream: false,
    },
  };
}

function playlistResult(name: string, ids: string[]) {
  return { loadType: "playlist", playlist: { name }, tracks: ids.map((id) => rawTrack(id)) };
}

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

describe("parseYouTubePlaylistUrl", () => {
  it("accepts playlist and watch-with-list links and canonicalises them", () => {
    expect(parseYouTubePlaylistUrl("https://www.youtube.com/playlist?list=PLabc_123-x").canonicalUrl)
      .toBe("https://www.youtube.com/playlist?list=PLabc_123-x");
    expect(parseYouTubePlaylistUrl("https://music.youtube.com/watch?v=abc&list=OLAK5uy_xyz").playlistId)
      .toBe("OLAK5uy_xyz");
  });

  it("refuses links that are not YouTube playlists", () => {
    expect(() => parseYouTubePlaylistUrl("")).toThrow(HttpError);
    expect(() => parseYouTubePlaylistUrl("not a url")).toThrow("Enter a valid YouTube playlist URL.");
    expect(() => parseYouTubePlaylistUrl("https://evil.example/playlist?list=PLabc")).toThrow(
      "Use a YouTube playlist URL from youtube.com or music.youtube.com.",
    );
    expect(() => parseYouTubePlaylistUrl("https://www.youtube.com/watch?v=abc")).toThrow(
      "YouTube import supports playlist URLs only.",
    );
    expect(() => parseYouTubePlaylistUrl("https://www.youtube.com/playlist?list=PL%20bad%2Fid")).toThrow(
      "That YouTube playlist link isn't valid.",
    );
    expect(() => parseYouTubePlaylistUrl("javascript://www.youtube.com/playlist?list=PLabc")).toThrow(HttpError);
  });
});

describe("YouTubePlaylistImportService", () => {
  let tempDir: string | null = null;
  let store: LibraryStore | null = null;

  afterEach(() => {
    store?.close();
    store = null;
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  function setup(results: unknown[]) {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "last-music-yt-"));
    store = new LibraryStore(path.join(tempDir, "library.db"));
    store.initialize();
    const searchRaw = vi.fn();
    for (const result of results) {
      searchRaw.mockResolvedValueOnce(result);
    }
    const service = new YouTubePlaylistImportService({ searchRaw }, store, log as any);
    return { service, searchRaw, store };
  }

  it("imports a playlist, then appends only videos added since", async () => {
    const { service, searchRaw, store } = setup([
      playlistResult("Road Trip", ["a", "b"]),
      playlistResult("Road Trip", ["a", "b", "c"]),
    ]);
    const url = "https://www.youtube.com/watch?v=a&list=PLroad&index=2";

    const first = await service.importPlaylist("user-a", url);
    expect(first.created).toBe(true);
    expect(first.playlist.name).toBe("Road Trip");
    expect(first.summary).toMatchObject({ totalTracks: 2, importedTracks: 2, appendedTracks: 0 });
    // Only the canonical URL reaches Lavalink, never the pasted one.
    expect(searchRaw).toHaveBeenCalledWith("https://www.youtube.com/playlist?list=PLroad", undefined, "youtube-import");

    const second = await service.importPlaylist("user-a", url);
    expect(second.created).toBe(false);
    expect(second.playlist.id).toBe(first.playlist.id);
    expect(second.summary).toMatchObject({ totalTracks: 3, importedTracks: 1, appendedTracks: 1 });

    const titles = store.getPlaylistTracks("user-a", first.playlist.id).map((item) => item.track.title);
    expect(titles).toEqual(["Song a", "Song b", "Song c"]);
  });

  it("keeps each user's imported playlists separate", async () => {
    const { service, store } = setup([
      playlistResult("Mix", ["a"]),
      playlistResult("Mix", ["a"]),
    ]);

    const alice = await service.importPlaylist("user-a", "https://www.youtube.com/playlist?list=PLmix");
    const bob = await service.importPlaylist("user-b", "https://www.youtube.com/playlist?list=PLmix");

    expect(bob.created).toBe(true);
    expect(bob.playlist.id).not.toBe(alice.playlist.id);
    expect(store.getPlaylists("user-b").map((playlist) => playlist.name)).toEqual(["Mix"]);
  });

  it("reports a playlist YouTube returns nothing for", async () => {
    const { service } = setup([{ loadType: "empty", tracks: [] }]);

    await expect(service.importPlaylist("user-a", "https://www.youtube.com/playlist?list=PLgone"))
      .rejects.toMatchObject({ statusCode: 404 });
  });

  it("hides Lavalink failures behind a plain message", async () => {
    const { service, searchRaw } = setup([]);
    searchRaw.mockRejectedValueOnce(new Error("connect ECONNREFUSED lavalink:2333"));

    await expect(service.importPlaylist("user-a", "https://www.youtube.com/playlist?list=PLdown"))
      .rejects.toMatchObject({ statusCode: 502, message: "Couldn't load that YouTube playlist right now. Try again." });
  });
});
