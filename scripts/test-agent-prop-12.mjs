// Feature: agent-browsing, Property 12: Host guard refuses disallowed target and current hosts
//
// Property 12: Host guard refuses disallowed target and current hosts
// Validates: Requirements 12.5, 12.6
//
// For any allowlist configuration:
//   - a navigation or tab-creation request whose TARGET host is not permitted
//     SHALL be refused (Req 12.5);
//   - any State_Changing_Method SHALL be refused whenever the controlled tab's
//     CURRENT host is not permitted (Req 12.6).
//
// The other policy gates (pause, observe-only, eval) are disabled in the state
// so that the only thing that can refuse a command is the allowlist host guard.
// This isolates the host guard under test.
//
// Runs its assertions on import and throws on failure.

import fc from "fast-check";
import { evaluatePolicy, METHODS, MUTATING_METHODS } from "../extension/lib/agent-protocol.js";
import { ok } from "./agent-test-helpers.mjs";

const NUM_RUNS = 100;

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

// A single DNS label: alphanumeric, non-empty, no dots.
const label = fc.stringMatching(/^[a-z][a-z0-9]{0,9}$/);

// A plain host: one or more dot-joined labels.
const host = fc.array(label, { minLength: 1, maxLength: 4 }).map((labels) => labels.join("."));

// A registrable-ish base domain (>= 2 labels) used for leading-wildcard entries.
const baseDomain = fc.array(label, { minLength: 2, maxLength: 3 }).map((labels) => labels.join("."));

// An allowlist entry: an exact host or a leading-wildcard "*.base".
const allowlistEntry = fc.oneof(host, baseDomain.map((b) => "*." + b));

// A whole allowlist (possibly empty). allow-all is intentionally NOT modelled
// here because it short-circuits every host check and admits all hosts, so no
// refusal could occur under this property.
const allowlist = fc.array(allowlistEntry, { minLength: 0, maxLength: 5 });

// Every State_Changing_Method (mutating methods are the State_Changing_Methods).
const mutatingMethod = fc.constantFrom(...MUTATING_METHODS);

// ---------------------------------------------------------------------------
// Reference matcher: independent restatement of the allowlist semantics so we
// only assert refusal on the genuinely not-permitted cases.
// ---------------------------------------------------------------------------

function refMatch(h, p) {
  const host = String(h).trim().toLowerCase();
  const pat = String(p).trim().toLowerCase();
  if (!pat) return false;
  if (pat === "*") return true;
  if (pat.startsWith("*.")) {
    const base = pat.slice(2);
    return host === base || host.endsWith("." + base);
  }
  return host === pat;
}

function refAllowed(h, list) {
  if (!Array.isArray(list) || list.length === 0) return false;
  return list.some((p) => refMatch(h, p));
}

// A policy state that disables every gate except the allowlist host guard.
function isolatedState(list, currentHost) {
  return {
    paused: false,
    observeOnly: false,
    allowEval: true,
    allowlist: list,
    allowAllDomains: false,
    currentHost
  };
}

// Sanity: every generated method must be a real protocol method.
fc.assert(
  fc.property(mutatingMethod, (m) => METHODS.has(m)),
  { numRuns: NUM_RUNS }
);

// ---------------------------------------------------------------------------
// Property 12a (Req 12.5): navigate / tabs.new whose target host is not
// permitted is refused. The current host is left empty so the current-host
// guard is skipped and the only possible refusal is the target-host guard.
// ---------------------------------------------------------------------------
fc.assert(
  fc.property(
    fc.constantFrom("navigate", "tabs.new"),
    host,
    allowlist,
    (method, targetHost, list) => {
      // Only assert on the not-permitted cases (permitted targets must pass).
      if (refAllowed(targetHost, list)) return true;
      const state = isolatedState(list, "");
      const result = evaluatePolicy(method, { url: `https://${targetHost}/some/path` }, state);
      return result.allow === false && typeof result.error === "string";
    }
  ),
  { numRuns: NUM_RUNS }
);
ok("navigate/tabs.new refused when target host not in allowlist (Req 12.5)", true);

// ---------------------------------------------------------------------------
// Property 12b (Req 12.6): any State_Changing_Method is refused when the
// controlled tab's current host is not permitted. No target url is supplied,
// so the target-host guard is skipped and the only possible refusal is the
// current-host guard, exercised across the full mutating-method set.
// ---------------------------------------------------------------------------
fc.assert(
  fc.property(
    mutatingMethod,
    host,
    allowlist,
    (method, currentHost, list) => {
      // currentHost is always non-empty here; only assert when not permitted.
      if (refAllowed(currentHost, list)) return true;
      const state = isolatedState(list, currentHost);
      const result = evaluatePolicy(method, {}, state);
      return result.allow === false && typeof result.error === "string";
    }
  ),
  { numRuns: NUM_RUNS }
);
ok("State_Changing_Method refused when current host not in allowlist (Req 12.6)", true);

console.log("\ntest-agent-prop-12: Property 12 (host guard) passed");
