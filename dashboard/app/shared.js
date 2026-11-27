export const POLL_INTERVAL_MS = 2000;

export const state = {
  voiceChannels: [],
  selectedVoiceChannelId: "",
  selectedServerId: "",
  viewerVoiceChannelId: "",
  searchResults: [],
  playing: false,
  paused: false,
  currentTrack: null,
  repeatMode: "off",
  currentView: "home",
  user: null,
  likedTracks: [],
  likedTrackIds: new Map(),
  likedLoaded: false,
  playlists: [],
  playlistsLoaded: false,
  playlistPickerTrack: null,
  spotifyStatus: {
    configured: false,
    connected: false,
    account: null,
  },
  spotifyAccountBusy: false,
};

export function buildDiscordAvatarUrl(user) {
  return resolveDiscordAvatarUrl(user?.userId ?? null, user?.avatar ?? null, 64);
}

export function resolveDiscordAvatarUrl(userId, avatar, size = 64) {
  if (typeof avatar !== "string") {
    return null;
  }

  const trimmedAvatar = avatar.trim();
  if (!trimmedAvatar) {
    return null;
  }

  if (/^https?:\/\//i.test(trimmedAvatar)) {
    return sanitizeImageUrl(trimmedAvatar);
  }

  if (typeof userId !== "string" || !userId.trim()) {
    return null;
  }

  return sanitizeImageUrl(`https://cdn.discordapp.com/avatars/${userId}/${trimmedAvatar}.webp?size=${size}`);
}

export function getInitials(value) {
  if (typeof value !== "string") {
    return "LM";
  }

  const parts = value
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2);
  if (!parts.length) {
    return "LM";
  }

  return parts
    .map((part) => part[0] || "")
    .join("")
    .toUpperCase();
}

export function formatDuration(durationMs) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return "Live";
  }
  const totalSeconds = Math.floor(durationMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function timeAgo(dateStr) {
  const diff = Date.now() - new Date(dateStr).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function sanitizeImageUrl(value) {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  const baseOrigin = typeof window !== "undefined" && window.location ? window.location.origin : "http://dashboard.local";

  try {
    const parsed = new URL(trimmed, baseOrigin);
    const isRelative = !/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed) && !trimmed.startsWith("//");
    const isSameOrigin = parsed.origin === baseOrigin;
    const isHttps = parsed.protocol === "https:";
    const isLocalHttp = parsed.protocol === "http:" && ["127.0.0.1", "localhost"].includes(parsed.hostname);
    const lowerHref = parsed.href.toLowerCase();
    const lowerPath = parsed.pathname.toLowerCase();

    if (!["http:", "https:"].includes(parsed.protocol) && !(isRelative || isSameOrigin)) {
      return null;
    }

    if (!isRelative && !isSameOrigin && !isHttps && !isLocalHttp) {
      return null;
    }

    if (parsed.username || parsed.password) {
      return null;
    }

    if (lowerPath.endsWith(".svg") || lowerPath.endsWith(".svgz")) {
      return null;
    }

    if (lowerHref.includes("image/svg+xml")) {
      return null;
    }

    if (isRelative) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }

    return parsed.href;
  } catch {
    return null;
  }
}

export function getArtworkUrl(track) {
  if (track.artworkUrl) {
    return sanitizeImageUrl(track.artworkUrl);
  }
  if (track.sourceName === "youtube" && track.identifier) {
    return sanitizeImageUrl(`https://img.youtube.com/vi/${track.identifier}/mqdefault.jpg`);
  }
  return null;
}

// YouTube titles carry upload noise ("(Official Video)", "| Lyrical",
// "#Video |", label credits after "|"). Cards show a cleaned title; the full
// one stays in the tooltip and in everything that is stored or sent.
// "(Official Video)", "[Lyrical]", "(4K Remastered)" and similar brackets.
const TITLE_NOISE = /\s*[([][^)\]]*\b(?:official|lyric(?:s|al)?|video|audio|visuali[sz]er|hd|4k|full song|remaster(?:ed)?)\b[^)\]]*[)\]]/gi;
// A whole "|"-separated part that is only a tag, such as "#Video" or "Lyrical".
const NOISE_SEGMENT = /^#?\s*(?:video|lyrical|lyrics?|official(?: video| audio)?|audio|full video|new song)\s*$/i;
// A trailing "Lyrical Video", "Official Audio", "Full Song" and the like.
const TRAILING_NOISE = /\s+(?:full\s+)?(?:lyrical|lyrics?|official)\s+(?:video|audio|song)$/i;

export function displayTitle(title) {
  const original = String(title || "").trim();
  if (!original) return original;
  const segments = original.split(/\s+[|｜]\s+/).map((part) => part.trim()).filter(Boolean);
  let cleaned = segments.find((part) => !NOISE_SEGMENT.test(part)) ?? original;
  cleaned = cleaned
    .replace(TITLE_NOISE, "")
    .replace(/(^|\s)#[\p{L}\p{N}_]+/gu, "$1")
    .replace(/\s+-\s+(?:official|lyric(?:s|al)?)\b.*$/i, "")
    .replace(TRAILING_NOISE, "")
    .replace(/\s{2,}/g, " ")
    // Separators left behind by a removed tag, as in "#Video - Song".
    .replace(/^[\s\-–—|:·]+|[\s\-–—|:·]+$/g, "")
    .trim();
  return cleaned || original;
}

// "T-Series and 2 more": YouTube's credit for an upload with several artists,
// often led by the record label rather than a singer.
const MULTI_CREDIT = /\s+and\s+\d+\s+more$/i;
// Right-hand parts of "A - B" that describe a version, not an artist.
const VERSION_WORDS = /\b(?:version|remix|mix|edit|from|live|lo-?fi|slowed|reverb|cover|acoustic|unplugged|reprise|sped up|instrumental)\b/i;

/**
 * The title and artist to show for a track. Only multi-credit uploads are
 * rewritten: "Shakira, Burna Boy - Dai Dai" by "Shakira and 2 more" shows as
 * "Dai Dai" by "Shakira, Burna Boy", and "Song - Singer" by "Label and 2 more"
 * shows the singer instead of the label. Everything else is only cleaned.
 */
export function displayTrack(track) {
  const title = displayTitle(track?.title);
  const author = displayArtist(track?.author);
  if (!MULTI_CREDIT.test(author)) return { title, artist: author };

  const split = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (!split) return { title, artist: author };
  const [, left, right] = split;
  const lead = author.replace(MULTI_CREDIT, "").trim().toLowerCase();

  if (lead && left.toLowerCase().includes(lead)) {
    return { title: right, artist: left };
  }
  if (!VERSION_WORDS.test(right) && !right.includes(" - ")) {
    return { title: left, artist: right };
  }
  return { title, artist: author };
}

/** "Artist - Topic" and "ArtistVEVO" channels, shown as the artist. */
export function displayArtist(author) {
  const original = String(author || "").trim();
  const cleaned = original.replace(/\s+-\s+topic$/i, "").replace(/vevo$/i, "").trim();
  return cleaned || original;
}

/**
 * History entries, newest first, with back-to-back plays of the same song
 * folded into one entry: the newest play's time and a `playCount`.
 */
export function collapseRepeatedPlays(entries) {
  const collapsed = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry?.track) continue;
    const previous = collapsed[collapsed.length - 1];
    if (previous && getTrackKey(previous.track) === getTrackKey(entry.track)) {
      previous.playCount += 1;
      continue;
    }
    collapsed.push({ ...entry, playCount: 1 });
  }
  return collapsed;
}

export function createEmptyState(message, styleText = "") {
  const element = document.createElement("div");
  element.className = "empty-state";
  if (styleText) {
    element.style.cssText = styleText;
  }
  element.textContent = message;
  return element;
}

export function getTrackKey(track) {
  return track.identifier || track.encodedTrack || "";
}

export function normalizeTrack(track) {
  return {
    encodedTrack: track.encodedTrack,
    identifier: getTrackKey(track),
    title: track.title,
    author: track.author,
    durationMs: track.durationMs,
    uri: track.uri ?? null,
    artworkUrl: track.artworkUrl ?? null,
    sourceName: track.sourceName ?? null,
    isStream: Boolean(track.isStream),
    queueSource: track.queueSource ?? null,
    autoplaySeedTrackId: track.autoplaySeedTrackId ?? null,
    recommendationReasons: Array.isArray(track.recommendationReasons) ? [...track.recommendationReasons] : [],
  };
}

export function trackToLibraryPayload(track) {
  const normalized = normalizeTrack(track);
  return {
    encodedTrack: normalized.encodedTrack,
    identifier: normalized.identifier,
    title: normalized.title,
    author: normalized.author,
    durationMs: normalized.durationMs,
    uri: normalized.uri,
    artworkUrl: normalized.artworkUrl,
    sourceName: normalized.sourceName,
    isStream: normalized.isStream,
    queueSource: normalized.queueSource,
    autoplaySeedTrackId: normalized.autoplaySeedTrackId,
    recommendationReasons: normalized.recommendationReasons,
  };
}
