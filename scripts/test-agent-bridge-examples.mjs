// Feature: agent-browsing — Example tests: confirmation, stop, and connect refusals
//
// Validates: Requirements 2.5, 2.6, 3.2, 4.1, 4.2, 16.2, 16.3, 16.4, 17.1, 17.5
//
// These are EXAMPLE tests (assert specific cases), not property-based. They
// drive AgentBridge through concrete scenarios using the shared chrome /
// WebSocket / fetch mocks and the deterministic fake-timer harness:
//
//   - Sensitive_Action confirmation: withhold execution while pending, refuse
//     with a declined error on decline (16.2, 16.3), and refuse with a timeout
//     error when no response arrives within confirmTimeoutMs (16.4).
//   - Emergency stop: stop() closes the channel, clears element marks, halts
//     execution, and auto-declines pending confirmations (17.1, 17.5).
//   - start() refusals: rejects when control is disabled (2.5) or no endpoint
//     is configured (2.6).
//   - Long-poll auth header shape: Bearer header when a token is set, omitted
//     when empty (3.2).
//   - Reconnect scheduling: reopen ~2000 ms later when auto-reconnect is on
//     (4.1), no reconnect scheduled when it is off (4.2).
//
// The filename matches the test-agent-*.mjs pattern so the discovery runner
// `scripts/run-agent-tests.mjs` picks it up automatically. Assertions run on
// import and throw on failure; all mocks/timers are restored at the end.

import {
  installChromeMock,
  installWebSocketMock,
  installFetchMock,
  installFakeTimers,
  ok,
  eq
} from "./agent-test-helpers.mjs";
import { AgentBridge } from "../extension/lib/agent-bridge.js";

// Flush pending microtasks so an un-awaited async call (e.g. handleRequest)
// advances past its internal awaits up to the next suspension point. Works
// regardless of whether fake timers are installed (timers are macrotasks).
async function flush(n = 20) {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

// Permissive policy config so a Sensitive_Action reaches the confirmation gate.
function confirmConfig(extra = {}) {
  return {
    token: "",
    observeOnly: false,
    allowEval: true,
    allowlist: ["*"],
    allowAllDomains: true,
    maxActionsPerSecond: 1000000,
    confirmRequired: true,
    confirmTimeoutMs: 5000,
    ...extra
  };
}

// Find the most recent `agent:confirm` runtime.sendMessage call on the mock.
function lastConfirmMessage(chrome) {
  for (let i = chrome.calls.length - 1; i >= 0; i--) {
    const c = chrome.calls[i];
    if (c.api === "runtime.sendMessage" && c.args[0]?.type === "agent:confirm") {
      return c.args[0];
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 1. Confirmation WITHHOLD + DECLINE (Req 16.2, 16.3)
// ---------------------------------------------------------------------------
async function testConfirmDecline() {
  const { chrome, restore } = installChromeMock({ tabs: [{ id: 1, url: "https://example.com/", title: "Example" }] });
  try {
    const bridge = new AgentBridge();
    bridge.config = confirmConfig();
    bridge.controlledTabId = 1;
    bridge.currentHost = async () => "example.com";

    let executeCalls = 0;
    bridge.execute = async () => { executeCalls++; return { ran: true }; };

    // Fire the request but DO NOT await it: execution must be withheld while the
    // confirmation is pending.
    const pending = bridge.handleRequest({ id: "req-decline", method: "evaluate", params: { expression: "1+1" } });
    await flush();

    // Withheld: execute has not run yet (Req 16.2).
    eq("decline: execute withheld while confirmation pending", executeCalls, 0);

    const confirmMsg = lastConfirmMessage(chrome);
    ok("decline: agent:confirm message emitted", !!confirmMsg && confirmMsg.method === "evaluate");
    ok("decline: pending confirmation tracked", bridge.pendingConfirmations.size === 1);

    // User declines.
    const settled = bridge.resolveConfirmation(confirmMsg.id, false);
    ok("decline: resolveConfirmation reports a known id", settled === true);

    const response = await pending;
    eq("decline: response ok is false", response.ok, false);
    ok("decline: error message reports the action was declined", /declined/i.test(response.error.message));
    eq("decline: execute never ran", executeCalls, 0);
    ok("decline: pending confirmation cleared", bridge.pendingConfirmations.size === 0);
  } finally {
    restore();
  }
}

// ---------------------------------------------------------------------------
// 2. Confirmation TIMEOUT (Req 16.4)
// ---------------------------------------------------------------------------
async function testConfirmTimeout() {
  const { chrome, restore } = installChromeMock({ tabs: [{ id: 1, url: "https://example.com/", title: "Example" }] });
  const timers = installFakeTimers();
  try {
    const bridge = new AgentBridge();
    bridge.config = confirmConfig({ confirmTimeoutMs: 5000 });
    bridge.controlledTabId = 1;
    bridge.currentHost = async () => "example.com";

    let executeCalls = 0;
    bridge.execute = async () => { executeCalls++; return { ran: true }; };

    const pending = bridge.handleRequest({ id: "req-timeout", method: "evaluate", params: { expression: "1+1" } });
    await flush();

    const confirmMsg = lastConfirmMessage(chrome);
    ok("timeout: agent:confirm message emitted", !!confirmMsg);
    eq("timeout: execute withheld before timeout", executeCalls, 0);

    // Advance virtual time past the confirmation timeout; no user response.
    await timers.tick(5001);

    const response = await pending;
    eq("timeout: response ok is false", response.ok, false);
    ok("timeout: error message reports a timeout", /timed out|timeout/i.test(response.error.message));
    eq("timeout: execute never ran", executeCalls, 0);
    ok("timeout: pending confirmation cleared", bridge.pendingConfirmations.size === 0);
  } finally {
    timers.restore();
    restore();
  }
}

// ---------------------------------------------------------------------------
// 3. stop() halts the channel (Req 17.1, 17.5)
// ---------------------------------------------------------------------------
async function testStopHalts() {
  const { chrome, restore } = installChromeMock({ tabs: [{ id: 1, url: "https://example.com/", title: "Example" }] });
  const wsMock = installWebSocketMock();
  try {
    const bridge = new AgentBridge();
    bridge.config = confirmConfig({ transport: "websocket", endpoint: "wss://agent.example/ws", autoReconnect: false });
    bridge.controlledTabId = 1;
    bridge.shouldRun = true;

    // Open a (mock) WebSocket and complete the handshake.
    bridge.connectWebSocket();
    const socket = wsMock.instances[0];
    ok("stop: a websocket was created", !!socket);
    socket.serverOpen();
    await flush();
    eq("stop: status connected after open", bridge.status, "connected");

    // Register an in-flight Sensitive_Action confirmation so stop() must
    // auto-decline it.
    const confirmP = bridge.requestConfirmation("evaluate", {}, {});
    ok("stop: a confirmation is pending before stop", bridge.pendingConfirmations.size === 1);

    await bridge.stop();

    eq("stop: status becomes disconnected", bridge.status, "disconnected");
    ok("stop: websocket was closed", socket.readyState === wsMock.MockWebSocket.CLOSED);
    ok("stop: bridge releases the websocket", bridge.ws === null);

    const clearedMarks = chrome.calls.some(
      (c) => c.api === "tabs.sendMessage" && c.args[1]?.target === "agent-dom" && c.args[1]?.action === "clearMarks"
    );
    ok("stop: clearMarks attempted on the controlled tab", clearedMarks);

    const approved = await confirmP;
    eq("stop: pending confirmation auto-declined", approved, false);
    ok("stop: no confirmations remain pending", bridge.pendingConfirmations.size === 0);
  } finally {
    wsMock.restore();
    restore();
  }
}

// ---------------------------------------------------------------------------
// 4. start() refusals (Req 2.5, 2.6)
// ---------------------------------------------------------------------------
async function testStartRefusals() {
  const { restore } = installChromeMock();
  try {
    // Disabled: start() must reject with a descriptive error (Req 2.5).
    const disabled = new AgentBridge();
    disabled.loadConfig = async function () {
      this.config = { enabled: false, endpoint: "wss://agent.example/ws", transport: "websocket" };
      return this.config;
    };
    let disabledErr = null;
    try {
      await disabled.start();
    } catch (e) {
      disabledErr = e;
    }
    ok("start: rejects when control is disabled", disabledErr instanceof Error);
    ok("start: disabled error is descriptive", /disabled/i.test(disabledErr.message));

    // Enabled but no endpoint: start() must reject (Req 2.6).
    const noEndpoint = new AgentBridge();
    noEndpoint.loadConfig = async function () {
      this.config = { enabled: true, endpoint: "", transport: "websocket" };
      return this.config;
    };
    let endpointErr = null;
    try {
      await noEndpoint.start();
    } catch (e) {
      endpointErr = e;
    }
    ok("start: rejects when no endpoint is configured", endpointErr instanceof Error);
    ok("start: missing-endpoint error is descriptive", /endpoint/i.test(endpointErr.message));
  } finally {
    restore();
  }
}

// ---------------------------------------------------------------------------
// 5. Long-poll Authorization header shape (Req 3.2)
// ---------------------------------------------------------------------------
function testAuthHeaders() {
  const withToken = new AgentBridge();
  withToken.config = { token: "secret-token-123" };
  eq("authHeaders: Bearer header when a token is set", withToken.authHeaders(), {
    Authorization: "Bearer secret-token-123"
  });

  const noToken = new AgentBridge();
  noToken.config = { token: "" };
  eq("authHeaders: no header when token is empty", noToken.authHeaders(), {});
}

// ---------------------------------------------------------------------------
// 6. Reconnect scheduling (Req 4.1, 4.2)
// ---------------------------------------------------------------------------
async function testReconnectScheduling() {
  // 6a. auto-reconnect ON: a reopen is scheduled ~2000 ms later (Req 4.1).
  {
    const timers = installFakeTimers();
    try {
      const bridge = new AgentBridge();
      bridge.config = { transport: "websocket", endpoint: "wss://agent.example/ws", autoReconnect: true };
      bridge.shouldRun = true;

      let wsConnects = 0;
      let pollConnects = 0;
      bridge.connectWebSocket = () => { wsConnects++; };
      bridge.connectLongPoll = () => { pollConnects++; };

      bridge.scheduleReconnect();
      ok("reconnect on: a timer is scheduled", timers.pending() === 1);

      await timers.tick(1999);
      eq("reconnect on: no reopen before 2000 ms", wsConnects, 0);

      await timers.tick(1);
      eq("reconnect on: websocket reopened at 2000 ms", wsConnects, 1);
      eq("reconnect on: long-poll not used for websocket transport", pollConnects, 0);
    } finally {
      timers.restore();
    }
  }

  // 6b. auto-reconnect OFF: no reconnect is scheduled (Req 4.2).
  {
    const timers = installFakeTimers();
    try {
      const bridge = new AgentBridge();
      bridge.config = { transport: "websocket", endpoint: "wss://agent.example/ws", autoReconnect: false };
      bridge.shouldRun = true;

      let wsConnects = 0;
      bridge.connectWebSocket = () => { wsConnects++; };
      bridge.connectLongPoll = () => { wsConnects++; };

      bridge.scheduleReconnect();
      ok("reconnect off: no timer scheduled", timers.pending() === 0);

      await timers.tick(5000);
      eq("reconnect off: no reopen attempted", wsConnects, 0);
    } finally {
      timers.restore();
    }
  }
}

// ---------------------------------------------------------------------------
// run all
// ---------------------------------------------------------------------------
// installFetchMock is installed for the whole run so any stray emitEvent /
// long-poll fetch (none expected in these example paths) cannot hit a real
// network or a torn-down global.
const fetchMock = installFetchMock(() => ({ status: 204 }));
try {
  await testConfirmDecline();
  await testConfirmTimeout();
  await testStopHalts();
  await testStartRefusals();
  testAuthHeaders();
  await testReconnectScheduling();
} finally {
  fetchMock.restore();
}

console.log("\nall test-agent-bridge-examples tests passed");
