export function createApiClient({ handleUnauthorized, getSelectedGuildId }) {
  async function readJsonPayload(response) {
    try {
      return await response.json();
    } catch {
      return {};
    }
  }

  function isSessionAuthError(response, payload) {
    return response.status === 401
      && (payload?.error === "Authentication required." || payload?.error === "Invalid or expired token.");
  }

  async function fetchJson(url) {
    const response = await fetch(url, {
      credentials: "same-origin",
    });
    const payload = await readJsonPayload(response);
    if (isSessionAuthError(response, payload)) {
      handleUnauthorized();
      throw new Error("Unauthorized");
    }
    if (!response.ok) throw new Error(payload.error || "Request failed");
    return payload;
  }

  async function postJson(url, body = {}) {
    const response = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await readJsonPayload(response);
    if (isSessionAuthError(response, payload)) {
      handleUnauthorized();
      throw new Error("Unauthorized");
    }
    if (!response.ok) throw new Error(payload.error || "Request failed");
    return payload;
  }

  async function deleteJson(url) {
    const response = await fetch(url, {
      method: "DELETE",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
    });
    const payload = await readJsonPayload(response);
    if (isSessionAuthError(response, payload)) {
      handleUnauthorized();
      throw new Error("Unauthorized");
    }
    if (!response.ok) throw new Error(payload.error || "Request failed");
    return payload;
  }

  function buildGuildScopedUrl(url, guildId = getSelectedGuildId()) {
    if (!guildId) {
      return url;
    }

    const separator = url.includes("?") ? "&" : "?";
    return `${url}${separator}guildId=${encodeURIComponent(guildId)}`;
  }

  async function fetchGuildJson(url, guildId) {
    return fetchJson(buildGuildScopedUrl(url, guildId));
  }

  async function postGuildJson(url, body = {}, guildId) {
    return postJson(buildGuildScopedUrl(url, guildId), body);
  }

  async function deleteGuildJson(url, guildId) {
    return deleteJson(buildGuildScopedUrl(url, guildId));
  }

  return {
    fetchJson,
    postJson,
    deleteJson,
    buildGuildScopedUrl,
    fetchGuildJson,
    postGuildJson,
    deleteGuildJson,
  };
}
