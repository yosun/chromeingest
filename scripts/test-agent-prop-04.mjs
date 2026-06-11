// Feature: agent-browsing, Property 4: Responses are correlated to their request id
//
// Property 4: Responses are correlated to their request id
// Validates: Requirements 5.3, 5.4, 7.6
//
// For any Action_Command carrying a request id, the response produced by
// AgentBridge.handleRequest SHALL carry the same id, whether the command
// succeeds (ok: true) or fails (ok: false with a JSON-serializable error).
//
// The executor (bridge.execute) is mocked per-iteration to either succeed or
// throw, so we exercise both response branches. Policy is made permissive so
// the request always reaches the executor.

import fc from "fast-check";
import { installChromeMock, ok } from "./agent-test-helpers.mjs";
import { AgentBridge } from "../extension/lib/agent-bridge.js";
import { METHODS } from "../extension/lib/agent-protocol.js";

// appendAgentLog / setAgentRuntime write to global chrome.storage; install a
// mock so logging doesn't crash under Node.
const { restore } = installChromeMock();

const methodArb = fc.constantFrom(...METHODS);
// Request ids may be strings or integers on the wire.
const idArb = fc.oneof(fc.string(), fc.integer());

await fc.assert(
  fc.asyncProperty(idArb, methodArb, fc.boolean(), async (id, method, shouldThrow) => {
    const bridge = new AgentBridge();
    // Permissive policy so every command is allowed through to the executor.
    bridge.config = {
      token: "",
      observeOnly: false,
      allowEval: true,
      allowlist: ["*"],
      allowAllDomains: true,
      maxActionsPerSecond: 1000000
    };
    bridge.controlledTabId = 1;
    bridge.currentHost = async () => "example.com";
    // Force success vs failure deterministically per iteration.
    bridge.execute = async () => {
      if (shouldThrow) throw new Error("boom");
      return { okResult: true };
    };

    const response = await bridge.handleRequest({ id, method, params: {} });

    // Response must exist and echo the request id exactly.
    if (!response || typeof response !== "object") return false;
    if (response.id !== id) return false;

    // ok flag reflects success/failure.
    if (response.ok !== !shouldThrow) return false;

    if (shouldThrow) {
      // Failure: serializable error object with a string message.
      if (!response.error || typeof response.error !== "object") return false;
      if (typeof response.error.message !== "string") return false;
    }
    return true;
  }),
  { numRuns: 100 }
);

restore();

ok("Property 4: responses are correlated to their request id", true);

console.log("\nall test-agent-prop-04 tests passed");
