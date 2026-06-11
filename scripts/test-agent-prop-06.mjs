// Feature: agent-browsing, Property 6: Token is exposed only as a masked hint
//
// Property 6: Token is exposed only as a masked hint
// Validates: Requirements 1.8
//
// For any configured token, the configuration returned to the
// Agent_Control_Surface SHALL NOT equal the raw token value and SHALL be a
// masked hint. maskToken is pure (no chrome needed); for any non-empty token
// the masked result must differ from the raw token value.

import fc from "fast-check";
import { maskToken } from "../extension/lib/agent-storage.js";
import { ok } from "./agent-test-helpers.mjs";

// Hex token generator: matches the shape produced by generateToken(). The
// project's fast-check (v4) dropped the `fc.hexaString` shorthand, so build the
// same hex-string space from hex digits directly.
const HEX_DIGITS = "0123456789abcdef".split("");
const hexaString = (constraints) =>
  fc.array(fc.constantFrom(...HEX_DIGITS), constraints).map((chars) => chars.join(""));

fc.assert(
  fc.property(
    // Hex tokens of at least one character, ensuring a non-empty value to mask.
    hexaString({ minLength: 1 }),
    (token) => {
      const masked = maskToken(token);
      // The masked hint must never equal the raw token value.
      return masked !== token;
    }
  ),
  { numRuns: 100 }
);

ok("Property 6: token is exposed only as a masked hint", true);

console.log("\nall test-agent-prop-06 tests passed");
