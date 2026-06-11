// Feature: agent-browsing, Property 7: Generated tokens carry sufficient entropy and are unique
//
// Property 7: Generated tokens carry sufficient entropy and are unique
// Validates: Requirements 3.4
//
// For any sequence of token generations, each token encodes at least 24 bytes
// of entropy (48 lowercase hex characters) and distinct generations produce
// distinct tokens.
//
// generateToken() relies on the global Web Crypto API (globalThis.crypto),
// available in Node 18+. No chrome mock is required.

import fc from "fast-check";
import { generateToken } from "../extension/lib/agent-storage.js";
import { ok } from "./agent-test-helpers.mjs";

// A token must be 48+ lowercase hex characters (>= 24 bytes of entropy).
const HEX_48_PLUS = /^[0-9a-f]{48,}$/;

// Drive many batches of generations; fast-check supplies the batch size so the
// property exercises a range of sequence lengths. Uniqueness is checked across
// the whole run via a shared Set, so pairwise distinctness holds globally.
const seen = new Set();

fc.assert(
  fc.property(fc.integer({ min: 1, max: 50 }), (count) => {
    for (let i = 0; i < count; i++) {
      const token = generateToken();
      // Entropy/encoding: at least 48 lowercase hex characters.
      if (typeof token !== "string" || !HEX_48_PLUS.test(token)) return false;
      // Uniqueness: a previously generated token must never repeat.
      if (seen.has(token)) return false;
      seen.add(token);
    }
    return true;
  }),
  { numRuns: 100 }
);

ok("Property 7: generated tokens are >= 48 lowercase hex chars and unique", true);

console.log("\nall test-agent-prop-07 tests passed");
