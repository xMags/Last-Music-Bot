export const PLAY_SELECTED_BATCH_SIZE = 150;

function toSafeCount(value) {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

export function chunkTracksForQueueSelection(tracks, chunkSize = PLAY_SELECTED_BATCH_SIZE) {
  const normalizedChunkSize = Number.isFinite(chunkSize)
    ? Math.max(1, Math.trunc(chunkSize))
    : PLAY_SELECTED_BATCH_SIZE;
  const normalizedTracks = Array.isArray(tracks)
    ? tracks.filter((track) => typeof track === "string" && track.trim().length > 0)
    : [];

  if (!normalizedTracks.length) {
    return [];
  }

  const chunks = [];
  for (let index = 0; index < normalizedTracks.length; index += normalizedChunkSize) {
    chunks.push(normalizedTracks.slice(index, index + normalizedChunkSize));
  }
  return chunks;
}

export function mergeQueueBatchResults(requestedTracks, responses) {
  const warningSet = new Set();
  const summary = {
    requestedTracks: toSafeCount(requestedTracks),
    queuedTracks: 0,
    skippedTracks: 0,
    nowPlayingFromSelection: 0,
    warnings: [],
  };

  const normalizedResponses = Array.isArray(responses) ? responses : [];
  for (const response of normalizedResponses) {
    const responseSummary = response?.summary ?? null;
    if (responseSummary) {
      summary.queuedTracks += toSafeCount(responseSummary.queuedTracks);
      summary.skippedTracks += toSafeCount(responseSummary.skippedTracks);
      if (toSafeCount(responseSummary.nowPlayingFromSelection) > 0) {
        summary.nowPlayingFromSelection = 1;
      }
    }

    const responseWarnings = Array.isArray(response?.warnings) ? response.warnings : [];
    for (const warning of responseWarnings) {
      if (typeof warning !== "string" || warning.trim().length === 0 || warningSet.has(warning)) {
        continue;
      }
      warningSet.add(warning);
      summary.warnings.push(warning);
    }
  }

  return summary;
}
