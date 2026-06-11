// Feature: agent-browsing, Property 24: Text targets resolve to a matching accessible name
//
// Property 24: Text targets resolve to a matching accessible name
// Validates: Requirements 9.3
//
// For any visible interactable element with a known accessible name, resolving
// a target by that text returns an element whose accessible name matches the
// target text, preferring an exact match over a substring match.
//
// The DOM_Agent (extension/content/agent-dom.js) is an IIFE content script that
// keeps findByText/resolve/accessibleName private and only exposes behaviour via
// a chrome.runtime.onMessage listener. To exercise it we:
//   1. bootstrap a jsdom window/document,
//   2. install a chrome mock whose runtime.onMessage.addListener CAPTURES the
//      registered handler (the shared helper's onMessage is a no-op, so we build
//      chrome by hand here),
//   3. dynamically import agent-dom.js once so it registers its listener,
//   4. drive the "click" action with { text } and observe which element the
//      synthetic click landed on via a per-element click listener.
//
// jsdom performs no layout, so getBoundingClientRect/innerWidth/innerHeight are
// stubbed to non-zero values (isVisible filters on rect size) and
// scrollIntoView is stubbed (clickEl scrolls before acting).

import fc from "fast-check";
import { bootstrapDom, ok } from "./agent-test-helpers.mjs";

// --- bootstrap jsdom once ---
const dom = await bootstrapDom("<!DOCTYPE html><html><body></body></html>");
const { window, document } = dom;

// jsdom has no layout engine; give every element a non-zero box so isVisible
// (which rejects <=1x1 rects) passes, and stub scrollIntoView used by clickEl.
window.Element.prototype.getBoundingClientRect = function () {
  return { x: 0, y: 0, top: 0, left: 0, right: 120, bottom: 30, width: 120, height: 30 };
};
window.Element.prototype.scrollIntoView = function () {};
Object.defineProperty(window, "innerWidth", { value: 1024, configurable: true });
Object.defineProperty(window, "innerHeight", { value: 768, configurable: true });

// --- install a chrome mock that CAPTURES the onMessage handler ---
let capturedListener = null;
globalThis.chrome = {
  runtime: {
    onMessage: {
      addListener(fn) { capturedListener = fn; },
      removeListener() {}
    }
  }
};

// Import the content script once so it registers its message listener.
// Cache-busting query so this file's IIFE registration is isolated from other
// DOM test files that import the same content script in the same process.
await import("../extension/content/agent-dom.js?prop=24");

if (typeof capturedListener !== "function") {
  throw new Error("agent-dom did not register a chrome.runtime.onMessage listener");
}

/** Send an agent-dom message and resolve with the listener's response. */
function sendAgent(action, params = {}) {
  return new Promise((resolve, reject) => {
    try {
      capturedListener({ target: "agent-dom", action, params }, {}, resolve);
    } catch (err) {
      reject(err);
    }
  });
}

// Build a fresh document body of buttons, recording on each the element that a
// synthetic click lands on. Returns the click-target observer state.
function renderButtons(labels) {
  document.body.innerHTML = "";
  const observed = { el: null, name: null };
  for (const label of labels) {
    const btn = document.createElement("button");
    btn.textContent = label;
    btn.addEventListener("click", (e) => {
      observed.el = e.currentTarget;
      observed.name = e.currentTarget.textContent;
    });
    document.body.appendChild(btn);
  }
  return observed;
}

// Distinct, whitespace-free, normalized-unique accessible names. Unique integers
// map to unique base36 tokens, guaranteeing distinct exact names per button.
const labelsArb = fc
  .uniqueArray(fc.integer({ min: 0, max: 1_000_000 }), { minLength: 2, maxLength: 6 })
  .map((nums) => nums.map((n) => "btn" + n.toString(36)));

await fc.assert(
  fc.asyncProperty(labelsArb, fc.nat(), async (labels, targetSel) => {
    const targetIndex = targetSel % labels.length;
    const targetName = labels[targetIndex];

    // Distractor whose accessible name CONTAINS the target as a substring but is
    // not an exact match. Resolving by the target text must prefer the exact
    // button, never this one.
    const distractorName = targetName + "-more";

    // Interleave: distractor first in document order so a substring-first
    // implementation would (incorrectly) return it before the exact match.
    const renderOrder = [distractorName, ...labels];
    const observed = renderButtons(renderOrder);

    const res = await sendAgent("click", { text: targetName });

    // The action must succeed and report the matched element's accessible name.
    if (!res || res.ok !== true) return false;
    if (res.result.name !== targetName) return false;

    // The synthetic click must have landed on the button whose accessible name
    // exactly equals the requested text (exact match preferred over substring).
    if (observed.el == null) return false;
    if (observed.name !== targetName) return false;
    if (observed.name === distractorName) return false;

    return true;
  }),
  { numRuns: 100 }
);

ok("Property 24: text targets resolve to a matching accessible name (exact preferred)", true);

// Deterministic spot check: exact and substring candidates both present, exact wins.
{
  const observed = renderButtons(["Save changes", "Save"]);
  const res = await sendAgent("click", { text: "Save" });
  ok("Property 24: exact 'Save' chosen over 'Save changes'", res.ok === true && observed.name === "Save");
}

dom.restore();

console.log("\nall test-agent-prop-24 tests passed");
