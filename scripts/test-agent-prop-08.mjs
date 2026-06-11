// Feature: agent-browsing, Property 8: WebSocket connection carries the token as a query parameter
//
// Property 8: WebSocket connection carries the token as a query parameter
// Validates: Requirements 3.1
//
// For any configured token, the WebSocket connection URL built for a configured
// endpoint includes that token as the `token` query parameter.
//
// AgentBridge.connectWebSocket() builds `url = new URL(this.config.endpoint)`
// and, when `this.config.token` is set, calls `url.searchParams.set("token",
// token)` before `new WebSocket(url.toString())`. To observe the URL without a
// real socket we install a WebSocket mock (its instances capture `.url`) and a
// chrome mock (setStatus/appendAgentLog touch chrome.*).

import fc from "fast-check";
import { installWebSocketMock, installChromeMock, ok } from "./agent-test-helpers.mjs";
import { AgentBridge } from "../extension/lib/agent-bridge.js";

// Build a ws:// or wss:// endpoint from a generated scheme, host, and path.
const endpointArb = fc.record({
  scheme: fc.constantFrom("ws", "wss"),
  host: fc.domain(),
  path: fc.constantFrom("", "/", "/agent", "/ws/connect")
}).map(({ scheme, host, path }) => `${scheme}://${host}${path}`);

// Non-empty token (truthy so `if (this.config.token)` runs). Arbitrary
// characters are fine: searchParams.set encodes them and URL parsing decodes
// them back, so the round-trip must preserve the exact token.
const tokenArb = fc.string({ minLength: 1, maxLength: 64 }).filter((t) => t.length > 0);

function makeConfig(endpoint, token) {
  return {
    endpoint,
    token,
    transport: "websocket",
    observeOnly: true,
    allowEval: false,
    allowlist: [],
    allowAllDomains: false,
    autoReconnect: false
  };
}

function cleanup(bridge) {
  // Never leave reconnect timers or "running" state behind.
  bridge.shouldRun = false;
  clearTimeout(bridge.reconnectTimer);
  bridge.reconnectTimer = null;
  bridge.ws = null;
}

// ---------------------------------------------------------------------------
// Main property: a configured non-empty token appears as the `token` query
// parameter on the constructed WebSocket URL.
// ---------------------------------------------------------------------------
const chromeMock = installChromeMock();
const wsMock = installWebSocketMock();

try {
  fc.assert(
    fc.property(endpointArb, tokenArb, (endpoint, token) => {
      wsMock.instances.length = 0;
      const bridge = new AgentBridge();
      bridge.config = makeConfig(endpoint, token);
      bridge.shouldRun = true;

      bridge.connectWebSocket();

      try {
        if (wsMock.instances.length !== 1) return false;
        const url = new URL(wsMock.instances[0].url);
        return url.searchParams.get("token") === token;
      } finally {
        cleanup(bridge);
      }
    }),
    { numRuns: 100 }
  );

  ok("Property 8: configured token is carried as the `token` query parameter", true);

  // -------------------------------------------------------------------------
  // Boundary: when the token is empty, no `token` query parameter is added
  // (the `if (this.config.token)` guard is falsy for "").
  // -------------------------------------------------------------------------
  fc.assert(
    fc.property(endpointArb, (endpoint) => {
      wsMock.instances.length = 0;
      const bridge = new AgentBridge();
      bridge.config = makeConfig(endpoint, "");
      bridge.shouldRun = true;

      bridge.connectWebSocket();

      try {
        if (wsMock.instances.length !== 1) return false;
        const url = new URL(wsMock.instances[0].url);
        return !url.searchParams.has("token");
      } finally {
        cleanup(bridge);
      }
    }),
    { numRuns: 100 }
  );

  ok("Property 8: empty token adds no `token` query parameter", true);
} finally {
  // connectWebSocket() fires setStatus("connecting") without awaiting it, which
  // touches chrome.* on a later microtask/macrotask turn. Drain those before
  // restoring the mocks so deferred chrome calls don't hit a torn-down global.
  await new Promise((resolve) => setTimeout(resolve, 0));
  wsMock.restore();
  chromeMock.restore();
}

console.log("\nall test-agent-prop-08 tests passed");
