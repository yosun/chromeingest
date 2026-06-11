// Agent bridge: connects the extension to a remote AI agent and executes the
// browser actions it requests, like a real user. Runs inside the MV3 service
// worker. Transport is pluggable: WebSocket (push) or HTTP long-poll.
//
// Safety model (all enforced here, not by the remote):
//   - Disabled by default; user must turn it on.
//   - Bearer token sent on connect; mismatch closes the channel.
//   - Domain allowlist; navigation/actions on non-allowed hosts are refused.
//   - observe-only mode blocks all mutating methods.
//   - allowEval gate for arbitrary JS evaluation (off by default).
//   - Rate limiting + a hard kill switch (stop()).
//   - Every action is logged to the activity log (chrome.storage.local).

import {
  METHODS,
  PROTOCOL_VERSION,
  RPC_ERROR_CODES,
  isAllowedHost,
  isSensitiveAction,
  isJsonRpcRequest,
  successResponse,
  errorResponse,
  rpcError,
  encodeMessage,
  decodeMessage,
  evaluatePolicy,
  withinRateLimit,
  makeRequestId
} from "./agent-protocol.js";
import { TOOL_DEFINITIONS } from "./agent-tools.js";
import { getAgentConfig, appendAgentLog, setAgentRuntime } from "./agent-storage.js";

export class AgentBridge {
  constructor() {
    this.status = "disconnected"; // disconnected | connecting | connected | error
    this.ws = null;
    this.pollAbort = null;
    this.config = null;
    this.controlledTabId = null;
    this.actionTimes = [];
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.shouldRun = false;
    this.lastError = null;
    this.paused = false;
    // Human-readable task framing mirrored into Agent_Runtime and attached to
    // Activity_Log entries during the session (Req 21.4).
    this.taskLabel = "";
    // chrome.tabs.onUpdated listener that emits navigation events for the
    // controlled tab; registered in start(), removed in stop() (Req 21.3).
    this.navListener = null;
    // Hook the service worker installs to route ingest() through the existing
    // dispatch() Capture_Pipeline without a circular import (Req 22.1). Set in
    // task 11; null until then so ingest reports unavailability.
    this.ingestHandler = null;
    // Pending Sensitive_Action confirmations, keyed by confirmation id. Each
    // value is { resolve, timer } so resolveConfirmation can settle the promise
    // and the timeout can auto-decline (Req 16.2-16.4).
    this.pendingConfirmations = new Map();
  }

  async loadConfig() {
    this.config = await getAgentConfig();
    return this.config;
  }

  async setStatus(status, extra = {}) {
    this.status = status;
    await setAgentRuntime({ status, paused: this.paused, lastError: this.lastError, controlledTabId: this.controlledTabId, taskLabel: this.taskLabel, ...extra });
    chrome.runtime.sendMessage({ type: "agent:status", status, paused: this.paused, controlledTabId: this.controlledTabId, error: this.lastError }).catch(() => {});
  }

  // ---------- lifecycle ----------
  async start() {
    await this.loadConfig();
    if (!this.config.enabled) throw new Error("Agent control is disabled in settings");
    if (!this.config.endpoint) throw new Error("No agent endpoint configured");
    this.shouldRun = true;
    this.lastError = null;
    await this.ensureControlledTab();
    this.registerNavListener();
    if (this.config.transport === "websocket") this.connectWebSocket();
    else this.connectLongPoll();
  }

  async stop(reason = "stopped by user") {
    this.shouldRun = false;
    this.lastError = reason && reason !== "stopped by user" ? reason : null;
    clearTimeout(this.reconnectTimer);
    this.removeNavListener();
    if (this.ws) { try { this.ws.close(1000, reason); } catch {} this.ws = null; }
    if (this.pollAbort) { try { this.pollAbort.abort(); } catch {} this.pollAbort = null; }
    // Auto-decline any in-flight Sensitive_Action confirmations so their
    // promises settle (and timers clear) when the channel is torn down.
    for (const id of [...this.pendingConfirmations.keys()]) {
      this.resolveConfirmation(id, false);
    }
    await this.clearMarks().catch(() => {});
    await this.setStatus("disconnected");
    await appendAgentLog({ kind: "system", message: `Agent channel ${reason}` });
  }

  // ---------- pause / resume ----------
  // While paused, State_Changing_Methods are refused by the policy (Req 17.2)
  // but Observation_Methods still run (Req 17.3). Resuming restores execution
  // of State_Changing_Methods (Req 17.4). The flag is mirrored into
  // Agent_Runtime so the UI/runtime reflects the paused state.
  async pause() {
    this.paused = true;
    await this.setStatus(this.status);
    await appendAgentLog({ kind: "system", message: "Agent control paused" });
  }

  async resume() {
    this.paused = false;
    await this.setStatus(this.status);
    await appendAgentLog({ kind: "system", message: "Agent control resumed" });
  }

  // ---------- task framing ----------
  // Set/clear the human-readable task label. The label is held in memory and
  // mirrored into Agent_Runtime so appendAgentLog can attach it to entries
  // recorded during the session (Req 21.4).
  async setTask(label) {
    this.taskLabel = typeof label === "string" ? label : "";
    await setAgentRuntime({
      status: this.status,
      paused: this.paused,
      lastError: this.lastError,
      controlledTabId: this.controlledTabId,
      taskLabel: this.taskLabel
    });
  }

  async clearTask() {
    return this.setTask("");
  }

  // ---------- navigation events ----------
  // Register a single chrome.tabs.onUpdated listener that emits a "navigation"
  // event to the Remote_Agent whenever the controlled tab finishes loading
  // (Req 21.3). Idempotent: re-registering replaces the previous listener.
  registerNavListener() {
    this.removeNavListener();
    const listener = (tabId, info, tab) => {
      if (tabId !== this.controlledTabId) return;
      if (info.status !== "complete") return;
      const url = tab?.url;
      const title = tab?.title;
      this.emitEvent("navigation", { url, title });
    };
    this.navListener = listener;
    chrome.tabs.onUpdated.addListener(listener);
  }

  removeNavListener() {
    if (this.navListener) {
      try { chrome.tabs.onUpdated.removeListener(this.navListener); } catch {}
      this.navListener = null;
    }
  }

  // Send an unsolicited protocol event to the Remote_Agent over the active
  // transport (Req 21.3). Wire shape: { type: "event", event, data }. WebSocket
  // uses the existing send(); long-poll POSTs to the configured endpoint.
  emitEvent(event, data) {
    const message = { type: "event", event, data };
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return this.send(message);
    }
    // Only the long-poll transport can deliver events over HTTP POST; on the
    // websocket transport a closed socket means there is nowhere to send.
    if (this.config?.transport === "longpoll" && this.config?.endpoint) {
      const url = new URL(this.config.endpoint);
      fetch(url.toString(), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...this.authHeaders() },
        body: encodeMessage(message)
      }).catch(() => {});
      return true;
    }
    return false;
  }

  // Exponential backoff starting at 2 s, capped at 30 s; the attempt counter
  // resets when a connection opens successfully.
  scheduleReconnect() {
    if (!this.shouldRun || !this.config.autoReconnect) return;
    clearTimeout(this.reconnectTimer);
    const delay = Math.min(2000 * 2 ** this.reconnectAttempts, 30000);
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      if (this.shouldRun) {
        if (this.config.transport === "websocket") this.connectWebSocket();
        else this.connectLongPoll();
      }
    }, delay);
  }

  // ---------- WebSocket transport ----------
  connectWebSocket() {
    this.setStatus("connecting");
    let url;
    try {
      url = new URL(this.config.endpoint);
    } catch {
      this.lastError = "Invalid endpoint URL";
      this.setStatus("error");
      return;
    }
    if (this.config.token) url.searchParams.set("token", this.config.token);

    let ws;
    try {
      ws = new WebSocket(url.toString());
    } catch (e) {
      this.lastError = String(e.message || e);
      this.setStatus("error");
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = async () => {
      this.reconnectAttempts = 0;
      await this.setStatus("connected");
      this.send({ type: "hello", protocol: PROTOCOL_VERSION, token: this.config.token, capabilities: this.capabilities() });
      await appendAgentLog({ kind: "system", message: "Connected to agent (websocket)" });
    };
    ws.onmessage = async (ev) => {
      const msg = decodeMessage(ev.data);
      if (msg === null) return; // invalid JSON: discard, no response (Req 6.3)
      const response = await this.handleRequest(msg);
      if (response) this.send(response);
    };
    ws.onerror = () => { this.lastError = "WebSocket error"; };
    ws.onclose = async () => {
      this.ws = null;
      if (!this.shouldRun) return;
      if (this.config.autoReconnect) {
        await this.setStatus("connecting");
        this.scheduleReconnect();
      } else {
        // No reconnect coming: don't leave the status stuck on "connecting".
        await this.setStatus("error", { lastError: this.lastError || "Connection closed" });
      }
    };
  }

  send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(encodeMessage(obj));
      return true;
    }
    return false;
  }

  // ---------- HTTP long-poll transport ----------
  // Protocol (auth via the Authorization: Bearer header):
  //   GET  {endpoint}  -> returns one pending request (or 204 no-content)
  //   POST {endpoint}  -> delivers the id-correlated response (or an event)
  async connectLongPoll() {
    this.reconnectAttempts = 0;
    await this.setStatus("connected");
    await appendAgentLog({ kind: "system", message: "Connected to agent (long-poll)" });
    while (this.shouldRun) {
      this.pollAbort = new AbortController();
      try {
        const url = new URL(this.config.endpoint);
        const res = await fetch(url.toString(), {
          method: "GET",
          headers: this.authHeaders(),
          signal: this.pollAbort.signal
        });
        if (res.status === 204) continue;
        if (!res.ok) { await this.sleep(1500); continue; }
        const text = await res.text();
        const msg = decodeMessage(text);
        if (msg === null) continue; // invalid JSON: discard, no response (Req 6.3)
        const response = await this.handleRequest(msg);
        if (response) {
          await fetch(url.toString(), {
            method: "POST",
            headers: { "Content-Type": "application/json", ...this.authHeaders() },
            body: encodeMessage(response)
          }).catch(() => {});
        }
      } catch (e) {
        if (this.pollAbort?.signal.aborted) break;
        await this.sleep(1500);
      }
    }
  }

  authHeaders() {
    return this.config.token ? { Authorization: `Bearer ${this.config.token}` } : {};
  }

  sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  capabilities() {
    return {
      protocol: PROTOCOL_VERSION,
      methods: [...METHODS],
      observeOnly: this.config.observeOnly,
      allowEval: this.config.allowEval,
      allowlist: this.config.allowAllDomains ? ["*"] : this.config.allowlist
    };
  }

  // ---------- request handling ----------
  // Accepts both wire dialects (JSON-RPC 2.0 and legacy { id, method, params })
  // and answers in the dialect the request arrived in (see docs/PROTOCOL.md).
  async handleRequest(msg) {
    if (!msg || typeof msg !== "object") return null;
    if (msg.type === "hello" || msg.type === "ack" || msg.type === "ping") {
      return msg.type === "ping" ? { type: "pong" } : null;
    }
    const { id, method, params } = msg;
    if (!method) return null;
    const jsonrpc = isJsonRpcRequest(msg);

    // Verify token if the server re-sends it per-message.
    if (this.config.token && msg.token && msg.token !== this.config.token) {
      return errorResponse(id, rpcError("Bad token", RPC_ERROR_CODES.AUTH_FAILED), jsonrpc);
    }

    try {
      const state = await this.policyState();
      const decision = evaluatePolicy(method, params, state);
      if (!decision.allow) throw rpcError(decision.error, decision.code);
      this.rateLimit();
      // Final gate before execution: a Sensitive_Action requires user approval
      // when confirmation-required mode is on. requestConfirmation withholds
      // execution until the user responds (or the timeout fires); decline/timeout
      // resolve false and map to an id-correlated error here (Req 16.1-16.4).
      if (isSensitiveAction(method, params, state.currentHost) && this.config.confirmRequired) {
        const outcome = {};
        const approved = await this.requestConfirmation(method, params, outcome);
        if (!approved) {
          throw rpcError(outcome.reason === "timeout"
            ? `Confirmation for "${method}" timed out`
            : `Sensitive action "${method}" was declined`,
          RPC_ERROR_CODES.CONFIRMATION_DECLINED);
        }
      }
      const result = await this.execute(method, params || {});
      await appendAgentLog({ kind: "action", method, params: this.redact(params), ok: true });
      return successResponse(id, result, jsonrpc);
    } catch (err) {
      await appendAgentLog({ kind: "action", method, params: this.redact(params), ok: false, error: String(err.message || err) });
      return errorResponse(id, err, jsonrpc);
    }
  }

  // Request user approval for a Sensitive_Action and resolve to a boolean
  // (Req 16). When confirmation-required mode is off, approve immediately. When
  // on, emit an `agent:confirm` runtime message carrying a unique confirmation
  // id, the method, and redacted params, then withhold execution until the
  // service worker calls resolveConfirmation() in response to the user's choice
  // (Req 16.2). Decline resolves false (Req 16.3); no response within
  // `confirmTimeoutMs` auto-declines and resolves false (Req 16.4). Pending
  // confirmations are tracked in `pendingConfirmations` keyed by id.
  requestConfirmation(method, params, outcome = {}) {
    if (!this.config.confirmRequired) return Promise.resolve(true);
    const confirmId = makeRequestId();
    const timeoutMs = this.config.confirmTimeoutMs ?? 30000;
    return new Promise((resolve) => {
      const settle = (approved, reason) => {
        const pending = this.pendingConfirmations.get(confirmId);
        if (!pending) return; // already settled
        clearTimeout(pending.timer);
        this.pendingConfirmations.delete(confirmId);
        if (!approved) outcome.reason = reason || "declined";
        resolve(!!approved);
      };
      const timer = setTimeout(() => settle(false, "timeout"), timeoutMs);
      this.pendingConfirmations.set(confirmId, {
        resolve: (approved) => settle(approved, "declined"),
        timer
      });
      chrome.runtime.sendMessage({
        type: "agent:confirm",
        id: confirmId,
        method,
        params: this.redact(params)
      }).catch(() => {});
    });
  }

  // Settle a pending confirmation in response to the user's choice, relayed by
  // the service worker from an `agent:confirmResponse` message (Req 16.3). No-op
  // when the id is unknown (already resolved, timed out, or never existed).
  resolveConfirmation(id, approved) {
    const pending = this.pendingConfirmations.get(id);
    if (!pending) return false;
    pending.resolve(approved);
    return true;
  }

  redact(params) {
    if (!params) return params;
    const clone = { ...params };
    if (typeof clone.text === "string" && clone.text.length > 80) clone.text = clone.text.slice(0, 80) + "…";
    return clone;
  }

  // Build the pure-policy state from current config + runtime, including the
  // controlled tab's current host (empty string when unknown). `paused` reflects
  // the in-memory pause flag (Req 17.2-17.4).
  async policyState() {
    return {
      paused: this.paused,
      observeOnly: this.config.observeOnly,
      allowEval: this.config.allowEval,
      allowlist: this.config.allowlist,
      allowAllDomains: this.config.allowAllDomains,
      currentHost: await this.currentHost()
    };
  }

  // Hostname of the controlled tab, or "" when unknown / not a real page
  // (e.g. chrome:// or about: pages, or no controlled tab yet).
  async currentHost() {
    if (this.controlledTabId == null) return "";
    const tab = await chrome.tabs.get(this.controlledTabId).catch(() => null);
    if (!tab?.url) return "";
    if (tab.url.startsWith("chrome://") || tab.url.startsWith("about:")) return "";
    try {
      return new URL(tab.url).hostname;
    } catch {
      return "";
    }
  }

  rateLimit() {
    const now = Date.now();
    const windowMs = 1000;
    const max = this.config.maxActionsPerSecond || 10;
    this.actionTimes = this.actionTimes.filter((t) => now - t < windowMs);
    if (!withinRateLimit(this.actionTimes, now, max)) {
      throw rpcError("Rate limit exceeded", RPC_ERROR_CODES.RATE_LIMITED);
    }
    this.actionTimes.push(now);
  }

  // ---------- controlled tab ----------
  async ensureControlledTab() {
    if (this.controlledTabId != null) {
      const tab = await chrome.tabs.get(this.controlledTabId).catch(() => null);
      if (tab) return tab;
      this.controlledTabId = null;
    }
    if (this.config.useActiveTab) {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (tab) { this.controlledTabId = tab.id; return tab; }
    }
    const tab = await chrome.tabs.create({ url: this.config.homeUrl || "about:blank", active: this.config.foreground });
    this.controlledTabId = tab.id;
    return tab;
  }

  async currentTab() {
    return this.ensureControlledTab();
  }

  async guardCurrentHost() {
    const tab = await chrome.tabs.get(this.controlledTabId).catch(() => null);
    if (!tab?.url) return;
    if (tab.url.startsWith("chrome://") || tab.url.startsWith("about:")) return;
    if (!isAllowedHost(tab.url, this.config.allowlist, this.config.allowAllDomains)) {
      throw new Error(`Blocked: current page ${hostOf(tab.url)} is not in the allowlist`);
    }
  }

  async injectDom(tabId) {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content/agent-dom.js"]
    }).catch(() => {});
  }

  async callDom(action, params) {
    const tab = await this.currentTab();
    await this.guardCurrentHost();
    await this.injectDom(tab.id);
    const res = await chrome.tabs.sendMessage(tab.id, { target: "agent-dom", action, params }).catch(async (e) => {
      // retry once after (re)injecting
      await this.injectDom(tab.id);
      return chrome.tabs.sendMessage(tab.id, { target: "agent-dom", action, params });
    });
    if (!res) throw new Error("No response from page (content script not reachable)");
    if (!res.ok) throw new Error(res.error || "DOM action failed");
    return res.result;
  }

  async clearMarks() {
    if (this.controlledTabId == null) return;
    await chrome.tabs.sendMessage(this.controlledTabId, { target: "agent-dom", action: "clearMarks", params: {} }).catch(() => {});
  }

  // ---------- method execution ----------
  async execute(method, params) {
    switch (method) {
      case "ping":
        return { pong: true, protocol: PROTOCOL_VERSION, ts: Date.now() };
      case "describe":
        return { protocol: PROTOCOL_VERSION, capabilities: this.capabilities(), tools: TOOL_DEFINITIONS };
      case "getState":
        return this.callDom("getState", params);
      case "snapshot":
        return this.callDom("snapshot", params);
      case "extract":
        return this.callDom("extract", params);
      case "screenshot":
        return this.screenshot(params);

      case "navigate": {
        const tab = await this.currentTab();
        await chrome.tabs.update(tab.id, { url: params.url });
        if (params.waitForLoad !== false) await this.waitForTabLoad(tab.id, params.timeout);
        return { url: params.url };
      }
      case "goBack": {
        const tab = await this.currentTab();
        await chrome.tabs.goBack(tab.id).catch(() => { throw new Error("Cannot go back"); });
        await this.waitForTabLoad(tab.id);
        return { ok: true };
      }
      case "goForward": {
        const tab = await this.currentTab();
        await chrome.tabs.goForward(tab.id).catch(() => { throw new Error("Cannot go forward"); });
        await this.waitForTabLoad(tab.id);
        return { ok: true };
      }
      case "reload": {
        const tab = await this.currentTab();
        await chrome.tabs.reload(tab.id);
        await this.waitForTabLoad(tab.id);
        return { ok: true };
      }

      case "click":
      case "type":
      case "pressKey":
      case "scroll":
      case "hover":
      case "selectOption":
      case "upload":
      case "waitFor":
        return this.callDom(method, params);

      case "evaluate":
        return this.evaluate(params);

      case "ingest":
        return this.ingest(params);

      case "tabs.list": {
        const tabs = await chrome.tabs.query({});
        return tabs.map((t) => ({ id: t.id, url: t.url, title: t.title, active: t.active, controlled: t.id === this.controlledTabId }));
      }
      case "tabs.new": {
        if (params.url && !isAllowedHost(params.url, this.config.allowlist, this.config.allowAllDomains)) {
          throw new Error(`Blocked: ${hostOf(params.url)} is not in the allowlist`);
        }
        const tab = await chrome.tabs.create({ url: params.url || "about:blank", active: !!params.active });
        if (params.control) this.controlledTabId = tab.id;
        return { id: tab.id };
      }
      case "tabs.activate": {
        await chrome.tabs.update(params.tabId, { active: true });
        if (params.control) this.controlledTabId = params.tabId;
        return { ok: true };
      }
      case "tabs.close": {
        await chrome.tabs.remove(params.tabId);
        if (params.tabId === this.controlledTabId) this.controlledTabId = null;
        return { ok: true };
      }
      default:
        throw new Error(`Unsupported method: ${method}`);
    }
  }

  async screenshot(params = {}) {
    const tab = await this.currentTab();
    // captureVisibleTab grabs whatever is visible in the window, so make sure
    // the controlled tab is the active one in its window first.
    if (this.config.foreground !== false) {
      await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
      await this.sleep(80);
    }
    let nodes = null;
    let marksApplied = false;
    if (params.marks) {
      // If applying the marks overlay fails, degrade gracefully: capture the
      // screenshot without marks and still return a successful result (Req 11.6).
      try {
        const snap = await this.callDom("snapshot", { viewportOnly: true, marks: true, max: params.max ?? 120 });
        nodes = snap.elements;
        marksApplied = true;
      } catch {
        nodes = null;
        marksApplied = false;
      }
    }
    let dataUrl;
    try {
      dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
        format: params.format === "png" ? "png" : "jpeg",
        quality: params.quality ?? 60
      });
    } catch (e) {
      throw new Error("Screenshot failed (the controlled tab must be active/visible; enable 'foreground'): " + (e.message || e));
    } finally {
      // Never leave the numbered overlay on the page, even when capture fails.
      if (marksApplied) await this.clearMarks();
    }
    return { dataUrl, marks: nodes ? nodes.map((n) => ({ ref: n.ref, role: n.role, name: n.name, rect: n.rect })) : undefined };
  }

  async evaluate(params) {
    const tab = await this.currentTab();
    await this.guardCurrentHost();
    const expression = String(params.expression ?? params.code ?? "");
    if (!expression) throw new Error("evaluate requires an expression");
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: params.world === "main" ? "MAIN" : "ISOLATED",
      args: [expression],
      func: (expr) => {
        try {
          // eslint-disable-next-line no-new-func
          const out = new Function(`return (${expr})`)();
          return { value: out === undefined ? null : JSON.parse(JSON.stringify(out)) };
        } catch (e1) {
          try {
            // eslint-disable-next-line no-new-func
            const out = new Function(expr)();
            return { value: out === undefined ? null : JSON.parse(JSON.stringify(out)) };
          } catch (e2) {
            return { error: String(e2.message || e2) };
          }
        }
      }
    });
    if (result?.error) throw new Error(result.error);
    return result?.value ?? null;
  }

  // Route a capture through the existing dispatch() Capture_Pipeline (Req 22).
  // dispatch() lives in service_worker.js; to avoid a circular import the
  // service worker installs `ingestHandler` (task 11), which performs the
  // dispatch and history recording and returns { historyId, status,
  // backendName }. When the handler signals a history-recording failure, the
  // dispatch result is still returned with the recording failure note attached
  // (Req 22.2, 22.3). Params: { mode?, backendId?, dryRun? } (Req 22.1).
  async ingest(params = {}) {
    if (typeof this.ingestHandler !== "function") {
      throw new Error("ingest is not available");
    }
    const capture = {
      mode: params.mode,
      backendId: params.backendId,
      dryRun: params.dryRun
    };
    const result = await this.ingestHandler(capture);
    return result;
  }

  async waitForTabLoad(tabId, timeout = 15000) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (done) return; done = true; chrome.tabs.onUpdated.removeListener(listener); clearTimeout(timer); resolve(); };
      const listener = (id, info) => { if (id === tabId && info.status === "complete") finish(); };
      chrome.tabs.onUpdated.addListener(listener);
      const timer = setTimeout(finish, Math.min(timeout, 30000));
      // In case it's already complete.
      chrome.tabs.get(tabId).then((t) => { if (t.status === "complete") finish(); }).catch(() => finish());
    });
  }
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return url; }
}

export const agentBridge = new AgentBridge();
