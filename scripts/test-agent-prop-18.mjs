// Feature: agent-browsing, Property 18: JavaScript evaluation is gated
//
// Property 18: JavaScript evaluation is gated
// Validates: Requirements 14.1
//
// For any policy state in which the JavaScript-evaluation permission is
// disabled, an `evaluate` request SHALL be refused with an error.
//
// This file runs its assertions on import and throws on failure.

import fc from "fast-check";
import { evaluatePolicy } from "../extension/lib/agent-protocol.js";
import { ok } from "./agent-test-helpers.mjs";

// ---------------------------------------------------------------------------
// State generator: always disables the eval permission (allowEval: false) and
// neutralizes every other gate so that ONLY the eval gate can cause the
// refusal. The eval gate runs after pause and observe-only in the design's
// normative order, so we must set paused:false and observeOnly:false; we open
// the allowlist (allowAllDomains:true, allowlist:["*"]) so the later allowlist
// gates never trigger. This isolates the eval gate (Req 14.1).
// ---------------------------------------------------------------------------
const stateArb = fc.record({
  paused: fc.constant(false),
  observeOnly: fc.constant(false),
  allowEval: fc.constant(false),
  allowlist: fc.constant(["*"]),
  allowAllDomains: fc.constant(true),
  currentHost: fc.constantFrom("example.com", "sub.example.com", "other.com", "")
});

// Params for the evaluate request: sometimes an expression, sometimes none.
const paramsArb = fc.oneof(
  fc.record({ expression: fc.string() }),
  fc.record({}),
  fc.constant(undefined)
);

// ---------------------------------------------------------------------------
// Property: with eval disabled, evaluatePolicy refuses `evaluate` with an error.
// ---------------------------------------------------------------------------
fc.assert(
  fc.property(stateArb, paramsArb, (state, params) => {
    const result = evaluatePolicy("evaluate", params, state);
    // The command must be refused...
    if (result.allow !== false) return false;
    // ...with a string error message describing the refusal.
    return typeof result.error === "string" && result.error.length > 0;
  }),
  { numRuns: 100 }
);
ok("Property 18: evaluate is refused with an error while allowEval is false", true);

console.log("\nall Property 18 (JavaScript evaluation is gated) tests passed");
