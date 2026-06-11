// Feature: agent-browsing, Property 28: Every handled command produces a log entry with task framing
//
// Property 28: Every handled command produces a log entry with task framing
// Validates: Requirements 19.1, 21.4
//
// For any handled Action_Command (executed or refused), exactly one
// Activity_Log entry SHALL be appended recording the method, the outcome, and a
// timestamp; and when a non-empty task label is set, that entry SHALL carry the
// task label.

import fc from "fast-check";
import { appendAgentLog, getAgentLog, setAgentRuntime } from "../extension/lib/agent-storage.js";
import { installChromeMock, ok } from "./agent-test-helpers.mjs";

// A method name standing in for any supported Action_Command method.
const methodArb = fc.string({ minLength: 1, maxLength: 24 });
// The command outcome flag: true => executed, false => refused.
const outcomeArb = fc.boolean();
// The task framing label: may be empty (no framing) or any non-empty string.
const labelArb = fc.string({ maxLength: 40 });

await fc.assert(
  fc.asyncProperty(methodArb, outcomeArb, labelArb, async (method, outcome, label) => {
    // Fresh chrome mock per iteration so each run starts from an empty log store
    // (agent-storage.js reads/writes the global `chrome`).
    const { restore } = installChromeMock();
    try {
      // Set the runtime task framing; appendAgentLog reads getAgentRuntime().taskLabel.
      await setAgentRuntime({ status: "connected", taskLabel: label });

      await appendAgentLog({ method, ok: outcome });

      const log = await getAgentLog();

      // Exactly one entry appended.
      if (log.length !== 1) return false;
      const entry = log[0];

      // Records the method and the outcome.
      if (entry.method !== method) return false;
      if (entry.ok !== outcome) return false;
      // Records a timestamp.
      if (typeof entry.ts !== "number") return false;

      // Task framing: present and equal to the label when non-empty, absent when empty.
      if (label) {
        if (entry.task !== label) return false;
      } else if ("task" in entry) {
        return false;
      }

      return true;
    } finally {
      restore();
    }
  }),
  { numRuns: 100 }
);

ok("Property 28: every handled command produces a log entry with task framing", true);

console.log("\nall test-agent-prop-28 tests passed");
