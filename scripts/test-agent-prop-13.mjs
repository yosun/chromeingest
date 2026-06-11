// Feature: agent-browsing, Property 13: Observe-only mode refuses every State_Changing_Method
//
// Property 13: Observe-only mode refuses every State_Changing_Method
// Validates: Requirements 13.1
//
// For any State_Changing_Method, while observe-only mode is enabled the policy
// evaluation refuses the command (allow:false) with an error.

import fc from "fast-check";
import { evaluatePolicy, MUTATING_METHODS } from "../extension/lib/agent-protocol.js";
import { ok } from "./agent-test-helpers.mjs";

// A maximally permissive state EXCEPT for the observe-only gate: allow-all
// domains, eval enabled, not paused, and a permitted current host. This
// isolates the observe-only refusal so no other gate (eval, allowlist, pause)
// can account for the refusal — only the observe-only gate should fire.
const state = {
  paused: false,
  observeOnly: true,
  allowEval: true,
  allowlist: ["*"],
  allowAllDomains: true,
  currentHost: "example.com"
};

// A permitted target URL for methods that read params.url (navigate, tabs.new).
const params = { url: "https://example.com/" };

fc.assert(
  fc.property(
    // Any member of the State_Changing_Method set.
    fc.constantFrom(...MUTATING_METHODS),
    (method) => {
      const result = evaluatePolicy(method, params, state);
      // The command must be refused...
      if (result.allow !== false) return false;
      // ...with an error message.
      return typeof result.error === "string" && result.error.length > 0;
    }
  ),
  { numRuns: 100 }
);

ok("Property 13: observe-only mode refuses every State_Changing_Method", true);

console.log("\nall test-agent-prop-13 tests passed");
