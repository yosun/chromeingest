// Feature: agent-browsing — Example test: safe defaults
//
// Validates: Requirements 1.1, 1.2, 1.3, 1.4, 15.2
//
// The agent bridge must ship with conservative defaults so that, on a fresh
// install, the agent is disabled, can only observe (not act), cannot run
// arbitrary JavaScript, is not allowed on every domain, and is rate-limited.
// This is an example test (not property-based): it asserts the concrete
// AGENT_STORAGE_DEFAULTS values exported by extension/lib/agent-storage.js.
//
// The filename matches the test-agent-*.mjs pattern so the discovery runner
// `scripts/run-agent-tests.mjs` picks it up automatically. Assertions run on
// import and throw on failure.

import { AGENT_STORAGE_DEFAULTS } from "../extension/lib/agent-storage.js";
import { eq } from "./agent-test-helpers.mjs";

// Req 1.1 / 15.2: the bridge is disabled out of the box.
eq("safe default: enabled is false", AGENT_STORAGE_DEFAULTS.enabled, false);

// Req 1.2: observe-only is the default (agent can look but not touch).
eq("safe default: observeOnly is true", AGENT_STORAGE_DEFAULTS.observeOnly, true);

// Req 1.3: arbitrary JS evaluation is off by default.
eq("safe default: allowEval is false", AGENT_STORAGE_DEFAULTS.allowEval, false);

// Req 1.4: the agent is not allowed on every domain by default.
eq("safe default: allowAllDomains is false", AGENT_STORAGE_DEFAULTS.allowAllDomains, false);

// Req 15.2: actions are rate-limited to a conservative default cap.
eq("safe default: maxActionsPerSecond is 8", AGENT_STORAGE_DEFAULTS.maxActionsPerSecond, 8);
