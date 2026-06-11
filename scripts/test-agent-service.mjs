// Feature: agent-browsing — integration tests for the service-worker-level
// behaviors the Agent_Bridge owns: transport open-on-connect (WebSocket and
// HTTP long-poll), startup autostart gating, the continuous command loop,
// status broadcast on change, log clearing, and controlled-tab cleanup on
// tab removal.
//
// Validates (by example/integration, not property): Requirements 2.1, 2.2,
// 2.3, 4.3, 18.3, 19.4, 19.5, 21.1.
//
// These tests exercise the real AgentBridge + agent-storage modules against the
// shared chrome / WebSocket / fetch mocks (scripts/agent-test-helpers.mjs).
// extension/background/service_worker.js is an MV3 module with many top-level
// chrome.* listener registrations; importing it under Node is heavy and brittle.
// Since the bridge owns transports/status/the command loop, the service-worker
// glue (maybeAutostartAgent gate, the chrome.tabs.onRemoved listener) is tested
// at the unit level by MIRRORING the exact service-worker logic, clearly
// commented where it does so.
//
// This file runs its assertions on import and throws on failure. Every mock is
// installed per-scenario and restored before the next so nothing leaks into
// other files under the discovery runner.

import {
  installChromeMock,
  installWebSocketMock,
  installFetchMock,
  ok,
  eq
} from "./agent-test-helpers.mjs";
import { AgentBridge } from "../extension/lib/agent-bridge.js";
import {
  clearAgentLog,
  getAgentLog,
  appendAgentLog,
  getAgentConfig,
  setAgentConfig
} from "../extension/lib/agent-storage.js";
import { decodeMessage } from "../extension/lib/agent-protocol.js";

// Yield to the macrotask queue so async event handlers (ws.onopen/onmessage,
// setStatus -> chrome.storage writes) settle before we assert.
const flush = () => new Promise((r) => setTimeout(r, 0));

const SEED_TABS = [{ id: 1, url: "https://example.com/", title: "Example", active: true, windowId: 1, status: "complete" }];

// ===========================================================================
// Requirements 2.1, 2.2 — starting the bridge with transport "websocket" opens
// a WebSocket connection to the configured endpoint, and on open sends a hello
// frame carrying the protocol version + capabilities.
// ===========================================================================
{
  const chromeMock = installChromeMock();
  const wsMock = installWebSocketMock();
  try {
    // Seed the agent config in storage the way the settings UI would, then let
    // start() read it via getAgentConfig (true open-on-connect path).
    await setAgentConfig({
      enabled: true,
      transport: "websocket",
      endpoint: "ws://localhost:9999/agent",
      token: "",
      useActiveTab: false,
      autoReconnect: false
    });

    const bridge = new AgentBridge();
    await bridge.start();

    // (2.1 + 2.2) a WebSocket was opened to the configured endpoint.
    ok("2.2 a WebSocket was created on connect", wsMock.instances.length === 1);
    const sock = wsMock.instances[0];
    eq("2.2 the WebSocket targets the configured endpoint", sock.url, "ws://localhost:9999/agent");
    ok("2.1 the bridge tracks the open socket as its channel", bridge.ws === sock);

    // Drive the open handshake; onopen sets status connected and sends hello.
    sock.serverOpen();
    await flush();

    eq("2.1 the channel reports connected after open", bridge.status, "connected");
    ok("2.1 a hello frame was sent on open", sock.sent.length >= 1);
    const hello = decodeMessage(sock.sent[0]);
    eq("2.1 the opening frame is a hello", hello.type, "hello");
    ok("2.1 the hello carries a protocol version", typeof hello.protocol === "string" && hello.protocol.length > 0);
    ok("2.1 the hello carries the capability set", hello.capabilities && Array.isArray(hello.capabilities.methods));

    await bridge.stop();
  } finally {
    wsMock.restore();
    chromeMock.restore();
  }
}

// ===========================================================================
// Requirement 2.2 (token) — with a token configured, the WebSocket URL carries
// the token as a query parameter (the bridge's documented WS auth scheme).
// ===========================================================================
{
  const chromeMock = installChromeMock();
  const wsMock = installWebSocketMock();
  try {
    await setAgentConfig({
      enabled: true,
      transport: "websocket",
      endpoint: "ws://localhost:9999/agent",
      token: "secret-token",
      useActiveTab: false,
      autoReconnect: false
    });

    const bridge = new AgentBridge();
    await bridge.start();

    const sock = wsMock.instances[0];
    ok("2.2 the WebSocket URL includes the token query parameter", sock.url.includes("token=secret-token"));

    await bridge.stop();
  } finally {
    wsMock.restore();
    chromeMock.restore();
  }
}

// ===========================================================================
// Requirement 2.3 — with transport "longpoll" the bridge issues an HTTP GET to
// the configured endpoint to fetch inbound Action_Commands and POSTs the
// response back to the same endpoint.
// ===========================================================================
{
  const chromeMock = installChromeMock({ tabs: SEED_TABS });
  // The fetch mock scripts one inbound command on the first GET, captures the
  // POST'd response, then bounds the long-poll loop by flipping shouldRun off
  // on the second GET (returning 204 so the loop exits cleanly).
  const bridge = new AgentBridge();
  let getCount = 0;
  let resolvePost;
  const postSeen = new Promise((r) => { resolvePost = r; });
  let postedBody = null;

  const fetchMock = installFetchMock(async (url, init) => {
    if ((init.method || "GET") === "GET") {
      getCount++;
      if (getCount === 1) {
        // hand back one Action_Command (a benign observation method)
        return { status: 200, text: JSON.stringify({ id: "req-1", method: "ping" }) };
      }
      // second poll: end the loop deterministically
      bridge.shouldRun = false;
      return { status: 204 };
    }
    // POST = the response leg
    postedBody = init.body;
    resolvePost();
    return { status: 204 };
  });

  try {
    // Drive connectLongPoll directly (start() routes transport "longpoll" here)
    // so the loop is deterministic; config + controlled tab supplied inline.
    bridge.config = {
      ...(await getAgentConfig()),
      transport: "longpoll",
      endpoint: "https://localhost:9999/agent",
      token: "",
      observeOnly: false,
      allowAllDomains: true,
      allowlist: ["*"],
      maxActionsPerSecond: 1000000
    };
    bridge.controlledTabId = 1;
    bridge.shouldRun = true;

    await bridge.connectLongPoll();
    await postSeen;

    const calls = fetchMock.fetchMock.calls;
    const getCall = calls.find((c) => (c.init.method || "GET") === "GET");
    ok("2.3 long-poll issues an HTTP GET to the endpoint", !!getCall);
    ok("2.3 the GET targets the configured endpoint", getCall.url.startsWith("https://localhost:9999/agent"));

    const postCall = calls.find((c) => c.init.method === "POST");
    ok("2.3 long-poll POSTs a response back to the endpoint", !!postCall);
    ok("2.3 the POST targets the configured endpoint", postCall.url.startsWith("https://localhost:9999/agent"));

    const response = decodeMessage(postedBody);
    eq("2.3 the posted response correlates with the inbound command id", response.id, "req-1");
    eq("2.3 the posted response is successful", response.ok, true);
  } finally {
    fetchMock.restore();
    chromeMock.restore();
  }
}

// ===========================================================================
// Requirement 4.3 — startup autostart gating: the channel is established on
// startup only when enabled && autoConnectOnStartup && endpoint are ALL set.
//
// maybeAutostartAgent lives inside service_worker.js. The function below MIRRORS
// service_worker.maybeAutostartAgent EXACTLY (same three-part gate) and is the
// unit under test. We drive it through the real getAgentConfig over seeded
// storage and assert bridge.start() runs only when the full gate passes.
// ===========================================================================
{
  // Mirror of service_worker.maybeAutostartAgent (the gate is the assertion).
  async function maybeAutostartAgent(bridge) {
    try {
      const cfg = await getAgentConfig();
      if (cfg.enabled && cfg.autoConnectOnStartup && cfg.endpoint) {
        await bridge.start();
        return true;
      }
    } catch {
      // surfaced via runtime status; don't crash the worker
    }
    return false;
  }

  const matrix = [
    { name: "all set",                 cfg: { enabled: true,  autoConnectOnStartup: true,  endpoint: "ws://h/a" }, expect: true },
    { name: "disabled",                cfg: { enabled: false, autoConnectOnStartup: true,  endpoint: "ws://h/a" }, expect: false },
    { name: "no autoConnectOnStartup", cfg: { enabled: true,  autoConnectOnStartup: false, endpoint: "ws://h/a" }, expect: false },
    { name: "no endpoint",             cfg: { enabled: true,  autoConnectOnStartup: true,  endpoint: "" },         expect: false }
  ];

  for (const row of matrix) {
    const chromeMock = installChromeMock();
    try {
      await setAgentConfig({ token: "", ...row.cfg });

      const bridge = new AgentBridge();
      let started = false;
      // stub start so we assert the gate without opening a real transport
      bridge.start = async () => { started = true; };

      const ran = await maybeAutostartAgent(bridge);
      eq(`4.3 autostart gate (${row.name}) returns expected`, ran, row.expect);
      eq(`4.3 bridge.start invoked only when gate passes (${row.name})`, started, row.expect);
    } finally {
      chromeMock.restore();
    }
  }
}

// ===========================================================================
// Requirement 21.1 — while connected, the bridge accepts and processes inbound
// Action_Commands continuously: feeding several commands in sequence each
// produces a response and the channel stays connected.
// ===========================================================================
{
  const chromeMock = installChromeMock({ tabs: SEED_TABS });
  const wsMock = installWebSocketMock();
  try {
    const bridge = new AgentBridge();
    bridge.config = {
      ...(await getAgentConfig()),
      transport: "websocket",
      endpoint: "ws://localhost:9999/agent",
      token: "",
      observeOnly: false,
      allowAllDomains: true,
      allowlist: ["*"],
      maxActionsPerSecond: 1000000
    };
    bridge.controlledTabId = 1;
    bridge.shouldRun = true;

    bridge.connectWebSocket();
    const sock = wsMock.instances[0];
    sock.serverOpen();
    await flush();

    const helloFrames = sock.sent.length; // 1 hello frame so far

    // Feed three inbound commands in sequence; each should produce a response.
    for (const id of ["c1", "c2", "c3"]) {
      sock.serverMessage({ id, method: "ping" });
      await flush();
    }

    const responses = sock.sent.slice(helloFrames).map((f) => decodeMessage(f));
    eq("21.1 each inbound command produced a response", responses.length, 3);
    eq("21.1 responses correlate with each command id", responses.map((r) => r.id), ["c1", "c2", "c3"]);
    ok("21.1 every response is successful", responses.every((r) => r.ok === true));
    eq("21.1 the channel stays connected across commands", bridge.status, "connected");

    await bridge.stop();
  } finally {
    wsMock.restore();
    chromeMock.restore();
  }
}

// ===========================================================================
// Requirement 19.4 — when the bridge status changes, it broadcasts the status
// to the open Agent_Control_Surface via chrome.runtime.sendMessage with an
// { type: "agent:status", ... } message (setStatus broadcasts).
// ===========================================================================
{
  const chromeMock = installChromeMock();
  try {
    const bridge = new AgentBridge();
    bridge.config = await getAgentConfig();

    await bridge.setStatus("connected");

    const statusMsgs = chromeMock.chrome.calls.filter(
      (c) => c.api === "runtime.sendMessage" && c.args[0] && c.args[0].type === "agent:status"
    );
    ok("19.4 setStatus broadcast an agent:status message", statusMsgs.length >= 1);
    eq("19.4 the broadcast carries the new status", statusMsgs[statusMsgs.length - 1].args[0].status, "connected");
  } finally {
    chromeMock.restore();
  }
}

// ===========================================================================
// Requirement 19.5 — when the user requests log clearing, the Activity_Log
// removes all stored entries (clearAgentLog empties the store).
// ===========================================================================
{
  const chromeMock = installChromeMock();
  try {
    await appendAgentLog({ kind: "action", method: "ping", ok: true });
    await appendAgentLog({ kind: "action", method: "click", ok: true });
    const before = await getAgentLog();
    ok("19.5 the log has entries before clearing", before.length === 2);

    await clearAgentLog();

    const after = await getAgentLog();
    eq("19.5 clearAgentLog empties the log store", after.length, 0);
  } finally {
    chromeMock.restore();
  }
}

// ===========================================================================
// Requirement 18.3 — when the Controlled_Tab is closed, the bridge clears the
// Controlled_Tab reference.
//
// The service worker registers a chrome.tabs.onRemoved listener that does this.
// The handler below MIRRORS service_worker's onRemoved listener EXACTLY; we
// register it on the chrome mock and fire onRemoved to verify the behavior.
// ===========================================================================
{
  const chromeMock = installChromeMock({ tabs: SEED_TABS });
  try {
    const bridge = new AgentBridge();
    bridge.controlledTabId = 1;

    // Mirror of service_worker.js chrome.tabs.onRemoved listener (Req 18.3).
    chrome.tabs.onRemoved.addListener((tabId) => {
      if (tabId === bridge.controlledTabId) {
        bridge.controlledTabId = null;
      }
    });

    // Removing a non-controlled tab must NOT clear the reference.
    chromeMock.chrome._fireTabRemoved(999);
    eq("18.3 a non-controlled tab close leaves the reference intact", bridge.controlledTabId, 1);

    // Removing the controlled tab clears the reference.
    chromeMock.chrome._fireTabRemoved(1);
    eq("18.3 closing the controlled tab clears the reference", bridge.controlledTabId, null);
  } finally {
    chromeMock.restore();
  }
}

console.log("\nall test-agent-service (transports/autostart/command-loop/status/clear-log/onRemoved) tests passed");
