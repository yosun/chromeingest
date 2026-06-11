// Feature: agent-browsing, Property 9: Inbound token mismatch is rejected
//
// Property 9: Inbound token mismatch is rejected
// Validates: Requirements 3.3
//
// For any pair of configured and supplied tokens, an inbound message is
// rejected with an authentication error exactly when the supplied token is
// present (non-empty) AND not equal to the configured token; otherwise the
// message proceeds.
//
// AgentBridge.handleRequest performs the per-message token check:
//   if (this.config.token && msg.token && msg.token !== this.config.token)
//     return { id, ok:false, error:{ message:"Bad token" } };
//
// We drive handleRequest directly with a `ping` command (an Observation_Method
// that executes trivially). A chrome mock is installed so appendAgentLog /
// setAgentRuntime succeed, and the host/execute paths are stubbed so the only
// thing that can refuse the message is the token check.

import fc from "fast-check";
import { installChromeMock, ok } from "./agent-test-helpers.mjs";
import { AgentBridge } from "../extension/lib/agent-bridge.js";

// A token value: either empty string or a non-empty token-like string.
const tokenArb = fc.oneof(
  fc.constant(""),
  fc.string({ minLength: 1, maxLength: 24 })
);

// The supplied token on the inbound message: absent (omitted), an empty
// string (present-but-falsy), or a non-empty string (genuinely present).
const suppliedArb = fc.oneof(
  fc.constant({ present: false }),                                   // omit token
  fc.constant({ present: true, value: "" }),                         // present but empty
  fc.record({ present: fc.constant(true), value: fc.string({ minLength: 1, maxLength: 24 }) })
);

await fc.assert(
  fc.asyncProperty(tokenArb, suppliedArb, async (configuredToken, supplied) => {
    const { restore } = installChromeMock();
    try {
      const bridge = new AgentBridge();
      bridge.config = {
        token: configuredToken,
        observeOnly: false,
        allowEval: true,
        allowlist: ["*"],
        allowAllDomains: true,
        maxActionsPerSecond: 1e9
      };
      // Isolate the token check from host/execution concerns.
      bridge.currentHost = async () => "example.com";
      bridge.execute = async () => ({ ok: true });

      const msg = { id: "x", method: "ping" };
      if (supplied.present) msg.token = supplied.value;

      const response = await bridge.handleRequest(msg);

      // Reference predicate mirrors the bridge's truthiness-based check:
      // reject exactly when configured token is non-empty, supplied token is
      // present and non-empty, and the two differ.
      const shouldReject =
        Boolean(configuredToken) &&
        Boolean(supplied.present && supplied.value) &&
        supplied.value !== configuredToken;

      // Response always correlates to the request id.
      if (!response || response.id !== "x") return false;

      if (shouldReject) {
        return (
          response.ok === false &&
          !!response.error &&
          /token/i.test(String(response.error.message || ""))
        );
      }
      // Otherwise the command proceeds and ping resolves successfully.
      return response.ok === true;
    } finally {
      restore();
    }
  }),
  { numRuns: 100 }
);

ok("Property 9: inbound token mismatch is rejected exactly on present non-equal token", true);

console.log("\nall test-agent-prop-09 tests passed");
