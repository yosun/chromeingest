// Feature: agent-browsing, Property 27: Option selection sets the value and dispatches input and change
//
// Property 27: Option selection sets the value and dispatches input and change
// Validates: Requirements 8.6
//
// For any <select> element and any option chosen from it, after selection the
// select's value SHALL equal the chosen option and both an input event and a
// change event SHALL have been dispatched; a request for an option that does
// not exist SHALL produce an error.
//
// We exercise the real DOM_Agent content script (extension/content/agent-dom.js)
// under jsdom. agent-dom.js is an IIFE that registers a single
// chrome.runtime.onMessage listener, so we install a chrome mock that CAPTURES
// that listener and then invoke it directly with selectOption messages.

import fc from "fast-check";
import { bootstrapDom, ok } from "./agent-test-helpers.mjs";

// ---------------------------------------------------------------------------
// One-time environment bootstrap: jsdom + captured agent-dom message handler.
// ---------------------------------------------------------------------------

const dom = await bootstrapDom();

// selectOption itself does not scroll, but other agent-dom helpers expect a
// visual-ish environment; stub the geometry/scroll surfaces defensively.
globalThis.window.innerWidth = 1024;
globalThis.window.innerHeight = 768;
globalThis.Element.prototype.getBoundingClientRect = function () {
  return { x: 0, y: 0, top: 0, left: 0, right: 10, bottom: 10, width: 10, height: 10 };
};
globalThis.Element.prototype.scrollIntoView = function () {};

// Install a chrome mock whose runtime.onMessage.addListener captures the
// handler the content script registers. (The shared makeChromeMock's onMessage
// is a no-op, so we build chrome by hand here.)
let captured = null;
const prevChrome = globalThis.chrome;
globalThis.chrome = {
  runtime: {
    onMessage: {
      addListener(fn) { captured = fn; },
      removeListener() {}
    }
  }
};

// Import the content script once; this triggers the IIFE and the addListener.
// Cache-busting query so this file's IIFE registration is isolated from other
// DOM test files that import the same content script in the same process.
await import("../extension/content/agent-dom.js?prop=27");

if (typeof captured !== "function") {
  throw new Error("agent-dom.js did not register a chrome.runtime.onMessage listener");
}

// Invoke the captured handler the way chrome would, resolving with whatever the
// script passes to sendResponse.
function invoke(message) {
  return new Promise((resolve, reject) => {
    try {
      captured(message, { tab: { id: 1 } }, (response) => resolve(response));
    } catch (err) {
      reject(err);
    }
  });
}

// Build a <select id="sel"> with the given option values (created via the DOM
// API to avoid any HTML-escaping concerns for arbitrary generated strings).
// Returns the select plus input/change dispatch counters.
function mountSelect(values) {
  document.body.innerHTML = "";
  const sel = document.createElement("select");
  sel.id = "sel";
  for (const v of values) {
    const opt = document.createElement("option");
    opt.value = v;
    opt.textContent = `text-${v}`;
    sel.appendChild(opt);
  }
  document.body.appendChild(sel);

  const counts = { input: 0, change: 0 };
  sel.addEventListener("input", () => { counts.input += 1; });
  sel.addEventListener("change", () => { counts.change += 1; });
  return { sel, counts };
}

// Derive a value guaranteed NOT to be present in `values`.
function missingValueFor(values) {
  const set = new Set(values);
  let candidate = "__missing__";
  while (set.has(candidate)) candidate += "z";
  return candidate;
}

// ---------------------------------------------------------------------------
// Generators: a set of options with unique, non-empty values, plus a choice of
// which existing option to select.
// ---------------------------------------------------------------------------

const optionsArb = fc
  .uniqueArray(fc.string({ minLength: 1, maxLength: 10 }), { minLength: 1, maxLength: 6 })
  .filter((vals) => vals.every((v) => v.length > 0));

await fc.assert(
  fc.asyncProperty(optionsArb, fc.nat(), async (values, idxSeed) => {
    const index = idxSeed % values.length;
    const chosen = values[index];

    // --- existing option: value is set, input + change fired ---
    const { sel, counts } = mountSelect(values);
    const resp = await invoke({
      target: "agent-dom",
      action: "selectOption",
      params: { selector: "#sel", value: chosen }
    });

    if (!resp || resp.ok !== true) return false;
    if (sel.value !== chosen) return false;
    if (counts.input !== 1) return false;
    if (counts.change !== 1) return false;

    // --- missing option: an error response, no extra events ---
    const { counts: counts2 } = mountSelect(values);
    const missing = missingValueFor(values);
    const errResp = await invoke({
      target: "agent-dom",
      action: "selectOption",
      params: { selector: "#sel", value: missing }
    });

    if (!errResp || errResp.ok !== false) return false;
    if (typeof errResp.error !== "string" || errResp.error.length === 0) return false;
    if (counts2.input !== 0 || counts2.change !== 0) return false;

    return true;
  }),
  { numRuns: 100 }
);

ok("Property 27: selecting an existing option sets the value and dispatches input + change; a missing option errors", true);

globalThis.chrome = prevChrome;
dom.restore();

console.log("\nall test-agent-prop-27 tests passed");
