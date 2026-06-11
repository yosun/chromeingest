// Feature: agent-browsing, Property 2: Invalid JSON is discarded
//
// Property 2: Invalid JSON is discarded
// Validates: Requirements 6.3
//
// For any string that is not valid JSON, decodeMessage SHALL return null and
// no Action_Command SHALL be executed as a result.
//
// This file runs its assertions on import and throws on failure so the
// discovery runner (run-agent-tests.mjs) reports it.

import fcDefault from "fast-check";
import { decodeMessage, METHODS } from "../extension/lib/agent-protocol.js";
import { ok } from "./agent-test-helpers.mjs";

const fc = fcDefault.default || fcDefault;

// A string is "valid JSON" exactly when JSON.parse accepts it. We use that as
// the ground truth to filter generated strings down to the non-JSON space.
function isValidJson(text) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

// Minimal inbound-message pipeline mirroring the request lifecycle: decode the
// text, and only if decoding yields a non-null object do we attempt to run an
// Action_Command. This lets us assert that invalid JSON never reaches the
// executor (Req 6.3). `executed` records any method that would have run.
function feed(text, executed) {
  const msg = decodeMessage(text);
  if (msg === null) return; // discarded: no Action_Command runs
  // A decoded message could be an Action_Command; if so it would dispatch.
  if (msg && typeof msg === "object" && METHODS.has(msg.method)) {
    executed.push(msg.method);
  }
}

// 1. Property over arbitrary strings filtered to the non-JSON subspace.
fc.assert(
  fc.property(
    fc.string().filter((s) => !isValidJson(s)),
    (text) => {
      const executed = [];
      feed(text, executed);
      // decodeMessage must return null, and nothing may have executed.
      return decodeMessage(text) === null && executed.length === 0;
    }
  ),
  { numRuns: 100 }
);
ok("invalid arbitrary strings decode to null and execute nothing", true);

// 2. Property over crafted malformed JSON: take a valid JSON value, serialize
// it, then corrupt it so it is no longer parseable. This targets the realistic
// "truncated / mangled payload" failure mode rather than only random noise.
const malformed = fc
  .jsonValue()
  .map((v) => JSON.stringify(v))
  .chain((json) =>
    fc.oneof(
      fc.constant(json + "}"), // trailing junk
      fc.constant("{" + json), // leading junk
      fc.constant(json.slice(0, Math.max(0, json.length - 1)) + "~"), // tail corruption
      fc.constant(json.replace(/"/g, "'")), // single quotes are invalid JSON
      fc.constant("{unquoted: " + json + "}") // unquoted key
    )
  )
  .filter((s) => !isValidJson(s));

fc.assert(
  fc.property(malformed, (text) => {
    const executed = [];
    feed(text, executed);
    return decodeMessage(text) === null && executed.length === 0;
  }),
  { numRuns: 100 }
);
ok("crafted malformed JSON decodes to null and executes nothing", true);

// 3. A few fixed adversarial cases that should always be discarded.
for (const bad of ["", "  ", "{", "}", "[", "null]", "{\"id\":1,", "undefined", "NaN", "{'a':1}"]) {
  if (isValidJson(bad)) continue; // skip any that happen to be valid
  const executed = [];
  feed(bad, executed);
  ok(`discards malformed literal ${JSON.stringify(bad)}`, decodeMessage(bad) === null && executed.length === 0);
}

console.log("\ntest-agent-prop-02: all assertions passed");
