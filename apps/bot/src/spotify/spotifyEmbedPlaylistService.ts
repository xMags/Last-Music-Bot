import type { Logger } from "../logger";
import type {
  SpotifyCatalogArtist,
  SpotifyCatalogPlaylist,
  SpotifyCatalogPlaylistItem,
  SpotifyCatalogTrack,
} from "./spotifyCatalogService";

const SPOTIFY_EMBED_BASE = "https://open.spotify.com/embed";
const NEXT_DATA_SCRIPT_PATTERN = /<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i;

type FetchLike = typeof fetch;

type SpotifyEmbedTrackPayload = {
  uri?: string;
  title?: string;
  subtitle?: string;
  duration?: number | string;
  isPlayable?: boolean;
  playabilityReason?: string | null;
};

type SpotifyEmbedPlaylistEntity = {
  id?: string;
  uri?: string;
  name?: string;
  title?: string;
  trackList?: unknown[];
};

export type SpotifyEmbedPlaylistErrorCode =
  | "request_failed"
  | "missing_next_data"
  | "invalid_payload"
  | "missing_track_list";

export class SpotifyEmbedPlaylistError extends Error {
  constructor(
    public readonly code: SpotifyEmbedPlaylistErrorCode,
    message: string,
    public readonly statusCode: number | null = null,
  ) {
    super(message);
  }
}

export interface SpotifyEmbedPlaylistCatalog {
  getPlaylist(playlistId: string): Promise<SpotifyCatalogPlaylist | null>;
}

type ParsedSpotifyEmbedPlaylist = {
  id: string;
  name: string;
  url: string;
  tracks: SpotifyCatalogPlaylistItem[];
  total: number;
};

function buildSpotifyPlaylistUrl(playlistId: string): string {
  return `https://open.spotify.com/playlist/${playlistId}`;
}

function buildSpotifyEmbedPlaylistUrl(playlistId: string): string {
  return `${SPOTIFY_EMBED_BASE}/playlist/${encodeURIComponent(playlistId)}`;
}

function readString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function getNestedValue(source: unknown, path: string[]): unknown {
  let current: unknown = source;

  for (const key of path) {
    if (!current || typeof current !== "object" || Array.isArray(current)) {
      return null;
    }

    current = (current as Record<string, unknown>)[key];
  }

  return current;
}

function extractPlaylistId(value: string): string | null {
  const normalizedValue = value.trim();
  if (!normalizedValue) {
    return null;
  }

  const uriMatch = /^spotify:playlist:([A-Za-z0-9_-]+)$/i.exec(normalizedValue);
  if (uriMatch?.[1]) {
    return uriMatch[1];
  }

  return /^[A-Za-z0-9_-]+$/.test(normalizedValue) ? normalizedValue : null;
}

function extractTrackId(value: string): string | null {
  const normalizedValue = value.trim();
  if (!normalizedValue) {
    return null;
  }

  const uriMatch = /^spotify:track:([A-Za-z0-9_-]+)$/i.exec(normalizedValue);
  return uriMatch?.[1] ?? null;
}

function isPlayableEntry(payload: SpotifyEmbedTrackPayload): boolean {
  if (payload.isPlayable === true) {
    return true;
  }

  if (payload.isPlayable === false) {
    return false;
  }

  const reason = readString(payload.playabilityReason);
  return !reason || reason.toUpperCase() === "NONE" || reason.toUpperCase() === "PLAYABLE";
}

function mapArtists(value: string): SpotifyCatalogArtist[] {
  const artist = value.trim();
  if (!artist) {
    return [{ id: null, name: "Unknown artist" }];
  }

  return [{ id: null, name: artist }];
}

function mapTrackListEntry(entry: unknown): SpotifyCatalogPlaylistItem {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return {
      addedAt: null,
      kind: "unknown",
      track: null,
    };
  }

  const payload = entry as SpotifyEmbedTrackPayload;
  const trackId = extractTrackId(readString(payload.uri));
  const title = readString(payload.title);

  if (!trackId || !title || !isPlayableEntry(payload)) {
    return {
      addedAt: null,
      kind: "unknown",
      track: null,
    };
  }

  const track: SpotifyCatalogTrack = {
    id: trackId,
    name: title,
    artists: mapArtists(readString(payload.subtitle)),
    albumId: null,
    albumName: null,
    durationMs: Math.max(0, Number(payload.duration ?? 0) || 0),
    uri: `spotify:track:${trackId}`,
    trackNumber: null,
    discNumber: null,
  };

  return {
    addedAt: null,
    kind: "track",
    track,
  };
}

function extractNextDataJson(html: string): string {
  const match = NEXT_DATA_SCRIPT_PATTERN.exec(html);
  const payload = match?.[1]?.trim() ?? "";
  if (!payload) {
    throw new SpotifyEmbedPlaylistError(
      "missing_next_data",
      "Spotify embed page did not include __NEXT_DATA__.",
    );
  }

  return payload;
}

export function parseSpotifyEmbedPlaylistHtml(
  html: string,
  expectedPlaylistId: string | null = null,
): ParsedSpotifyEmbedPlaylist {
  let nextData: unknown;

  try {
    nextData = JSON.parse(extractNextDataJson(html));
  } catch (error) {
    if (error instanceof SpotifyEmbedPlaylistError) {
      throw error;
    }

    throw new SpotifyEmbedPlaylistError(
      "invalid_payload",
      error instanceof Error ? error.message : "Spotify embed page returned invalid JSON.",
    );
  }

  const entity = getNestedValue(nextData, ["props", "pageProps", "state", "data", "entity"]);
  if (!entity || typeof entity !== "object" || Array.isArray(entity)) {
    throw new SpotifyEmbedPlaylistError(
      "invalid_payload",
      "Spotify embed payload did not contain a playlist entity.",
    );
  }

  const playlistEntity = entity as SpotifyEmbedPlaylistEntity;
  const playlistId =
    extractPlaylistId(expectedPlaylistId ?? "") ??
    extractPlaylistId(readString(playlistEntity.id)) ??
    extractPlaylistId(readString(playlistEntity.uri));
  const playlistName = readString(playlistEntity.name) || readString(playlistEntity.title);

  if (!playlistId || !playlistName) {
    throw new SpotifyEmbedPlaylistError(
      "invalid_payload",
      "Spotify embed payload did not contain a playlist id and name.",
    );
  }

  if (!Array.isArray(playlistEntity.trackList)) {
    throw new SpotifyEmbedPlaylistError(
      "missing_track_list",
      "Spotify embed payload did not expose a playlist track list.",
    );
  }

  const tracks = playlistEntity.trackList.map((entry) => mapTrackListEntry(entry));
  if (!tracks.some((item) => item.kind === "track" && item.track)) {
    throw new SpotifyEmbedPlaylistError(
      "missing_track_list",
      "Spotify embed payload did not expose any playable tracks.",
    );
  }

  return {
    id: playlistId,
    name: playlistName,
    url: buildSpotifyPlaylistUrl(playlistId),
    tracks,
    total: playlistEntity.trackList.length,
  };
}

export class SpotifyEmbedPlaylistService implements SpotifyEmbedPlaylistCatalog {
  constructor(
    private readonly log: Logger,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  async getPlaylist(playlistId: string): Promise<SpotifyCatalogPlaylist | null> {
    const normalizedPlaylistId = playlistId.trim();
    if (!normalizedPlaylistId) {
      return null;
    }

    const response = await this.fetchImpl(buildSpotifyEmbedPlaylistUrl(normalizedPlaylistId), {
      headers: {
        Accept: "text/html,application/xhtml+xml",
      },
    });

    if (!response.ok) {
      throw new SpotifyEmbedPlaylistError(
        "request_failed",
        `Spotify embed request failed with status ${response.status}.`,
        response.status,
      );
    }

    try {
      const parsedPlaylist = parseSpotifyEmbedPlaylistHtml(await response.text(), normalizedPlaylistId);
      return {
        id: parsedPlaylist.id,
        name: parsedPlaylist.name,
        url: parsedPlaylist.url,
        snapshotId: null,
        tracks: parsedPlaylist.tracks,
        total: parsedPlaylist.total,
        tracksAccessible: true,
      };
    } catch (error) {
      this.log.warn("Spotify embed playlist parsing failed.", {
        playlistId: normalizedPlaylistId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }
}
