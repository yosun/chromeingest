// Feature: agent-browsing, Property 30: Activity_Log retention is bounded
//
// Property 30: Activity_Log retention is bounded
// Validates: Requirements 19.3
//
// For any sequence of appended entries longer than the configured limit, the
// stored Activity_Log SHALL retain at most the configured number of entries and
// SHALL keep the most recent ones. appendAgentLog unshifts newest-first and
// slices to cfg.logLimit, so the first stored element is the last appended.

import fc from "fast-check";
import { appendAgentLog, getAgentLog, setAgentConfig } from "../extension/lib/agent-storage.js";
import { installChromeMock, ok } from "./agent-test-helpers.mjs";

await fc.assert(
  fc.asyncProperty(
    // A small retention cap so we can always append strictly more than it.
    fc.integer({ min: 1, max: 10 }),
    // How many extra entries to append beyond the cap (>= 1 guarantees overflow).
    fc.integer({ min: 1, max: 25 }),
    async (logLimit, extra) => {
      // Fresh chrome mock (empty sync/local stores) per iteration so log state
      // never leaks between runs. agent-storage.js reads the global `chrome`.
      const { restore } = installChromeMock();
      try {
        // Configure a small retention cap.
        await setAgentConfig({ logLimit });

        const total = logLimit + extra;
        // Append entries tagged with a monotonic sequence number so we can
        // identify which entries were retained. seq 0 is appended first
        // (oldest), seq total-1 is appended last (newest).
        for (let seq = 0; seq < total; seq++) {
          await appendAgentLog({ method: `m${seq}`, seq });
        }

        const log = await getAgentLog();

        // The stored log is capped at the configured limit.
        if (log.length !== logLimit) return false;

        // It keeps the most recent entries, newest-first: the first element is
        // the last appended (seq total-1), descending down to total-logLimit.
        for (let i = 0; i < logLimit; i++) {
          const expectedSeq = total - 1 - i;
          if (log[i].seq !== expectedSeq) return false;
        }

        return true;
      } finally {
        restore();
      }
    }
  ),
  { numRuns: 100 }
);

ok("Property 30: Activity_Log retention is bounded", true);

console.log("\nall test-agent-prop-30 tests passed");
