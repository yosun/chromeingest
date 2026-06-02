// Lightweight typed storage helpers used by background, popup, options, sidepanel.

const DEFAULTS = {
  backends: [
    {
      id: "default-echo",
      name: "Echo (httpbin.org/post)",
      url: "https://httpbin.org/post",
      method: "POST",
      contentType: "application/json",
      headers: {},
      auth: { type: "none" },
      bodyTemplate: JSON.stringify(
        {
          source: "{{source}}",
          url: "{{url}}",
          title: "{{title}}",
          kind: "{{kind}}",
          capturedAt: "{{capturedAt}}",
          text: "{{text}}",
          markdown: "{{markdown}}",
          meta: "{{json:meta}}",
          payload: "{{json:payload}}"
        },
        null,
        2
      )
    }
  ],
  defaultBackendId: "default-echo",
  settings: {
    showNotifications: true,
    autoSendFromContextMenu: true,
    includePageMeta: true,
    historyLimit: 200
  }
};

export async function getConfig() {
  const stored = await chrome.storage.sync.get(["backends", "defaultBackendId", "settings"]);
  return {
    backends: stored.backends ?? DEFAULTS.backends,
    defaultBackendId: stored.defaultBackendId ?? DEFAULTS.defaultBackendId,
    settings: { ...DEFAULTS.settings, ...(stored.settings ?? {}) }
  };
}

export async function setConfig(partial) {
  await chrome.storage.sync.set(partial);
}

export async function resetConfig() {
  await chrome.storage.sync.set(DEFAULTS);
  return DEFAULTS;
}

export async function getBackend(id) {
  const cfg = await getConfig();
  return cfg.backends.find((b) => b.id === id) ?? cfg.backends.find((b) => b.id === cfg.defaultBackendId) ?? cfg.backends[0];
}

export async function appendHistory(entry) {
  const { history = [] } = await chrome.storage.local.get("history");
  history.unshift(entry);
  const cfg = await getConfig();
  const trimmed = history.slice(0, cfg.settings.historyLimit);
  await chrome.storage.local.set({ history: trimmed });
}

export async function getHistory() {
  const { history = [] } = await chrome.storage.local.get("history");
  return history;
}

export async function updateHistoryEntry(id, patch) {
  const { history = [] } = await chrome.storage.local.get("history");
  const idx = history.findIndex((h) => h.id === id);
  if (idx === -1) return null;
  history[idx] = { ...history[idx], ...patch };
  await chrome.storage.local.set({ history });
  return history[idx];
}

export async function clearHistory() {
  await chrome.storage.local.set({ history: [] });
}

export const STORAGE_DEFAULTS = DEFAULTS;
