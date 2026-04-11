import type { TrackSummary } from "../types";

export type TrackRowLike = {
  encoded_track: string;
  identifier: string | null;
  title: string;
  author: string;
  uri: string | null;
  artwork_url: string | null;
  duration_ms: number;
  source_name: string | null;
  is_stream: number;
};

export type KeyValueRow = {
  key: string;
  value: string;
};

export function rowToTrack(row: TrackRowLike): TrackSummary {
  return {
    encodedTrack: row.encoded_track,
    identifier: row.identifier,
    title: row.title,
    author: row.author,
    durationMs: row.duration_ms,
    uri: row.uri,
    artworkUrl: row.artwork_url,
    sourceName: row.source_name,
    isStream: Boolean(row.is_stream),
  };
}

export function rowsToRecord(rows: KeyValueRow[]): Record<string, string> {
  const record: Record<string, string> = {};
  for (const row of rows) {
    record[row.key] = row.value;
  }
  return record;
}

export function normalizeScopeValue(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}
