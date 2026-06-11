// Feature: agent-browsing, Property 23: Snapshot references resolve to their indexed elements
//
// Property 23: Snapshot references resolve to their indexed elements
// Validates: Requirements 9.1
//
// For any page, after taking a Snapshot, resolving each returned
// Element_Reference SHALL return the same element that was indexed for that
// reference.
//
// agent-dom.js is an IIFE content script: its `resolve()` / `refToEl` index are
// not exported. To observe ref resolution we capture the
// `chrome.runtime.onMessage` handler the script registers at import time, build
// the index with a "snapshot" action, then resolve each ref via the "hover"
// action (which dispatches pointerover on the resolved element). A
// document-level pointerover listener records which element actually received
// the event; we assert it is the element addressed by that ref's recorded
// selector — i.e. the element that was indexed for that ref.

import fc from "fast-check";
import { bootstrapDom, ok } from "./agent-test-helpers.mjs";

// ---------------------------------------------------------------------------
// One-time bootstrap so agent-dom.js can register its message handler.
// The IIFE reads `window`/`chrome` at import time, then reads `document` and
// the DOM globals from globalThis at call time, so we can swap in a fresh jsdom
// per property run and reuse the captured handler.
// ---------------------------------------------------------------------------

let capturedHandler = null;
globalThis.chrome = {
  runtime: {
    onMessage: {
      addListener(fn) { capturedHandler = fn; },
      removeListener() {}
    }
  }
};

// A throwaway DOM so `window`/`window.__chromeIngestAgentDom` exist at import.
const bootForImport = await bootstrapDom();
// Cache-busting query so this file's IIFE registration is isolated from other
// DOM test files that import the same content script in the same process.
await import("../extension/content/agent-dom.js?prop=23");
bootForImport.restore();

if (typeof capturedHandler !== "function") {
  throw new Error("agent-dom.js did not register a chrome.runtime.onMessage handler");
}

// Invoke the captured handler and resolve with its async sendResponse value.
function dispatch(message) {
  return new Promise((resolve) => {
    let settled = false;
    const ret = capturedHandler(message, {}, (resp) => { settled = true; resolve(resp); });
    if (ret !== true && !settled) resolve(undefined);
  });
}

// jsdom has no layout: give every element a non-zero, in-viewport rect so it
// passes isVisible/inViewport, and no-op scrollIntoView (hover calls it).
function stubLayout(window) {
  window.Element.prototype.getBoundingClientRect = function () {
    return { x: 10, y: 10, width: 100, height: 20, top: 10, left: 10, bottom: 30, right: 110, toJSON() { return {}; } };
  };
  window.Element.prototype.scrollIntoView = function () {};
}

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// Build a flat body of interactable elements from a list of kind tokens.
function buildHtml(kinds) {
  const parts = kinds.map((kind, i) => {
    const label = escapeHtml(`item ${i}`);
    if (kind === "button") return `<button>${label}</button>`;
    if (kind === "link") return `<a href="#target-${i}">${label}</a>`;
    return `<input type="text" placeholder="${label}" />`;
  });
  return `<!DOCTYPE html><html><body>${parts.join("")}</body></html>`;
}

// Generator: 1..15 interactable elements of mixed kinds.
const kindArb = fc.constantFrom("button", "link", "input");
const pageArb = fc.array(kindArb, { minLength: 1, maxLength: 15 });

await fc.assert(
  fc.asyncProperty(pageArb, async (kinds) => {
    const boot = await bootstrapDom(buildHtml(kinds));
    try {
      stubLayout(boot.window);
      if (boot.window.CSS) globalThis.CSS = boot.window.CSS;

      // Record which element actually receives the resolved hover event.
      let lastHovered = null;
      boot.document.addEventListener("pointerover", (e) => { lastHovered = e.target; }, true);

      // Build the snapshot index.
      const snap = await dispatch({ target: "agent-dom", action: "snapshot", params: {} });
      if (!snap || !snap.ok) return false;
      const elements = snap.result.elements;

      for (const node of elements) {
        // The element indexed for this ref: the one its recorded selector
        // addresses (selector is the cssPath computed from the indexed element).
        const indexed = boot.document.querySelector(node.selector);
        if (!indexed) return false;

        // Resolve the ref by exercising an action that targets refToEl.get(ref).
        lastHovered = null;
        const res = await dispatch({ target: "agent-dom", action: "hover", params: { ref: node.ref } });
        if (!res || !res.ok) return false;

        // The resolved element must be the element indexed for that ref.
        if (lastHovered !== indexed) return false;
      }

      return true;
    } finally {
      boot.restore();
    }
  }),
  { numRuns: 100 }
);

ok("Property 23: snapshot references resolve to their indexed elements", true);

console.log("\nall test-agent-prop-23 tests passed");
