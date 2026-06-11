// Feature: agent-browsing, Property 10: Capabilities reflect configuration
//
// Property 10: Capabilities reflect configuration
// Validates: Requirements 2.4
//
// For any Agent_Settings, the hello message capability set SHALL include:
//   - the supported method set (METHODS),
//   - the `observeOnly` and `allowEval` flags,
//   - the effective allowlist (`["*"]` when allow-all-domains is enabled, else
//     the configured allowlist),
//   - the protocol version.
//
// `AgentBridge.capabilities()` is a pure read over `this.config`, so no chrome
// mock is required. Runs its assertions on import and throws on failure.

import fc from "fast-check";
import { AgentBridge } from "../extension/lib/agent-bridge.js";
import { METHODS, PROTOCOL_VERSION } from "../extension/lib/agent-protocol.js";
import { ok } from "./agent-test-helpers.mjs";

const NUM_RUNS = 100;

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

// A single DNS-ish host label, used to build allowlist entries.
const label = fc.stringMatching(/^[a-z][a-z0-9]{0,9}$/);

const host = fc
  .array(label, { minLength: 1, maxLength: 4 })
  .map((labels) => labels.join("."));

const allowlistEntry = fc.oneof(host, host.map((h) => "*." + h));

const allowlist = fc.array(allowlistEntry, { minLength: 0, maxLength: 6 });

// The subset of Agent_Settings that capabilities() reads.
const config = fc.record({
  observeOnly: fc.boolean(),
  allowEval: fc.boolean(),
  allowAllDomains: fc.boolean(),
  allowlist
});

// ---------------------------------------------------------------------------
// Property 10
// ---------------------------------------------------------------------------

const bridge = new AgentBridge();
const expectedMethods = [...METHODS];

fc.assert(
  fc.property(config, (cfg) => {
    bridge.config = { ...cfg };
    const caps = bridge.capabilities();

    // Protocol version is reported.
    if (caps.protocol !== PROTOCOL_VERSION) return false;

    // The full supported method set is reported.
    if (JSON.stringify(caps.methods) !== JSON.stringify(expectedMethods)) return false;

    // observeOnly / allowEval flags mirror the config.
    if (caps.observeOnly !== cfg.observeOnly) return false;
    if (caps.allowEval !== cfg.allowEval) return false;

    // Effective allowlist: ["*"] when allow-all is on, else the configured list.
    const wantAllowlist = cfg.allowAllDomains ? ["*"] : cfg.allowlist;
    if (JSON.stringify(caps.allowlist) !== JSON.stringify(wantAllowlist)) return false;

    return true;
  }),
  { numRuns: NUM_RUNS }
);
ok("capabilities() reflects configuration (protocol, methods, flags, allowlist) (Req 2.4)", true);

console.log("\ntest-agent-prop-10: Property 10 (capabilities reflect configuration) passed");
