import type { TrackSummary } from "../types";

export const RECOMMENDATION_VECTOR_DIMENSIONS = 32;

const PACKAGING_NOISE_PATTERN =
  /\b(?:remaster(?:ed)?(?:\s+\d{4})?|live|version|edit|mono|stereo|karaoke|instrumental|deluxe|explicit|clean|acoustic|solo|remix|flip|mix|soundtrack|ost)\b/gi;

export type TrackMetadataLike = Pick<
  TrackSummary,
  "identifier" | "title" | "author" | "durationMs" | "uri" | "sourceName"
> & {
  albumName?: string | null;
};

export function normalizeRecommendationValue(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function normalizeRecommendationTitle(value: string | null | undefined): string {
  if (typeof value !== "string") {
    return "";
  }

  return value
    .replace(/\[[^\]]*]/g, " ")
    .replace(/\([^\)]*\)/g, " ")
    .replace(/^(?:the\s+)?making\s+of\s+/i, "")
    .replace(/^introduction\s+by\s+/i, "")
    .replace(PACKAGING_NOISE_PATTERN, " ")
    .replace(/[|/:;,_\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function extractPrimaryArtist(author: string | null | undefined): string {
  const source = typeof author === "string" ? author.trim() : "";
  if (!source) {
    return "unknown";
  }

  return (
    source
      .split(/,|&|feat\.?|featuring|with|x/gi)[0]
      ?.trim()
      .toLowerCase() || "unknown"
  );
}

export function buildRecommendationTrackKey(track: TrackMetadataLike): string {
  const identifier = normalizeRecommendationValue(track.identifier);
  if (identifier) {
    const sourceName = normalizeRecommendationValue(track.sourceName) || "unknown";
    return `${sourceName}:${identifier}`;
  }

  const uri = normalizeRecommendationValue(track.uri);
  if (uri) {
    return `uri:${uri}`;
  }

  const title = normalizeRecommendationTitle(track.title);
  const author = normalizeRecommendationValue(track.author);
  const durationMs = Number.isFinite(track.durationMs) ? Math.max(0, Math.round(track.durationMs)) : 0;
  return `meta:${title}|${author}|${durationMs}`;
}

export function buildRecommendationTitleKey(value: string | TrackMetadataLike | null | undefined): string | null {
  const normalizedTitle = normalizeRecommendationTitle(typeof value === "string" ? value : value?.title);
  return normalizedTitle ? `song:${normalizedTitle}` : null;
}

export function buildRecommendationArtistKey(value: string | TrackMetadataLike | null | undefined): string | null {
  const primaryArtist = extractPrimaryArtist(typeof value === "string" ? value : value?.author);
  return primaryArtist ? `artist:${primaryArtist}` : null;
}

export function buildLooseRecommendationKey(track: TrackMetadataLike | null | undefined): string | null {
  if (!track) {
    return null;
  }

  const title = normalizeRecommendationTitle(track.title);
  const author = normalizeRecommendationValue(track.author);
  if (!title || !author) {
    return null;
  }

  return `loose:${title}|${author}`;
}

export function collectRecommendationTrackKeys(
  track: TrackMetadataLike | null | undefined,
  options: { includeSongTitle?: boolean } = {},
): string[] {
  if (!track) {
    return [];
  }

  const keys = new Set<string>();
  keys.add(buildRecommendationTrackKey(track));

  const looseKey = buildLooseRecommendationKey(track);
  if (looseKey) {
    keys.add(looseKey);
  }

  if (options.includeSongTitle ?? true) {
    const titleKey = buildRecommendationTitleKey(track);
    if (titleKey) {
      keys.add(titleKey);
    }
  }

  const artistKey = buildRecommendationArtistKey(track);
  if (artistKey) {
    keys.add(artistKey);
  }

  return [...keys];
}

export function hashToken(token: string): number {
  let hash = 2166136261;
  for (let index = 0; index < token.length; index += 1) {
    hash ^= token.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  return hash >>> 0;
}

function tokenize(value: string | null | undefined): string[] {
  return normalizeRecommendationTitle(value)
    .split(/\s+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function hashTokensIntoVector(tokens: string[], vector: number[], weight = 1): void {
  for (const token of tokens) {
    const hash = hashToken(token);
    const index = hash % vector.length;
    const sign = hash % 2 === 0 ? 1 : -1;
    vector[index] += sign * weight;
  }
}

export function normalizeVectorLength(vector: number[]): number[] {
  const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (!magnitude) {
    return vector.map(() => 0);
  }

  return vector.map((value) => value / magnitude);
}

export function averageVectors(vectors: number[][]): number[] {
  if (!vectors.length) {
    return Array.from({ length: RECOMMENDATION_VECTOR_DIMENSIONS }, () => 0);
  }

  const length = Math.max(...vectors.map((vector) => vector.length), RECOMMENDATION_VECTOR_DIMENSIONS);
  const aggregate = Array.from({ length }, () => 0);

  for (const vector of vectors) {
    for (let index = 0; index < length; index += 1) {
      aggregate[index] += vector[index] ?? 0;
    }
  }

  return normalizeVectorLength(aggregate.map((value) => value / vectors.length));
}

export function cosineSimilarity(left: number[], right: number[]): number {
  const size = Math.max(left.length, right.length);
  let numerator = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;

  for (let index = 0; index < size; index += 1) {
    const leftValue = left[index] ?? 0;
    const rightValue = right[index] ?? 0;
    numerator += leftValue * rightValue;
    leftMagnitude += leftValue * leftValue;
    rightMagnitude += rightValue * rightValue;
  }

  if (!leftMagnitude || !rightMagnitude) {
    return 0;
  }

  return numerator / Math.sqrt(leftMagnitude * rightMagnitude);
}

export function buildTrackVector(track: TrackMetadataLike): number[] {
  const vector = Array.from({ length: RECOMMENDATION_VECTOR_DIMENSIONS }, () => 0);
  const titleTokens = tokenize(track.title);
  const authorTokens = tokenize(track.author);
  const albumTokens = tokenize(track.albumName);
  const primaryArtist = extractPrimaryArtist(track.author);

  hashTokensIntoVector(titleTokens, vector, 1.6);
  hashTokensIntoVector(authorTokens, vector, 1.1);
  hashTokensIntoVector(albumTokens, vector, 0.65);
  hashTokensIntoVector(primaryArtist ? [primaryArtist] : [], vector, 1.25);

  const durationBucket = Math.max(1, Math.round((track.durationMs || 0) / 30_000));
  const durationIndex = durationBucket % vector.length;
  vector[durationIndex] += 0.9;

  return normalizeVectorLength(vector);
}

export function dedupeReasons(reasons: Iterable<string>): string[] {
  return [...new Set([...reasons].map((reason) => reason.trim()).filter(Boolean))];
}
