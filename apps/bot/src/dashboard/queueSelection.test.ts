import { describe, expect, it } from "vitest";

import { PLAY_SELECTED_BATCH_SIZE, chunkTracksForQueueSelection, mergeQueueBatchResults } from "../../../../dashboard/app/queueSelection.js";

describe("dashboard playlist queue selection helpers", () => {
  it("chunks selected tracks into safe playlist queue batches", () => {
    const tracks = Array.from({ length: PLAY_SELECTED_BATCH_SIZE * 2 + 7 }, (_, index) => `track-${index + 1}`);

    const chunks = chunkTracksForQueueSelection(tracks);

    expect(chunks).toHaveLength(3);
    expect(chunks[0]).toHaveLength(PLAY_SELECTED_BATCH_SIZE);
    expect(chunks[1]).toHaveLength(PLAY_SELECTED_BATCH_SIZE);
    expect(chunks[2]).toHaveLength(7);
    expect(chunks.flat()).toEqual(tracks);
  });

  it("merges multiple queue batch responses into one selection summary", () => {
    const summary = mergeQueueBatchResults(205, [
      {
        summary: {
          requestedTracks: 150,
          queuedTracks: 150,
          skippedTracks: 0,
          nowPlayingFromSelection: 1,
        },
        warnings: [],
      },
      {
        summary: {
          requestedTracks: 55,
          queuedTracks: 54,
          skippedTracks: 1,
          nowPlayingFromSelection: 0,
        },
        warnings: ["Track 205 could not be resolved.", "Track 205 could not be resolved."],
      },
    ]);

    expect(summary).toEqual({
      requestedTracks: 205,
      queuedTracks: 204,
      skippedTracks: 1,
      nowPlayingFromSelection: 1,
      warnings: ["Track 205 could not be resolved."],
    });
  });
});
