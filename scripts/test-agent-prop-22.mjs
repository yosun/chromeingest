// Feature: agent-browsing, Property 22: Snapshot well-formedness
//
// Property 22: Snapshot well-formedness
// Validates: Requirements 10.1, 10.2, 10.3, 10.5
//
// For any page (a generated DOM tree of interactable elements) and any
// requested maximum, the DOM_Agent snapshot:
//   - returns at most `max` elements                                  (Req 10.5)
//   - gives each element a numeric ref, a role, an accessible name,
//     and a bounding rectangle                                        (Req 10.1)
//   - assigns a unique Element_Reference to each element              (Req 10.2)
//   - includes only in-viewport elements when viewportOnly requested  (Req 10.3)
//
// The DOM_Agent content script (extension/content/agent-dom.js) is an IIFE that
// guards re-entry via window.__chromeIngestAgentDom and registers a
// chrome.runtime.onMessage listener. We bootstrap a jsdom window, install a
// chrome mock whose onMessage.addListener captures the registered handler, then
// import the content script once. The handler reads the live document on every
// call, so between fast-check runs we only mutate document.body.innerHTML and
// re-invoke the captured handler -- no re-import is needed.
//
// jsdom does not lay out the page (getBoundingClientRect returns zeros), and
// isVisible() rejects elements with width<=1 && height<=1. We therefore stub
// Element.prototype.getBoundingClientRect to derive a deterministic non-zero
// rect from per-element data-* attributes, and stub window.innerWidth/Height,
// so visibility and viewport containment are well-defined and independently
// assertable.

import fc from "fast-check";
import { bootstrapDom, ok } from "./agent-test-helpers.mjs";

const VW = 1024;
const VH = 768;

// ---------------------------------------------------------------------------
// Bootstrap jsdom + capture the content script's message handler.
// ---------------------------------------------------------------------------
const dom = await bootstrapDom("<!DOCTYPE html><html><body></body></html>");
const { window } = dom;

// Deterministic non-zero rects derived from data-* attributes set on each
// generated element. Elements without the attributes get a zero rect.
function rectFromEl(el) {
  const x = Number(el.getAttribute("data-x")) || 0;
  const y = Number(el.getAttribute("data-y")) || 0;
  const w = Number(el.getAttribute("data-w")) || 0;
  const h = Number(el.getAttribute("data-h")) || 0;
  return {
    x, y, width: w, height: h,
    top: y, left: x, right: x + w, bottom: y + h,
    toJSON() { return { x, y, width: w, height: h, top: y, left: x, right: x + w, bottom: y + h }; }
  };
}
window.Element.prototype.getBoundingClientRect = function () { return rectFromEl(this); };

// Stub the viewport dimensions so inViewport() has concrete bounds.
Object.defineProperty(window, "innerWidth", { value: VW, configurable: true, writable: true });
Object.defineProperty(window, "innerHeight", { value: VH, configurable: true, writable: true });

// Install a chrome mock whose onMessage.addListener captures the handler.
let capturedHandler = null;
globalThis.window.__chromeIngestAgentDom = undefined;
globalThis.chrome = {
  runtime: {
    onMessage: {
      addListener(fn) { capturedHandler = fn; },
      removeListener() {}
    }
  }
};

// Import the content script once; it registers its listener against the mock.
// Use a cache-busting query string so this import is a distinct module URL from
// the bare specifier other DOM test files import: that keeps the IIFE's
// one-time registration isolated to this process slot and avoids starving other
// suite files that import "../extension/content/agent-dom.js" directly.
await import("../extension/content/agent-dom.js?prop=22");

if (typeof capturedHandler !== "function") {
  throw new Error("agent-dom.js did not register a chrome.runtime.onMessage listener");
}

// Drive a snapshot through the captured handler against the live document.
function snapshot(params) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const sendResponse = (resp) => {
      if (settled) return;
      settled = true;
      if (resp && resp.ok) resolve(resp.result);
      else reject(new Error(resp && resp.error ? resp.error : "snapshot failed"));
    };
    const returned = capturedHandler({ target: "agent-dom", action: "snapshot", params }, {}, sendResponse);
    // Listener returns true to signal an async sendResponse; nothing else to do.
    if (returned !== true) {
      // If it ignored the message synchronously, that is a contract violation.
      reject(new Error("handler did not accept agent-dom snapshot message"));
    }
  });
}

// Independent viewport-containment oracle (mirrors the acceptance criteria, not
// the implementation): a rect lies within the viewport iff it overlaps it.
function inViewport(rect) {
  return rect.y + rect.h > 0 && rect.x + rect.w > 0 && rect.y < VH && rect.x < VW;
}

// ---------------------------------------------------------------------------
// Generators: a DOM tree of interactable elements with deterministic rects.
// Rects deliberately straddle the viewport boundary so both in- and
// out-of-viewport elements are exercised.
// ---------------------------------------------------------------------------
const nameArb = fc
  .string({ minLength: 1, maxLength: 12 })
  .map((s) => s.replace(/[^a-zA-Z0-9 ]/g, "").trim() || "x");

const elementArb = fc.record({
  kind: fc.constantFrom("button", "a", "input"),
  name: nameArb,
  x: fc.integer({ min: -150, max: 1150 }),
  y: fc.integer({ min: -150, max: 900 }),
  // width/height > 1 so isVisible() does not reject the element.
  w: fc.integer({ min: 2, max: 250 }),
  h: fc.integer({ min: 2, max: 180 })
});

function renderHtml(specs) {
  return specs
    .map((s) => {
      const data = `data-x="${s.x}" data-y="${s.y}" data-w="${s.w}" data-h="${s.h}"`;
      if (s.kind === "a") return `<a href="#" ${data}>${s.name}</a>`;
      if (s.kind === "input") return `<input type="text" aria-label="${s.name}" ${data} />`;
      return `<button ${data}>${s.name}</button>`;
    })
    .join("");
}

// ---------------------------------------------------------------------------
// Property: snapshot well-formedness.
// ---------------------------------------------------------------------------
await fc.assert(
  fc.asyncProperty(
    fc.array(elementArb, { minLength: 0, maxLength: 30 }),
    // A meaningful requested maximum is >= 1; max range spans both below and
    // above the generated element count to exercise the limit and the no-limit
    // case.
    fc.integer({ min: 1, max: 40 }),
    fc.boolean(),
    async (specs, max, viewportOnly) => {
      window.document.body.innerHTML = renderHtml(specs);

      const result = await snapshot({ max, viewportOnly });
      const els = result.elements;

      // Req 10.5: at most `max` elements.
      if (!Array.isArray(els)) return false;
      if (els.length > max) return false;
      // count must agree with the element list length.
      if (result.count !== els.length) return false;

      const refs = new Set();
      for (const el of els) {
        // Req 10.1: numeric ref.
        if (typeof el.ref !== "number" || !Number.isFinite(el.ref)) return false;
        // Req 10.1: role present as a string.
        if (typeof el.role !== "string" || el.role.length === 0) return false;
        // Req 10.1: accessible name present as a string.
        if (typeof el.name !== "string") return false;
        // Req 10.1: bounding rectangle with numeric fields.
        if (!el.rect || typeof el.rect !== "object") return false;
        for (const k of ["x", "y", "w", "h"]) {
          if (typeof el.rect[k] !== "number" || !Number.isFinite(el.rect[k])) return false;
        }
        // Req 10.2: refs unique within the snapshot.
        if (refs.has(el.ref)) return false;
        refs.add(el.ref);

        // Req 10.3: when viewport-only, every returned element is in viewport.
        if (viewportOnly && !inViewport(el.rect)) return false;
      }

      return true;
    }
  ),
  { numRuns: 100 }
);

ok("Property 22: snapshot is well-formed (bounded, indexed, viewport-scoped)", true);

dom.restore();

console.log("\nall test-agent-prop-22 tests passed");
