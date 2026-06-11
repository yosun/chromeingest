// Feature: agent-browsing — integration tests for AgentBridge navigation
// events, screenshot capture/overlay/fallback, navigation/history/tab ops,
// JavaScript evaluation, and capture ingestion.
//
// Validates (by example/integration, not property): Requirements 7.1, 7.4,
// 11.4, 11.5, 11.6, 14.2, 14.3, 18.5, 21.3, 22.1, 22.2, 22.3.
//
// These tests exercise the real AgentBridge against the shared chrome /
// WebSocket / fetch mocks (scripts/agent-test-helpers.mjs). To keep the focus
// on the bridge mechanics (not the policy layer, which has its own property
// tests) most actions are driven through bridge.execute() directly, with a
// permissive config (observeOnly:false, allowEval:true, allowAllDomains:true)
// so the host guard never blocks. Navigation-event emission is driven through
// the registered chrome.tabs.onUpdated listener over an OPEN WebSocket.
//
// This file runs its assertions on import and throws on failure. Every mock is
// installed per-scenario and restored before the next so nothing leaks into
// other files under the discovery runner.

import { installChromeMock, installWebSocketMock, ok, eq } from "./agent-test-helpers.mjs";
import { AgentBridge } from "../extension/lib/agent-bridge.js";
import { decodeMessage } from "../extension/lib/agent-protocol.js";

// Permissive base config: actions execute without confirmation and the host
// guard always permits. foreground:false skips the activate+sleep(80ms) path
// in screenshot() so the overlay→capture→clear ordering is deterministic.
function baseConfig(overrides = {}) {
  return {
    token: "",
    transport: "websocket",
    endpoint: "ws://localhost:9999/agent",
    observeOnly: false,
    allowEval: true,
    confirmRequired: false,
    allowAllDomains: true,
    allowlist: ["*"],
    foreground: false,
    maxActionsPerSecond: 1000000,
    ...overrides
  };
}

// Build a bridge wired to an existing controlled tab (id 1) with a permissive
// config. The caller supplies the chrome mock options (tabs seed, domResponse,
// captureData, executeScript).
function makeBridge(configOverrides = {}) {
  const bridge = new AgentBridge();
  bridge.config = baseConfig(configOverrides);
  bridge.controlledTabId = 1;
  return bridge;
}

const SEED_TABS = [{ id: 1, url: "https://example.com/", title: "Example", active: true, windowId: 1 }];

// ===========================================================================
// Requirement 21.3 — a controlled-tab load-complete emits a navigation event
// ===========================================================================
{
  const chromeMock = installChromeMock({ tabs: SEED_TABS });
  const wsMock = installWebSocketMock();
  try {
    const bridge = makeBridge();

    // Open a WebSocket the way connectWebSocket would, then mark it OPEN so
    // emitEvent() takes the WebSocket send() path.
    const sock = new globalThis.WebSocket("ws://localhost:9999/agent");
    sock.serverOpen();
    bridge.ws = sock;

    // Register the chrome.tabs.onUpdated listener that emits navigation events.
    bridge.registerNavListener();
    ok("21.3 nav listener registered with chrome.tabs.onUpdated",
      chromeMock.chrome.calls.some((c) => c.api === "tabs.onUpdated.addListener"));

    // A non-controlled tab finishing should NOT emit.
    chromeMock.chrome._fireTabUpdated(999, { status: "complete" });
    ok("21.3 no event for a non-controlled tab", sock.sent.length === 0);

    // An intermediate (non-complete) status should NOT emit.
    chromeMock.chrome._fireTabUpdated(1, { status: "loading" });
    ok("21.3 no event before load completes", sock.sent.length === 0);

    // The controlled tab reaching "complete" emits a navigation event.
    chromeMock.chrome._fireTabUpdated(1, { status: "complete" });
    ok("21.3 a navigation event was sent over the transport", sock.sent.length === 1);

    const frame = decodeMessage(sock.sent[0]);
    eq("21.3 emitted frame is an event", frame.type, "event");
    eq("21.3 emitted event is 'navigation'", frame.event, "navigation");
    eq("21.3 navigation event carries the controlled tab url", frame.data.url, "https://example.com/");
    eq("21.3 navigation event carries the controlled tab title", frame.data.title, "Example");

    bridge.removeNavListener();
  } finally {
    wsMock.restore();
    chromeMock.restore();
  }
}

// ===========================================================================
// Requirement 11.4 / 11.5 — screenshot returns a data URL via
// captureVisibleTab; with marks the order is overlay → capture → clear.
// ===========================================================================
{
  const SNAP_ELEMENTS = [
    { ref: 1, role: "button", name: "Go", rect: { x: 0, y: 0, w: 10, h: 10 } },
    { ref: 2, role: "link", name: "Home", rect: { x: 0, y: 20, w: 30, h: 10 } }
  ];
  const chromeMock = installChromeMock({
    tabs: SEED_TABS,
    captureData: "data:image/jpeg;base64,SHOT",
    // snapshot returns elements; clearMarks returns ok. Anything else ok.
    domResponse: (message) => {
      if (message.action === "snapshot") return { ok: true, result: { elements: SNAP_ELEMENTS } };
      return { ok: true, result: {} };
    }
  });
  try {
    const bridge = makeBridge();

    // (11.4) plain screenshot returns a data URL.
    const plain = await bridge.screenshot({});
    eq("11.4 screenshot returns the captureVisibleTab data URL", plain.dataUrl, "data:image/jpeg;base64,SHOT");
    ok("11.4 captureVisibleTab was called",
      chromeMock.chrome.calls.some((c) => c.api === "tabs.captureVisibleTab"));
    ok("11.4 a plain screenshot carries no marks", plain.marks === undefined);

    // (11.5) screenshot with marks: overlay snapshot → capture → clear marks.
    const shot = await bridge.screenshot({ marks: true });
    eq("11.5 marked screenshot returns the data URL", shot.dataUrl, "data:image/jpeg;base64,SHOT");
    ok("11.5 marked screenshot returns the overlay marks", Array.isArray(shot.marks) && shot.marks.length === 2);
    eq("11.5 returned marks carry ref/role/name/rect", shot.marks[0], {
      ref: 1, role: "button", name: "Go", rect: { x: 0, y: 0, w: 10, h: 10 }
    });

    // Reconstruct the order from the recorded chrome calls (only those made by
    // the marked screenshot — drop the calls from the plain screenshot above).
    const calls = chromeMock.chrome.calls;
    const snapshotIdx = calls.findIndex((c) =>
      c.api === "tabs.sendMessage" && c.args[1] && c.args[1].action === "snapshot");
    // The capture that belongs to the marked screenshot is the one after the snapshot.
    const captureIdx = calls.findIndex((c, i) => i > snapshotIdx && c.api === "tabs.captureVisibleTab");
    const clearIdx = calls.findIndex((c, i) =>
      i > captureIdx && c.api === "tabs.sendMessage" && c.args[1] && c.args[1].action === "clearMarks");

    ok("11.5 overlay snapshot precedes capture", snapshotIdx !== -1 && captureIdx !== -1 && snapshotIdx < captureIdx);
    ok("11.5 capture precedes clearing the marks", clearIdx !== -1 && captureIdx < clearIdx);

    // The overlay snapshot requested marks on the controlled tab.
    const snapCall = calls[snapshotIdx];
    ok("11.5 overlay snapshot requested marks", snapCall.args[1].params && snapCall.args[1].params.marks === true);
  } finally {
    chromeMock.restore();
  }
}

// ===========================================================================
// Requirement 11.6 — if the overlay fails when marks are requested, capture
// without marks and still return a successful result.
// ===========================================================================
{
  const chromeMock = installChromeMock({
    tabs: SEED_TABS,
    captureData: "data:image/jpeg;base64,NOMARKS",
    // The marks snapshot throws (overlay failure). clearMarks would also be
    // unreachable since marks were never applied.
    domResponse: (message) => {
      if (message.action === "snapshot") throw new Error("overlay injection failed");
      return { ok: true, result: {} };
    }
  });
  try {
    const bridge = makeBridge();
    const shot = await bridge.screenshot({ marks: true });
    eq("11.6 screenshot still returns a data URL when the overlay fails", shot.dataUrl, "data:image/jpeg;base64,NOMARKS");
    ok("11.6 screenshot returns no marks after an overlay failure", shot.marks === undefined);
    ok("11.6 capture still happened despite the overlay failure",
      chromeMock.chrome.calls.some((c) => c.api === "tabs.captureVisibleTab"));
    // clearMarks must NOT have been issued, since marks were never applied.
    ok("11.6 clearMarks is not issued when no marks were applied",
      !chromeMock.chrome.calls.some((c) =>
        c.api === "tabs.sendMessage" && c.args[1] && c.args[1].action === "clearMarks"));
  } finally {
    chromeMock.restore();
  }
}

// ===========================================================================
// Requirements 7.1, 7.4, 18.5 — navigation, history, and tab operations call
// the correct chrome.tabs APIs.
// ===========================================================================
{
  const chromeMock = installChromeMock({ tabs: [
    { id: 1, url: "https://example.com/", title: "Example", active: true, windowId: 1, status: "complete" },
    { id: 2, url: "https://example.com/other", title: "Other", windowId: 1, status: "complete" }
  ] });
  try {
    const bridge = makeBridge();
    const calls = chromeMock.chrome.calls;

    // (7.1) navigate → chrome.tabs.update with the URL.
    await bridge.execute("navigate", { url: "https://example.com/page", waitForLoad: false });
    const navCall = calls.find((c) => c.api === "tabs.update" && c.args[1] && c.args[1].url === "https://example.com/page");
    ok("7.1 navigate calls chrome.tabs.update with the url", !!navCall);
    eq("7.1 navigate updates the controlled tab", navCall.args[0], 1);

    // (7.4) goBack / goForward / reload → the matching chrome.tabs history API.
    await bridge.execute("goBack", {});
    ok("7.4 goBack calls chrome.tabs.goBack", calls.some((c) => c.api === "tabs.goBack" && c.args[0] === 1));

    await bridge.execute("goForward", {});
    ok("7.4 goForward calls chrome.tabs.goForward", calls.some((c) => c.api === "tabs.goForward" && c.args[0] === 1));

    await bridge.execute("reload", {});
    ok("7.4 reload calls chrome.tabs.reload", calls.some((c) => c.api === "tabs.reload" && c.args[0] === 1));

    // (18.5) tabs.new / tabs.activate / tabs.close → create / update / remove.
    const created = await bridge.execute("tabs.new", { url: "https://example.com/new", active: true });
    ok("18.5 tabs.new calls chrome.tabs.create",
      calls.some((c) => c.api === "tabs.create" && c.args[0] && c.args[0].url === "https://example.com/new"));
    ok("18.5 tabs.new returns the new tab id", created && typeof created.id === "number");

    await bridge.execute("tabs.activate", { tabId: 2 });
    ok("18.5 tabs.activate calls chrome.tabs.update with active:true",
      calls.some((c) => c.api === "tabs.update" && c.args[0] === 2 && c.args[1] && c.args[1].active === true));

    await bridge.execute("tabs.close", { tabId: 2 });
    ok("18.5 tabs.close calls chrome.tabs.remove", calls.some((c) => c.api === "tabs.remove" && c.args[0] === 2));
  } finally {
    chromeMock.restore();
  }
}

// ===========================================================================
// Requirements 14.2, 14.3 — evaluate runs via chrome.scripting.executeScript
// and returns the serialized result; an empty expression throws.
// ===========================================================================
{
  const chromeMock = installChromeMock({
    tabs: SEED_TABS,
    // The bridge's evaluate destructures [{ result }] and reads result.value;
    // the mock returns the shape the real injected func would produce.
    executeScript: () => [{ result: { value: 42 } }]
  });
  try {
    const bridge = makeBridge({ allowEval: true });

    // (14.2) evaluate executes via chrome.scripting.executeScript and returns
    // the serialized value.
    const value = await bridge.execute("evaluate", { expression: "40 + 2" });
    eq("14.2 evaluate returns the serialized result", value, 42);
    ok("14.2 evaluate ran via chrome.scripting.executeScript",
      chromeMock.chrome.calls.some((c) => c.api === "scripting.executeScript"));

    // (14.3) an empty expression throws a descriptive error.
    let threw = null;
    try {
      await bridge.execute("evaluate", { expression: "" });
    } catch (e) {
      threw = e;
    }
    ok("14.3 empty-expression evaluate throws", threw instanceof Error);
    ok("14.3 empty-expression error is descriptive", /expression/i.test(String(threw.message)));
  } finally {
    chromeMock.restore();
  }
}

// ===========================================================================
// Requirements 22.1, 22.2 — ingest routes the capture through the installed
// ingestHandler (the Capture_Pipeline) and returns its dispatch result.
// ===========================================================================
{
  const chromeMock = installChromeMock({ tabs: SEED_TABS });
  try {
    const bridge = makeBridge();
    let received = null;
    bridge.ingestHandler = async (capture) => {
      received = capture;
      return { historyId: "hist-123", status: "ok", backendName: "Local" };
    };

    const result = await bridge.execute("ingest", { mode: "markdown", backendId: "b1", dryRun: false });

    ok("22.1 ingest invoked the installed handler", received !== null);
    eq("22.1 the handler received the capture (mode/backendId/dryRun)", received, {
      mode: "markdown", backendId: "b1", dryRun: false
    });
    // (22.2) the dispatch result (incl. the recorded history id) is returned.
    eq("22.2 ingest returns the dispatch result", result, {
      historyId: "hist-123", status: "ok", backendName: "Local"
    });
  } finally {
    chromeMock.restore();
  }
}

// ===========================================================================
// Requirement 22.3 — when the history store is unavailable, ingest still
// completes the dispatch and returns the result with the recording-failure note.
// ===========================================================================
{
  const chromeMock = installChromeMock({ tabs: SEED_TABS });
  try {
    const bridge = makeBridge();
    bridge.ingestHandler = async () => ({
      historyId: null,
      status: "ok",
      backendName: "Local",
      recordingError: "history store unavailable"
    });

    const result = await bridge.execute("ingest", { mode: "markdown" });
    eq("22.3 ingest completes the dispatch despite a recording failure", result.status, "ok");
    eq("22.3 ingest reports no recorded history id", result.historyId, null);
    eq("22.3 ingest surfaces the recording-failure note", result.recordingError, "history store unavailable");
  } finally {
    chromeMock.restore();
  }
}

console.log("\nall test-agent-bridge-integration (events/screenshot/navigation/evaluate/ingest) tests passed");
