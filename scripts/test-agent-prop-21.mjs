// Feature: agent-browsing, Property 21: Wait timeouts are clamped to 30000 ms
//
// Property 21: Wait timeouts are clamped to 30000 ms
// Validates: Requirements 7.3, 20.4
//
// For any requested timeout, the effective navigation-load wait and the
// effective DOM wait equal the smaller of the requested timeout and 30000
// milliseconds (floored at 0). clampTimeout is the pure function that both
// waits use, so testing it covers both effective waits.

import fc from "fast-check";
import { clampTimeout } from "../extension/lib/agent-protocol.js";
import { ok } from "./agent-test-helpers.mjs";

fc.assert(
  fc.property(
    // Any integer, deliberately including negatives and values above the cap.
    fc.integer(),
    (t) => {
      const expected = Math.min(Math.max(t, 0), 30000);
      return clampTimeout(t) === expected;
    }
  ),
  { numRuns: 100 }
);

ok("Property 21: wait timeouts are clamped to 30000 ms", true);

console.log("\nall test-agent-prop-21 tests passed");
