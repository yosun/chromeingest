// Feature: agent-browsing — example/edge tests for DOM_Agent interactions,
// element resolution, observations, and waits.
//
// Validates (by example, not property): Requirements 8.1, 8.4, 8.5, 8.7,
// 9.2, 9.4, 9.5, 11.1, 11.2, 11.3, 20.3, 20.4, 21.5.
//
// The DOM_Agent (extension/content/agent-dom.js) is an IIFE content script that
// guards on window.__chromeIngestAgentDom and registers a single
// chrome.runtime.onMessage listener; its internals are not exported. To drive
// it we:
//   - bootstrap jsdom (no layout engine),
//   - stub getBoundingClientRect / scrollIntoView / innerWidth/Height /
//     scrollTo / scrollBy so the user-like interaction paths run cleanly,
//   - install a chrome mock whose runtime.onMessage.addListener CAPTURES the
//     handler (the shared makeChromeMock's addListener is a no-op, so we build
//     chrome manually here),
//   - import the script once and reuse the captured handler for every case.
//
// The handler calls sendResponse asynchronously and returns true, so
// invokeAgentDom wraps it in a Promise that resolves with the sendResponse
// value ({ ok, result } on success, { ok: false, error } on failure).
//
// This file runs its assertions on import and throws on failure.

import { ok, eq, bootstrapDom, installFakeTimers } from "./agent-test-helpers.mjs";

// ---------------------------------------------------------------------------
// Bootstrap jsdom + the DOM_Agent content script once.
// ---------------------------------------------------------------------------

const dom = await bootstrapDom("<!DOCTYPE html><html><body></body></html>", {
  url: "https://example.com/start"
});
const { window, document } = dom;

// jsdom has no layout: give every element a non-zero rect (so isVisible passes
// and snapshots index elements), a real viewport, a no-op scrollIntoView, and
// trackable scrollTo/scrollBy so the page-scroll path is observable.
window.Element.prototype.getBoundingClientRect = function () {
  return { x: 10, y: 10, width: 100, height: 24, top: 10, left: 10, right: 110, bottom: 34 };
};
window.Element.prototype.scrollIntoView = function () {};
// jsdom does not implement innerText; the agent's pageText()/accessibleName()
// read innerText. Back it with textContent so extraction returns real text.
if (!Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "innerText")) {
  Object.defineProperty(window.HTMLElement.prototype, "innerText", {
    configurable: true,
    get() { return this.textContent; },
    set(v) { this.textContent = v; }
  });
}
Object.defineProperty(window, "innerWidth", { value: 1024, configurable: true });
Object.defineProperty(window, "innerHeight", { value: 768, configurable: true });

let scrollByCalls = [];
let scrollToCalls = [];
window.scrollBy = (opts) => { scrollByCalls.push(opts); };
window.scrollTo = (opts) => { scrollToCalls.push(opts); };

// bootstrapDom does not surface CSS as a global, but the agent uses CSS.escape
// when resolving accessible names / building selectors. Expose jsdom's CSS.
globalThis.CSS = window.CSS || { escape: (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, "\\$&") };

// Capture globals we override so we can restore them and avoid polluting other
// files when run under the discovery runner.
const __prevChrome = globalThis.chrome;
const __prevCSS = globalThis.CSS;

// Capture the onMessage handler the IIFE registers.
let domListener = null;
globalThis.chrome = {
  runtime: {
    onMessage: {
      addListener(fn) { domListener = fn; },
      removeListener() {}
    }
  }
};

await import("../extension/content/agent-dom.js");

if (typeof domListener !== "function") {
  throw new Error("agent-dom.js did not register a chrome.runtime.onMessage listener");
}

// Invoke the captured handler the way the service worker would; resolve with
// whatever the handler passes to sendResponse.
function invokeAgentDom(action, params = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const sendResponse = (resp) => { if (!settled) { settled = true; resolve(resp); } };
    try {
      const kept = domListener({ target: "agent-dom", action, params }, {}, sendResponse);
      // The handler returns true to signal an async sendResponse.
      if (kept !== true && !settled) {
        // Synchronous handlers (none expected here) would not call back.
        resolve(undefined);
      }
    } catch (err) {
      reject(err);
    }
  });
}

// Convenience: record every event of the given types fired on an element.
function recordEvents(el, types) {
  const fired = [];
  for (const t of types) el.addEventListener(t, () => fired.push(t));
  return fired;
}

// ===========================================================================
// Requirement 8: user-like DOM interactions
// ===========================================================================

// 8.1 — click dispatches the pointer/mouse/click event sequence.
{
  document.body.innerHTML = '<button id="b">Go</button>';
  const el = document.getElementById("b");
  const fired = recordEvents(el, ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]);

  const resp = await invokeAgentDom("click", { selector: "#b" });
  ok("8.1 click succeeds", resp && resp.ok === true && resp.result.clicked === true);
  ok("8.1 click dispatched a pointer event", fired.includes("pointerdown") && fired.includes("pointerup"));
  ok("8.1 click dispatched mouse events", fired.includes("mousedown") && fired.includes("mouseup"));
  ok("8.1 click dispatched a click event", fired.includes("click"));
  // Order: pointerdown precedes mousedown precedes click.
  ok(
    "8.1 click fires pointerdown -> mousedown -> click in order",
    fired.indexOf("pointerdown") < fired.indexOf("mousedown") &&
      fired.indexOf("mousedown") < fired.indexOf("click")
  );
}

// 8.4 — pressKey dispatches keydown/keypress/keyup for the specified key.
{
  document.body.innerHTML = '<input id="f" type="text">';
  const el = document.getElementById("f");
  const seen = [];
  for (const t of ["keydown", "keypress", "keyup"]) {
    el.addEventListener(t, (e) => seen.push([t, e.key]));
  }
  const resp = await invokeAgentDom("pressKey", { selector: "#f", key: "Enter" });
  ok("8.4 pressKey succeeds", resp && resp.ok === true && resp.result.pressed === "Enter");
  eq("8.4 pressKey dispatched keydown/keypress/keyup for the key", seen, [
    ["keydown", "Enter"],
    ["keypress", "Enter"],
    ["keyup", "Enter"]
  ]);
}

// 8.5 — scroll scrolls the page (no target) or brings a target into view.
{
  // (a) target scroll: brings the resolved element into view.
  document.body.innerHTML = '<button id="t">Target</button>';
  let broughtIntoView = false;
  document.getElementById("t").scrollIntoView = () => { broughtIntoView = true; };
  const respTarget = await invokeAgentDom("scroll", { selector: "#t" });
  ok("8.5 scroll to target succeeds", respTarget && respTarget.ok === true);
  eq("8.5 scroll reports the target it scrolled to", respTarget.result.scrolledTo, "#t");
  ok("8.5 scroll brought the target into view", broughtIntoView);

  // (b) page scroll: no target -> scrolls the page via window.scrollBy.
  scrollByCalls = [];
  const respPage = await invokeAgentDom("scroll", { dy: 200 });
  ok("8.5 page scroll succeeds", respPage && respPage.ok === true);
  ok("8.5 page scroll called window.scrollBy", scrollByCalls.length === 1);
  eq("8.5 page scroll passed the requested delta", scrollByCalls[0].top, 200);
}

// 8.7 — hover dispatches pointerover/mouseover/mousemove.
{
  document.body.innerHTML = '<button id="h">Hover me</button>';
  const el = document.getElementById("h");
  const fired = recordEvents(el, ["pointerover", "mouseover", "mousemove"]);
  const resp = await invokeAgentDom("hover", { selector: "#h" });
  ok("8.7 hover succeeds", resp && resp.ok === true && resp.result.hovered === true);
  eq("8.7 hover dispatched pointerover/mouseover/mousemove", fired, [
    "pointerover",
    "mouseover",
    "mousemove"
  ]);
}

// ===========================================================================
// Requirement 9: element target resolution
// ===========================================================================

// 9.2 — a CSS selector resolves the FIRST matching element.
{
  document.body.innerHTML =
    '<button class="btn" id="one">First</button>' +
    '<button class="btn" id="two">Second</button>';
  const first = document.getElementById("one");
  const second = document.getElementById("two");
  let firstClicked = false;
  let secondClicked = false;
  first.addEventListener("click", () => { firstClicked = true; });
  second.addEventListener("click", () => { secondClicked = true; });

  const resp = await invokeAgentDom("click", { selector: ".btn" });
  ok("9.2 selector resolution succeeds", resp && resp.ok === true);
  eq("9.2 selector resolves the first matching element (by name)", resp.result.name, "First");
  ok("9.2 only the first matching element received the action", firstClicked && !secondClicked);
}

// 9.4 — a stale ref error requests a fresh snapshot and reports document state.
{
  document.body.innerHTML = '<button id="b">B</button>';
  const resp = await invokeAgentDom("click", { ref: 99999 });
  ok("9.4 stale ref is refused", resp && resp.ok === false);
  const err = resp.error;
  ok("9.4 stale ref error requests a fresh snapshot", /fresh snapshot/i.test(err));
  ok("9.4 stale ref error reports current url", /url=https:\/\/example\.com\/start/.test(err));
  ok("9.4 stale ref error reports current readyState", /readyState=complete/.test(err));
  ok("9.4 stale ref error mentions title", /title=/.test(err));
}

// 9.4 (detached) — a ref that was indexed but has since left the document
// produces a detached error that also reports document state + fresh snapshot.
{
  document.body.innerHTML = '<button id="gone">Disappearing</button>';
  const snap = await invokeAgentDom("snapshot", {});
  ok("9.4 snapshot indexed the element", snap && snap.ok === true && snap.result.count >= 1);
  const ref = snap.result.elements[0].ref;
  // Detach the element after it was indexed.
  document.getElementById("gone").remove();
  const resp = await invokeAgentDom("click", { ref });
  ok("9.4 detached ref is refused", resp && resp.ok === false);
  ok("9.4 detached ref error mentions detachment", /detached/i.test(resp.error));
  ok("9.4 detached ref error requests a fresh snapshot", /fresh snapshot/i.test(resp.error));
  ok("9.4 detached ref error reports readyState", /readyState=complete/.test(resp.error));
}

// 9.5 — a targeted action with no ref/selector/text yields a descriptive error.
{
  const resp = await invokeAgentDom("click", {});
  ok("9.5 missing target is refused", resp && resp.ok === false);
  ok(
    "9.5 missing-target error is descriptive (ref/selector/text)",
    /ref/i.test(resp.error) && /selector/i.test(resp.error) && /text/i.test(resp.error)
  );
}

// ===========================================================================
// Requirement 11: observations (page state + extraction)
// ===========================================================================

// 11.1 — getState returns url/title/readyState/scroll/viewport/hasModal.
{
  document.title = "State Page";
  document.body.innerHTML = "<p>no modal here</p>";
  const resp = await invokeAgentDom("getState", {});
  ok("11.1 getState succeeds", resp && resp.ok === true);
  const s = resp.result;
  eq("11.1 getState returns url", s.url, "https://example.com/start");
  eq("11.1 getState returns title", s.title, "State Page");
  eq("11.1 getState returns readyState", s.readyState, "complete");
  ok("11.1 getState returns scroll position", typeof s.scrollX === "number" && typeof s.scrollY === "number");
  eq("11.1 getState returns viewport size", s.viewport, { w: 1024, h: 768 });
  eq("11.1 getState reports no modal when none present", s.hasModal, false);

  // With a dialog present, hasModal flips to true.
  document.body.innerHTML = '<div role="dialog">Are you sure?</div>';
  const resp2 = await invokeAgentDom("getState", {});
  eq("11.1 getState reports a modal when a dialog is present", resp2.result.hasModal, true);
}

// 11.2 / 11.3 — extract returns url/title/text; html only when withHtml is set.
{
  document.title = "Extract Page";
  document.body.innerHTML = "<main><h1>Heading</h1><p>Readable body text.</p></main>";

  const plain = await invokeAgentDom("extract", {});
  ok("11.2 extract succeeds", plain && plain.ok === true);
  eq("11.2 extract returns url", plain.result.url, "https://example.com/start");
  eq("11.2 extract returns title", plain.result.title, "Extract Page");
  ok("11.2 extract returns readable text", /Readable body text\./.test(plain.result.text));
  ok("11.3 extract omits html unless requested", plain.result.html === undefined);

  const withHtml = await invokeAgentDom("extract", { withHtml: true });
  ok("11.3 extract includes html when withHtml requested", typeof withHtml.result.html === "string");
  ok("11.3 included html contains document markup", /<h1>Heading<\/h1>/.test(withHtml.result.html));
}

// ===========================================================================
// Requirement 21.5: an observation after a State_Changing_Method reflects the
// post-action document. Typing into a field mutates the DOM (here a handler
// updates document.title); the subsequent getState reflects the mutation.
// ===========================================================================
{
  document.title = "Before";
  document.body.innerHTML = '<input id="m" type="text">';
  const field = document.getElementById("m");
  // The page reacts to input by reflecting the value into the document title.
  field.addEventListener("input", () => { document.title = field.value || "Before"; });

  const typeResp = await invokeAgentDom("type", { selector: "#m", text: "After" });
  ok("21.5 type succeeds", typeResp && typeResp.ok === true);
  eq("21.5 the mutation is applied to the field", field.value, "After");

  const stateResp = await invokeAgentDom("getState", {});
  eq("21.5 getState reflects the post-action document state", stateResp.result.title, "After");
}

// ===========================================================================
// Requirement 20.3 / 20.4: waitFor resolution, timeout, and the 30000ms cap
// ===========================================================================

// 20.3 — waitFor resolves when the condition is already met.
{
  document.body.innerHTML = '<div id="present">here</div>';
  const resp = await invokeAgentDom("waitFor", { selector: "#present" });
  ok("20.3 waitFor resolves when the condition is met", resp && resp.ok === true);
  eq("20.3 waitFor reports the matched condition", resp.result.matched, "selector");

  // readyState condition resolves immediately when already satisfied.
  const respReady = await invokeAgentDom("waitFor", { readyState: "complete" });
  ok("20.3 waitFor resolves on an already-satisfied readyState", respReady.ok === true);
  eq("20.3 waitFor matched readyState", respReady.result.matched, "readyState");
}

// 20.3 — waitFor times out with an error when the condition is never met.
{
  document.body.innerHTML = "<div>nothing matches</div>";
  const resp = await invokeAgentDom("waitFor", { selector: "#never-present", timeout: 40 });
  ok("20.3 waitFor times out for an unsatisfiable condition", resp && resp.ok === false);
  ok("20.3 waitFor timeout error is descriptive", /timed out/i.test(resp.error));
}

// 20.4 — a requested timeout above 30000ms is capped at 30000ms. Under fake
// timers, a 999999ms request must still be pending just before 30000ms of
// virtual time and must time out once virtual time passes the 30000ms cap.
{
  document.body.innerHTML = "<div>still nothing</div>";
  const timers = installFakeTimers(0);
  try {
    let settled = null;
    const pending = invokeAgentDom("waitFor", {
      selector: "#never-ever",
      timeout: 999999
    }).then((r) => { settled = r; });

    // Just under the 30000ms cap: still waiting, not yet timed out.
    await timers.tick(29000);
    await Promise.resolve();
    ok("20.4 waitFor with a 999999ms request is still pending before the 30000ms cap", settled === null);

    // Cross the 30000ms cap: it must time out (proving the cap, not 999999ms).
    await timers.tick(2000);
    await pending;
    ok("20.4 waitFor times out at the 30000ms cap", settled && settled.ok === false);
    ok("20.4 capped waitFor reports a timeout error", settled && /timed out/i.test(settled.error));
  } finally {
    timers.restore();
  }
}

dom.restore();
// Restore the globals we overrode so we do not leak state into other test
// files when imported by the discovery runner.
if (__prevChrome === undefined) delete globalThis.chrome; else globalThis.chrome = __prevChrome;
if (__prevCSS === undefined) delete globalThis.CSS; else globalThis.CSS = __prevCSS;

console.log("\nall test-agent-dom-examples (interactions/resolution/observations/waits) tests passed");
