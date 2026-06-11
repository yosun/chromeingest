// Feature: agent-browsing, Property 25: Text entry sets the value and dispatches input and change
//
// Property 25: Text entry sets the value and dispatches input and change
// Validates: Requirements 8.2
//
// For any text string entered into a text-editable element, after entry the
// element's value SHALL equal the entered text and both an input event and a
// change event SHALL have been dispatched.
//
// This test drives the real DOM_Agent content script (extension/content/
// agent-dom.js) under jsdom. The script is an IIFE that registers a
// chrome.runtime.onMessage listener; we install a chrome mock whose
// addListener CAPTURES the handler, bootstrap jsdom, then invoke the captured
// handler with the "type" action and assert on the resulting element state and
// the events that fired.
//
// This file runs its assertions on import and throws on failure.

import fc from "fast-check";
import { ok, bootstrapDom } from "./agent-test-helpers.mjs";

// ---------------------------------------------------------------------------
// Bootstrap jsdom and the DOM_Agent content script once.
// ---------------------------------------------------------------------------

const dom = await bootstrapDom("<!DOCTYPE html><html><body></body></html>");
const { window, document } = dom;

// jsdom does not lay out elements, so getBoundingClientRect returns all-zero
// rects and scrollIntoView is a no-op that can throw under some configs. Stub a
// non-zero rect, a real innerWidth/innerHeight, and a scrollIntoView no-op so
// the agent's user-like interaction path runs cleanly.
window.Element.prototype.getBoundingClientRect = function () {
  return { x: 10, y: 10, width: 100, height: 24, top: 10, left: 10, right: 110, bottom: 34 };
};
window.Element.prototype.scrollIntoView = function () {};
Object.defineProperty(window, "innerWidth", { value: 1024, configurable: true });
Object.defineProperty(window, "innerHeight", { value: 768, configurable: true });

// Install a minimal chrome mock that captures the onMessage handler the IIFE
// registers. The shared makeChromeMock's onMessage.addListener is a no-op, so
// we build chrome manually to grab the listener.
let domListener = null;
globalThis.chrome = {
  runtime: {
    onMessage: {
      addListener(fn) { domListener = fn; },
      removeListener() {}
    }
  }
};

// Dynamically import the content script once; its IIFE registers the listener.
// Cache-busting query so this file's IIFE registration is isolated from other
// DOM test files that import the same content script in the same process.
await import("../extension/content/agent-dom.js?prop=25");

if (typeof domListener !== "function") {
  throw new Error("agent-dom.js did not register a chrome.runtime.onMessage listener");
}

// Invoke the captured handler the way the service worker would, awaiting the
// async sendResponse callback.
function invokeAgentDom(message) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const sendResponse = (resp) => { if (!settled) { settled = true; resolve(resp); } };
    try {
      domListener(message, {}, sendResponse);
    } catch (err) {
      reject(err);
    }
  });
}

// ---------------------------------------------------------------------------
// Property: typing text into a text-editable element leaves the element's value
// equal to the entered text and dispatches at least one input and one change
// event. The "type" action clears first (which fires an extra input on clear),
// so we assert input count >= 1 and change count >= 1, and the FINAL value is
// correct.
// ---------------------------------------------------------------------------

// A textarea preserves arbitrary text (including newlines) verbatim, unlike a
// single-line <input type=text> whose value setter strips newline characters.
// Both element kinds use the HTMLInputElement/HTMLTextAreaElement prototype
// value setters that setNativeValue relies on.
async function runTypeCase(tag, text) {
  document.body.innerHTML =
    tag === "textarea"
      ? '<textarea id="field"></textarea>'
      : '<input id="field" type="text">';
  const el = document.getElementById("field");

  let inputCount = 0;
  let changeCount = 0;
  el.addEventListener("input", () => { inputCount += 1; });
  el.addEventListener("change", () => { changeCount += 1; });

  const resp = await invokeAgentDom({
    target: "agent-dom",
    action: "type",
    params: { selector: "#field", text }
  });

  return { el, resp, inputCount, changeCount };
}

await fc.assert(
  fc.asyncProperty(fc.string(), async (text) => {
    const { el, resp, inputCount, changeCount } = await runTypeCase("textarea", text);
    if (!resp || resp.ok !== true) return false;
    // Final value equals the entered text.
    if (el.value !== text) return false;
    // Both an input event and a change event were dispatched.
    if (inputCount < 1) return false;
    if (changeCount < 1) return false;
    return true;
  }),
  { numRuns: 100 }
);
ok("Property 25: text entry sets the value and dispatches input + change", true);

// Spot-check that a single-line text input also reports value, input, and
// change for text without newlines (the input value setter strips newlines, so
// we constrain the generator to printable, newline-free strings here).
await fc.assert(
  fc.asyncProperty(
    fc.string().filter((s) => !/[\r\n]/.test(s)),
    async (text) => {
      const { el, resp, inputCount, changeCount } = await runTypeCase("input", text);
      if (!resp || resp.ok !== true) return false;
      if (el.value !== text) return false;
      return inputCount >= 1 && changeCount >= 1;
    }
  ),
  { numRuns: 100 }
);
ok("Property 25: text entry into a single-line input sets value and dispatches events", true);

dom.restore();

console.log("\nall Property 25 (text entry value + events) tests passed");
