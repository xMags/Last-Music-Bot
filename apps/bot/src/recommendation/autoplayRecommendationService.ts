import path from "node:path";

import type { RuntimeConfig } from "../config";
import type { Logger } from "../logger";
import { LavalinkService } from "../lavalink/lavalinkService";
import type { SpotifyCatalog, SpotifyCatalogAlbum, SpotifyCatalogTrack } from "../spotify/spotifyCatalogService";
import {
  LibraryStore,
  buildRecommendationTrackKey,
  extractPrimaryArtist,
  normalizeRecommendationTitle,
  normalizeRecommendationValue,
  type RecommendationArtistAffinity,
  type RecommendationTrackAffinity,
  type RecommendationTrackTransition,
  type TrackVectorDocument,
} from "../store/libraryStore";
import type { QueueActor, TrackSummary } from "../types";
import { PersistentBruteForceAnnIndex } from "./annIndex";

const DEFAULT_TAIL_COUNT = 3;
const SESSION_CONTEXT_LIMIT = 5;
const SPOTIFY_SEARCH_LIMIT = 8;
const SPOTIFY_ARTIST_ALBUM_LIMIT = 4;
const SPOTIFY_ARTIST_ALBUM_TRACK_ROUNDS = 2;
const SPOTIFY_TRACK_URI_PATTERN = /(?:https?:\/\/)?open\.spotify\.com\/(?:intl-[^/]+\/)?track\/([A-Za-z0-9]+)(?:[/?].*)?$/i;

type CandidateSource =
  | "session"
  | "requester"
  | "transition"
  | "guild"
  | "spotify"
  | "ann";

type CandidateDraft = {
  key: string;
  track: TrackSummary | null;
  spotifyTrack: SpotifyCatalogTrack | null;
  normalizedTitle: string;
  normalizedAuthor: string;
  primaryArtist: string;
  albumName: string | null;
  sourceWeights: Partial<Record<CandidateSource, number>>;
  reasons: Set<string>;
  score: number;
};

type RecommendationMaps = {
  userTrackAffinity: Map<string, RecommendationTrackAffinity>;
  userArtistAffinity: Map<string, RecommendationArtistAffinity>;
  guildTrackAffinity: Map<string, RecommendationTrackAffinity>;
  trackTransitions: Map<string, RecommendationTrackTransition>;
  artistTransitionWeights: Map<string, number>;
  rejectByTrackKey: Map<string, number>;
  rejectByTitle: Map<string, number>;
  rejectByArtist: Map<string, number>;
  recentUserTrackKeys: Set<string>;
  recentGuildTrackKeys: Set<string>;
  trackVectors: Map<string, TrackVectorDocument>;
};

type RecommendationContext = {
  guildId: string;
  requester: QueueActor;
  seedTrack: TrackSummary;
  seedTrackKey: string;
  seedTrackId: string | null;
  seedPrimaryArtist: string;
  seedAlbumName: string | null;
  currentTrack: TrackSummary | null;
  manualQueue: TrackSummary[];
  existingAutoplayQueue: TrackSummary[];
  sessionTracks: TrackSummary[];
  blockedTracks: TrackSummary[];
  blockedKeys: Set<string>;
  maps: RecommendationMaps;
};

export type AutoplayRecommendationRequest = {
  guildId: string;
  requester: QueueActor;
  seedTrack: TrackSummary;
  currentTrack: TrackSummary | null;
  manualQueue: TrackSummary[];
  existingAutoplayQueue: TrackSummary[];
  recentTracks: TrackSummary[];
  recentAcceptedAutoplayTracks: TrackSummary[];
  sessionTrackKeys: Set<string>;
  targetCount?: number;
};

function normalizeSearchTerm(value: string | null | undefined): string {
  if (typeof value !== "string") {
    return "";
  }

  return value
    .replace(/\[[^\]]*]/g, " ")
    .replace(/\([^\)]*\)/g, " ")
    .replace(/^(?:the\s+)?making\s+of\s+/i, "")
    .replace(/^introduction\s+by\s+/i, "")
    .replace(
      /\b(?:remaster(?:ed)?(?:\s+\d{4})?|live|version|edit|mono|stereo|karaoke|instrumental|deluxe|explicit|clean|acoustic|solo|remix|flip|mix)\b/gi,
      " ",
    )
    .replace(/[|/:;,_\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildSearchQuery(title: string | null | undefined, artist: string | null | undefined): string {
  return [normalizeSearchTerm(title), normalizeSearchTerm(artist)].filter(Boolean).join(" ").trim();
}

function cloneTrack(track: TrackSummary): TrackSummary {
  return {
    ...track,
    requestedByUserId: track.requestedByUserId ?? null,
    requestedByUsername: track.requestedByUsername ?? null,
    requestedByAvatar: track.requestedByAvatar ?? null,
    queueSource: track.queueSource ?? null,
    autoplaySeedTrackId: track.autoplaySeedTrackId ?? null,
    recommendationReasons: track.recommendationReasons ?? [],
  };
}

function buildSpotifyTrackUrl(trackId: string): string {
  return `https://open.spotify.com/track/${trackId}`;
}

function extractSpotifyTrackId(track: TrackSummary | null | undefined): string | null {
  if (!track) {
    return null;
  }

  const uriMatch = track.uri?.match(SPOTIFY_TRACK_URI_PATTERN);
  if (uriMatch?.[1]) {
    return uriMatch[1];
  }

  if (normalizeRecommendationValue(track.sourceName) === "spotify") {
    const identifier = normalizeRecommendationValue(track.identifier);
    return identifier || null;
  }

  return null;
}

function summarizeRawTrack(track: any): TrackSummary {
  const info = track?.info ?? track ?? {};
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

function extractSearchResultTracks(result: any): any[] {
  if (Array.isArray(result?.tracks)) {
    return result.tracks;
  }

  if (result?.track) {
    return [result.track];
  }

  if (Array.isArray(result?.data)) {
    return result.data;
  }

  if (result?.data && typeof result.data === "object") {
    return [result.data];
  }

  return [];
}

function buildIdentityKey(track: TrackSummary | null | undefined): string | null {
  if (!track) {
    return null;
  }

  const sourceName = normalizeRecommendationValue(track.sourceName) || "unknown";
  const identifier = normalizeRecommendationValue(track.identifier);
  if (identifier) {
    return `${sourceName}:${identifier}`;
  }

  const uri = normalizeRecommendationValue(track.uri);
  if (uri) {
    return `uri:${uri}`;
  }

  return buildMetadataKey(track);
}

function buildMetadataKey(track: TrackSummary | null | undefined): string | null {
  if (!track) {
    return null;
  }

  const title = normalizeRecommendationValue(track.title);
  const author = normalizeRecommendationValue(track.author);
  if (!title || !author) {
    return null;
  }

  return `meta:${title}|${author}|${Math.max(0, Math.round(track.durationMs || 0))}`;
}

function buildLooseKey(track: TrackSummary | null | undefined): string | null {
  if (!track) {
    return null;
  }

  const title = normalizeRecommendationTitle(track.title);
  const author = normalizeRecommendationTitle(track.author);
  if (!title || !author) {
    return null;
  }

  return `loose:${title}|${author}`;
}

function buildSongTitleKey(track: TrackSummary | null | undefined): string | null {
  if (!track) {
    return null;
  }

  const title = normalizeRecommendationTitle(track.title);
  return title ? `song:${title}` : null;
}

function collectAutoplayKeys(track: TrackSummary | null | undefined): string[] {
  const keys = new Set<string>();
  const identityKey = buildIdentityKey(track);
  const metadataKey = buildMetadataKey(track);
  const looseKey = buildLooseKey(track);
  const songTitleKey = buildSongTitleKey(track);

  if (identityKey) {
    keys.add(identityKey);
  }
  if (metadataKey) {
    keys.add(metadataKey);
  }
  if (looseKey) {
    keys.add(looseKey);
  }
  if (songTitleKey) {
    keys.add(songTitleKey);
  }

  return [...keys];
}

function provisionalSpotifyTrack(candidate: SpotifyCatalogTrack): TrackSummary {
  return {
    encodedTrack: "",
    identifier: candidate.id,
    title: candidate.name,
    author: candidate.artists.map((artist) => artist.name).join(", ") || "Unknown artist",
    durationMs: candidate.durationMs,
    uri: buildSpotifyTrackUrl(candidate.id),
    artworkUrl: null,
    sourceName: "spotify",
    isStream: false,
  };
}

function dedupeTracks(tracks: TrackSummary[]): TrackSummary[] {
  const seen = new Set<string>();
  const results: TrackSummary[] = [];

  for (const track of tracks) {
    const key = buildRecommendationTrackKey(track);
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    results.push(track);
  }

  return results;
}

function cosineSimilarity(left: number[], right: number[]): number {
  const dimension = Math.max(left.length, right.length);
  if (!dimension) {
    return 0;
  }

  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  for (let index = 0; index < dimension; index += 1) {
    const leftValue = left[index] ?? 0;
    const rightValue = right[index] ?? 0;
    dot += leftValue * rightValue;
    leftMagnitude += leftValue * leftValue;
    rightMagnitude += rightValue * rightValue;
  }

  if (leftMagnitude <= 0 || rightMagnitude <= 0) {
    return 0;
  }

  return dot / (Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude));
}

export class AutoplayRecommendationService {
  private readonly annIndex: PersistentBruteForceAnnIndex;

  constructor(
    private readonly libraryStore: LibraryStore,
    private readonly spotifyCatalog: SpotifyCatalog,
    private readonly lavalink: LavalinkService,
    config: RuntimeConfig,
    private readonly log: Logger,
  ) {
    this.annIndex = new PersistentBruteForceAnnIndex(
      path.resolve(path.dirname(config.librarySqlitePath), "recommendation-track-index.json"),
    );
  }

  async recommendTail(request: AutoplayRecommendationRequest): Promise<TrackSummary[]> {
    const targetCount = Math.max(1, Math.min(5, Math.round(request.targetCount ?? DEFAULT_TAIL_COUNT)));
    const maps = this.buildRecommendationMaps(request.requester.userId, request.guildId);
    this.syncTrackIndex(maps.trackVectors);
    const seedTrackKey = buildRecommendationTrackKey(request.seedTrack);
    const seedTrackVector = maps.trackVectors.get(seedTrackKey) ?? null;
    const context = this.buildContext(request, maps, seedTrackKey, seedTrackVector?.albumName ?? null);
    const candidates = await this.buildCandidateDrafts(context);
    const ranked = this.rankCandidates(candidates, context);
    const slate = this.buildBalancedSlate(ranked, context, targetCount * 3);

    const recommendations: TrackSummary[] = [];
    for (const candidate of slate) {
      if (recommendations.length >= targetCount) {
        break;
      }

      const resolved = await this.resolvePlayableCandidate(candidate, context);
      if (!resolved || !this.isFreshCandidate(resolved, context, recommendations)) {
        continue;
      }

      recommendations.push(resolved);
    }

    if (recommendations.length >= targetCount) {
      return recommendations;
    }

    for (const candidate of ranked) {
      if (recommendations.length >= targetCount) {
        break;
      }

      if (slate.includes(candidate)) {
        continue;
      }

      const resolved = await this.resolvePlayableCandidate(candidate, context);
      if (!resolved || !this.isFreshCandidate(resolved, context, recommendations)) {
        continue;
      }

      recommendations.push(resolved);
    }

    return recommendations;
  }

  private buildContext(
    request: AutoplayRecommendationRequest,
    maps: RecommendationMaps,
    seedTrackKey: string,
    seedAlbumName: string | null,
  ): RecommendationContext {
    const sessionTracks = dedupeTracks(
      [
        ...request.manualQueue.slice(-3),
        ...request.existingAutoplayQueue.slice(-2),
        ...request.recentAcceptedAutoplayTracks.slice(-3),
        ...request.recentTracks.slice(-SESSION_CONTEXT_LIMIT),
        request.currentTrack,
        request.seedTrack,
      ].filter(Boolean) as TrackSummary[],
    );
    const blockedTracks = [
      request.seedTrack,
      request.currentTrack,
      ...request.manualQueue,
      ...request.existingAutoplayQueue,
    ].filter(Boolean) as TrackSummary[];
    const blockedKeys = new Set<string>(request.sessionTrackKeys);
    for (const track of blockedTracks) {
      for (const key of collectAutoplayKeys(track)) {
        blockedKeys.add(key);
      }
    }

    return {
      guildId: request.guildId,
      requester: request.requester,
      seedTrack: request.seedTrack,
      seedTrackKey,
      seedTrackId: request.seedTrack.identifier ?? request.seedTrack.uri ?? null,
      seedPrimaryArtist: extractPrimaryArtist(request.seedTrack.author),
      seedAlbumName,
      currentTrack: request.currentTrack,
      manualQueue: request.manualQueue.map(cloneTrack),
      existingAutoplayQueue: request.existingAutoplayQueue.map(cloneTrack),
      sessionTracks,
      blockedTracks,
      blockedKeys,
      maps,
    };
  }

  private buildRecommendationMaps(userId: string, guildId: string): RecommendationMaps {
    const userTrackAffinity = new Map(
      this.libraryStore.getTopUserTrackAffinities(userId, 40).map((entry) => [entry.trackKey, entry] as const),
    );
    const userArtistAffinity = new Map(
      this.libraryStore.getTopUserArtistAffinities(userId, 20).map((entry) => [entry.artistKey, entry] as const),
    );
    const guildTrackAffinity = new Map(
      this.libraryStore.getTopGuildTrackAffinities(guildId, 30).map((entry) => [entry.trackKey, entry] as const),
    );
    const rejectByTrackKey = new Map<string, number>();
    const rejectByTitle = new Map<string, number>();
    const rejectByArtist = new Map<string, number>();
    for (const entry of this.libraryStore.getAutoplayRejectMemory(userId, guildId, 250)) {
      rejectByTrackKey.set(entry.trackKey, Math.max(rejectByTrackKey.get(entry.trackKey) ?? 0, entry.rejectCount));
      rejectByTitle.set(
        entry.normalizedTitle,
        Math.max(rejectByTitle.get(entry.normalizedTitle) ?? 0, entry.rejectCount),
      );
      rejectByArtist.set(
        entry.primaryArtist,
        Math.max(rejectByArtist.get(entry.primaryArtist) ?? 0, entry.rejectCount),
      );
    }

    const recentUserTrackKeys = new Set(
      this.libraryStore
        .getRecentRecommendationEvents({
          userId,
          limit: 100,
          types: ["play_start", "play_complete", "autoplay_accept", "queue_add_autoplay"],
        })
        .map((entry) => entry.track_key),
    );
    const recentGuildTrackKeys = new Set(
      this.libraryStore
        .getRecentRecommendationEvents({
          guildId,
          limit: 100,
          types: ["play_start", "play_complete", "autoplay_accept", "queue_add_autoplay"],
        })
        .map((entry) => entry.track_key),
    );

    const trackVectors = new Map(
      this.libraryStore.listTrackVectors(2_000).map((entry) => [entry.trackKey, entry] as const),
    );

    return {
      userTrackAffinity,
      userArtistAffinity,
      guildTrackAffinity,
      trackTransitions: new Map(),
      artistTransitionWeights: new Map(),
      rejectByTrackKey,
      rejectByTitle,
      rejectByArtist,
      recentUserTrackKeys,
      recentGuildTrackKeys,
      trackVectors,
    };
  }

  private syncTrackIndex(trackVectors: Map<string, TrackVectorDocument>): void {
    for (const document of trackVectors.values()) {
      if (!document.vector.length) {
        continue;
      }

      this.annIndex.upsert({
        key: document.trackKey,
        track: document.track,
        vector: document.vector,
        normalizedTitle: document.normalizedTitle,
        primaryArtist: document.primaryArtist,
        albumName: document.albumName,
        updatedAt: document.updatedAt,
      });
    }
  }

  private async buildCandidateDrafts(context: RecommendationContext): Promise<CandidateDraft[]> {
    const candidates = new Map<string, CandidateDraft>();
    const userId = context.requester.userId;

    for (const sessionTrack of context.sessionTracks) {
      this.registerTrackCandidate(candidates, sessionTrack, "session", 1.9, "Session flow");

      const transitions = this.libraryStore.getTrackTransitions({
        fromTrackKey: buildRecommendationTrackKey(sessionTrack),
        userId,
        guildId: context.guildId,
        limit: 10,
      });
      for (const transition of transitions) {
        context.maps.trackTransitions.set(transition.trackKey, transition);
        if (transition.track) {
          this.registerTrackCandidate(
            candidates,
            transition.track,
            "transition",
            2.1 + Math.max(0, transition.weight) * 0.1,
            "Smooth handoff",
          );
        }
      }

      const artistTransitions = this.libraryStore.getArtistTransitions({
        fromArtistKey: extractPrimaryArtist(sessionTrack.author),
        userId,
        guildId: context.guildId,
        limit: 10,
      });
      for (const transition of artistTransitions) {
        const nextValue = Math.max(context.maps.artistTransitionWeights.get(transition.artistKey) ?? 0, transition.weight);
        context.maps.artistTransitionWeights.set(transition.artistKey, nextValue);
      }
    }

    for (const affinity of context.maps.userTrackAffinity.values()) {
      if (affinity.track) {
        this.registerTrackCandidate(candidates, affinity.track, "requester", 1.6 + Math.max(0, affinity.score) * 0.08, "Your taste");
      }
    }

    for (const entry of this.libraryStore.getLikedTracks(userId).slice(0, 24)) {
      this.registerTrackCandidate(candidates, entry.track, "requester", 1.8, "Liked before");
    }

    for (const entry of this.libraryStore.getTopTracks(userId, 18)) {
      this.registerTrackCandidate(candidates, entry.track, "requester", 1.5 + entry.playCount * 0.1, "Repeat favorite");
    }

    for (const entry of this.libraryStore.getRecentUniqueHistory(userId, 18)) {
      this.registerTrackCandidate(candidates, entry.track, "requester", 1.1, "Recently finished");
    }

    for (const entry of this.libraryStore.getRediscoverTracks(userId, 12)) {
      this.registerTrackCandidate(candidates, entry.track, "requester", 1.4, "Rediscover");
    }

    for (const entry of this.libraryStore.getAllPlaylistTracks(userId, 28)) {
      this.registerTrackCandidate(candidates, entry.track, "requester", 1.35, "From playlists");
    }

    for (const affinity of context.maps.guildTrackAffinity.values()) {
      if (affinity.track) {
        this.registerTrackCandidate(candidates, affinity.track, "guild", 1.2 + Math.max(0, affinity.score) * 0.05, "Guild favorite");
      }
    }

    for (const entry of this.libraryStore.getServerTrending(userId, context.guildId, 18)) {
      this.registerTrackCandidate(candidates, entry.track, "guild", 1.0 + entry.playCount * 0.08, "Trending here");
    }

    for (const document of this.getAnnNeighbors(context)) {
      this.registerTrackCandidate(candidates, document.track, "ann", 1.0, "Taste vector");
    }

    if (this.spotifyCatalog.isConfigured()) {
      const spotifyCandidates = await this.buildSpotifyCandidates(context);
      for (const candidate of spotifyCandidates) {
        this.registerSpotifyCandidate(candidates, candidate, "spotify", 1.25, "Spotify neighbor");
      }
    }

    return [...candidates.values()].filter((candidate) => this.isFreshDraft(candidate, context));
  }

  private getAnnNeighbors(context: RecommendationContext): TrackVectorDocument[] {
    const seen = new Set<string>();
    const documents: TrackVectorDocument[] = [];
    const queryVectors: number[][] = [];
    const seedVector = context.maps.trackVectors.get(context.seedTrackKey)?.vector ?? [];
    if (seedVector.length) {
      queryVectors.push(seedVector);
    }
    const userTasteVector = this.libraryStore.getUserTasteVector(context.requester.userId)?.vector ?? [];
    if (userTasteVector.length) {
      queryVectors.push(userTasteVector);
    }
    const guildTasteVector = this.libraryStore.getGuildTasteVector(context.guildId)?.vector ?? [];
    if (guildTasteVector.length) {
      queryVectors.push(guildTasteVector);
    }

    const excludedKeys = new Set<string>([context.seedTrackKey]);
    for (const vector of queryVectors) {
      for (const result of this.annIndex.query(vector, 12, excludedKeys)) {
        if (seen.has(result.key)) {
          continue;
        }

        const document = context.maps.trackVectors.get(result.key);
        if (!document?.track.encodedTrack) {
          continue;
        }

        seen.add(result.key);
        documents.push(document);
      }
    }

    return documents;
  }

  private async buildSpotifyCandidates(context: RecommendationContext): Promise<SpotifyCatalogTrack[]> {
    const uniqueById = new Map<string, SpotifyCatalogTrack>();
    const seeds = [context.seedTrack, ...context.sessionTracks.slice(-2)];
    const resolvedSeeds: SpotifyCatalogTrack[] = [];

    for (const seed of dedupeTracks(seeds).slice(0, 3)) {
      const resolved = await this.resolveSpotifySeedTrack(seed);
      if (resolved?.id && !resolvedSeeds.find((entry) => entry.id === resolved.id)) {
        resolvedSeeds.push(resolved);
      }
    }

    for (const seed of resolvedSeeds) {
      const titleSearch = buildSearchQuery(seed.name, seed.artists[0]?.name ?? null);
      if (titleSearch) {
        for (const candidate of await this.spotifyCatalog.searchTracks(titleSearch, SPOTIFY_SEARCH_LIMIT).catch(() => [])) {
          uniqueById.set(candidate.id, candidate);
        }
      }

      const artistSearch = normalizeSearchTerm(seed.artists[0]?.name ?? null);
      if (artistSearch) {
        for (const candidate of await this.spotifyCatalog.searchTracks(artistSearch, SPOTIFY_SEARCH_LIMIT).catch(() => [])) {
          uniqueById.set(candidate.id, candidate);
        }
      }

      if (seed.albumId) {
        const album = await this.spotifyCatalog.getAlbum(seed.albumId).catch(() => null);
        if (album) {
          for (const candidate of album.tracks) {
            uniqueById.set(candidate.id, candidate);
          }
        }
      }

      const primaryArtistId = seed.artists[0]?.id ?? null;
      if (primaryArtistId) {
        for (const candidate of await this.collectTracksFromArtistAlbums(primaryArtistId, seed.albumId)) {
          uniqueById.set(candidate.id, candidate);
        }
      }

      const titleOnlySearch = normalizeSearchTerm(seed.name);
      if (titleOnlySearch) {
        for (const candidate of await this.spotifyCatalog.searchTracks(titleOnlySearch, SPOTIFY_SEARCH_LIMIT).catch(() => [])) {
          uniqueById.set(candidate.id, candidate);
        }
      }
    }

    return [...uniqueById.values()];
  }

  private async resolveSpotifySeedTrack(track: TrackSummary): Promise<SpotifyCatalogTrack | null> {
    const directTrackId = extractSpotifyTrackId(track);
    if (directTrackId) {
      const directTrack = await this.spotifyCatalog.getTrack(directTrackId).catch(() => null);
      if (directTrack) {
        return directTrack;
      }
    }

    const query = buildSearchQuery(track.title, track.author);
    if (!query) {
      return null;
    }

    const results = await this.spotifyCatalog.searchTracks(query, SPOTIFY_SEARCH_LIMIT);
    if (!results.length) {
      return null;
    }

    const normalizedTitle = normalizeRecommendationTitle(track.title);
    const normalizedAuthor = normalizeRecommendationValue(track.author);
    return [...results].sort((left, right) => {
      const leftScore = this.scoreSpotifySeedMatch(left, normalizedTitle, normalizedAuthor);
      const rightScore = this.scoreSpotifySeedMatch(right, normalizedTitle, normalizedAuthor);
      return rightScore - leftScore;
    })[0] ?? null;
  }

  private scoreSpotifySeedMatch(track: SpotifyCatalogTrack, normalizedTitle: string, normalizedAuthor: string): number {
    const candidateTitle = normalizeRecommendationTitle(track.name);
    const candidateAuthors = normalizeRecommendationValue(track.artists.map((artist) => artist.name).join(" "));
    let score = 0;

    if (candidateTitle === normalizedTitle) {
      score += 6;
    } else if (candidateTitle.includes(normalizedTitle) || normalizedTitle.includes(candidateTitle)) {
      score += 3;
    }

    if (candidateAuthors === normalizedAuthor) {
      score += 4;
    } else if (candidateAuthors.includes(normalizedAuthor) || normalizedAuthor.includes(candidateAuthors)) {
      score += 2;
    }

    return score;
  }

  private async collectTracksFromArtistAlbums(artistId: string, seedAlbumId: string | null): Promise<SpotifyCatalogTrack[]> {
    const albums = await this.spotifyCatalog.getArtistAlbums(artistId, SPOTIFY_ARTIST_ALBUM_LIMIT).catch(() => []);
    const candidateAlbums = albums.filter((album) => album.id !== seedAlbumId).slice(0, SPOTIFY_ARTIST_ALBUM_LIMIT);
    const populatedAlbums = (
      await Promise.all(candidateAlbums.map(async (album) => this.spotifyCatalog.getAlbum(album.id).catch(() => null)))
    ).filter(Boolean) as SpotifyCatalogAlbum[];
    const tracks: SpotifyCatalogTrack[] = [];

    for (let round = 0; round < SPOTIFY_ARTIST_ALBUM_TRACK_ROUNDS; round += 1) {
      for (const album of populatedAlbums) {
        const candidate = album.tracks[round];
        if (candidate) {
          tracks.push(candidate);
        }
      }
    }

    for (const album of populatedAlbums) {
      if (album.tracks.length > SPOTIFY_ARTIST_ALBUM_TRACK_ROUNDS) {
        tracks.push(...album.tracks.slice(SPOTIFY_ARTIST_ALBUM_TRACK_ROUNDS));
      }
    }

    return tracks;
  }

  private registerTrackCandidate(
    candidates: Map<string, CandidateDraft>,
    track: TrackSummary,
    source: CandidateSource,
    weight: number,
    reason: string,
  ): void {
    const key = buildRecommendationTrackKey(track);
    const vector = this.libraryStore.getTrackVector(key);
    const existing = candidates.get(key);
    const draft = existing ?? {
      key,
      track: cloneTrack(track),
      spotifyTrack: null,
      normalizedTitle: normalizeRecommendationTitle(track.title),
      normalizedAuthor: normalizeRecommendationValue(track.author),
      primaryArtist: extractPrimaryArtist(track.author),
      albumName: vector?.albumName ?? null,
      sourceWeights: {},
      reasons: new Set<string>(),
      score: 0,
    };

    draft.track = draft.track ?? cloneTrack(track);
    draft.sourceWeights[source] = (draft.sourceWeights[source] ?? 0) + weight;
    draft.reasons.add(reason);
    candidates.set(key, draft);
  }

  private registerSpotifyCandidate(
    candidates: Map<string, CandidateDraft>,
    track: SpotifyCatalogTrack,
    source: CandidateSource,
    weight: number,
    reason: string,
  ): void {
    const key = `id:${normalizeRecommendationValue(track.id)}`;
    const existing = candidates.get(key);
    const draft = existing ?? {
      key,
      track: null,
      spotifyTrack: track,
      normalizedTitle: normalizeRecommendationTitle(track.name),
      normalizedAuthor: normalizeRecommendationValue(track.artists.map((artist) => artist.name).join(", ")),
      primaryArtist: extractPrimaryArtist(track.artists.map((artist) => artist.name).join(", ")),
      albumName: track.albumName ?? null,
      sourceWeights: {},
      reasons: new Set<string>(),
      score: 0,
    };

    draft.spotifyTrack = track;
    draft.albumName = draft.albumName ?? track.albumName ?? null;
    draft.sourceWeights[source] = (draft.sourceWeights[source] ?? 0) + weight;
    draft.reasons.add(reason);
    candidates.set(key, draft);
  }

  private isFreshDraft(candidate: CandidateDraft, context: RecommendationContext): boolean {
    const provisional = candidate.track ?? (candidate.spotifyTrack ? provisionalSpotifyTrack(candidate.spotifyTrack) : null);
    if (!provisional) {
      return false;
    }

    const keys = collectAutoplayKeys(provisional);
    if (!keys.length) {
      return false;
    }

    return !keys.some((key) => context.blockedKeys.has(key));
  }

  private rankCandidates(candidates: CandidateDraft[], context: RecommendationContext): CandidateDraft[] {
    return candidates
      .map((candidate) => {
        const userAffinity = context.maps.userTrackAffinity.get(candidate.key);
        const artistAffinity = context.maps.userArtistAffinity.get(candidate.primaryArtist);
        const guildAffinity = context.maps.guildTrackAffinity.get(candidate.key);
        const transition = context.maps.trackTransitions.get(candidate.key);
        const artistTransitionWeight = context.maps.artistTransitionWeights.get(candidate.primaryArtist) ?? 0;
        const rejectPenalty =
          (context.maps.rejectByTrackKey.get(candidate.key) ?? 0) * 2.4 +
          (context.maps.rejectByTitle.get(candidate.normalizedTitle) ?? 0) * 1.4 +
          (context.maps.rejectByArtist.get(candidate.primaryArtist) ?? 0) * 0.5;
        const recentPenalty = context.maps.recentUserTrackKeys.has(candidate.key) ? 0.9 : 0;
        const guildRecentPenalty = context.maps.recentGuildTrackKeys.has(candidate.key) ? 0.35 : 0;
        const completionLikelihood = this.estimateCompletionLikelihood(userAffinity, guildAffinity);
        const explorationBonus = this.computeExplorationBonus(candidate, context);
        const sessionBonus = this.computeSessionBonus(candidate, context);
        const vectorBonus = this.computeVectorBonus(candidate, context);
        const affinityBonus =
          Math.max(0, userAffinity?.score ?? 0) * 0.18 +
          Math.max(0, artistAffinity?.score ?? 0) * 0.12 +
          Math.max(0, guildAffinity?.score ?? 0) * 0.08;
        const poolScore = Object.values(candidate.sourceWeights).reduce((sum, entry) => sum + (entry ?? 0), 0);
        const transitionBonus = Math.max(0, transition?.weight ?? 0) * 0.14 + Math.max(0, artistTransitionWeight) * 0.06;
        const freshnessBonus = context.maps.recentUserTrackKeys.has(candidate.key) ? 0 : 0.75;

        return {
          ...candidate,
          score:
            poolScore +
            affinityBonus +
            transitionBonus +
            completionLikelihood +
            freshnessBonus +
            explorationBonus +
            sessionBonus +
            vectorBonus -
            rejectPenalty -
            recentPenalty -
            guildRecentPenalty,
        };
      })
      .sort((left, right) => right.score - left.score);
  }

  private estimateCompletionLikelihood(
    userAffinity: RecommendationTrackAffinity | undefined,
    guildAffinity: RecommendationTrackAffinity | undefined,
  ): number {
    const userCompletionRate =
      userAffinity && userAffinity.playStarts > 0 ? userAffinity.completes / Math.max(1, userAffinity.playStarts) : 0;
    const guildCompletionRate =
      guildAffinity && guildAffinity.playStarts > 0 ? guildAffinity.completes / Math.max(1, guildAffinity.playStarts) : 0;
    const userSkipRate =
      userAffinity && userAffinity.playStarts > 0 ? userAffinity.skips / Math.max(1, userAffinity.playStarts) : 0;
    const guildSkipRate =
      guildAffinity && guildAffinity.playStarts > 0 ? guildAffinity.skips / Math.max(1, guildAffinity.playStarts) : 0;

    return userCompletionRate * 1.2 + guildCompletionRate * 0.5 - userSkipRate * 1.5 - guildSkipRate * 0.6;
  }

  private computeExplorationBonus(candidate: CandidateDraft, context: RecommendationContext): number {
    let bonus = 0;
    if (candidate.albumName && context.seedAlbumName && candidate.albumName !== context.seedAlbumName) {
      bonus += 0.45;
    } else if (!candidate.albumName || !context.seedAlbumName) {
      bonus += 0.2;
    }

    if (candidate.primaryArtist !== context.seedPrimaryArtist) {
      bonus += 0.55;
    }

    return bonus;
  }

  private computeSessionBonus(candidate: CandidateDraft, context: RecommendationContext): number {
    let bonus = 0;
    for (const track of context.sessionTracks) {
      if (candidate.primaryArtist === extractPrimaryArtist(track.author)) {
        bonus += 0.15;
      }

      if (candidate.normalizedTitle === normalizeRecommendationTitle(track.title)) {
        bonus -= 4;
      }
    }
    return bonus;
  }

  private computeVectorBonus(candidate: CandidateDraft, context: RecommendationContext): number {
    const candidateVector = context.maps.trackVectors.get(candidate.key)?.vector ?? [];
    if (!candidateVector.length) {
      return 0;
    }

    const seedVector = context.maps.trackVectors.get(context.seedTrackKey)?.vector ?? [];
    const userTasteVector = this.libraryStore.getUserTasteVector(context.requester.userId)?.vector ?? [];
    const guildTasteVector = this.libraryStore.getGuildTasteVector(context.guildId)?.vector ?? [];

    return (
      cosineSimilarity(candidateVector, seedVector) * 0.45 +
      cosineSimilarity(candidateVector, userTasteVector) * 0.55 +
      cosineSimilarity(candidateVector, guildTasteVector) * 0.2
    );
  }

  private buildBalancedSlate(
    ranked: CandidateDraft[],
    context: RecommendationContext,
    limit: number,
  ): CandidateDraft[] {
    const selected: CandidateDraft[] = [];
    const deferred: CandidateDraft[] = [];

    for (const candidate of ranked) {
      if (selected.length >= limit) {
        break;
      }

      if (this.violatesImmediateBalance(candidate, selected, context)) {
        deferred.push(candidate);
        continue;
      }

      selected.push(candidate);
    }

    for (const candidate of deferred) {
      if (selected.length >= limit) {
        break;
      }

      if (this.violatesHardBalance(candidate, selected, context)) {
        continue;
      }

      selected.push(candidate);
    }

    const outsideSeedAlbum = selected.some(
      (candidate) => !context.seedAlbumName || !candidate.albumName || candidate.albumName !== context.seedAlbumName,
    );
    if (!outsideSeedAlbum && context.seedAlbumName) {
      const replacement = ranked.find(
        (candidate) =>
          !selected.includes(candidate) &&
          candidate.albumName &&
          candidate.albumName !== context.seedAlbumName &&
          !this.violatesHardBalance(candidate, selected.slice(0, -1), context),
      );
      if (replacement && selected.length) {
        selected[selected.length - 1] = replacement;
      }
    }

    const outsideSeedArtist = selected.some((candidate) => candidate.primaryArtist !== context.seedPrimaryArtist);
    if (!outsideSeedArtist) {
      const replacement = ranked.find(
        (candidate) =>
          !selected.includes(candidate) &&
          candidate.primaryArtist !== context.seedPrimaryArtist &&
          !this.violatesHardBalance(candidate, selected.slice(0, -1), context),
      );
      if (replacement && selected.length) {
        selected[selected.length - 1] = replacement;
      }
    }

    return selected;
  }

  private violatesImmediateBalance(
    candidate: CandidateDraft,
    selected: CandidateDraft[],
    context: RecommendationContext,
  ): boolean {
    if (this.violatesHardBalance(candidate, selected, context)) {
      return true;
    }

    const lastSelected = selected[selected.length - 1] ?? null;
    if (lastSelected && lastSelected.primaryArtist === candidate.primaryArtist) {
      return true;
    }

    return false;
  }

  private violatesHardBalance(candidate: CandidateDraft, selected: CandidateDraft[], context: RecommendationContext): boolean {
    if (selected.some((entry) => entry.normalizedTitle === candidate.normalizedTitle)) {
      return true;
    }

    if (
      candidate.normalizedTitle === normalizeRecommendationTitle(context.seedTrack.title) ||
      context.blockedTracks.some((track) => normalizeRecommendationTitle(track.title) === candidate.normalizedTitle)
    ) {
      return true;
    }

    if (candidate.albumName) {
      const sameAlbumCount = selected.filter((entry) => entry.albumName && entry.albumName === candidate.albumName).length;
      if (sameAlbumCount >= 2) {
        return true;
      }
    }

    return false;
  }

  private async resolvePlayableCandidate(candidate: CandidateDraft, context: RecommendationContext): Promise<TrackSummary | null> {
    if (candidate.track?.encodedTrack) {
      return this.decorateAutoplayTrack(candidate.track, context.requester, context.seedTrackId, [...candidate.reasons]);
    }

    if (!candidate.spotifyTrack) {
      return null;
    }

    try {
      const result = await this.lavalink.searchRaw(buildSpotifyTrackUrl(candidate.spotifyTrack.id), context.guildId, "autoplay");
      const playableTrack = extractSearchResultTracks(result)
        .map((entry) => summarizeRawTrack(entry))
        .find((entry) => entry.encodedTrack);

      if (!playableTrack) {
        return null;
      }

      return this.decorateAutoplayTrack(playableTrack, context.requester, context.seedTrackId, [...candidate.reasons]);
    } catch (error) {
      this.log.warn("Failed to resolve autoplay candidate through Lavalink.", {
        guildId: context.guildId,
        candidate: candidate.key,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private decorateAutoplayTrack(
    track: TrackSummary,
    requester: QueueActor,
    seedTrackId: string | null,
    reasons: string[],
  ): TrackSummary {
    return {
      ...cloneTrack(track),
      requestedByUserId: requester.userId,
      requestedByUsername: requester.username,
      requestedByAvatar: requester.avatar ?? null,
      queueSource: "autoplay",
      autoplaySeedTrackId: seedTrackId,
      recommendationReasons: [...new Set(reasons)].slice(0, 3),
    };
  }

  private isFreshCandidate(track: TrackSummary, context: RecommendationContext, selected: TrackSummary[]): boolean {
    const keys = collectAutoplayKeys(track);
    if (!keys.length) {
      return false;
    }

    if (keys.some((key) => context.blockedKeys.has(key))) {
      return false;
    }

    for (const entry of selected) {
      const selectedKeys = collectAutoplayKeys(entry);
      if (keys.some((key) => selectedKeys.includes(key))) {
        return false;
      }
    }

    return true;
  }
}
