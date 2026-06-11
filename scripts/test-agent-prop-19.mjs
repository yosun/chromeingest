// Feature: agent-browsing, Property 19: Sensitive-action classification
//
// Property 19: Sensitive-action classification
// Validates: Requirements 16.1
//
// For any method, parameters, and current host, the action is classified as
// sensitive exactly when it is a JavaScript evaluation (`evaluate`), a file
// upload (`upload`), or a navigation whose target host differs from the current
// host. Same-host navigation is not sensitive.
//
// This file runs its assertions on import and throws on failure.

import fc from "fast-check";
import {
  isSensitiveAction,
  METHODS,
  SENSITIVE_METHODS
} from "../extension/lib/agent-protocol.js";
import { ok } from "./agent-test-helpers.mjs";

// Reference oracle, derived directly from the acceptance criteria (Req 16.1)
// rather than reusing the implementation. `navigate` is sensitive when the
// target host differs from the current host; an unparseable/missing target URL
// has no comparable host, so it differs from any current host and is sensitive.
function expectedSensitive(method, params, currentHost) {
  if (method === "evaluate" || method === "upload") return true;
  if (method === "navigate") {
    let targetHost;
    try {
      targetHost = new URL(params?.url).hostname.toLowerCase();
    } catch {
      return true;
    }
    const current = String(currentHost || "").toLowerCase();
    return targetHost !== current;
  }
  return false;
}

const methodArb = fc.constantFrom(...METHODS);

const hostArb = fc.constantFrom(
  "example.com",
  "EXAMPLE.COM",
  "sub.example.com",
  "other.com",
  "localhost",
  ""
);

// A grab bag of params: sometimes a parseable URL (built from a host so it can
// match the current host), sometimes a junk/missing url so the navigate
// fallback branch is exercised.
const paramsArb = fc.oneof(
  fc.record({
    url: fc.constantFrom(
      "https://example.com/page",
      "https://EXAMPLE.com/Page",
      "https://sub.example.com/x",
      "https://other.com/",
      "http://localhost:3000/"
    )
  }),
  fc.record({ url: fc.constantFrom("not a url", "", "::::") }),
  fc.record({}),
  fc.constant(undefined)
);

// ---------------------------------------------------------------------------
// Property: isSensitiveAction agrees with the acceptance-criteria oracle for
// every method/params/currentHost tuple.
// ---------------------------------------------------------------------------
fc.assert(
  fc.property(methodArb, paramsArb, hostArb, (method, params, currentHost) => {
    const got = isSensitiveAction(method, params, currentHost);
    const want = expectedSensitive(method, params, currentHost);
    return got === want;
  }),
  { numRuns: 100 }
);
ok("Property 19: isSensitiveAction matches the acceptance-criteria oracle", true);

// ---------------------------------------------------------------------------
// Property: evaluate and upload are always sensitive regardless of params/host.
// ---------------------------------------------------------------------------
fc.assert(
  fc.property(
    fc.constantFrom(...SENSITIVE_METHODS),
    paramsArb,
    hostArb,
    (method, params, currentHost) => isSensitiveAction(method, params, currentHost) === true
  ),
  { numRuns: 100 }
);
ok("Property 19: SENSITIVE_METHODS are always sensitive", true);

// ---------------------------------------------------------------------------
// Property: same-host navigation is never sensitive; cross-host navigation is
// always sensitive.
// ---------------------------------------------------------------------------
fc.assert(
  fc.property(
    fc.constantFrom("example.com", "sub.example.com", "other.com", "localhost"),
    fc.constantFrom("example.com", "sub.example.com", "other.com", "localhost"),
    (targetHost, currentHost) => {
      const url = `https://${targetHost}/some/path`;
      const got = isSensitiveAction("navigate", { url }, currentHost);
      return got === (targetHost.toLowerCase() !== currentHost.toLowerCase());
    }
  ),
  { numRuns: 100 }
);
ok("Property 19: navigate is sensitive iff target host differs from current host", true);

// ---------------------------------------------------------------------------
// Property: non-sensitive, non-navigate methods are never sensitive.
// ---------------------------------------------------------------------------
const plainMethodArb = fc
  .constantFrom(...METHODS)
  .filter((m) => m !== "navigate" && !SENSITIVE_METHODS.has(m));
fc.assert(
  fc.property(plainMethodArb, paramsArb, hostArb, (method, params, currentHost) =>
    isSensitiveAction(method, params, currentHost) === false
  ),
  { numRuns: 100 }
);
ok("Property 19: other methods are never sensitive", true);

console.log("\nall Property 19 (sensitive-action classification) tests passed");
