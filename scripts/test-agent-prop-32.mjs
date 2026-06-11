// Feature: agent-browsing, Property 32: Needed origins map the allowlist
//
// Property 32: Needed origins map the allowlist
// Validates: Requirements 22.4
//
// For any allowlist configuration, the computed host-permission origins SHALL
// map each exact host `h` to `*://h/*` and each leading-wildcard entry `*.base`
// to `*://*.base/*`, and SHALL be `["<all_urls>"]` when allow-all-domains is
// enabled.

import fc from "fast-check";
import { agentNeededOrigins } from "../extension/lib/agent-protocol.js";
import { ok } from "./agent-test-helpers.mjs";

// A single allowlist entry: either an exact host (`h`) or a leading-wildcard
// glob (`*.h`). fc.domain() yields clean, whitespace-free host strings so the
// generated input maps cleanly through the transform.
const entryArb = fc.oneof(
  fc.domain().map((h) => ({ raw: h, expected: `*://${h}/*` })),
  fc.domain().map((h) => ({ raw: `*.${h}`, expected: `*://*.${h}/*` }))
);

fc.assert(
  fc.property(
    fc.array(entryArb, { minLength: 0, maxLength: 12 }),
    fc.boolean(),
    (entries, allowAll) => {
      const allowlist = entries.map((e) => e.raw);
      const origins = agentNeededOrigins(allowlist, allowAll);

      // Allow-all overrides the allowlist entirely.
      if (allowAll) {
        return Array.isArray(origins) && origins.length === 1 && origins[0] === "<all_urls>";
      }

      // Otherwise the result is 1:1 with the allowlist in order: each exact host
      // h maps to `*://h/*` and each `*.base` maps to `*://*.base/*`.
      if (origins.length !== entries.length) return false;
      for (let i = 0; i < entries.length; i++) {
        if (origins[i] !== entries[i].expected) return false;
      }
      return true;
    }
  ),
  { numRuns: 100 }
);

ok("Property 32: needed origins map the allowlist", true);

console.log("\nall test-agent-prop-32 tests passed");
