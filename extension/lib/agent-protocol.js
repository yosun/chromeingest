// Shared protocol definitions for the AI-agent browser bridge.
//
// The agent (your server / LLM loop) is the "brain"; the extension is the
// "hands and eyes". Two wire dialects are accepted on every transport
// (see docs/PROTOCOL.md for the full spec):
//
//   JSON-RPC 2.0 (standard, preferred):
//     request:  { jsonrpc: "2.0", id, method, params }
//     response: { jsonrpc: "2.0", id, result } | { jsonrpc: "2.0", id, error: { code, message, data? } }
//     event:    { jsonrpc: "2.0", method: "event", params: { event, data } }  (notification)
//
//   legacy (pre-1.1, still supported):
//     request:  { id, method, params }
//     response: { id, ok: true, result } | { id, ok: false, error: { message } }
//     event:    { type: "event", event, data }
//
// The extension replies in the dialect each request arrived in. Methods are
// intentionally high-level and user-like so an LLM can drive a page the way a
// person would.

export const PROTOCOL_VERSION = "1.1";

// JSON-RPC 2.0 error codes. -32700..-32600 are reserved by the spec;
// -32000..-32099 are the implementation-defined range used for domain errors.
export const RPC_ERROR_CODES = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  EXECUTION_FAILED: -32000,
  POLICY_BLOCKED: -32001,
  RATE_LIMITED: -32002,
  CONFIRMATION_DECLINED: -32003,
  AUTH_FAILED: -32004
};

// True when a decoded inbound message is a JSON-RPC 2.0 request.
export function isJsonRpcRequest(msg) {
  return !!msg && msg.jsonrpc === "2.0" && typeof msg.method === "string";
}

// Build an id-correlated success response in the requested dialect.
export function successResponse(id, result, jsonrpc = false) {
  return jsonrpc ? { jsonrpc: "2.0", id, result } : { id, ok: true, result };
}

// Build an id-correlated error response in the requested dialect. `err` may be
// anything toError accepts; an `rpcCode` property on it selects the JSON-RPC
// error code (defaults to EXECUTION_FAILED).
export function errorResponse(id, err, jsonrpc = false) {
  const normalized = toError(err);
  if (!jsonrpc) return { id, ok: false, error: normalized };
  const code = (err && err.rpcCode) || RPC_ERROR_CODES.EXECUTION_FAILED;
  const error = { code, message: normalized.message };
  if (normalized.name && normalized.name !== "Error") error.data = { name: normalized.name };
  return { jsonrpc: "2.0", id, error };
}

// Construct an Error carrying a JSON-RPC error code for errorResponse().
export function rpcError(message, code) {
  const e = new Error(message);
  e.rpcCode = code;
  return e;
}

// State-changing methods (blocked in observe-only mode).
export const MUTATING_METHODS = new Set([
  "navigate",
  "goBack",
  "goForward",
  "reload",
  "click",
  "type",
  "pressKey",
  "scroll",
  "hover",
  "selectOption",
  "upload",
  "evaluate",
  "ingest",
  "tabs.new",
  "tabs.activate",
  "tabs.close"
]);

// Observation_Method set: read-only methods always permitted by the mode gates
// (observe-only and pause never block these). Reconciles with MUTATING_METHODS
// to cover the full METHODS set (Req 13.2, 17.3).
export const OBSERVATION_METHODS = new Set([
  "ping",
  "describe",
  "getState",
  "snapshot",
  "extract",
  "screenshot",
  "waitFor",
  "tabs.list"
]);

// Methods that require the JS-eval opt-in.
export const EVAL_METHODS = new Set(["evaluate"]);

// Sensitive_Action methods that always warrant confirmation regardless of
// params. `navigate` is sensitive only when the target host differs from the
// current host, so it is handled in isSensitiveAction rather than listed here
// (Req 16.1).
export const SENSITIVE_METHODS = new Set(["evaluate", "upload"]);

// All methods the executor understands. Used to validate inbound requests.
export const METHODS = new Set([
  "ping",
  "describe",
  "getState",
  "snapshot",
  "extract",
  "screenshot",
  "navigate",
  "goBack",
  "goForward",
  "reload",
  "click",
  "type",
  "pressKey",
  "scroll",
  "hover",
  "selectOption",
  "upload",
  "waitFor",
  "evaluate",
  "ingest",
  "tabs.list",
  "tabs.new",
  "tabs.activate",
  "tabs.close"
]);

export function makeRequestId() {
  return "rpc-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// Protocol_Codec: encode an outbound protocol message (request, response,
// event, hello, or meta shape) to JSON text for the wire. Protocol-shaped
// objects are JSON-serializable, so this does not throw for valid messages.
export function encodeMessage(message) {
  return JSON.stringify(message);
}

// Protocol_Codec: decode an inbound JSON text message into a protocol message
// object. Returns null when the text is not valid JSON so the caller can
// discard the message without executing an Action_Command (Req 6.3).
export function decodeMessage(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function isAllowedHost(url, allowlist, allowAll) {
  if (allowAll) return true;
  if (!Array.isArray(allowlist) || allowlist.length === 0) return false;
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return allowlist.some((pattern) => matchHost(host, String(pattern).trim().toLowerCase()));
}

// Supports exact hosts and leading-wildcard globs like "*.example.com".
export function matchHost(host, pattern) {
  if (!pattern) return false;
  if (pattern === "*") return true;
  if (pattern.startsWith("*.")) {
    const base = pattern.slice(2);
    return host === base || host.endsWith("." + base);
  }
  return host === pattern;
}

// Determine whether an Action_Command is a Sensitive_Action that warrants a
// confirmation prompt. `evaluate` and `upload` are always sensitive;
// `navigate` is sensitive only when the target host differs from the current
// host (same-host navigation is not sensitive). `currentHost` is the hostname
// of the controlled tab (may be null/empty when unknown) (Req 16.1).
export function isSensitiveAction(method, params, currentHost) {
  if (SENSITIVE_METHODS.has(method)) return true;
  if (method === "navigate") {
    let targetHost;
    try {
      targetHost = new URL(params?.url).hostname.toLowerCase();
    } catch {
      // Unparseable/missing target URL: treat as sensitive so it is surfaced
      // for confirmation rather than silently executed.
      return true;
    }
    const current = String(currentHost || "").toLowerCase();
    return targetHost !== current;
  }
  return false;
}

// Pure transform: map an allowlist (+ allow-all flag) to the minimal set of
// host origin patterns the agent needs for the optional host permission. Mirror
// of the service worker's previous inline logic so both call sites stay
// consistent (Req 22.4). Returns ["<all_urls>"] when allow-all is set.
export function agentNeededOrigins(allowlist, allowAll) {
  if (allowAll) return ["<all_urls>"];
  if (!Array.isArray(allowlist)) return [];
  return allowlist
    .map((h) => String(h).trim())
    .filter(Boolean)
    .map((h) => (h.startsWith("*.") ? `*://*.${h.slice(2)}/*` : `*://${h}/*`));
}

// Pure transform: map raw tab objects to the protocol's tab-list view, exposing
// identity (id/url/title/active) and a `controlled` flag marking the tab the
// agent currently drives (Req 18.4).
export function tabListView(tabs, controlledTabId) {
  if (!Array.isArray(tabs)) return [];
  return tabs.map((t) => ({
    id: t.id,
    url: t.url,
    title: t.title,
    active: t.active,
    controlled: t.id === controlledTabId
  }));
}

// Host-direct allowlist check (companion to isAllowedHost, which takes a URL).
// Used for the current-host guard where only the hostname is known. Mirrors the
// same matching rules: allow-all permits any host; otherwise the lower-cased
// host must match an allowlist entry (Req 12.6).
function isHostAllowed(host, allowlist, allowAll) {
  if (allowAll) return true;
  if (!Array.isArray(allowlist) || allowlist.length === 0) return false;
  const h = String(host || "").toLowerCase();
  if (!h) return false;
  return allowlist.some((pattern) => matchHost(h, String(pattern).trim().toLowerCase()));
}

// Best-effort hostname extraction for allowlist error messages.
function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return String(url || "");
  }
}

// Pure policy decision: the side-effect-free core of the enforcement pipeline.
// Token auth, rate limiting, sensitive-action confirmation, and execution are
// handled by the bridge; this function decides whether an Action_Command is
// allowed by the structural and mode gates and reports whether it is sensitive.
//
//   state = { paused, observeOnly, allowEval, allowlist, allowAllDomains, currentHost }
//
// Gates run in the design's normative order (ordering is significant):
//   1. method membership      (Req 5.1, 5.2)
//   2. pause (mutating)        (Req 17.2)
//   3. observe-only (mutating) (Req 13.1)
//   4. eval gate               (Req 14.1)
//   5. allowlist: target host  (Req 12.5) then current host (Req 12.6)
//
// Returns { allow, error?, sensitive }.
export function evaluatePolicy(method, params, state) {
  const {
    paused = false,
    observeOnly = false,
    allowEval = false,
    allowlist = [],
    allowAllDomains = false,
    currentHost = ""
  } = state || {};

  const sensitive = isSensitiveAction(method, params, currentHost);

  // 1. Method membership (Req 5.1, 5.2).
  if (!METHODS.has(method)) {
    return { allow: false, error: `Unknown method: ${method}`, code: RPC_ERROR_CODES.METHOD_NOT_FOUND, sensitive };
  }

  const mutating = MUTATING_METHODS.has(method);
  const blocked = RPC_ERROR_CODES.POLICY_BLOCKED;

  // 2. Pause gate: refuse mutating methods while paused (Req 17.2).
  if (mutating && paused) {
    return { allow: false, error: "Blocked: agent control is paused", code: blocked, sensitive };
  }

  // 3. Observe-only gate: refuse mutating methods in observe-only mode (Req 13.1).
  if (mutating && observeOnly) {
    return { allow: false, error: `Blocked: "${method}" is not allowed in observe-only mode`, code: blocked, sensitive };
  }

  // 4. Eval gate: refuse evaluation while the JS-eval permission is off (Req 14.1).
  if (EVAL_METHODS.has(method) && !allowEval) {
    return { allow: false, error: 'Blocked: JS evaluation is disabled (enable "allowEval")', code: blocked, sensitive };
  }

  // 5a. Target-host allowlist for navigation / tab creation (Req 12.5).
  if ((method === "navigate" || method === "tabs.new") && params?.url) {
    if (!isAllowedHost(params.url, allowlist, allowAllDomains)) {
      return { allow: false, error: `Blocked: ${hostOf(params.url)} is not in the allowlist`, code: blocked, sensitive };
    }
  }

  // 5b. Current-host allowlist for every State_Changing_Method (Req 12.6). Only
  // enforced when the current host is known (e.g. not about:blank).
  if (mutating && currentHost) {
    if (!isHostAllowed(currentHost, allowlist, allowAllDomains)) {
      return { allow: false, error: `Blocked: ${currentHost} is not in the allowlist`, code: blocked, sensitive };
    }
  }

  return { allow: true, sensitive };
}

// Pure rate-limit decision: returns true when admitting an action at `now`
// would keep the count within the 1-second sliding window at or below `max`.
// `times` is the list of prior action timestamps (ms). Refuse exactly when
// admitting would exceed `max` (Req 15.1, 15.3).
export function withinRateLimit(times, now, max) {
  const windowMs = 1000;
  const recent = (Array.isArray(times) ? times : []).filter((t) => now - t < windowMs);
  return recent.length < max;
}

// Pure timeout clamp: the effective wait equals the smaller of the requested
// timeout and 30000 ms, floored at 0 (non-negative). Non-finite input clamps to
// 0 (Req 7.3, 20.4).
export function clampTimeout(t) {
  const n = Number(t);
  if (!Number.isFinite(n)) return 0;
  return Math.min(Math.max(n, 0), 30000);
}

// Normalize an error into a serializable shape.
export function toError(err) {
  if (!err) return { message: "Unknown error" };
  if (typeof err === "string") return { message: err };
  return { message: err.message || String(err), name: err.name, stack: err.stack };
}
