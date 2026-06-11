// Feature: agent-browsing, Property 14: Observe-only mode permits every Observation_Method
//
// Property 14: Observe-only mode permits every Observation_Method
// Validates: Requirements 13.2
//
// For any Observation_Method, while Observe_Only_Mode is enabled (and the host
// is permitted) the policy SHALL allow the method. Observation methods are
// read-only, so the observe-only gate must never block them.

import fc from "fast-check";
import { evaluatePolicy, OBSERVATION_METHODS } from "../extension/lib/agent-protocol.js";
import { ok } from "./agent-test-helpers.mjs";

const OBSERVATION_LIST = [...OBSERVATION_METHODS];

fc.assert(
  fc.property(
    // Any observation method...
    fc.constantFrom(...OBSERVATION_LIST),
    // ...with a permitted host (either explicitly allowlisted or all domains).
    fc.string({ minLength: 1 }).filter((h) => h.trim() !== ""),
    fc.boolean(),
    (method, host, allowAllDomains) => {
      // Permit the host: when not allowing all domains, put it in the allowlist.
      const state = {
        paused: false,
        observeOnly: true,
        allowEval: false,
        allowlist: allowAllDomains ? [] : [host],
        allowAllDomains,
        currentHost: host
      };
      const result = evaluatePolicy(method, {}, state);
      // Observe-only mode must allow every observation method.
      return result.allow === true;
    }
  ),
  { numRuns: 100 }
);

ok("Property 14: observe-only mode permits every observation method", true);

console.log("\nall test-agent-prop-14 tests passed");
