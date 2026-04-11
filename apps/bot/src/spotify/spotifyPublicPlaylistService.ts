import { createHmac, randomUUID } from "node:crypto";

import type { Logger } from "../logger";
import type {
  SpotifyCatalogArtist,
  SpotifyCatalogPlaylist,
  SpotifyCatalogPlaylistItem,
  SpotifyCatalogTrack,
} from "./spotifyCatalogService";

const SPOTIFY_WEB_BASE = "https://open.spotify.com";
const SPOTIFY_PUBLIC_PLAYLIST_BASE = `${SPOTIFY_WEB_BASE}/playlist`;
const SPOTIFY_PUBLIC_TOKEN_ENDPOINT = `${SPOTIFY_WEB_BASE}/api/token`;
const SPOTIFY_PUBLIC_GRAPHQL_ENDPOINT = "https://api-partner.spotify.com/pathfinder/v1/query";
const SPOTIFY_CLIENT_TOKEN_ENDPOINT = "https://clienttoken.spotify.com/v1/clienttoken";
const SPOTIFY_PUBLIC_PLAYLIST_QUERY_HASH = "908a5597b4d0af0489a9ad6a2d41bc3b416ff47c0884016d92bbd6822d0eb6d8";
const SPOTIFY_PUBLIC_PLAYLIST_PAGE_SIZE = 30;
const SPOTIFY_PUBLIC_PRODUCT_TYPE = "web_player";
const SCRIPT_TEMPLATE = (id: string) =>
  new RegExp(`<script[^>]*id=["']${escapeRegex(id)}["'][^>]*>([\\s\\S]*?)</script>`, "i");

const SPOTIFY_PUBLIC_TOKEN_SECRETS = [
  {
    version: 61,
    raw: ',7/*F("rLJ2oxaKL^f+E1xvP@N',
  },
  {
    version: 60,
    raw: 'OmE{ZA.J^":0FG\\Uz?[@WW',
  },
  {
    version: 59,
    raw: "{iOFn;4}<1PFYKPV?5{%u14]M>/V0hDH",
  },
].map((entry) => ({
  version: entry.version,
  secret: decodePublicTokenSecret(entry.raw),
}));

type FetchLike = typeof fetch;

type SpotifyPublicPageConfig = {
  clientVersion?: string;
  serverTime?: number;
};

type SpotifyPublicInitialState = {
  entities?: {
    items?: Record<string, unknown>;
  };
};

type SpotifyPublicPlaylistPayload = {
  __typename?: string;
  id?: string;
  name?: string;
  uri?: string;
  content?: {
    items?: unknown[];
    pagingInfo?: {
      nextOffset?: number | null;
    };
    totalCount?: number | null;
  };
};

type SpotifyPublicPlaylistGraphqlResponse = {
  data?: {
    playlistV2?: SpotifyPublicPlaylistPayload & {
      message?: string | null;
    };
  };
};

type SpotifyPublicTokenPayload = {
  accessToken?: string;
  clientId?: string;
};

type SpotifyClientTokenPayload = {
  granted_token?: {
    token?: string;
  };
};

type ParsedSpotifyPublicPlaylistPage = {
  clientVersion: string;
  serverTime: number | null;
  uri: string;
  playlist: SpotifyCatalogPlaylist;
  nextOffset: number | null;
};

type SpotifyPublicPlaylistPage = {
  playlist: SpotifyCatalogPlaylist;
  nextOffset: number | null;
};

export type SpotifyPublicPlaylistErrorCode =
  | "request_failed"
  | "missing_initial_state"
  | "missing_app_config"
  | "invalid_payload"
  | "token_failed"
  | "client_token_failed"
  | "query_failed";

export class SpotifyPublicPlaylistError extends Error {
  constructor(
    public readonly code: SpotifyPublicPlaylistErrorCode,
    message: string,
    public readonly statusCode: number | null = null,
  ) {
    super(message);
  }
}

export interface SpotifyPublicPlaylistCatalog {
  getPlaylist(playlistId: string): Promise<SpotifyCatalogPlaylist | null>;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function decodePublicTokenSecret(rawSecret: string): Buffer {
  let decoded = "";
  for (let index = 0; index < rawSecret.length; index += 1) {
    decoded += String(rawSecret.charCodeAt(index) ^ ((index % 33) + 9));
  }

  return Buffer.from(decoded, "utf8");
}

function generateTotp(secret: Buffer, timestampMs = Date.now()): string {
  const counter = Math.floor(timestampMs / 30_000);
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeUInt32BE(Math.floor(counter / 0x1_0000_0000), 0);
  counterBuffer.writeUInt32BE(counter >>> 0, 4);

  const digest = createHmac("sha1", secret).update(counterBuffer).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const code =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);

  return String(code % 1_000_000).padStart(6, "0");
}

function readString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function readNumber(value: unknown): number | null {
  const parsedValue = typeof value === "number"
    ? value
    : typeof value === "string"
      ? Number(value)
      : Number.NaN;

  return Number.isFinite(parsedValue) ? parsedValue : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function extractSpotifyEntityId(value: string, type: string): string | null {
  const normalizedValue = value.trim();
  if (!normalizedValue) {
    return null;
  }

  const uriMatch = new RegExp(`^spotify:${escapeRegex(type)}:([A-Za-z0-9_-]+)$`, "i").exec(normalizedValue);
  if (uriMatch?.[1]) {
    return uriMatch[1];
  }

  return /^[A-Za-z0-9_-]+$/.test(normalizedValue) ? normalizedValue : null;
}

function buildSpotifyPlaylistUrl(playlistId: string): string {
  return `${SPOTIFY_PUBLIC_PLAYLIST_BASE}/${encodeURIComponent(playlistId)}`;
}

function buildSpotifyPlaylistUri(playlistId: string): string {
  return `spotify:playlist:${playlistId}`;
}

function mapArtists(value: unknown): SpotifyCatalogArtist[] {
  if (!Array.isArray(value)) {
    return [{ id: null, name: "Unknown artist" }];
  }

  const artists = value
    .map((entry) => {
      if (!isRecord(entry)) {
        return null;
      }

      const profile = isRecord(entry.profile) ? entry.profile : null;
      const artistName = readString(profile?.name ?? entry.name);
      if (!artistName) {
        return null;
      }

      return {
        id: extractSpotifyEntityId(readString(entry.uri), "artist"),
        name: artistName,
      };
    })
    .filter((artist): artist is SpotifyCatalogArtist => Boolean(artist));

  return artists.length > 0 ? artists : [{ id: null, name: "Unknown artist" }];
}

function mapTrack(payload: unknown): SpotifyCatalogTrack | null {
  if (!isRecord(payload) || readString(payload.__typename) !== "Track") {
    return null;
  }

  const uri = readString(payload.uri);
  const trackId = extractSpotifyEntityId(uri, "track");
  const trackName = readString(payload.name);
  const playability = isRecord(payload.playability) ? payload.playability : null;
  if (!trackId || !trackName || playability?.playable === false) {
    return null;
  }

  const duration = isRecord(payload.duration) ? payload.duration.totalMilliseconds : payload.duration;
  const album = isRecord(payload.albumOfTrack) ? payload.albumOfTrack : null;

  return {
    id: trackId,
    name: trackName,
    artists: mapArtists(isRecord(payload.artists) ? payload.artists.items : null),
    albumId: extractSpotifyEntityId(readString(album?.uri), "album"),
    albumName: readString(album?.name) || null,
    durationMs: Math.max(0, readNumber(duration) ?? 0),
    uri,
    trackNumber: readNumber(payload.trackNumber),
    discNumber: readNumber(payload.discNumber),
  };
}

function mapPlaylistItem(entry: unknown): SpotifyCatalogPlaylistItem {
  if (!isRecord(entry) || !isRecord(entry.itemV2)) {
    return {
      addedAt: null,
      kind: "unknown",
      track: null,
    };
  }

  const wrapper = entry.itemV2;
  const wrapperType = readString(wrapper.__typename);
  const data = isRecord(wrapper.data) ? wrapper.data : null;
  const dataType = readString(data?.__typename);

  if (dataType === "Track") {
    const track = mapTrack(data);
    return {
      addedAt: null,
      kind: track ? "track" : "unknown",
      track,
    };
  }

  if (wrapperType === "LocalTrackResponseWrapper" || dataType === "LocalTrack") {
    return {
      addedAt: null,
      kind: "local",
      track: null,
    };
  }

  if (dataType === "Episode" || dataType === "Chapter" || wrapperType === "EpisodeOrChapterResponseWrapper") {
    return {
      addedAt: null,
      kind: "episode",
      track: null,
    };
  }

  return {
    addedAt: null,
    kind: "unknown",
    track: null,
  };
}

function mapPlaylistPayload(
  payload: unknown,
  expectedPlaylistId: string | null,
): SpotifyPublicPlaylistPage {
  if (!isRecord(payload)) {
    throw new SpotifyPublicPlaylistError(
      "invalid_payload",
      "Spotify public playlist payload did not contain a playlist entity.",
    );
  }

  const playlistId =
    extractSpotifyEntityId(expectedPlaylistId ?? "", "playlist") ??
    extractSpotifyEntityId(readString(payload.id), "playlist") ??
    extractSpotifyEntityId(readString(payload.uri), "playlist");
  const playlistName = readString(payload.name);
  const content = isRecord(payload.content) ? payload.content : null;

  if (!playlistId || !playlistName || !content) {
    throw new SpotifyPublicPlaylistError(
      "invalid_payload",
      "Spotify public playlist payload did not contain the expected playlist metadata.",
    );
  }

  const items = Array.isArray(content.items) ? content.items.map((entry) => mapPlaylistItem(entry)) : [];
  const totalCount = Math.max(items.length, readNumber(content.totalCount) ?? items.length);
  const pagingInfo = isRecord(content.pagingInfo) ? content.pagingInfo : null;
  const nextOffset = readNumber(pagingInfo?.nextOffset);

  return {
    playlist: {
      id: playlistId,
      name: playlistName,
      url: buildSpotifyPlaylistUrl(playlistId),
      snapshotId: null,
      tracks: items,
      total: totalCount,
      tracksAccessible: true,
    },
    nextOffset,
  };
}

function extractTextScript(html: string, id: string, code: SpotifyPublicPlaylistErrorCode, message: string): string {
  const match = SCRIPT_TEMPLATE(id).exec(html);
  const payload = match?.[1]?.trim() ?? "";
  if (!payload) {
    throw new SpotifyPublicPlaylistError(code, message);
  }

  return payload;
}

function parseBase64Json<T>(payload: string, invalidMessage: string): T {
  try {
    return JSON.parse(Buffer.from(payload, "base64").toString("utf8")) as T;
  } catch (error) {
    throw new SpotifyPublicPlaylistError(
      "invalid_payload",
      error instanceof Error ? `${invalidMessage}: ${error.message}` : invalidMessage,
    );
  }
}

export function parseSpotifyPublicPlaylistHtml(
  html: string,
  expectedPlaylistId: string | null = null,
): ParsedSpotifyPublicPlaylistPage {
  const appConfig = parseBase64Json<SpotifyPublicPageConfig>(
    extractTextScript(
      html,
      "appServerConfig",
      "missing_app_config",
      "Spotify public playlist page did not include appServerConfig.",
    ),
    "Spotify public playlist page returned an invalid appServerConfig payload",
  );
  const initialState = parseBase64Json<SpotifyPublicInitialState>(
    extractTextScript(
      html,
      "initialState",
      "missing_initial_state",
      "Spotify public playlist page did not include initialState.",
    ),
    "Spotify public playlist page returned an invalid initialState payload",
  );

  const normalizedExpectedPlaylistId = expectedPlaylistId?.trim() ?? "";
  const playlistUri = normalizedExpectedPlaylistId ? buildSpotifyPlaylistUri(normalizedExpectedPlaylistId) : "";
  const entities = isRecord(initialState.entities) && isRecord(initialState.entities.items)
    ? initialState.entities.items
    : null;
  const payload =
    (playlistUri && entities ? entities[playlistUri] : null) ??
    (entities ? Object.values(entities).find((entry) =>
      extractSpotifyEntityId(readString(isRecord(entry) ? entry.uri : null), "playlist"),
    ) : null);
  const parsedPage = mapPlaylistPayload(payload, expectedPlaylistId);
  const playlistUriValue = readString(isRecord(payload) ? payload.uri : null) || buildSpotifyPlaylistUri(parsedPage.playlist.id);
  const clientVersion = readString(appConfig.clientVersion);
  if (!clientVersion) {
    throw new SpotifyPublicPlaylistError(
      "invalid_payload",
      "Spotify public playlist page did not include a clientVersion.",
    );
  }

  return {
    clientVersion,
    serverTime: readNumber(appConfig.serverTime),
    uri: playlistUriValue,
    playlist: parsedPage.playlist,
    nextOffset: parsedPage.nextOffset,
  };
}

export class SpotifyPublicPlaylistService implements SpotifyPublicPlaylistCatalog {
  constructor(
    private readonly log: Logger,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  async getPlaylist(playlistId: string): Promise<SpotifyCatalogPlaylist | null> {
    const normalizedPlaylistId = playlistId.trim();
    if (!normalizedPlaylistId) {
      return null;
    }

    const response = await this.fetchImpl(buildSpotifyPlaylistUrl(normalizedPlaylistId), {
      headers: {
        Accept: "text/html,application/xhtml+xml",
      },
    });
    if (!response.ok) {
      throw new SpotifyPublicPlaylistError(
        "request_failed",
        `Spotify public playlist page request failed with status ${response.status}.`,
        response.status,
      );
    }

    try {
      const page = parseSpotifyPublicPlaylistHtml(await response.text(), normalizedPlaylistId);
      const webToken = await this.requestPublicWebToken(page.serverTime);
      const clientToken = await this.requestClientToken(page.clientVersion, webToken.clientId);
      return await this.loadPlaylistPages(page, webToken.accessToken, clientToken);
    } catch (error) {
      this.log.warn("Spotify public playlist fallback failed.", {
        playlistId: normalizedPlaylistId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  private async requestPublicWebToken(serverTime: number | null): Promise<{ accessToken: string; clientId: string }> {
    let lastError: SpotifyPublicPlaylistError | null = null;

    for (const secretEntry of SPOTIFY_PUBLIC_TOKEN_SECRETS) {
      const params = new URLSearchParams({
        reason: "transport",
        productType: SPOTIFY_PUBLIC_PRODUCT_TYPE,
        totp: generateTotp(secretEntry.secret, Date.now()),
        totpVer: String(secretEntry.version),
      });
      params.set(
        "totpServer",
        typeof serverTime === "number" && Number.isFinite(serverTime)
          ? generateTotp(secretEntry.secret, serverTime * 1000)
          : "unavailable",
      );

      const response = await this.fetchImpl(`${SPOTIFY_PUBLIC_TOKEN_ENDPOINT}?${params.toString()}`, {
        headers: {
          Accept: "application/json",
        },
      });
      if (!response.ok) {
        lastError = new SpotifyPublicPlaylistError(
          "token_failed",
          `Spotify public web token request failed with status ${response.status}.`,
          response.status,
        );
        continue;
      }

      let payload: SpotifyPublicTokenPayload;
      try {
        payload = await response.json() as SpotifyPublicTokenPayload;
      } catch (error) {
        throw new SpotifyPublicPlaylistError(
          "invalid_payload",
          error instanceof Error
            ? `Spotify public web token response returned invalid JSON: ${error.message}`
            : "Spotify public web token response returned invalid JSON.",
        );
      }

      const accessToken = readString(payload.accessToken);
      const clientId = readString(payload.clientId);
      if (accessToken && clientId) {
        return { accessToken, clientId };
      }
    }

    throw lastError ?? new SpotifyPublicPlaylistError(
      "token_failed",
      "Spotify public web token request did not return an access token.",
    );
  }

  private async requestClientToken(clientVersion: string, clientId: string): Promise<string> {
    const payload = JSON.stringify({
      client_data: {
        client_version: clientVersion,
        client_id: clientId,
        js_sdk_data: {
          device_brand: "unknown",
          device_model: "unknown",
          os: process.platform === "win32" ? "windows" : process.platform,
          os_version: "unknown",
          container_version: clientVersion,
          device_id: randomUUID(),
          device_type: "computer",
          platform_identifier: SPOTIFY_PUBLIC_PRODUCT_TYPE,
        },
      },
    });
    const response = await this.fetchImpl(SPOTIFY_CLIENT_TOKEN_ENDPOINT, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: payload,
    });
    if (!response.ok) {
      throw new SpotifyPublicPlaylistError(
        "client_token_failed",
        `Spotify client token request failed with status ${response.status}.`,
        response.status,
      );
    }

    let parsedPayload: SpotifyClientTokenPayload;
    try {
      parsedPayload = await response.json() as SpotifyClientTokenPayload;
    } catch (error) {
      throw new SpotifyPublicPlaylistError(
        "invalid_payload",
        error instanceof Error
          ? `Spotify client token response returned invalid JSON: ${error.message}`
          : "Spotify client token response returned invalid JSON.",
      );
    }

    const clientToken = readString(parsedPayload.granted_token?.token);
    if (!clientToken) {
      throw new SpotifyPublicPlaylistError(
        "client_token_failed",
        "Spotify client token response did not include a granted token.",
      );
    }

    return clientToken;
  }

  private async loadPlaylistPages(
    initialPage: ParsedSpotifyPublicPlaylistPage,
    accessToken: string,
    clientToken: string,
  ): Promise<SpotifyCatalogPlaylist> {
    const tracks = [...initialPage.playlist.tracks];
    let total = Math.max(initialPage.playlist.total, tracks.length);
    let nextOffset =
      initialPage.nextOffset ??
      (total > tracks.length ? tracks.length : null);
    let lastOffset = -1;

    while (typeof nextOffset === "number") {
      if (nextOffset <= lastOffset) {
        throw new SpotifyPublicPlaylistError(
          "invalid_payload",
          "Spotify public playlist pagination returned a non-increasing nextOffset.",
        );
      }

      const page = await this.queryPlaylistPage(initialPage.uri, nextOffset, accessToken, clientToken);
      tracks.push(...page.playlist.tracks);
      total = Math.max(total, page.playlist.total, tracks.length);
      lastOffset = nextOffset;
      nextOffset = page.nextOffset;
    }

    return {
      ...initialPage.playlist,
      tracks,
      total,
    };
  }

  private async queryPlaylistPage(
    playlistUri: string,
    offset: number,
    accessToken: string,
    clientToken: string,
  ): Promise<SpotifyPublicPlaylistPage> {
    const payload = JSON.stringify({
      operationName: "queryPlaylist",
      variables: {
        uri: playlistUri,
        offset,
        limit: SPOTIFY_PUBLIC_PLAYLIST_PAGE_SIZE,
      },
      extensions: {
        persistedQuery: {
          version: 1,
          sha256Hash: SPOTIFY_PUBLIC_PLAYLIST_QUERY_HASH,
        },
      },
    });
    const response = await this.fetchImpl(SPOTIFY_PUBLIC_GRAPHQL_ENDPOINT, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${accessToken}`,
        "Client-Token": clientToken,
        "Content-Type": "application/json",
      },
      body: payload,
    });
    if (!response.ok) {
      throw new SpotifyPublicPlaylistError(
        "query_failed",
        `Spotify public playlist query failed with status ${response.status}.`,
        response.status,
      );
    }

    let parsedResponse: SpotifyPublicPlaylistGraphqlResponse;
    try {
      parsedResponse = await response.json() as SpotifyPublicPlaylistGraphqlResponse;
    } catch (error) {
      throw new SpotifyPublicPlaylistError(
        "invalid_payload",
        error instanceof Error
          ? `Spotify public playlist query returned invalid JSON: ${error.message}`
          : "Spotify public playlist query returned invalid JSON.",
      );
    }

    const playlistPayload = parsedResponse.data?.playlistV2;
    if (!playlistPayload) {
      throw new SpotifyPublicPlaylistError(
        "invalid_payload",
        "Spotify public playlist query did not return playlist data.",
      );
    }

    if (readString(playlistPayload.__typename) === "NotFound") {
      throw new SpotifyPublicPlaylistError(
        "query_failed",
        "Spotify public playlist query reported that the playlist was not found.",
        404,
      );
    }

    return mapPlaylistPayload(playlistPayload, extractSpotifyEntityId(playlistUri, "playlist"));
  }
}
