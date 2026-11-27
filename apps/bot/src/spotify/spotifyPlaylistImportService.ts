import { BadRequestError, HttpError } from "../api/errors";
import type { Logger } from "../logger";
import type { PlaylistRow } from "../store/libraryStore";
import { type PlaylistSourceMetadataInput, LibraryStore } from "../store/libraryStore";
import type { TrackSummary } from "../types";
import {
  SpotifyCatalogError,
  type SpotifyCatalog,
  type SpotifyCatalogPlaylist,
  type SpotifyCatalogTrack,
} from "./spotifyCatalogService";
import type { SpotifyAuthManager } from "./spotifyAuthService";
import {
  SpotifyEmbedPlaylistError,
  type SpotifyEmbedPlaylistCatalog,
} from "./spotifyEmbedPlaylistService";
import {
  SpotifyPublicPlaylistError,
  type SpotifyPublicPlaylistCatalog,
} from "./spotifyPublicPlaylistService";

const SPOTIFY_PLAYLIST_HOSTS = new Set(["open.spotify.com"]);
const SPOTIFY_PLAYLIST_CONCURRENCY = 4;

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

type SpotifyPlaylistImportSummary = {
  totalTracks: number;
  importedTracks: number;
  appendedTracks: number;
  skippedUnsupported: number;
  skippedUnresolvable: number;
};

export type SpotifyPlaylistImportResult = {
  ok: true;
  playlist: {
    id: number;
    name: string;
    created_at: string;
  };
  created: boolean;
  summary: SpotifyPlaylistImportSummary;
  source: {
    provider: "spotify";
    playlistId: string;
    playlistUrl: string;
    snapshotId: string | null;
  };
};

export interface SpotifyPlaylistImporter {
  importPlaylist(userId: string, url: string): Promise<SpotifyPlaylistImportResult>;
}

type LavalinkSearchService = {
  searchRaw(query: string, guildId?: string | null, source?: string): Promise<unknown>;
};

type ParsedSpotifyPlaylistUrl = {
  playlistId: string;
  canonicalUrl: string;
};

type LoadedSourcePlaylist = {
  playlist: SpotifyCatalogPlaylist;
  sourceKind: "official" | "public-web" | "embed";
};

function normalizeSearchValue(value: string | null | undefined): string {
  return typeof value === "string"
    ? value
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
    : "";
}

function buildSpotifyTrackUrl(trackId: string): string {
  return `https://open.spotify.com/track/${trackId}`;
}

function buildSpotifyPlaylistUrl(playlistId: string): string {
  return `https://open.spotify.com/playlist/${playlistId}`;
}

function buildTrackSearchText(track: SpotifyCatalogTrack): string {
  const artistNames = track.artists
    .map((artist) => artist.name?.trim() ?? "")
    .filter(Boolean);

  return [track.name?.trim() ?? "", artistNames.join(" ")].filter(Boolean).join(" ").trim();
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

function extractSearchResultTracks(result: any): SearchResultTrack[] {
  if (Array.isArray(result?.tracks)) {
    return result.tracks as SearchResultTrack[];
  }

  if (result?.track) {
    return [result.track as SearchResultTrack];
  }

  if (Array.isArray(result?.data)) {
    return result.data as SearchResultTrack[];
  }

  if (result?.data && typeof result.data === "object") {
    return [result.data as SearchResultTrack];
  }

  return [];
}

function scoreResolvedTrackCandidate(candidate: TrackSummary, sourceTrack: SpotifyCatalogTrack): number {
  let score = 0;
  const normalizedCandidateTitle = normalizeSearchValue(candidate.title);
  const normalizedSourceTitle = normalizeSearchValue(sourceTrack.name);
  if (normalizedCandidateTitle && normalizedSourceTitle) {
    if (normalizedCandidateTitle === normalizedSourceTitle) {
      score += 6;
    } else if (
      normalizedCandidateTitle.includes(normalizedSourceTitle) ||
      normalizedSourceTitle.includes(normalizedCandidateTitle)
    ) {
      score += 4;
    }
  }

  const normalizedCandidateAuthor = normalizeSearchValue(candidate.author);
  const normalizedArtistNames = sourceTrack.artists
    .map((artist) => normalizeSearchValue(artist.name))
    .filter(Boolean);
  if (normalizedCandidateAuthor && normalizedArtistNames.length > 0) {
    if (normalizedArtistNames.some((artist) => normalizedCandidateAuthor.includes(artist))) {
      score += 4;
    } else if (normalizedArtistNames.some((artist) => artist.includes(normalizedCandidateAuthor))) {
      score += 2;
    }
  }

  const durationDeltaMs = Math.abs((candidate.durationMs || 0) - (sourceTrack.durationMs || 0));
  if (durationDeltaMs <= 5_000) {
    score += 3;
  } else if (durationDeltaMs <= 15_000) {
    score += 2;
  } else if (durationDeltaMs <= 30_000) {
    score += 1;
  }

  if (normalizeSearchValue(candidate.sourceName) === "youtube") {
    score += 1;
  }

  return score;
}

export function parseSpotifyPlaylistUrl(value: string): ParsedSpotifyPlaylistUrl {
  const trimmedValue = value.trim();
  if (!trimmedValue) {
    throw new BadRequestError("Enter a Spotify playlist URL.");
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmedValue);
  } catch {
    throw new BadRequestError("Enter a valid Spotify playlist URL.");
  }

  const host = parsedUrl.hostname.trim().toLowerCase();
  if (!SPOTIFY_PLAYLIST_HOSTS.has(host)) {
    throw new BadRequestError("Enter a Spotify playlist URL from open.spotify.com.");
  }

  const pathSegments = parsedUrl.pathname
    .split("/")
    .map((segment) => segment.trim())
    .filter(Boolean);

  const normalizedSegments = pathSegments[0]?.startsWith("intl-")
    ? pathSegments.slice(1)
    : pathSegments;
  const playlistIndex = normalizedSegments.indexOf("playlist");

  if (playlistIndex === -1 || !normalizedSegments[playlistIndex + 1]) {
    if (normalizedSegments.includes("track") || normalizedSegments.includes("album")) {
      throw new BadRequestError("Spotify import currently supports playlist URLs only.");
    }

    throw new BadRequestError("Enter a Spotify playlist URL.");
  }

  const playlistId = normalizedSegments[playlistIndex + 1]?.trim() ?? "";
  if (!playlistId) {
    throw new BadRequestError("Enter a Spotify playlist URL.");
  }

  return {
    playlistId,
    canonicalUrl: buildSpotifyPlaylistUrl(playlistId),
  };
}

async function mapWithConcurrency<T, TResult>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<TResult>,
): Promise<TResult[]> {
  const results = new Array<TResult>(items.length);
  let nextIndex = 0;

  const runWorker = async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await worker(items[currentIndex]!, currentIndex);
    }
  };

  const workerCount = Math.max(1, Math.min(concurrency, items.length || 1));
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

export class SpotifyPlaylistImportService implements SpotifyPlaylistImporter {
  constructor(
    private readonly spotifyCatalog: SpotifyCatalog,
    private readonly lavalink: LavalinkSearchService,
    private readonly libraryStore: LibraryStore,
    private readonly log: Logger,
    private readonly spotifyAuth: Pick<SpotifyAuthManager, "getUserAccessToken"> | null = null,
    private readonly spotifyEmbed: SpotifyEmbedPlaylistCatalog | null = null,
    private readonly spotifyPublic: SpotifyPublicPlaylistCatalog | null = null,
  ) {}

  private isUsablePlaylistSource(
    playlist: SpotifyCatalogPlaylist | null | undefined,
  ): boolean {
    if (!playlist) {
      return false;
    }

    return playlist.tracksAccessible && (playlist.total === 0 || playlist.tracks.length > 0);
  }

  private hasImportableTracks(playlist: SpotifyCatalogPlaylist | null | undefined): boolean {
    if (!playlist) {
      return false;
    }

    return playlist.tracks.some((item) => item.kind === "track" && item.track);
  }

  async importPlaylist(userId: string, url: string): Promise<SpotifyPlaylistImportResult> {
    // The public playlist page and embed readers need no Spotify app credentials,
    // so import only becomes unavailable when no reader at all is present.
    if (!this.spotifyCatalog.isConfigured() && !this.spotifyPublic && !this.spotifyEmbed) {
      throw new HttpError(503, "Spotify playlist import is not configured.");
    }

    const parsedUrl = parseSpotifyPlaylistUrl(url);
    const { playlist: sourcePlaylist, sourceKind } = await this.loadSourcePlaylist(userId, parsedUrl.playlistId);

    const importTimestamp = new Date().toISOString();
    const existingLinkedPlaylist = this.libraryStore.findLinkedPlaylist(userId, "spotify", sourcePlaylist.id);
    const hadExistingTracks = existingLinkedPlaylist
      ? this.libraryStore.getPlaylistTracks(userId, existingLinkedPlaylist.id).length > 0
      : false;

    const existingOccurrences = existingLinkedPlaylist
      ? this.libraryStore.countImportedTrackOccurrences(userId, existingLinkedPlaylist.id, "spotify", sourcePlaylist.id)
      : new Map<string, number>();
    const sourceOccurrences = new Map<string, number>();
    const tracksToResolve: SpotifyCatalogTrack[] = [];
    let skippedUnsupported = 0;
    let importableTrackCount = 0;

    for (const item of sourcePlaylist.tracks) {
      if (item.kind !== "track" || !item.track) {
        skippedUnsupported += 1;
        continue;
      }

      importableTrackCount += 1;

      const nextOccurrence = (sourceOccurrences.get(item.track.id) ?? 0) + 1;
      sourceOccurrences.set(item.track.id, nextOccurrence);

      if (nextOccurrence <= (existingOccurrences.get(item.track.id) ?? 0)) {
        continue;
      }

      tracksToResolve.push(item.track);
    }

    const resolvedTracks = await mapWithConcurrency(
      tracksToResolve,
      SPOTIFY_PLAYLIST_CONCURRENCY,
      async (track) => await this.resolvePlayableTrack(track, sourcePlaylist.id),
    );

    const resolvedEntries = tracksToResolve.map((spotifyTrack, index) => ({
      spotifyTrack,
      playableTrack: resolvedTracks[index] ?? null,
    }));
    const importedTracks = resolvedEntries.filter((entry) => entry.playableTrack).length;
    const skippedUnresolvable = resolvedEntries.length - importedTracks;

    if (!hadExistingTracks) {
      if (sourcePlaylist.total > 0 && importableTrackCount === 0) {
        throw this.toNoImportableTracksError(sourceKind);
      }

      if (importableTrackCount > 0 && importedTracks === 0) {
        throw this.toTrackResolutionError(sourceKind);
      }
    }

    const linkedPlaylist = existingLinkedPlaylist
      ? existingLinkedPlaylist
      : this.createLinkedPlaylist(userId, sourcePlaylist.name, {
          externalSource: "spotify",
          externalSourceId: sourcePlaylist.id,
          externalSourceUrl: sourcePlaylist.url,
          externalSnapshotId: sourcePlaylist.snapshotId,
        });
    const created = !existingLinkedPlaylist;

    for (const entry of resolvedEntries) {
      if (!entry.playableTrack) {
        continue;
      }

      const itemId = this.libraryStore.addTrackToPlaylist(userId, linkedPlaylist.id, entry.playableTrack, {
        externalSource: "spotify",
        externalSourcePlaylistId: sourcePlaylist.id,
        externalSourceTrackId: entry.spotifyTrack.id,
        importedAt: importTimestamp,
        addedAt: importTimestamp,
      });

      if (itemId === null) {
        throw new HttpError(404, "Linked playlist not found.");
      }
    }

    const finalPlaylist = this.refreshLinkedPlaylistMetadata(userId, linkedPlaylist, {
      externalSource: "spotify",
      externalSourceId: sourcePlaylist.id,
      externalSourceUrl: sourcePlaylist.url,
      externalSnapshotId: sourcePlaylist.snapshotId,
      lastImportedAt: importTimestamp,
    });

    return {
      ok: true,
      playlist: {
        id: finalPlaylist.id,
        name: finalPlaylist.name,
        created_at: finalPlaylist.created_at,
      },
      created,
      summary: {
        totalTracks: sourcePlaylist.total,
        importedTracks,
        appendedTracks: created ? 0 : importedTracks,
        skippedUnsupported,
        skippedUnresolvable,
      },
      source: {
        provider: "spotify",
        playlistId: sourcePlaylist.id,
        playlistUrl: sourcePlaylist.url,
        snapshotId: sourcePlaylist.snapshotId,
      },
    };
  }

  private async loadSourcePlaylist(userId: string, playlistId: string): Promise<LoadedSourcePlaylist> {
    const accessErrors: unknown[] = [];
    const linkedUserToken = this.spotifyAuth ? await this.spotifyAuth.getUserAccessToken(userId) : null;
    let fallbackMetadata: SpotifyCatalogPlaylist | null = null;
    // Without app credentials the Web API cannot be asked at all, so the public
    // readers are the only source and are always eligible.
    let sawFallbackEligibleFailure = !this.spotifyCatalog.isConfigured();

    if (this.spotifyCatalog.isConfigured()) {
      try {
        const playlist = await this.spotifyCatalog.getPlaylist(playlistId);
        if (playlist && this.isUsablePlaylistSource(playlist)) {
          return {
            playlist,
            sourceKind: "official",
          };
        }

        if (!playlist) {
          sawFallbackEligibleFailure = true;
          accessErrors.push(
            new HttpError(
              404,
              "Spotify could not access that playlist through the Web API.",
            ),
          );
        } else if (!playlist.tracksAccessible) {
          fallbackMetadata = playlist;
          sawFallbackEligibleFailure = true;
          accessErrors.push(
            new HttpError(
              404,
              "Spotify exposed that playlist's name, but not its track list to the Web API. This usually happens with certain Spotify-managed, regional, or restricted public playlists.",
            ),
          );
        } else if (playlist.total > 0 && !this.hasImportableTracks(playlist)) {
          fallbackMetadata = playlist;
          sawFallbackEligibleFailure = true;
          accessErrors.push(
            new HttpError(
              404,
              "Spotify exposed that playlist, but the Web API did not expose any playable track items for import.",
            ),
          );
        }
      } catch (error) {
        this.log.warn("Spotify playlist import failed without authentication.", {
          playlistId,
          error: error instanceof Error ? `${error.message} (status: ${error instanceof SpotifyCatalogError ? error.statusCode : 'unknown'})` : String(error),
        });
        accessErrors.push(error);
        sawFallbackEligibleFailure ||= this.isPublicFallbackEligibleError(error);
      }
    }

    if (linkedUserToken) {
      try {
        const playlist = await this.spotifyCatalog.getPlaylist(playlistId, {
          accessToken: linkedUserToken,
        });
        if (playlist && this.isUsablePlaylistSource(playlist)) {
          return {
            playlist,
            sourceKind: "official",
          };
        }

        if (!playlist) {
          sawFallbackEligibleFailure = true;
          accessErrors.push(
            new HttpError(
              404,
              "Your linked Spotify account could not access that playlist through the Web API.",
            ),
          );
        } else if (!playlist.tracksAccessible) {
          fallbackMetadata = playlist;
          sawFallbackEligibleFailure = true;
          accessErrors.push(
            new HttpError(
              404,
              "Spotify exposed that playlist's name, but not its track list to the Web API. Even your linked Spotify account could not read the playlist items.",
            ),
          );
        } else if (playlist.total > 0 && !this.hasImportableTracks(playlist)) {
          fallbackMetadata = playlist;
          sawFallbackEligibleFailure = true;
          accessErrors.push(
            new HttpError(
              404,
              "Spotify exposed that playlist, but even your linked Spotify account could not read any playable track items for import.",
            ),
          );
        }
      } catch (error) {
        this.log.warn("Spotify playlist import failed with linked user authentication.", {
          playlistId,
          error: error instanceof Error ? `${error.message} (status: ${error instanceof SpotifyCatalogError ? error.statusCode : 'unknown'})` : String(error),
        });
        accessErrors.push(error);
        sawFallbackEligibleFailure ||= this.isPublicFallbackEligibleError(error);
      }
    }

    if (this.spotifyPublic && sawFallbackEligibleFailure) {
      try {
        const publicPlaylist = await this.spotifyPublic.getPlaylist(playlistId);
        if (publicPlaylist && this.isUsablePlaylistSource(publicPlaylist)) {
          this.log.info("Spotify playlist import fell back to the public Spotify playlist page.", {
            playlistId,
          });
          return {
            playlist: this.mergePlaylistMetadata(publicPlaylist, fallbackMetadata),
            sourceKind: "public-web",
          };
        }

        accessErrors.push(
          new HttpError(
            404,
            "Spotify's public playlist page loaded, but it did not expose a usable track-list fallback either.",
          ),
        );
      } catch (error) {
        this.log.warn("Spotify playlist import fallback through the public playlist page failed.", {
          playlistId,
          error: error instanceof Error ? error.message : String(error),
        });
        accessErrors.push(error);
      }
    }

    if (this.spotifyEmbed && sawFallbackEligibleFailure) {
      try {
        const embedPlaylist = await this.spotifyEmbed.getPlaylist(playlistId);
        if (embedPlaylist && this.isUsablePlaylistSource(embedPlaylist)) {
          this.log.info("Spotify playlist import fell back to the public embed page.", {
            playlistId,
          });
          return {
            playlist: this.mergePlaylistMetadata(embedPlaylist, fallbackMetadata),
            sourceKind: "embed",
          };
        }

        accessErrors.push(
          new HttpError(
            404,
            "Spotify's Web API would not expose that playlist's track list, and Spotify's public embed page did not expose a usable fallback either.",
          ),
        );
      } catch (error) {
        this.log.warn("Spotify playlist import fallback through the public embed page failed.", {
          playlistId,
          error: error instanceof Error ? error.message : String(error),
        });
        accessErrors.push(error);
      }
    }

    throw this.toPlaylistAccessError(accessErrors);
  }

  private createLinkedPlaylist(
    userId: string,
    preferredName: string,
    source: PlaylistSourceMetadataInput,
  ): PlaylistRow {
    const playlistName = this.libraryStore.resolveImportedPlaylistName(userId, preferredName, "Spotify");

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

  private refreshLinkedPlaylistMetadata(
    userId: string,
    playlist: PlaylistRow,
    source: PlaylistSourceMetadataInput,
  ): PlaylistRow {
    const updated = this.libraryStore.updatePlaylistSourceMetadata(userId, playlist.id, source);
    if (!updated) {
      throw new HttpError(404, "Linked playlist not found.");
    }

    return updated;
  }

  private mergePlaylistMetadata(
    playlist: SpotifyCatalogPlaylist,
    metadata: SpotifyCatalogPlaylist | null,
  ): SpotifyCatalogPlaylist {
    if (!metadata) {
      return playlist;
    }

    return {
      ...playlist,
      name: metadata.name || playlist.name,
      url: metadata.url || playlist.url,
      snapshotId: metadata.snapshotId ?? playlist.snapshotId,
      total: Math.max(playlist.total, metadata.total),
    };
  }

  private async resolvePlayableTrack(
    track: SpotifyCatalogTrack,
    playlistId: string,
  ): Promise<TrackSummary | null> {
    const attemptQueries = [
      buildSpotifyTrackUrl(track.id),
      `ytmsearch:${buildTrackSearchText(track)}`,
      `ytsearch:${buildTrackSearchText(track)}`,
    ].filter((query, index, queries) => Boolean(query) && queries.indexOf(query) === index);

    try {
      for (const query of attemptQueries) {
        const result = await this.lavalink.searchRaw(query, undefined, "spotify-import");
        const resolvedTrack = extractSearchResultTracks(result)
          .map((rawTrack) => summarizeRawTrack(rawTrack))
          .filter((candidate) => candidate.encodedTrack)
          .sort((left, right) => scoreResolvedTrackCandidate(right, track) - scoreResolvedTrackCandidate(left, track))[0];

        if (resolvedTrack) {
          return resolvedTrack;
        }
      }

      this.log.warn("Spotify playlist track did not resolve through any import search strategy.", {
        playlistId,
        trackId: track.id,
        fallbackQuery: buildTrackSearchText(track),
      });
      return null;
    } catch (error) {
      this.log.warn("Spotify playlist track failed to resolve through Lavalink and was skipped.", {
        playlistId,
        trackId: track.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private toNoImportableTracksError(sourceKind: LoadedSourcePlaylist["sourceKind"]): HttpError {
    if (sourceKind === "public-web") {
      return new HttpError(
        404,
        "Spotify's public playlist page loaded, but it did not expose any playable tracks that this bot can import.",
      );
    }

    if (sourceKind === "embed") {
      return new HttpError(
        404,
        "Spotify's public embed page loaded, but it did not expose any playable tracks that this bot can import.",
      );
    }

    return new HttpError(
      404,
      "Spotify exposed that playlist, but the available Spotify data did not include any playable tracks to import.",
    );
  }

  private toTrackResolutionError(sourceKind: LoadedSourcePlaylist["sourceKind"]): HttpError {
    if (sourceKind === "public-web") {
      return new HttpError(
        422,
        "Spotify exposed this public playlist through its public playlist page, but none of its tracks could be resolved for playback.",
      );
    }

    if (sourceKind === "embed") {
      return new HttpError(
        422,
        "Spotify exposed this public playlist through its embed page, but none of its tracks could be resolved for playback.",
      );
    }

    return new HttpError(
      422,
      "Spotify exposed that playlist, but none of its tracks could be resolved for playback.",
    );
  }

  private toPlaylistAccessError(errors: unknown[]): HttpError {
    const publicPlaylistError = errors.find((error): error is SpotifyPublicPlaylistError =>
      error instanceof SpotifyPublicPlaylistError,
    );
    if (publicPlaylistError) {
      return publicPlaylistError.code === "missing_initial_state" ||
        publicPlaylistError.code === "missing_app_config" ||
        publicPlaylistError.code === "invalid_payload" ||
        publicPlaylistError.code === "request_failed" ||
        publicPlaylistError.statusCode === 403 ||
        publicPlaylistError.statusCode === 404
        ? new HttpError(
            404,
            "Spotify's Web API would not expose that playlist's track list, and Spotify's public playlist page did not expose a usable full-playlist fallback either. Spotify's embed page also did not expose a usable fallback. This playlist may be personalized, restricted, or unavailable in your market.",
          )
        : new HttpError(
            502,
            "Spotify's public playlist-page fallback failed while trying to import that playlist.",
          );
    }

    const embedError = errors.find((error): error is SpotifyEmbedPlaylistError =>
      error instanceof SpotifyEmbedPlaylistError,
    );
    if (embedError) {
      return embedError.code === "missing_next_data" ||
        embedError.code === "missing_track_list" ||
        embedError.code === "invalid_payload" ||
        embedError.statusCode === 403 ||
        embedError.statusCode === 404
        ? new HttpError(
            404,
            "Spotify's Web API would not expose that playlist's track list, and Spotify's public embed page did not expose a usable fallback either. This playlist may be personalized, restricted, or unavailable in your market.",
          )
        : new HttpError(
            502,
            "Spotify's public embed fallback failed while trying to import that playlist.",
          );
    }

    const explicitTrackAccessError = errors.find((error): error is HttpError =>
      error instanceof HttpError &&
      (
        /track list to the Web API/i.test(error.message) ||
        /public playlist page/i.test(error.message) ||
        /public embed page/i.test(error.message) ||
        /playable track items/i.test(error.message)
      ),
    );
    if (explicitTrackAccessError) {
      return explicitTrackAccessError;
    }

    const catalogErrors = errors.filter((error): error is SpotifyCatalogError => error instanceof SpotifyCatalogError);
    if (catalogErrors.some((error) => error.statusCode === 401)) {
      return new HttpError(401, "Your linked Spotify login expired. Reconnect Spotify and try the import again.");
    }

    if (catalogErrors.some((error) => error.statusCode === 403 || error.statusCode === 404) || errors.length === 0) {
      return new HttpError(
        404,
        "Spotify could not access that playlist. Linked Spotify login can import playlists you own or collaborate on. Other imports still depend on what Spotify exposes to the Web API, so private, personalized, unavailable, or third-party editorial playlists may fail.",
      );
    }

    const firstError = errors[0];
    if (firstError instanceof HttpError) {
      return firstError;
    }

    if (firstError instanceof Error) {
      return new HttpError(502, firstError.message);
    }

    return new HttpError(502, "Spotify playlist import failed.");
  }

  private isPublicFallbackEligibleError(error: unknown): boolean {
    if (error instanceof HttpError) {
      return /Web API/i.test(error.message);
    }

    return error instanceof SpotifyCatalogError && (error.statusCode === 403 || error.statusCode === 404);
  }
}
