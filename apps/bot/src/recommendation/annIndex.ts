import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { TrackSummary } from "../types";

export type AutoplayAnnDocument = {
  key: string;
  track: TrackSummary;
  vector: number[];
  normalizedTitle: string;
  primaryArtist: string;
  albumName: string | null;
  updatedAt?: string;
};

export type AutoplayAnnSearchResult = {
  key: string;
  score: number;
  document: AutoplayAnnDocument;
};

export interface AutoplayAnnIndex {
  upsert(document: AutoplayAnnDocument): void;
  replaceAll(documents: AutoplayAnnDocument[]): Promise<void> | void;
  query(
    vector: number[],
    limit: number,
    excludeKeys?: Iterable<string>,
  ): Promise<AutoplayAnnSearchResult[]> | AutoplayAnnSearchResult[];
}

type PersistedIndex = {
  version: 1;
  documents: AutoplayAnnDocument[];
};

function normalizeVector(vector: number[]): number[] {
  const safe = vector.map((entry) => (Number.isFinite(entry) ? Number(entry) : 0));
  const magnitude = Math.sqrt(safe.reduce((sum, entry) => sum + entry * entry, 0));
  if (magnitude <= 0) {
    return safe;
  }

  return safe.map((entry) => entry / magnitude);
}

function cosineSimilarity(left: number[], right: number[]): number {
  const dimension = Math.max(left.length, right.length);
  if (!dimension) {
    return 0;
  }

  let total = 0;
  for (let index = 0; index < dimension; index += 1) {
    total += (left[index] ?? 0) * (right[index] ?? 0);
  }
  return total;
}

export class PersistentBruteForceAnnIndex implements AutoplayAnnIndex {
  private readonly documents = new Map<string, AutoplayAnnDocument>();
  private loaded = false;

  constructor(private readonly filePath: string) {}

  upsert(document: AutoplayAnnDocument): void {
    const key = document.key.trim();
    if (!key) {
      return;
    }

    this.loadIfNeeded();
    this.documents.set(key, {
      ...document,
      key,
      vector: normalizeVector(document.vector),
      updatedAt: document.updatedAt ?? new Date().toISOString(),
    });
    this.persist();
  }

  replaceAll(documents: AutoplayAnnDocument[]): void {
    this.loadIfNeeded();
    this.documents.clear();

    for (const document of documents) {
      const key = document.key.trim();
      if (!key) {
        continue;
      }

      this.documents.set(key, {
        ...document,
        key,
        vector: normalizeVector(document.vector),
        updatedAt: document.updatedAt ?? new Date().toISOString(),
      });
    }

    this.persist();
  }

  query(vector: number[], limit: number, excludeKeys: Iterable<string> = []): AutoplayAnnSearchResult[] {
    this.loadIfNeeded();

    const normalizedQuery = normalizeVector(vector);
    if (!normalizedQuery.length) {
      return [];
    }

    const excluded = new Set<string>();
    for (const key of excludeKeys) {
      excluded.add(key);
    }

    return [...this.documents.values()]
      .filter((document) => document.vector.length && !excluded.has(document.key))
      .map((document) => ({
        key: document.key,
        score: cosineSimilarity(normalizedQuery, document.vector),
        document,
      }))
      .filter((document) => document.score > 0)
      .sort((left, right) => right.score - left.score)
      .slice(0, Math.max(1, Math.min(200, Math.round(limit))));
  }

  private loadIfNeeded(): void {
    if (this.loaded) {
      return;
    }

    this.loaded = true;
    if (!existsSync(this.filePath)) {
      return;
    }

    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as PersistedIndex;
      for (const document of parsed.documents ?? []) {
        if (!document?.key || !document.track) {
          continue;
        }

        this.documents.set(document.key, {
          ...document,
          vector: normalizeVector(Array.isArray(document.vector) ? document.vector : []),
          updatedAt: typeof document.updatedAt === "string" ? document.updatedAt : new Date(0).toISOString(),
        });
      }
    } catch {
      // Ignore corrupted snapshots and rebuild from store vectors later.
    }
  }

  private persist(): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    const payload: PersistedIndex = {
      version: 1,
      documents: [...this.documents.values()],
    };
    writeFileSync(this.filePath, JSON.stringify(payload), "utf8");
  }
}
