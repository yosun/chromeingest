// Feature: agent-browsing, Property 3: Unknown methods are rejected by name
//
// Property 3: Unknown methods are rejected by name
// Validates: Requirements 5.1, 5.2
//
// For any method string that is not a member of the supported method set,
// policy evaluation refuses the command with an error whose message identifies
// that method.

import fc from "fast-check";
import { evaluatePolicy, METHODS } from "../extension/lib/agent-protocol.js";
import { ok } from "./agent-test-helpers.mjs";

// A permissive policy state: nothing here should matter because the method
// membership gate runs first (the design's normative order). This isolates the
// unknown-method rejection from every other gate.
const state = {
  paused: false,
  observeOnly: false,
  allowEval: true,
  allowlist: ["*"],
  allowAllDomains: true,
  currentHost: "example.com"
};

fc.assert(
  fc.property(
    // Any string that is not a member of METHODS.
    fc.string().filter((m) => !METHODS.has(m)),
    (method) => {
      const result = evaluatePolicy(method, {}, state);
      // The command must be refused...
      if (result.allow !== false) return false;
      // ...with an error message that names the unknown method.
      if (typeof result.error !== "string") return false;
      return result.error.includes(method);
    }
  ),
  { numRuns: 100 }
);

ok("Property 3: unknown methods are rejected by name", true);

console.log("\nall test-agent-prop-03 tests passed");
