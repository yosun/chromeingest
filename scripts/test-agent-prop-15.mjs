// Feature: agent-browsing, Property 15: Paused mode refuses every State_Changing_Method
//
// Property 15: Paused mode refuses every State_Changing_Method
// Validates: Requirements 17.2
//
// For any State_Changing_Method (a member of MUTATING_METHODS), while agent
// control is paused the policy SHALL refuse the method (allow: false) with a
// paused error.
//
// The policy state is configured so that ONLY the pause gate can cause a
// refusal: observe-only is off, eval is allowed, and every host is permitted.
// The pause gate runs before the observe-only gate (the design's normative
// order), so a paused refusal is isolated from every other gate.
//
// Runs its assertions on import and throws on failure.

import fc from "fast-check";
import { evaluatePolicy, MUTATING_METHODS } from "../extension/lib/agent-protocol.js";
import { ok } from "./agent-test-helpers.mjs";

const MUTATING = [...MUTATING_METHODS];

fc.assert(
  fc.property(
    // Any State_Changing_Method.
    fc.constantFrom(...MUTATING),
    (method) => {
      const state = {
        paused: true,
        observeOnly: false,
        allowEval: true,
        allowlist: ["*"],
        allowAllDomains: true,
        currentHost: "example.com"
      };
      const result = evaluatePolicy(method, {}, state);
      // The command must be refused...
      if (result.allow !== false) return false;
      // ...with a paused error that identifies the pause as the cause.
      if (typeof result.error !== "string") return false;
      return result.error.toLowerCase().includes("paused");
    }
  ),
  { numRuns: 100 }
);

ok("Property 15: paused mode refuses every State_Changing_Method (Req 17.2)", true);

console.log("\ntest-agent-prop-15: Property 15 (paused refusal) passed");
