// Storage for the AI-agent bridge: configuration, runtime status, activity log.
// Config lives in sync storage (minus the token, which stays local for safety);
// runtime + log live in local/session.

const AGENT_DEFAULTS = {
  enabled: false,
  transport: "websocket", // "websocket" | "longpoll"
  endpoint: "",           // ws(s)://… or https://… for long-poll
  // token is stored separately in local storage (agentToken)
  observeOnly: true,      // safest default: agent can look but not touch
  allowEval: false,       // arbitrary JS off by default
  allowAllDomains: false,
  allowlist: ["example.com", "*.wikipedia.org"],
  useActiveTab: false,    // false => agent gets its own dedicated tab
  foreground: true,       // open controlled tab in foreground (needed for screenshots)
  homeUrl: "about:blank",
  autoReconnect: true,
  autoConnectOnStartup: false,
  maxActionsPerSecond: 8,
  logLimit: 500,
  confirmRequired: true,    // require approval for sensitive actions (Req 16.1)
  confirmTimeoutMs: 30000,  // auto-decline a pending confirmation after this (Req 16.4)
  taskLabel: ""             // human-readable task framing for logs (Req 21.4)
};

export async function getAgentConfig() {
  const sync = await chrome.storage.sync.get("agentConfig");
  const local = await chrome.storage.local.get("agentToken");
  const cfg = { ...AGENT_DEFAULTS, ...(sync.agentConfig || {}) };
  cfg.token = local.agentToken || "";
  return cfg;
}

export async function setAgentConfig(partial) {
  const current = await getAgentConfig();
  const next = { ...current, ...partial };
  // Keep the token out of sync storage.
  const token = next.token;
  delete next.token;
  await chrome.storage.sync.set({ agentConfig: next });
  if (typeof token === "string") {
    await chrome.storage.local.set({ agentToken: token });
  }
  return getAgentConfig();
}

export async function setAgentRuntime(runtime) {
  await chrome.storage.local.set({ agentRuntime: { ...runtime, updatedAt: Date.now() } });
}

export async function getAgentRuntime() {
  const { agentRuntime } = await chrome.storage.local.get("agentRuntime");
  return agentRuntime || { status: "disconnected", paused: false, taskLabel: "" };
}

// Pure: cap logged text at 80 characters, preserving the leading characters
// and appending a single-character marker when truncation occurs (Req 19.2).
// Non-string inputs are returned unchanged so callers can pass through values.
const LOG_TEXT_LIMIT = 80;

export function truncateLogText(text) {
  if (typeof text !== "string") return text;
  if (text.length <= LOG_TEXT_LIMIT) return text;
  return text.slice(0, LOG_TEXT_LIMIT) + "…";
}

// Pure: return a copy of an Activity_Log params object with any recorded text
// input truncated through truncateLogText (Req 19.2). Centralizes the
// truncation so every logging path produces bounded text.
function redactLogParams(params) {
  if (!params || typeof params !== "object") return params;
  const clone = { ...params };
  if (typeof clone.text === "string") clone.text = truncateLogText(clone.text);
  return clone;
}

export async function appendAgentLog(entry) {
  const stamped = { ...entry, ts: Date.now(), id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6) };
  // Centralize text truncation for every logging path (Req 19.2).
  if ("params" in stamped) stamped.params = redactLogParams(stamped.params);
  // Attach the current task framing when a non-empty label is set (Req 21.4).
  if (stamped.task == null || stamped.task === "") {
    const runtime = await getAgentRuntime();
    const label = (runtime && runtime.taskLabel) || "";
    if (label) stamped.task = label;
    else delete stamped.task;
  }
  const { agentLog = [] } = await chrome.storage.local.get("agentLog");
  agentLog.unshift(stamped);
  // Enforce the retention cap, keeping the most recent entries (Req 19.3).
  const cfg = await getAgentConfig();
  const limit = cfg.logLimit > 0 ? cfg.logLimit : 500;
  const trimmed = agentLog.slice(0, limit);
  await chrome.storage.local.set({ agentLog: trimmed });
  // Notify any open UI.
  chrome.runtime.sendMessage({ type: "agent:log", entry: stamped }).catch(() => {});
  return stamped;
}

export async function getAgentLog() {
  const { agentLog = [] } = await chrome.storage.local.get("agentLog");
  return agentLog;
}

export async function clearAgentLog() {
  await chrome.storage.local.set({ agentLog: [] });
}

export function generateToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Pure: return a masked hint for a token suitable for display in the UI.
// Never returns the raw token (Req 1.8). Empty input yields an empty hint.
export function maskToken(token) {
  if (typeof token !== "string" || token.length === 0) return "";
  // For short tokens, reveal nothing to avoid exposing the whole value.
  if (token.length <= 8) return "•".repeat(token.length);
  return token.slice(0, 4) + "…" + token.slice(-4);
}

export const AGENT_STORAGE_DEFAULTS = AGENT_DEFAULTS;
