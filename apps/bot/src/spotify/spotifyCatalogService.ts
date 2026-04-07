import type { RuntimeConfig } from "../config";
import type { Logger } from "../logger";

const SPOTIFY_TOKEN_ENDPOINT = "https://accounts.spotify.com/api/token";
const SPOTIFY_API_BASE = "https://api.spotify.com/v1";
const SPOTIFY_MARKET = "US";
const TOKEN_REFRESH_BUFFER_MS = 60_000;

export type SpotifyCatalogArtist = {
  id: string | null;
  name: string;
};

export type SpotifyCatalogTrack = {
  id: string;
  name: string;
  artists: SpotifyCatalogArtist[];
  albumId: string | null;
  albumName: string | null;
  durationMs: number;
  uri: string;
  trackNumber: number | null;
  discNumber: number | null;
};

export type SpotifyCatalogAlbum = {
  id: string;
  name: string;
  tracks: SpotifyCatalogTrack[];
};

export type SpotifyArtistAlbum = {
  id: string;
  name: string;
};

export interface SpotifyCatalog {
  isConfigured(): boolean;
  searchTracks(query: string, limit?: number): Promise<SpotifyCatalogTrack[]>;
  getTrack(trackId: string): Promise<SpotifyCatalogTrack | null>;
  getAlbum(albumId: string): Promise<SpotifyCatalogAlbum | null>;
  getArtistAlbums(artistId: string, limit?: number): Promise<SpotifyArtistAlbum[]>;
}

type FetchLike = typeof fetch;

type SpotifyTokenPayload = {
  access_token?: string;
  expires_in?: number;
};

type SpotifyTrackPayload = {
  id?: string;
  name?: string;
  uri?: string;
  duration_ms?: number;
  track_number?: number;
  disc_number?: number;
  artists?: Array<{
    id?: string;
    name?: string;
  }>;
  album?: {
    id?: string;
    name?: string;
  };
};

type SpotifyAlbumPayload = {
  id?: string;
  name?: string;
  tracks?: {
    items?: SpotifyTrackPayload[];
  };
};

type SpotifyArtistAlbumsPayload = {
  items?: Array<{
    id?: string;
    name?: string;
  }>;
};

type SpotifySearchPayload = {
  tracks?: {
    items?: SpotifyTrackPayload[];
  };
};

function mapArtists(artists: SpotifyTrackPayload["artists"]): SpotifyCatalogArtist[] {
  return (artists ?? [])
    .map((artist) => ({
      id: typeof artist.id === "string" && artist.id.trim() ? artist.id : null,
      name: typeof artist.name === "string" && artist.name.trim() ? artist.name.trim() : "Unknown artist",
    }))
    .filter((artist) => artist.name);
}

function mapTrack(
  track: SpotifyTrackPayload,
  albumContext?: {
    id?: string;
    name?: string;
  },
): SpotifyCatalogTrack | null {
  const id = typeof track.id === "string" ? track.id.trim() : "";
  const name = typeof track.name === "string" ? track.name.trim() : "";
  const uri = typeof track.uri === "string" ? track.uri.trim() : "";

  if (!id || !name || !uri) {
    return null;
  }

  return {
    id,
    name,
    artists: mapArtists(track.artists),
    albumId: typeof (track.album?.id ?? albumContext?.id) === "string" ? (track.album?.id ?? albumContext?.id ?? "").trim() || null : null,
    albumName:
      typeof (track.album?.name ?? albumContext?.name) === "string"
        ? (track.album?.name ?? albumContext?.name ?? "").trim() || null
        : null,
    durationMs: Number(track.duration_ms ?? 0),
    uri,
    trackNumber: Number.isFinite(track.track_number) ? Number(track.track_number) : null,
    discNumber: Number.isFinite(track.disc_number) ? Number(track.disc_number) : null,
  };
}

export class SpotifyCatalogService implements SpotifyCatalog {
  private accessToken: {
    token: string;
    expiresAt: number;
  } | null = null;

  constructor(
    private readonly config: RuntimeConfig,
    private readonly log: Logger,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.config.spotifyClientId && this.config.spotifyClientSecret);
  }

  async searchTracks(query: string, limit = 10): Promise<SpotifyCatalogTrack[]> {
    const normalizedQuery = query.trim();
    if (!normalizedQuery || !this.isConfigured()) {
      return [];
    }

    const params = new URLSearchParams({
      q: normalizedQuery,
      type: "track",
      limit: String(Math.max(1, Math.min(50, Math.round(limit)))),
      market: SPOTIFY_MARKET,
    });
    const payload = await this.fetchApiJson<SpotifySearchPayload>(`/search?${params.toString()}`);
    if (!payload) {
      return [];
    }

    return (payload.tracks?.items ?? []).map((track) => mapTrack(track)).filter(Boolean) as SpotifyCatalogTrack[];
  }

  async getTrack(trackId: string): Promise<SpotifyCatalogTrack | null> {
    const normalizedTrackId = trackId.trim();
    if (!normalizedTrackId || !this.isConfigured()) {
      return null;
    }

    const params = new URLSearchParams({ market: SPOTIFY_MARKET });
    const payload = await this.fetchApiJson<SpotifyTrackPayload>(
      `/tracks/${encodeURIComponent(normalizedTrackId)}?${params.toString()}`,
      { nullOnNotFound: true },
    );

    if (!payload) {
      return null;
    }

    return mapTrack(payload);
  }

  async getAlbum(albumId: string): Promise<SpotifyCatalogAlbum | null> {
    const normalizedAlbumId = albumId.trim();
    if (!normalizedAlbumId || !this.isConfigured()) {
      return null;
    }

    const params = new URLSearchParams({ market: SPOTIFY_MARKET });
    const payload = await this.fetchApiJson<SpotifyAlbumPayload>(
      `/albums/${encodeURIComponent(normalizedAlbumId)}?${params.toString()}`,
      { nullOnNotFound: true },
    );

    if (!payload?.id || !payload.name) {
      return null;
    }

    return {
      id: payload.id,
      name: payload.name,
      tracks: (payload.tracks?.items ?? [])
        .map((track) =>
          mapTrack(track, {
            id: payload.id,
            name: payload.name,
          }),
        )
        .filter(Boolean) as SpotifyCatalogTrack[],
    };
  }

  async getArtistAlbums(artistId: string, limit = 8): Promise<SpotifyArtistAlbum[]> {
    const normalizedArtistId = artistId.trim();
    if (!normalizedArtistId || !this.isConfigured()) {
      return [];
    }

    const params = new URLSearchParams({
      market: SPOTIFY_MARKET,
      include_groups: "album,single",
      limit: String(Math.max(1, Math.min(20, Math.round(limit)))),
    });
    const payload = await this.fetchApiJson<SpotifyArtistAlbumsPayload>(
      `/artists/${encodeURIComponent(normalizedArtistId)}/albums?${params.toString()}`,
    );
    if (!payload) {
      return [];
    }

    const seen = new Set<string>();
    return (payload.items ?? [])
      .map((album) => ({
        id: typeof album.id === "string" ? album.id.trim() : "",
        name: typeof album.name === "string" ? album.name.trim() : "",
      }))
      .filter((album) => {
        if (!album.id || seen.has(album.id)) {
          return false;
        }

        seen.add(album.id);
        return true;
      });
  }

  private async getAccessToken(): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error("Spotify catalog service is not configured.");
    }

    if (this.accessToken && Date.now() < this.accessToken.expiresAt - TOKEN_REFRESH_BUFFER_MS) {
      return this.accessToken.token;
    }

    const credentials = Buffer.from(
      `${this.config.spotifyClientId}:${this.config.spotifyClientSecret}`,
      "utf8",
    ).toString("base64");
    const response = await this.fetchImpl(SPOTIFY_TOKEN_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });

    if (!response.ok) {
      throw new Error(`Spotify token request failed with status ${response.status}.`);
    }

    const payload = (await response.json()) as SpotifyTokenPayload;
    const token = typeof payload.access_token === "string" ? payload.access_token.trim() : "";
    if (!token) {
      throw new Error("Spotify token response did not include an access token.");
    }

    const expiresInMs = Math.max(60_000, Number(payload.expires_in ?? 3_600) * 1_000);
    this.accessToken = {
      token,
      expiresAt: Date.now() + expiresInMs,
    };

    return token;
  }

  private async fetchApiJson<T>(
    path: string,
    options: {
      nullOnNotFound?: boolean;
    } = {},
  ): Promise<T | null> {
    const token = await this.getAccessToken();
    const response = await this.fetchImpl(`${SPOTIFY_API_BASE}${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (response.status === 404 && options.nullOnNotFound) {
      return null;
    }

    if (!response.ok) {
      throw new Error(`Spotify API request failed with status ${response.status} for ${path}.`);
    }

    try {
      return (await response.json()) as T;
    } catch (error) {
      this.log.warn("Spotify API returned a non-JSON response.", {
        path,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }
}
