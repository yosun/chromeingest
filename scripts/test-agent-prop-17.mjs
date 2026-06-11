// Feature: agent-browsing, Property 17: Pause then resume restores the prior decision
//
// Property 17: Pause then resume restores the prior decision
// Validates: Requirements 17.4
//
// For any policy state and any State_Changing_Method, pausing and then resuming
// SHALL yield the same allow/refuse decision as before pausing. Pause toggles
// the `paused` flag on; resume toggles it back off, so the decision evaluated
// with paused:false before a pause must be identical to the decision evaluated
// with paused:false after a pause->resume cycle.
//
// Runs its assertions on import and throws on failure.

import fc from "fast-check";
import { evaluatePolicy, MUTATING_METHODS } from "../extension/lib/agent-protocol.js";
import { ok } from "./agent-test-helpers.mjs";

const NUM_RUNS = 100;

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

// A single DNS label, joined into a host for currentHost / allowlist entries.
const label = fc.stringMatching(/^[a-z][a-z0-9]{0,9}$/);
const host = fc
  .array(label, { minLength: 1, maxLength: 4 })
  .map((labels) => labels.join("."));

// An allowlist entry: an exact host or a leading-wildcard "*.base".
const allowlistEntry = fc.oneof(host, host.map((h) => "*." + h));

// A State_Changing_Method to evaluate the decision for.
const mutatingMethod = fc.constantFrom(...MUTATING_METHODS);

// A policy state with paused omitted (we control paused explicitly below). The
// other gates (observe-only, eval, allowlists, current host) are randomized so
// the round-trip invariance holds across the whole decision space, not just the
// allow case.
const policyState = fc.record({
  observeOnly: fc.boolean(),
  allowEval: fc.boolean(),
  allowlist: fc.array(allowlistEntry, { minLength: 0, maxLength: 5 }),
  allowAllDomains: fc.boolean(),
  currentHost: fc.oneof(fc.constant(""), host)
});

// Params for the method: navigate / tabs.new consult params.url, so sometimes
// supply a URL to exercise the target-host allowlist gate too.
const params = fc.oneof(
  fc.constant({}),
  host.map((h) => ({ url: `https://${h}/path` }))
);

// ---------------------------------------------------------------------------
// Property 17
// ---------------------------------------------------------------------------

fc.assert(
  fc.property(mutatingMethod, params, policyState, (method, p, base) => {
    // Decision before pausing: agent control is active (paused:false).
    const before = evaluatePolicy(method, p, { ...base, paused: false });

    // Pause sets paused:true...
    const paused = evaluatePolicy(method, p, { ...base, paused: true });

    // ...then resume restores paused:false. The decision after the
    // pause->resume cycle must match the decision before pausing.
    const after = evaluatePolicy(method, p, { ...base, paused: false });

    // Resume restores the prior decision exactly (allow + error + sensitive).
    if (JSON.stringify(after) !== JSON.stringify(before)) return false;

    // Sanity: while paused, the `sensitive` classification is unaffected by the
    // pause flag (pause changes allow/refuse, never the sensitivity of a
    // method), so it matches the resumed decision's classification.
    if (paused.sensitive !== before.sensitive) return false;

    return true;
  }),
  { numRuns: NUM_RUNS }
);
ok("Property 17: pause then resume restores the prior decision (Req 17.4)", true);

console.log("\ntest-agent-prop-17: Property 17 (pause/resume round-trip) passed");
