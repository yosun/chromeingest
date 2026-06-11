// Feature: agent-browsing, Property 26: Per-character entry dispatches keydown, input, and keyup per character
//
// Property 26: Per-character entry dispatches keydown, input, and keyup per character
// Validates: Requirements 8.3
//
// For any text string entered with a per-character delay, the element SHALL
// receive exactly one keydown, one input, and one keyup event for each
// character of the string.
//
// We bootstrap a jsdom window, install a `chrome` mock whose
// runtime.onMessage.addListener CAPTURES the registered handler, then import
// the agent-dom content script once. Each run dispatches a `type` action with a
// per-character delay (params.delay > 0) and params.clear:false (so no extra
// "clear" input event fires) and asserts the element received exactly one
// keydown, one input, and one keyup per character of the entered string.

import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { bootstrapDom, ok } from "./agent-test-helpers.mjs";

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const agentDomPath = join(scriptsDir, "..", "extension", "content", "agent-dom.js");

// ---------------------------------------------------------------------------
// Bootstrap a jsdom environment and the globals agent-dom.js depends on.
// ---------------------------------------------------------------------------
const dom = await bootstrapDom(
  '<!DOCTYPE html><html><body><input id="field" type="text"></body></html>'
);

// jsdom does not lay out elements, so make the input look visible/sized. These
// are only used by snapshotting paths, but stubbing them keeps agent-dom happy.
const field = document.getElementById("field");
field.scrollIntoView = () => {};
field.getBoundingClientRect = () => ({ x: 0, y: 0, width: 100, height: 20, top: 0, left: 0, right: 100, bottom: 20 });
if (!window.innerWidth) Object.defineProperty(window, "innerWidth", { value: 1024, configurable: true });
if (!window.innerHeight) Object.defineProperty(window, "innerHeight", { value: 768, configurable: true });

// ---------------------------------------------------------------------------
// Install a chrome mock that captures the onMessage handler agent-dom registers.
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

// Import the IIFE content script once; it registers its onMessage listener.
// Cache-busting query so this file's IIFE registration is isolated from other
// DOM test files that import the same content script in the same process.
await import(pathToFileURL(agentDomPath).href + "?prop=26");

if (typeof capturedHandler !== "function") {
  throw new Error("agent-dom did not register an onMessage listener");
}

// Invoke the captured handler with a message and resolve when sendResponse is
// called. agent-dom's listener runs an async IIFE and returns true to keep the
// message channel open, so we await the sendResponse callback.
function dispatch(message) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const sendResponse = (response) => {
      if (settled) return;
      settled = true;
      resolve(response);
    };
    try {
      const kept = capturedHandler(message, {}, sendResponse);
      // If the handler declines (returns falsey) and never calls sendResponse,
      // there is nothing to await.
      if (kept !== true && !settled) resolve(undefined);
    } catch (err) {
      reject(err);
    }
  });
}

// ---------------------------------------------------------------------------
// Property 26: exactly one keydown, one input, and one keyup per character.
// ---------------------------------------------------------------------------
// Short strings keep the per-character real-timer delay fast across 100 runs.
const textArb = fc.string({ maxLength: 12 });

await fc.assert(
  fc.asyncProperty(textArb, async (text) => {
    // Reset element state and event counters for this run.
    field.value = "";
    let keydown = 0;
    let input = 0;
    let keyup = 0;
    const onKeydown = () => { keydown++; };
    const onInput = () => { input++; };
    const onKeyup = () => { keyup++; };
    field.addEventListener("keydown", onKeydown);
    field.addEventListener("input", onInput);
    field.addEventListener("keyup", onKeyup);

    try {
      const response = await dispatch({
        target: "agent-dom",
        action: "type",
        // delay > 0 selects the per-character branch; clear:false suppresses the
        // extra clear-time input event so counts are exactly per-character.
        params: { selector: "#field", text, delay: 1, clear: false }
      });

      if (!response || response.ok !== true) return false;

      // for...of in typeInto iterates by code point, so count code points.
      const charCount = Array.from(text).length;
      return keydown === charCount && input === charCount && keyup === charCount;
    } finally {
      field.removeEventListener("keydown", onKeydown);
      field.removeEventListener("input", onInput);
      field.removeEventListener("keyup", onKeyup);
    }
  }),
  { numRuns: 100 }
);

ok("Property 26: per-character entry dispatches one keydown, input, and keyup per character", true);

dom.restore();

console.log("\nall test-agent-prop-26 tests passed");
