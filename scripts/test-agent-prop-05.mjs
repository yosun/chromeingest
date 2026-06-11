// Feature: agent-browsing, Property 5: Config persistence separates the token
//
// Property 5: Config persistence separates the token
// Validates: Requirements 1.5, 1.7
//
// For any valid Agent_Settings object (including a token), saving then loading
// the configuration returns equivalent values for the transport, endpoint,
// allowlist, and policy flags, AND the synchronized payload does NOT contain
// the token while local storage holds it.

import fc from "fast-check";
import { getAgentConfig, setAgentConfig } from "../extension/lib/agent-storage.js";
import { installChromeMock, ok } from "./agent-test-helpers.mjs";

// A generated allowlist: hosts and leading-wildcard globs, no whitespace.
const allowlistArb = fc.array(
  fc.oneof(fc.domain(), fc.domain().map((h) => `*.${h}`)),
  { minLength: 0, maxLength: 8 }
);

// A generated Agent_Settings object covering transport, endpoint, allowlist,
// the policy flags, plus a token. The token is exercised via the same
// setAgentConfig path the UI uses.
const settingsArb = fc.record({
  transport: fc.constantFrom("websocket", "longpoll"),
  endpoint: fc.oneof(
    fc.constant(""),
    fc.webUrl(),
    fc.webUrl().map((u) => u.replace(/^https?:/, "wss:"))
  ),
  allowlist: allowlistArb,
  // policy flags
  enabled: fc.boolean(),
  observeOnly: fc.boolean(),
  allowEval: fc.boolean(),
  allowAllDomains: fc.boolean(),
  autoReconnect: fc.boolean(),
  autoConnectOnStartup: fc.boolean(),
  confirmRequired: fc.boolean(),
  // a non-empty token (hex string like generateToken, but any string works)
  token: fc
    .array(fc.integer({ min: 0, max: 255 }), { minLength: 1, maxLength: 32 })
    .map((bytes) => bytes.map((b) => b.toString(16).padStart(2, "0")).join(""))
});

// The fields whose round-trip equivalence the property asserts.
const POLICY_FLAGS = [
  "enabled",
  "observeOnly",
  "allowEval",
  "allowAllDomains",
  "autoReconnect",
  "autoConnectOnStartup",
  "confirmRequired"
];

await fc.assert(
  fc.asyncProperty(settingsArb, async (settings) => {
    // Fresh chrome mock (empty sync/local stores) for each iteration so the
    // storage state never leaks between runs. agent-storage.js reads the
    // global `chrome` object that installChromeMock sets on globalThis.
    const { chrome, restore } = installChromeMock();
    try {
      // Save then load.
      await setAgentConfig(settings);
      const loaded = await getAgentConfig();

      // Equivalent transport / endpoint / allowlist.
      if (loaded.transport !== settings.transport) return false;
      if (loaded.endpoint !== settings.endpoint) return false;
      if (JSON.stringify(loaded.allowlist) !== JSON.stringify(settings.allowlist)) return false;

      // Equivalent policy flags.
      for (const flag of POLICY_FLAGS) {
        if (loaded[flag] !== settings[flag]) return false;
      }

      // The token round-trips (it lives in local storage).
      if (loaded.token !== settings.token) return false;

      // The synchronized payload must NOT contain the token (Req 1.7).
      const syncConfig = chrome._syncStore.agentConfig;
      if (!syncConfig) return false;
      if ("token" in syncConfig) return false;

      // Local storage must hold the raw token.
      if (chrome._localStore.agentToken !== settings.token) return false;

      return true;
    } finally {
      restore();
    }
  }),
  { numRuns: 100 }
);

ok("Property 5: config persistence separates the token", true);

console.log("\nall test-agent-prop-05 tests passed");
