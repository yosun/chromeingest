# Implementation Plan: Agent Browsing

## Overview

This plan upgrades the existing Chrome Ingest MV3 extension so an external AI agent can drive a controlled browser tab through the extension, with all safety policy enforced locally. The agent capability is already substantially scaffolded; these tasks are framed as **incremental modifications to existing modules** rather than greenfield work, following the design's "Mapping to existing modules" table.

Implementation language is **JavaScript (ES modules)**, matching the existing extension code. Tests extend the existing plain-Node scripts (`scripts/test-*.mjs`, run via `npm test`). Property-based tests use **fast-check** at a minimum of 100 iterations and are tagged `// Feature: agent-browsing, Property N: ...`. DOM-dependent property tests run under **jsdom**; `chrome.*`, `WebSocket`, and `fetch` are mocked.

To keep tests independently runnable and free of write conflicts, **each property test lives in its own `scripts/test-agent-prop-NN.mjs` file** and each example/integration group lives in its own `scripts/test-agent-*.mjs` file; a small discovery runner executes them all. Work proceeds from the pure cores outward: protocol codec + classification, the pure policy decision, storage transforms, the DOM_Agent, the AgentBridge lifecycle, the service-worker wiring, and finally the UI surfaces.

## Tasks

- [x] 1. Set up the agent property-test harness
  - [x] 1.1 Add fast-check and jsdom, a discovery runner, and shared test helpers
    - Add `fast-check` and `jsdom` to `package.json` devDependencies (pinned exact versions)
    - Create `scripts/run-agent-tests.mjs` that discovers and imports every `scripts/test-agent-*.mjs` file (so new per-property files are picked up automatically) and exits non-zero on any failure
    - Update the `test` script to run `node scripts/test-template.mjs && node scripts/test-agent-protocol.mjs && node scripts/run-agent-tests.mjs`
    - Create `scripts/agent-test-helpers.mjs` exporting: `makeChromeMock()` (stub `chrome.tabs`/`chrome.scripting`/`chrome.storage`/`chrome.runtime`/`chrome.permissions` capturing calls), `makeWebSocketMock()`, `makeFetchMock()`, a jsdom bootstrap helper, and a fake-timer helper for reconnect/timeout/confirmation tests
    - _Requirements: 6.4, 12.1, 12.2, 12.3, 12.4_

- [x] 2. Implement the Protocol_Codec and method classification in `agent-protocol.js`
  - [x] 2.1 Add `encodeMessage`/`decodeMessage` with invalid-JSON discard
    - Add `encodeMessage(message)` (JSON.stringify of request/response/event/hello/meta shapes) and `decodeMessage(text)` that returns the parsed object or `null` on invalid JSON
    - _Requirements: 6.1, 6.2, 6.3_

  - [x] 2.2 Write property test for protocol round-trip
    - **Property 1: Protocol round-trip**
    - **Validates: Requirements 6.1, 6.2, 6.4**
    - File `scripts/test-agent-prop-01.mjs`; `fc.record`/`fc.oneof` over request/response/event/hello with JSON-safe params; `numRuns: 100`
    - _Requirements: 6.1, 6.2, 6.4_

  - [x] 2.3 Write property test for invalid-JSON discard
    - **Property 2: Invalid JSON is discarded**
    - **Validates: Requirements 6.3**
    - File `scripts/test-agent-prop-02.mjs`; `fc.string()` filtered to non-JSON plus crafted malformed JSON; assert `decodeMessage` returns null and no Action_Command runs; `numRuns: 100`
    - _Requirements: 6.3_

  - [x] 2.4 Add method classification, sensitivity, and pure transforms
    - Add `OBSERVATION_METHODS` and `SENSITIVE_METHODS` sets; add `upload` to `METHODS`; remove `drag` from `MUTATING_METHODS` so the sets reconcile
    - Add `isSensitiveAction(method, params, currentHost)` (evaluate, upload, and navigate when target host differs from current host)
    - Add pure `agentNeededOrigins(allowlist, allowAll)` and pure `tabListView(tabs, controlledTabId)` transforms for reuse by the service worker and bridge
    - _Requirements: 5.1, 13.2, 16.1, 17.3, 18.4, 22.4_

  - [x] 2.5 Write property test for unknown-method rejection
    - **Property 3: Unknown methods are rejected by name**
    - **Validates: Requirements 5.1, 5.2**
    - File `scripts/test-agent-prop-03.mjs`; `fc.string()` excluding members of `METHODS`; assert refusal names the method; `numRuns: 100`
    - _Requirements: 5.1, 5.2_

  - [x] 2.6 Write property test for the allowlist matcher
    - **Property 11: Allowlist matcher permits exactly the intended hosts**
    - **Validates: Requirements 12.1, 12.2, 12.3, 12.4**
    - File `scripts/test-agent-prop-11.mjs`; hosts + allowlists incl. `*.base` wildcards, mixed case, unparseable URLs; `numRuns: 100`
    - _Requirements: 12.1, 12.2, 12.3, 12.4_

  - [x] 2.7 Write property test for sensitive-action classification
    - **Property 19: Sensitive-action classification**
    - **Validates: Requirements 16.1**
    - File `scripts/test-agent-prop-19.mjs`; method/params/currentHost tuples over `isSensitiveAction`; `numRuns: 100`
    - _Requirements: 16.1_

  - [x] 2.8 Write property test for tab-list mapping
    - **Property 31: Tab list reports identity and the controlled flag**
    - **Validates: Requirements 18.4**
    - File `scripts/test-agent-prop-31.mjs`; generated tab arrays + controlled id over `tabListView`; `numRuns: 100`
    - _Requirements: 18.4_

  - [x] 2.9 Write property test for needed-origins mapping
    - **Property 32: Needed origins map the allowlist**
    - **Validates: Requirements 22.4**
    - File `scripts/test-agent-prop-32.mjs`; generated allowlists incl. wildcards and allow-all over `agentNeededOrigins`; `numRuns: 100`
    - _Requirements: 22.4_

- [x] 3. Implement the pure policy decision core in `agent-protocol.js`
  - [x] 3.1 Add `evaluatePolicy` and the pure rate/timeout helpers
    - Add `evaluatePolicy(method, params, state)` returning `{ allow, error?, sensitive }`, enforcing method membership, pause, observe-only, eval gate, and allowlist (target + current host) in the design's normative order
    - Add pure `withinRateLimit(times, now, max)` and pure `clampTimeout(t)` (`min(t, 30000)`, non-negative)
    - _Requirements: 5.1, 5.2, 12.5, 12.6, 13.1, 14.1, 15.1, 17.2, 7.3, 20.4_

  - [x] 3.2 Write property test for the host guard
    - **Property 12: Host guard refuses disallowed target and current hosts**
    - **Validates: Requirements 12.5, 12.6**
    - File `scripts/test-agent-prop-12.mjs`; target/current hosts + allowlists + method set; `numRuns: 100`
    - _Requirements: 12.5, 12.6_

  - [x] 3.3 Write property test for observe-only refusal
    - **Property 13: Observe-only mode refuses every State_Changing_Method**
    - **Validates: Requirements 13.1**
    - File `scripts/test-agent-prop-13.mjs`; iterate `MUTATING_METHODS`; `numRuns: 100`
    - _Requirements: 13.1_

  - [x] 3.4 Write property test for observe-only permission
    - **Property 14: Observe-only mode permits every Observation_Method**
    - **Validates: Requirements 13.2**
    - File `scripts/test-agent-prop-14.mjs`; iterate `OBSERVATION_METHODS` with a permitted host; `numRuns: 100`
    - _Requirements: 13.2_

  - [x] 3.5 Write property test for paused refusal
    - **Property 15: Paused mode refuses every State_Changing_Method**
    - **Validates: Requirements 17.2**
    - File `scripts/test-agent-prop-15.mjs`; iterate `MUTATING_METHODS` with `paused: true`; `numRuns: 100`
    - _Requirements: 17.2_

  - [x] 3.6 Write property test for paused permission
    - **Property 16: Paused mode permits every Observation_Method**
    - **Validates: Requirements 17.3**
    - File `scripts/test-agent-prop-16.mjs`; iterate `OBSERVATION_METHODS` with `paused: true` and a permitted host; `numRuns: 100`
    - _Requirements: 17.3_

  - [x] 3.7 Write property test for pause/resume round-trip
    - **Property 17: Pause then resume restores the prior decision**
    - **Validates: Requirements 17.4**
    - File `scripts/test-agent-prop-17.mjs`; generated policy state + mutating method; compare decision before pause vs after resume; `numRuns: 100`
    - _Requirements: 17.4_

  - [x] 3.8 Write property test for the eval gate
    - **Property 18: JavaScript evaluation is gated**
    - **Validates: Requirements 14.1**
    - File `scripts/test-agent-prop-18.mjs`; generated state with `allowEval: false`; `numRuns: 100`
    - _Requirements: 14.1_

  - [x] 3.9 Write property test for the rate-limit window
    - **Property 20: Rate limit bounds actions per window**
    - **Validates: Requirements 15.1, 15.3**
    - File `scripts/test-agent-prop-20.mjs`; random max + timestamp sequences over `withinRateLimit`; `numRuns: 100`
    - _Requirements: 15.1, 15.3_

  - [x] 3.10 Write property test for timeout clamping
    - **Property 21: Wait timeouts are clamped to 30000 ms**
    - **Validates: Requirements 7.3, 20.4**
    - File `scripts/test-agent-prop-21.mjs`; `fc.integer()` incl. negatives and > 30000 over `clampTimeout`; `numRuns: 100`
    - _Requirements: 7.3, 20.4_

- [x] 4. Extend Agent_Settings, runtime, and Activity_Log in `agent-storage.js`
  - [x] 4.1 Add new settings/runtime fields and a pure `maskToken`
    - Add `confirmRequired` (default true), `confirmTimeoutMs` (default 30000), and `taskLabel` (default "") to `AGENT_DEFAULTS`; add `paused` and `taskLabel` to the Agent_Runtime shape
    - Add pure `maskToken(token)` returning a masked hint (never the raw token) and export it
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.7, 1.8, 15.2, 16.1, 16.4, 17.2, 21.4_

  - [x] 4.2 Write property test for config persistence + token split
    - **Property 5: Config persistence separates the token**
    - **Validates: Requirements 1.5, 1.7**
    - File `scripts/test-agent-prop-05.mjs`; generated settings + token over the chrome.storage mock; assert sync payload excludes the token and local holds it; `numRuns: 100`
    - _Requirements: 1.5, 1.7_

  - [x] 4.3 Write property test for token masking
    - **Property 6: Token is exposed only as a masked hint**
    - **Validates: Requirements 1.8**
    - File `scripts/test-agent-prop-06.mjs`; `fc.hexaString()` tokens over `maskToken`; assert result never equals the raw token; `numRuns: 100`
    - _Requirements: 1.8_

  - [x] 4.4 Write property test for token entropy and uniqueness
    - **Property 7: Generated tokens carry sufficient entropy and are unique**
    - **Validates: Requirements 3.4**
    - File `scripts/test-agent-prop-07.mjs`; repeated `generateToken()`; assert >= 48 lowercase hex chars and pairwise distinctness; `numRuns: 100`
    - _Requirements: 3.4_

  - [x] 4.5 Centralize log truncation, task framing, and retention
    - Add pure `truncateLogText(text)` (<= 80 chars plus a marker, preserving leading characters) and route `appendAgentLog` redaction through it
    - Attach the current task label to appended entries when a non-empty label is set; enforce the `logLimit` retention cap keeping the most recent entries
    - _Requirements: 19.2, 19.3, 21.4_

  - [x] 4.6 Write property test for log entry + task framing
    - **Property 28: Every handled command produces a log entry with task framing**
    - **Validates: Requirements 19.1, 21.4**
    - File `scripts/test-agent-prop-28.mjs`; random commands/outcomes + task label over the storage mock; assert exactly one entry with method/outcome/timestamp and the task when set; `numRuns: 100`
    - _Requirements: 19.1, 21.4_

  - [x] 4.7 Write property test for log text truncation
    - **Property 29: Logged text input is truncated**
    - **Validates: Requirements 19.2**
    - File `scripts/test-agent-prop-29.mjs`; `fc.string()` of varied length over `truncateLogText`; `numRuns: 100`
    - _Requirements: 19.2_

  - [x] 4.8 Write property test for log retention cap
    - **Property 30: Activity_Log retention is bounded**
    - **Validates: Requirements 19.3**
    - File `scripts/test-agent-prop-30.mjs`; append sequences longer than the limit; assert size cap and most-recent retention; `numRuns: 100`
    - _Requirements: 19.3_

  - [x] 4.9 Write example test for safe defaults
    - Assert `AGENT_DEFAULTS`: `enabled=false`, `observeOnly=true`, `allowEval=false`, `allowAllDomains=false`, `maxActionsPerSecond=8`
    - File `scripts/test-agent-storage-examples.mjs`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 15.2_

- [x] 5. Checkpoint - core pure modules
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Extend the DOM_Agent (`agent-dom.js`) interactions and observations
  - [x] 6.1 Add the `upload` action and a state-bearing stale-ref error
    - Implement an `upload` action that targets a resolved file input and dispatches `input`/`change` (consistent with the new `upload` method in `METHODS`)
    - Change the stale/detached `ref` error in `resolve()` to include the current document state (URL, title, readyState) alongside the "take a fresh snapshot" request
    - _Requirements: 8.2, 9.4_

  - [-] 6.2 Write property test for snapshot well-formedness
    - **Property 22: Snapshot well-formedness**
    - **Validates: Requirements 10.1, 10.2, 10.3, 10.5**
    - File `scripts/test-agent-prop-22.mjs` under jsdom; generated DOM trees + random max + viewportOnly; assert <= max, ref/role/name/rect present, unique refs, viewport containment; `numRuns: 100`
    - _Requirements: 10.1, 10.2, 10.3, 10.5_

  - [-] 6.3 Write property test for ref resolution round-trip
    - **Property 23: Snapshot references resolve to their indexed elements**
    - **Validates: Requirements 9.1**
    - File `scripts/test-agent-prop-23.mjs` under jsdom; after snapshot, resolving each ref returns the indexed element; `numRuns: 100`
    - _Requirements: 9.1_

  - [-] 6.4 Write property test for text-target resolution
    - **Property 24: Text targets resolve to a matching accessible name**
    - **Validates: Requirements 9.3**
    - File `scripts/test-agent-prop-24.mjs` under jsdom; generated interactables with accessible names; resolve by text prefers exact match; `numRuns: 100`
    - _Requirements: 9.3_

  - [-] 6.5 Write property test for text entry value + events
    - **Property 25: Text entry sets the value and dispatches input and change**
    - **Validates: Requirements 8.2**
    - File `scripts/test-agent-prop-25.mjs` under jsdom; `fc.string()` incl. unicode; assert final value and that input + change fired; `numRuns: 100`
    - _Requirements: 8.2_

  - [-] 6.6 Write property test for per-character entry counts
    - **Property 26: Per-character entry dispatches keydown, input, and keyup per character**
    - **Validates: Requirements 8.3**
    - File `scripts/test-agent-prop-26.mjs` under jsdom; `fc.string()` with a per-char delay; assert one keydown/input/keyup per character; `numRuns: 100`
    - _Requirements: 8.3_

  - [-] 6.7 Write property test for option selection
    - **Property 27: Option selection sets the value and dispatches input and change**
    - **Validates: Requirements 8.6**
    - File `scripts/test-agent-prop-27.mjs` under jsdom; generated `<select>` option sets; assert value + events on match and an error on a missing option; `numRuns: 100`
    - _Requirements: 8.6_

  - [x] 6.8 Write example/edge tests for interactions, resolution, observations, and waits
    - File `scripts/test-agent-dom-examples.mjs` under jsdom with chrome mock; cover click/pressKey/scroll/hover event sequences; selector resolution, stale/detached-ref error carrying document state, and missing-target error; `getState`/`extract` field presence and raw-HTML toggle; `waitFor` resolve vs timeout and the 30000 ms cap; type-then-`getState` reflects the mutation
    - _Requirements: 8.1, 8.4, 8.5, 8.7, 9.2, 9.4, 9.5, 11.1, 11.2, 11.3, 20.3, 20.4, 21.5_

- [x] 7. Refactor AgentBridge codec, policy, and capabilities to use the pure cores (`agent-bridge.js`)
  - [x] 7.1 Route the request lifecycle through the codec, `evaluatePolicy`, and shared helpers
    - Replace inline `JSON.parse`/`JSON.stringify` in the WebSocket and long-poll paths with `decodeMessage`/`encodeMessage` (invalid JSON discarded, no response)
    - Replace `enforcePolicy` with a call to `evaluatePolicy` built from current config + runtime state (including current host); keep the token check and id-correlated responses; refactor `rateLimit` to delegate to pure `withinRateLimit`
    - Ensure `capabilities()` includes methods, `observeOnly`, `allowEval`, the effective allowlist (`["*"]` when allow-all), and the protocol version; confirm the WebSocket URL appends `?token=...`
    - _Requirements: 2.4, 3.1, 3.3, 5.1, 5.2, 5.3, 5.4, 6.3, 12.5, 12.6, 13.1, 14.1, 15.1, 15.3_

  - [x] 7.2 Write property test for request-id correlation
    - **Property 4: Responses are correlated to their request id**
    - **Validates: Requirements 5.3, 5.4, 7.6**
    - File `scripts/test-agent-prop-04.mjs`; random ids + methods, executor mocked to succeed/throw; assert response id matches and ok flag is correct; `numRuns: 100`
    - _Requirements: 5.3, 5.4, 7.6_

  - [x] 7.3 Write property test for inbound token auth
    - **Property 9: Inbound token mismatch is rejected**
    - **Validates: Requirements 3.3**
    - File `scripts/test-agent-prop-09.mjs`; pairs of configured/supplied tokens; reject iff supplied present and unequal; `numRuns: 100`
    - _Requirements: 3.3_

  - [x] 7.4 Write property test for capabilities reflecting config
    - **Property 10: Capabilities reflect configuration**
    - **Validates: Requirements 2.4**
    - File `scripts/test-agent-prop-10.mjs`; generated settings; assert capability set contents; `numRuns: 100`
    - _Requirements: 2.4_

  - [x] 7.5 Write property test for WebSocket token-in-URL
    - **Property 8: WebSocket connection carries the token as a query parameter**
    - **Validates: Requirements 3.1**
    - File `scripts/test-agent-prop-08.mjs`; endpoints + tokens; assert built URL has `token` query param; `numRuns: 100`
    - _Requirements: 3.1_

- [x] 8. Implement pause/resume, confirmation, and command isolation in AgentBridge (`agent-bridge.js`)
  - [x] 8.1 Add pause/resume state and gating
    - Add `pause()`/`resume()` updating in-memory state and `Agent_Runtime.paused`; have the policy state passed to `evaluatePolicy` reflect `paused` so State_Changing_Methods are refused while paused and Observation_Methods still run
    - _Requirements: 17.2, 17.3, 17.4_

  - [x] 8.2 Add the sensitive-action confirmation flow and ensure failure isolation
    - Add `requestConfirmation(method, params)` that, when `confirmRequired`, emits an `agent:confirm` runtime message, awaits an approve/decline response with a `confirmTimeoutMs` timeout, resolves to a boolean, and tracks `pendingConfirmations`; withhold execution while pending; return a declined error on decline and a timeout error on no response; gate execution on `isSensitiveAction(...)` as the final step before `execute`
    - Confirm `handleRequest` never throws out of the loop: a failing execution becomes an id-correlated error response, is logged with `ok:false`, and the channel stays connected for subsequent commands
    - _Requirements: 16.1, 16.2, 16.3, 16.4, 21.1, 21.2_

  - [x] 8.3 Write property test for command-failure isolation
    - **Property 33: Command failures are isolated**
    - **Validates: Requirements 21.2**
    - File `scripts/test-agent-prop-33.mjs`; failing methods; assert error response produced and status unchanged; `numRuns: 100`
    - _Requirements: 21.2_

  - [x] 8.4 Write example/edge tests for confirmation, stop, and connect refusals
    - File `scripts/test-agent-bridge-examples.mjs` with chrome/WebSocket/fetch mocks and fake timers; cover withhold/decline/timeout for a Sensitive_Action; `stop()` closes the channel, clears marks, and halts execution; `start()` rejects when disabled or endpoint-less; long-poll `Authorization: Bearer` header shape and empty-token omission; reconnect scheduled within 2000 ms vs disabled
    - _Requirements: 2.5, 2.6, 3.2, 4.1, 4.2, 16.2, 16.3, 16.4, 17.1, 17.5_

- [x] 9. Implement navigation events, task label, screenshot fallback, and ingest routing (`agent-bridge.js`)
  - [x] 9.1 Add event emission, task label, screenshot fallback, and the `ingest` method
    - Add `emitEvent(event, data)` and wire a controlled-tab load-complete path that emits a navigation event to the Remote_Agent; add `setTask(label)`/`clearTask()` mirrored to `Agent_Runtime`
    - In `screenshot()`, if applying the marks overlay fails when marks are requested, capture without marks and still return a successful result
    - Add an `ingest(params)` executor branch (and `METHODS` entry) that builds a capture (mode/backendId/dryRun) and routes it through the existing `dispatch()` so history is recorded; surface a history-unavailable failure while still completing dispatch
    - _Requirements: 11.6, 21.3, 21.4, 22.1, 22.2, 22.3_

  - [x] 9.2 Write integration tests for events, screenshot, navigation/history/tabs, evaluate, and ingest
    - File `scripts/test-agent-bridge-integration.mjs` with chrome/WebSocket/fetch mocks; navigation-complete event emission (21.3); screenshot returns a data URL via `captureVisibleTab`, the overlay→capture→clear order, and overlay-failure fallback (11.4, 11.5, 11.6); navigate/history/tab ops call the correct `chrome.tabs` APIs (7.1, 7.4, 18.5); evaluate runs via `chrome.scripting.executeScript` when enabled and errors on empty expression (14.2, 14.3); ingest routes through `dispatch()` and records history, history-unavailable still completes (22.1, 22.2, 22.3)
    - _Requirements: 7.1, 7.4, 11.4, 11.5, 11.6, 14.2, 14.3, 18.5, 21.3, 22.1, 22.2, 22.3_

- [x] 10. Checkpoint - bridge and DOM behaviors
  - Ensure all tests pass, ask the user if questions arise.

- [x] 11. Wire the new bridge controls and listeners into the service worker (`service_worker.js`)
  - [x] 11.1 Add agent message handlers and the controlled-tab close listener
    - Add `agent:pause`, `agent:resume`, `agent:setTask`, and `agent:confirmResponse` message handlers; register a `chrome.tabs.onRemoved` listener that clears `controlledTabId` when the controlled tab closes
    - Route `agent:get` token masking through the shared `maskToken`; route `agentNeededOrigins` and the tab-list view through the shared pure transforms
    - _Requirements: 16.3, 17.2, 17.4, 18.3, 21.4, 22.4_

  - [x] 11.2 Write integration tests for transports, autostart, status, and clear-log
    - File `scripts/test-agent-service.mjs` with chrome/WebSocket/fetch mocks; transport open on connect for both transports (2.1, 2.2, 2.3); startup autostart gating (4.3); continuous processing of multiple inbound commands (21.1); status broadcast on change (19.4); clear-log empties the store (19.5); `onRemoved` clears the controlled-tab reference (18.3)
    - _Requirements: 2.1, 2.2, 2.3, 4.3, 18.3, 19.4, 19.5, 21.1_

- [x] 12. Add pause/resume, task label, and confirmation UI to the Agent_Control_Surface
  - [x] 12.1 Add pause/resume to the popup (`popup.js`)
    - Add pause/resume controls to `popup.js` (and `popup.html`) that call `agent:pause`/`agent:resume` and reflect paused status in the status pill; keep the existing emergency-stop control
    - _Requirements: 17.2, 17.4, 17.5_

  - [x] 12.2 Add task-label input and the confirmation prompt to options (`options.js`)
    - Add a task-label input wired to `agent:setTask`; subscribe to `agent:confirm` and render an approve/decline prompt that replies via `agent:confirmResponse`; surface a config-persistence failure by naming the field that failed to save
    - _Requirements: 1.6, 16.1, 16.2, 16.3, 21.4_

- [x] 13. Final checkpoint - full agent suite
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP. They are the property-based, example, integration, and edge tests.
- Each correctness property from the design maps to exactly one property-based test in its own `scripts/test-agent-prop-NN.mjs` file (NN = property number), tagged `// Feature: agent-browsing, Property N: ...` and run with `numRuns: 100` (minimum 100 iterations) via fast-check. Isolating each property in its own file keeps test tasks free of write conflicts so they can run in parallel.
- DOM-dependent property/example tests run under jsdom; `chrome.*`, `WebSocket`, and `fetch` are mocked; timers are faked for reconnect/timeout/confirmation tests.
- Tasks are framed as incremental modifications to the already-scaffolded modules per the design's "Mapping to existing modules" table.
- The two explicitly called-out properties are first-class: Property 1 (protocol round-trip, task 2.2) and Property 11 (Allowlist_Matcher, task 2.6).

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["2.1", "4.1", "6.1"] },
    { "id": 2, "tasks": ["2.4", "4.5"] },
    { "id": 3, "tasks": ["3.1"] },
    { "id": 4, "tasks": ["2.2", "2.3", "2.5", "2.6", "2.7", "2.8", "2.9", "3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "3.9", "3.10", "4.2", "4.3", "4.4", "4.6", "4.7", "4.8", "4.9", "6.2", "6.3", "6.4", "6.5", "6.6", "6.7", "6.8"] },
    { "id": 5, "tasks": ["7.1"] },
    { "id": 6, "tasks": ["8.1", "7.2", "7.3", "7.4", "7.5"] },
    { "id": 7, "tasks": ["8.2"] },
    { "id": 8, "tasks": ["9.1", "8.3", "8.4"] },
    { "id": 9, "tasks": ["11.1", "9.2"] },
    { "id": 10, "tasks": ["12.1", "12.2", "11.2"] }
  ]
}
```
