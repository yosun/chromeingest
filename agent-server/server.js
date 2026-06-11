#!/usr/bin/env node
// Reference agent server for the Chrome Ingest extension.
//
// The extension connects here as a WebSocket *client* (you run this server,
// the browser dials out to it). Requests are JSON-RPC 2.0 (the extension also
// accepts and answers the legacy { id, method, params } dialect; this server
// understands both response shapes). This file exposes a tiny in-process API
// so an agent loop (LLM or scripted) can call browser actions as promises.
//
// Usage:
//   TOKEN=yourtoken node server.js
//   # then in the extension options: endpoint = ws://localhost:8787  token = yourtoken
//
// Then either:
//   - drive it from another module (see demo-driver.js or the cloud drivers
//     in docs/CLOUD-AGENTS.md), or
//   - type ad-hoc JSON requests on stdin, e.g.:
//       {"method":"navigate","params":{"url":"https://example.com"}}
//       {"method":"snapshot","params":{"withText":true}}

import { WebSocketServer } from "ws";
import readline from "node:readline";
import { randomUUID, timingSafeEqual } from "node:crypto";

const PORT = process.env.PORT ? Number(process.env.PORT) : 8787;
const TOKEN = process.env.TOKEN || "";

const wss = new WebSocketServer({ port: PORT });
console.log(`[agent-server] listening on ws://localhost:${PORT}`);
if (TOKEN) console.log("[agent-server] token auth enabled");
else console.warn("[agent-server] WARNING: no TOKEN set (accepting any client)");

/** @type {import('ws').WebSocket | null} */
let client = null;
const pending = new Map(); // id -> { resolve, reject, timer }

function tokenMatches(supplied) {
  if (!TOKEN) return true;
  const a = Buffer.from(String(supplied || ""));
  const b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function isConnected() {
  return !!client && client.readyState === 1;
}

export function call(method, params = {}, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    if (!isConnected()) return reject(new Error("No extension connected"));
    const id = randomUUID();
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timeout waiting for ${method}`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    client.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  });
}

const listeners = new Set();
export function onConnect(fn) { listeners.add(fn); return () => listeners.delete(fn); }

const eventListeners = new Set();
// Subscribe to unsolicited extension events (e.g. navigation). fn(event, data).
export function onEvent(fn) { eventListeners.add(fn); return () => eventListeners.delete(fn); }

wss.on("connection", (ws, req) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (!tokenMatches(url.searchParams.get("token") || "")) {
    console.warn("[agent-server] rejected client: bad token");
    ws.close(4001, "bad token");
    return;
  }
  if (client && client.readyState === 1) {
    console.warn("[agent-server] replacing existing extension connection");
    try { client.close(1000, "replaced by new connection"); } catch {}
  }
  console.log("[agent-server] extension connected");
  client = ws;

  ws.on("message", (data) => {
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (msg.type === "hello") {
      console.log("[agent-server] hello:", JSON.stringify(msg.capabilities || {}));
      for (const fn of listeners) Promise.resolve(fn(api)).catch((e) => console.error(e));
      return;
    }
    if (msg.type === "pong") return;
    // Unsolicited events arrive as JSON-RPC notifications ({ method: "event" })
    // or the legacy { type: "event" } shape.
    if (msg.type === "event" || (msg.jsonrpc === "2.0" && msg.method === "event" && msg.id === undefined)) {
      const event = msg.event ?? msg.params?.event;
      const data2 = msg.data ?? msg.params?.data;
      for (const fn of eventListeners) Promise.resolve(fn(event, data2)).catch((e) => console.error(e));
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, timer } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      // JSON-RPC 2.0: { result } | { error: { code, message } }
      // legacy:       { ok: true, result } | { ok: false, error: { message } }
      if (msg.jsonrpc === "2.0") {
        if ("error" in msg && msg.error) reject(Object.assign(new Error(msg.error.message || "action failed"), { code: msg.error.code }));
        else resolve(msg.result);
      } else if (msg.ok) {
        resolve(msg.result);
      } else {
        reject(new Error(msg.error?.message || "action failed"));
      }
    }
  });

  ws.on("close", () => {
    console.log("[agent-server] extension disconnected");
    if (client === ws) client = null;
    for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(new Error("disconnected")); }
    pending.clear();
  });
});

// Convenience API surface mirroring the protocol.
export const api = {
  call,
  isConnected,
  onEvent,
  ping: () => call("ping"),
  describe: () => call("describe"),
  getState: () => call("getState"),
  snapshot: (p) => call("snapshot", p),
  extract: (p) => call("extract", p),
  screenshot: (p) => call("screenshot", p),
  navigate: (url, p = {}) => call("navigate", { url, ...p }),
  goBack: () => call("goBack"),
  goForward: () => call("goForward"),
  reload: () => call("reload"),
  click: (target, p = {}) => call("click", { ...normalizeTarget(target), ...p }),
  type: (target, text, p = {}) => call("type", { ...normalizeTarget(target), text, ...p }),
  pressKey: (key, p = {}) => call("pressKey", { key, ...p }),
  scroll: (p) => call("scroll", p),
  hover: (target) => call("hover", normalizeTarget(target)),
  selectOption: (target, opt) => call("selectOption", { ...normalizeTarget(target), ...opt }),
  waitFor: (p) => call("waitFor", p),
  evaluate: (expression) => call("evaluate", { expression }),
  ingest: (p) => call("ingest", p),
  tabs: {
    list: () => call("tabs.list"),
    new: (p) => call("tabs.new", p),
    activate: (p) => call("tabs.activate", p),
    close: (p) => call("tabs.close", p)
  }
};

function normalizeTarget(target) {
  if (typeof target === "number") return { ref: target };
  if (typeof target === "string") return { selector: target };
  return target || {};
}

// Simple stdin REPL so you can poke at it without writing a driver.
if (process.stdin.isTTY) {
  const rl = readline.createInterface({ input: process.stdin });
  console.log('[agent-server] type JSON like {"method":"snapshot","params":{}} and press enter');
  rl.on("line", async (line) => {
    line = line.trim();
    if (!line) return;
    let msg;
    try { msg = JSON.parse(line); } catch { console.error("invalid JSON"); return; }
    try {
      const result = await call(msg.method, msg.params || {});
      console.log(JSON.stringify(result, null, 2));
    } catch (e) {
      console.error("error:", e.message);
    }
  });
}
