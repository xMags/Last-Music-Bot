import { createHash } from "node:crypto";

import { BadRequestError, HttpError } from "../api/errors";
import type { Logger } from "../logger";
import type { LibraryStore, PlaylistRow, PlaylistSourceMetadataInput } from "../store/libraryStore";
import type { TrackSummary } from "../types";

const YOUTUBE_PLAYLIST_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "music.youtube.com",
  "m.youtube.com",
]);

type SearchResultTrack = {
  encoded?: string;
  encodedTrack?: string;
  info?: {
    identifier?: string | null;
    title?: string | null;
    author?: string | null;
    duration?: number | null;
    length?: number | null;
    durationMs?: number | null;
    uri?: string | null;
    artworkUrl?: string | null;
    thumbnail?: string | null;
    sourceName?: string | null;
    isStream?: boolean | null;
  };
  pluginInfo?: {
    artworkUrl?: string | null;
  };
};

type YouTubePlaylistImportSummary = {
  totalTracks: number;
  importedTracks: number;
  appendedTracks: number;
  skippedUnsupported: number;
  skippedUnresolvable: number;
};

export type YouTubePlaylistImportResult = {
  ok: true;
  playlist: {
    id: number;
    name: string;
    created_at: string;
  };
  created: boolean;
  summary: YouTubePlaylistImportSummary;
  source: {
    provider: "youtube";
    playlistId: string;
    playlistUrl: string;
    snapshotId: null;
  };
};

export interface YouTubePlaylistImporter {
  importPlaylist(userId: string, url: string): Promise<YouTubePlaylistImportResult>;
}

type LavalinkSearchService = {
  searchRaw(query: string, guildId?: string | null, source?: string): Promise<unknown>;
};

type ParsedYouTubePlaylistUrl = {
  playlistId: string;
  canonicalUrl: string;
};

// YouTube playlist IDs are short base64url-style tokens (PL…, OLAK5uy_…, RD…).
const PLAYLIST_ID_PATTERN = /^[A-Za-z0-9_-]{2,128}$/;

function buildYouTubePlaylistUrl(playlistId: string): string {
  return `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`;
}

function summarizeRawTrack(track: SearchResultTrack | null | undefined): TrackSummary {
  const info = track?.info ?? {};
  return {
    encodedTrack: track?.encoded ?? track?.encodedTrack ?? "",
    identifier: info.identifier ?? null,
    title: info.title ?? "Unknown title",
    author: info.author ?? "Unknown author",
    durationMs: Number(info.duration ?? info.length ?? info.durationMs ?? 0),
    uri: info.uri ?? null,
    artworkUrl: info.artworkUrl ?? info.thumbnail ?? track?.pluginInfo?.artworkUrl ?? null,
    sourceName: info.sourceName ?? null,
    isStream: Boolean(info.isStream),
  };
}

function extractPlaylistTracks(result: any): SearchResultTrack[] {
  if (Array.isArray(result?.tracks)) {
    return result.tracks as SearchResultTrack[];
  }

  if (Array.isArray(result?.data?.tracks)) {
    return result.data.tracks as SearchResultTrack[];
  }

  return [];
}

function extractPlaylistName(result: any): string | null {
  const playlistName = result?.playlist?.name ?? result?.playlistInfo?.name ?? result?.data?.info?.name ?? null;
  return typeof playlistName === "string" && playlistName.trim() ? playlistName.trim() : null;
}

/**
 * A stable key for a listed video YouTube gives no identifier for (an
 * unavailable or private video it still lists), so re-imports still dedupe it.
 */
function buildUnresolvedTrackKey(summary: TrackSummary): string {
  const durationBucket = Math.round(Math.max(0, summary.durationMs || 0) / 2_000);
  const identity = `${(summary.title || "").trim().toLowerCase()}${(summary.author || "").trim().toLowerCase()}${durationBucket}`;
  return `unresolved:${createHash("sha256").update(identity).digest("hex")}`;
}

function extractYouTubeTrackId(track: SearchResultTrack | null | undefined, summary: TrackSummary): string | null {
  const identifier = track?.info?.identifier ?? summary.identifier ?? null;
  if (typeof identifier === "string" && identifier.trim()) {
    return identifier.trim();
  }

  const uri = track?.info?.uri ?? summary.uri ?? null;
  if (!uri) {
    return null;
  }

  try {
    const parsed = new URL(uri);
    const host = parsed.hostname.trim().toLowerCase();
    if (host === "youtu.be") {
      const pathSegment = parsed.pathname.split("/").map((segment) => segment.trim()).filter(Boolean)[0];
      return pathSegment || null;
    }

    if (host.endsWith("youtube.com")) {
      const videoId = parsed.searchParams.get("v")?.trim();
      return videoId || null;
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Accepts youtube.com and music.youtube.com playlist links (or a watch link
 * that carries a playlist) and returns the playlist ID with a canonical URL.
 * Only the canonical URL is ever sent to Lavalink, never the raw input.
 */
export function parseYouTubePlaylistUrl(value: string): ParsedYouTubePlaylistUrl {
  const trimmedValue = value.trim();
  if (!trimmedValue) {
    throw new BadRequestError("Enter a YouTube playlist URL.");
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmedValue);
  } catch {
    throw new BadRequestError("Enter a valid YouTube playlist URL.");
  }

  const host = parsedUrl.hostname.trim().toLowerCase();
  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    throw new BadRequestError("Enter a valid YouTube playlist URL.");
  }
  if (!YOUTUBE_PLAYLIST_HOSTS.has(host)) {
    throw new BadRequestError("Use a YouTube playlist URL from youtube.com or music.youtube.com.");
  }

  const normalizedPath = parsedUrl.pathname.replace(/\/+$/, "").toLowerCase();
  if (normalizedPath !== "/playlist" && normalizedPath !== "/watch") {
    throw new BadRequestError("YouTube import supports playlist URLs only.");
  }

  const playlistId = parsedUrl.searchParams.get("list")?.trim() ?? "";
  if (!playlistId) {
    if (normalizedPath === "/watch" && parsedUrl.searchParams.get("v")) {
      throw new BadRequestError("YouTube import supports playlist URLs only.");
    }

    throw new BadRequestError("Enter a YouTube playlist URL.");
  }

  if (!PLAYLIST_ID_PATTERN.test(playlistId)) {
    throw new BadRequestError("That YouTube playlist link isn't valid.");
  }

  return {
    playlistId,
    canonicalUrl: buildYouTubePlaylistUrl(playlistId),
  };
}

/**
 * Imports a public YouTube playlist into a local playlist linked to it.
 * Importing the same playlist again appends only the videos added since, by
 * counting how often each video is already present from that source.
 */
export class YouTubePlaylistImportService implements YouTubePlaylistImporter {
  constructor(
    private readonly lavalink: LavalinkSearchService,
    private readonly libraryStore: LibraryStore,
    private readonly log: Logger,
  ) {}

  async importPlaylist(userId: string, url: string): Promise<YouTubePlaylistImportResult> {
    const parsedUrl = parseYouTubePlaylistUrl(url);

    let result: any;
    try {
      result = await this.lavalink.searchRaw(parsedUrl.canonicalUrl, undefined, "youtube-import");
    } catch (error) {
      this.log.warn("YouTube playlist import failed while loading the playlist through Lavalink.", {
        playlistId: parsedUrl.playlistId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw new HttpError(502, "Couldn't load that YouTube playlist right now. Try again.");
    }

    const rawTracks = extractPlaylistTracks(result);
    const playlistName = extractPlaylistName(result) ?? "Imported YouTube Playlist";
    const importTimestamp = new Date().toISOString();
    const existingLinkedPlaylist = this.libraryStore.findLinkedPlaylist(userId, "youtube", parsedUrl.playlistId);
    const hadExistingTracks = existingLinkedPlaylist
      ? this.libraryStore.getPlaylistTracks(userId, existingLinkedPlaylist.id).length > 0
      : false;
    const existingOccurrences = existingLinkedPlaylist
      ? this.libraryStore.countImportedTrackOccurrences(userId, existingLinkedPlaylist.id, "youtube", parsedUrl.playlistId)
      : new Map<string, number>();
    const sourceOccurrences = new Map<string, number>();
    const preparedEntries: Array<{ track: TrackSummary; sourceTrackId: string }> = [];
    let skippedUnresolvable = 0;

    for (const rawTrack of rawTracks) {
      const summarizedTrack = summarizeRawTrack(rawTrack);
      if (!summarizedTrack.encodedTrack) {
        skippedUnresolvable += 1;
        continue;
      }

      const sourceTrackId = extractYouTubeTrackId(rawTrack, summarizedTrack) ?? buildUnresolvedTrackKey(summarizedTrack);

      // The nth copy of a video is new only when the playlist already holds fewer than n.
      const nextOccurrence = (sourceOccurrences.get(sourceTrackId) ?? 0) + 1;
      sourceOccurrences.set(sourceTrackId, nextOccurrence);
      if (nextOccurrence <= (existingOccurrences.get(sourceTrackId) ?? 0)) {
        continue;
      }

      preparedEntries.push({ track: summarizedTrack, sourceTrackId });
    }

    if (!hadExistingTracks && rawTracks.length === 0) {
      throw new HttpError(404, "YouTube couldn't find that playlist, or it isn't public.");
    }

    if (!hadExistingTracks && preparedEntries.length === 0) {
      throw new HttpError(422, "None of that playlist's videos can be played.");
    }

    const linkedPlaylist = existingLinkedPlaylist
      ?? this.createLinkedPlaylist(userId, playlistName, {
        externalSource: "youtube",
        externalSourceId: parsedUrl.playlistId,
        externalSourceUrl: parsedUrl.canonicalUrl,
        externalSnapshotId: null,
      });
    const created = !existingLinkedPlaylist;

    for (const entry of preparedEntries) {
      const itemId = this.libraryStore.addTrackToPlaylist(userId, linkedPlaylist.id, entry.track, {
        externalSource: "youtube",
        externalSourcePlaylistId: parsedUrl.playlistId,
        externalSourceTrackId: entry.sourceTrackId,
        importedAt: importTimestamp,
        addedAt: importTimestamp,
      });

      if (itemId === null) {
        throw new HttpError(404, "Linked playlist not found.");
      }
    }

    const finalPlaylist = this.libraryStore.updatePlaylistSourceMetadata(userId, linkedPlaylist.id, {
      externalSource: "youtube",
      externalSourceId: parsedUrl.playlistId,
      externalSourceUrl: parsedUrl.canonicalUrl,
      externalSnapshotId: null,
      lastImportedAt: importTimestamp,
    });
    if (!finalPlaylist) {
      throw new HttpError(404, "Linked playlist not found.");
    }

    return {
      ok: true,
      playlist: {
        id: finalPlaylist.id,
        name: finalPlaylist.name,
        created_at: finalPlaylist.created_at,
      },
      created,
      summary: {
        totalTracks: rawTracks.length,
        importedTracks: preparedEntries.length,
        appendedTracks: created ? 0 : preparedEntries.length,
        skippedUnsupported: 0,
        skippedUnresolvable,
      },
      source: {
        provider: "youtube",
        playlistId: parsedUrl.playlistId,
        playlistUrl: parsedUrl.canonicalUrl,
        snapshotId: null,
      },
    };
  }

  /**
   * Creates the linked playlist. Two imports of the same playlist at once can
   * both get here; the loser's insert fails and it reuses the winner's row.
   */
  private createLinkedPlaylist(userId: string, preferredName: string, source: PlaylistSourceMetadataInput): PlaylistRow {
    const playlistName = this.libraryStore.resolveImportedPlaylistName(userId, preferredName, "YouTube");

    try {
      const playlistId = this.libraryStore.createPlaylist(userId, playlistName, source);
      const playlist = this.libraryStore.getPlaylist(userId, playlistId);
      if (!playlist) {
        throw new Error("Imported playlist could not be reloaded after creation.");
      }

      return playlist;
    } catch (error) {
      const existing = source.externalSource && source.externalSourceId
        ? this.libraryStore.findLinkedPlaylist(userId, source.externalSource, source.externalSourceId)
        : null;
      if (existing) {
        return existing;
      }

      throw error;
    }
  }
}
