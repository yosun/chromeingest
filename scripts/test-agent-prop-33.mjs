// Feature: agent-browsing, Property 33: Command failures are isolated
//
// Property 33: Command failures are isolated
// Validates: Requirements 21.2
//
// For any Action_Command whose execution fails, the bridge SHALL produce an
// id-correlated error response (ok: false) for that command AND SHALL keep the
// channel connected for subsequent commands (the failure SHALL NOT propagate
// as an unhandled error, and the bridge status / connection is unchanged).
//
// Each iteration drives one failing command followed by one succeeding command
// on the SAME bridge instance, proving the channel kept working (isolation).

import fc from "fast-check";
import { installChromeMock, ok } from "./agent-test-helpers.mjs";
import { AgentBridge } from "../extension/lib/agent-bridge.js";
import { METHODS } from "../extension/lib/agent-protocol.js";

// appendAgentLog / setAgentRuntime / chrome.runtime.sendMessage all touch the
// global chrome.* surface; install a mock so logging/status writes don't crash
// under Node.
const { restore } = installChromeMock();

const methodArb = fc.constantFrom(...METHODS);
// Request ids may be strings or integers on the wire.
const idArb = fc.oneof(fc.string(), fc.integer());

await fc.assert(
  fc.asyncProperty(
    idArb,
    idArb,
    methodArb,
    methodArb,
    async (failId, okId, failMethod, okMethod) => {
      const bridge = new AgentBridge();
      // Permissive policy so every command is allowed through to the executor.
      bridge.config = {
        token: "",
        observeOnly: false,
        allowEval: true,
        allowlist: ["*"],
        allowAllDomains: true,
        maxActionsPerSecond: 1e9,
        confirmRequired: false
      };
      bridge.status = "connected";
      bridge.controlledTabId = 1;
      bridge.currentHost = async () => "example.com";

      // First command: execute() throws for the generated method.
      bridge.execute = async () => { throw new Error("boom"); };
      const failResp = await bridge.handleRequest({ id: failId, method: failMethod, params: {} });

      // The failure must surface as an id-correlated error response, not an
      // unhandled throw.
      if (!failResp || typeof failResp !== "object") return false;
      if (failResp.id !== failId) return false;
      if (failResp.ok !== false) return false;
      // Error must be a serializable object with a string message.
      if (!failResp.error || typeof failResp.error !== "object") return false;
      if (typeof failResp.error.message !== "string") return false;
      // Round-trips through JSON without loss (serializable).
      try {
        JSON.parse(JSON.stringify(failResp));
      } catch {
        return false;
      }

      // The connection / status must be unchanged by the failure.
      if (bridge.status !== "connected") return false;

      // Second command on the SAME bridge succeeds: the channel kept working.
      bridge.execute = async () => ({ okResult: true });
      const okResp = await bridge.handleRequest({ id: okId, method: okMethod, params: {} });

      if (!okResp || typeof okResp !== "object") return false;
      if (okResp.id !== okId) return false;
      if (okResp.ok !== true) return false;

      // Status still connected after the subsequent command.
      if (bridge.status !== "connected") return false;

      return true;
    }
  ),
  { numRuns: 100 }
);

restore();

ok("Property 33: command failures are isolated", true);

console.log("\nall test-agent-prop-33 tests passed");
