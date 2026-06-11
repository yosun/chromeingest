// Feature: agent-browsing, Property 29: Logged text input is truncated
//
// Property 29: Logged text input is truncated
// Validates: Requirements 19.2
//
// For any recorded text input, the text stored in the Activity_Log entry is at
// most 80 characters (plus a single truncation marker) and preserves the
// leading characters of the original.

import fc from "fast-check";
import { truncateLogText } from "../extension/lib/agent-storage.js";
import { ok } from "./agent-test-helpers.mjs";

const LIMIT = 80;
const MARKER = "…";

fc.assert(
  fc.property(
    // Strings of varied length, including well past the 80-char limit, so the
    // generator exercises both the pass-through and truncation branches.
    fc.string({ maxLength: 300 }),
    (text) => {
      const result = truncateLogText(text);

      if (text.length <= LIMIT) {
        // Short inputs are returned unchanged.
        return result === text;
      }

      // Long inputs: capped at the leading 80 chars plus one marker char.
      if (result.length !== LIMIT + 1) return false;
      if (result[LIMIT] !== MARKER) return false;
      return result.slice(0, LIMIT) === text.slice(0, LIMIT);
    }
  ),
  { numRuns: 100 }
);

ok("Property 29: logged text input is truncated", true);

console.log("\nall test-agent-prop-29 tests passed");
