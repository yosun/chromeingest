// Feature: agent-browsing, Property 16: Paused mode permits every Observation_Method
//
// Property 16: Paused mode permits every Observation_Method
// Validates: Requirements 17.3
//
// For any Observation_Method, while agent control is paused (and the host is
// permitted) the policy SHALL allow the method. The pause gate only blocks
// mutating methods, so every read-only observation must still pass.

import fc from "fast-check";
import { evaluatePolicy, OBSERVATION_METHODS } from "../extension/lib/agent-protocol.js";
import { ok } from "./agent-test-helpers.mjs";

// Paused control with a permitted current host. allowAllDomains keeps the
// allowlist gate from interfering; the point of this property is the pause gate.
const PERMITTED_HOST = "example.com";

fc.assert(
  fc.property(
    // Any supported Observation_Method.
    fc.constantFrom(...OBSERVATION_METHODS),
    (method) => {
      const state = {
        paused: true,
        observeOnly: false,
        allowEval: false,
        allowlist: [PERMITTED_HOST],
        allowAllDomains: true,
        currentHost: PERMITTED_HOST
      };
      const result = evaluatePolicy(method, {}, state);
      return result.allow === true;
    }
  ),
  { numRuns: 100 }
);

ok("Property 16: paused mode permits every Observation_Method", true);

console.log("\nall test-agent-prop-16 tests passed");
