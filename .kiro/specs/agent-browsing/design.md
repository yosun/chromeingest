# Design Document: Agent Browsing

## Overview

This feature upgrades the existing **Chrome Ingest** Manifest V3 extension so an external AI agent (the "brain") can drive a real, logged-in browser tab through the extension (the "hands and eyes"). The extension exposes structured observations of a page (indexed interactable elements, readable text, page state, screenshots) and accepts high-level, user-like action commands (navigate, click, type, scroll, select, evaluate, tab management, and others), executing them as simulated user interactions inside a controlled tab.

Because the agent is remote and acts using the user's live sessions, **the extension owns and enforces all safety policy locally**: disabled by default, bearer-token authentication, a domain allowlist, observe-only mode, a JavaScript-evaluation gate, rate limiting, sensitive-action confirmation, pause/resume, and an emergency stop. Every action is logged for traceability, and agent-captured observations can flow through the extension's existing backend/history pipeline.

### Current state of the codebase

The agent capability is **substantially scaffolded** already. This design documents the existing modules, identifies what satisfies each requirement today, and specifies the targeted additions and changes needed to satisfy all 22 requirements. Existing modules:

| Module | Role today |
| --- | --- |
| `extension/lib/agent-protocol.js` | Protocol constants: `PROTOCOL_VERSION`, `METHODS`, `MUTATING_METHODS`, `EVAL_METHODS`, `makeRequestId`, `isAllowedHost`/`matchHost` (Allowlist_Matcher), `toError`. |
| `extension/lib/agent-bridge.js` | `AgentBridge`: transport (WebSocket + HTTP long-poll), `hello`, request handling, `enforcePolicy`, `rateLimit`, controlled-tab management, action executor (`execute`), screenshot, evaluate, `waitForTabLoad`. |
| `extension/lib/agent-storage.js` | `Agent_Settings` (sync, minus token), token (local), `Agent_Runtime` (local), `Activity_Log` (local, capped), `generateToken`. |
| `extension/content/agent-dom.js` | `DOM_Agent` content script: indexed snapshot, element resolution (ref/selector/text), user-like interactions, `getState`/`extract`, marks overlay, `waitFor`. |
| `extension/background/service_worker.js` | Wiring: agent message handlers, autostart, host-permission verification, the existing `dispatch()` Capture_Pipeline. |
| `extension/popup/popup.js`, `extension/options/options.js` | `Agent_Control_Surface`: connect/stop/status (popup), full settings + manual executor + log view (options). |
| `agent-server/server.js`, `demo-driver.js` | Reference WebSocket agent server + scripted driver. |
| `extension/lib/{backends,storage,template,inject-page-capture}.js`, `content/{gmail,html-to-markdown,picker}.js` | Existing Capture_Pipeline and capture sources to reuse. |

### What this design adds or changes (summary)

The scaffolding covers transport, method validation, observe-only, eval gate, rate limiting, allowlist matching, the controlled tab, and most observations/interactions. The following are **new or must change** to meet the requirements (each is detailed later and traced to a requirement):

1. **Explicit `Protocol_Codec`** (`encodeMessage`/`decodeMessage`) extracted from inline `JSON.stringify`/`JSON.parse`, with invalid-JSON discard (Req 6).
2. **Pause / resume** state and gating of State_Changing_Methods while paused (Req 17.2–17.4).
3. **Sensitive-action confirmation** flow (navigate cross-host, upload, evaluate) with approval, decline, and timeout (Req 16).
4. **Current-host allowlist guard for all State_Changing_Methods**, including history actions and tab activation (Req 12.6).
5. **Navigation event emission** to the Remote_Agent on controlled-tab load completion (Req 21.3).
6. **Task label** persisted and attached to Activity_Log entries (Req 21.4).
7. **`ingest` method** that routes a capture through the existing `dispatch()` Capture_Pipeline (Req 22).
8. **Controlled-tab close listener** to clear the reference (Req 18.3).
9. **Activity_Log text truncation centralized** to ≤ 80 chars (Req 19.2).
10. **Screenshot marks fallback**: capture without marks if overlay fails (Req 11.6).
11. **`upload` method** added to the supported set so the file-upload Sensitive_Action is real (Req 16, glossary), and `drag`/`upload` reconciled between `METHODS` and `MUTATING_METHODS`.
12. **Stale-ref error reports current document state** alongside the re-snapshot request (Req 9.4).
13. **Pause/resume + task-label controls and the confirmation prompt** in the Agent_Control_Surface (Req 16, 17).

## Architecture

The system is a request/response (plus unsolicited events) bridge between a Remote_Agent and a controlled browser tab. The service worker is the trust boundary: all policy is enforced there, before any action reaches the page or the browser APIs.

```mermaid
flowchart LR
  subgraph Remote["Remote_Agent (external 'brain')"]
    AS[Agent server / LLM loop]
  end

  subgraph SW["Service Worker (trust boundary)"]
    TR[Transport\nWebSocket | HTTP long-poll]
    CODEC[Protocol_Codec\nencode / decode]
    POLICY[Policy Pipeline\nauth - method - mode - eval -\nallowlist - rate - sensitive]
    EXEC[Action Executor]
    TAB[Controlled_Tab manager]
    LOG[Activity_Log + status broadcast]
    PIPE[Capture_Pipeline\ndispatch + history]
  end

  subgraph Page["Controlled_Tab"]
    DOM[DOM_Agent content script]
  end

  subgraph UI["Agent_Control_Surface"]
    POP[Popup]
    OPT[Options]
  end

  AS <-->|JSON messages| TR
  TR --> CODEC --> POLICY --> EXEC
  EXEC -->|DOM actions / observations| DOM
  EXEC -->|tabs / scripting / capture APIs| TAB
  EXEC -->|ingest| PIPE
  EXEC --> LOG
  POLICY -->|confirm request| UI
  UI -->|approve / decline / pause / resume / stop / config| SW
  LOG -->|status & log events| UI
  TAB -->|navigation complete| TR
  PIPE --> HIST[(History store)]
```

### Request lifecycle

1. A JSON message arrives on the active transport (WebSocket `onmessage` or the long-poll loop).
2. `Protocol_Codec.decodeMessage` parses it. Invalid JSON is **discarded** (no action) per Req 6.3.
3. Control/meta messages (`hello`, `ack`, `ping`) are handled directly; `ping` returns `pong`.
4. For an Action_Command, the **Policy Pipeline** runs in a fixed order (below). Any refusal short-circuits to a serializable error response correlated to the request `id`.
5. The **Action Executor** runs the method against the controlled tab (via the DOM_Agent), browser APIs (`chrome.tabs`/`chrome.scripting`), or the Capture_Pipeline.
6. The outcome (success or error) is logged to the Activity_Log and encoded back as a response correlated to the request `id`.
7. Unsolicited events (navigation complete, status changes) are encoded and pushed to the Remote_Agent independently.

### Policy enforcement pipeline (ordering is normative)

The order matters: cheap structural checks and refusals that should never execute or count against the rate limit run first; the rate-limit counter increments only for actions that are actually about to execute; confirmation is the last gate before execution.

```mermaid
flowchart TD
  A[Inbound Action_Command] --> B{Valid JSON?}
  B -->|no| Z0[Discard - Req 6.3]
  B -->|yes| C{Token matches? - Req 3.3}
  C -->|no| Z1[Auth error]
  C -->|yes| D{Method in METHODS? - Req 5.1/5.2}
  D -->|no| Z2[Unknown-method error]
  D -->|yes| E{Mutating AND paused? - Req 17.2}
  E -->|yes| Z3[Paused error]
  E -->|no| F{Mutating AND observe-only? - Req 13.1}
  F -->|yes| Z4[Observe-only error]
  F -->|no| G{Eval method AND eval disabled? - Req 14.1}
  G -->|yes| Z5[Eval-disabled error]
  G -->|no| H{Allowlist permits target\nand current host? - Req 12.5/12.6}
  H -->|no| Z6[Allowlist error]
  H -->|yes| I{Rate limit OK? - Req 15.1}
  I -->|no| Z7[Rate-limit error]
  I -->|yes| J{Sensitive AND confirm-required? - Req 16}
  J -->|yes, declined/timeout| Z8[Declined / timeout error]
  J -->|no / approved| K[Execute - Req 5.3]
  K --> L[Log outcome + respond by id]
  Z1 --> L
  Z2 --> L
  Z3 --> L
  Z4 --> L
  Z5 --> L
  Z6 --> L
  Z7 --> L
  Z8 --> L
```

The pure decision portion of this pipeline (everything except confirmation and execution, which have side effects/async UI) is factored into a **pure `evaluatePolicy(method, params, state)` function** so it can be property-tested in isolation (see Correctness Properties).

### Transport architecture

Two interchangeable transports behind one `send`/`receive` contract (Req 2):

- **WebSocket** (`connectWebSocket`): the extension dials the configured `wss://`/`ws://` endpoint, appending `?token=…` (Req 3.1). On open it sends `hello` (Req 2.4). `onmessage` runs the request lifecycle. `onclose` triggers reconnect logic.
- **HTTP long-poll** (`connectLongPoll`): a loop `GET`s the endpoint (with `Authorization: Bearer …`, Req 3.2) for the next Action_Command; a `204` means "nothing pending"; a received message is processed and the response `POST`ed back to the same endpoint (Req 2.3).

Reconnect (Req 4): on unexpected close while running and `autoReconnect` enabled, schedule a reopen within 2000 ms; if `autoReconnect` is disabled, stay disconnected and report status. On browser startup, `maybeAutostartAgent()` reconnects when `enabled && autoConnectOnStartup && endpoint` (Req 4.3).

### Controlled-tab architecture (Req 18)

- `ensureControlledTab()` returns the live controlled tab, creating a dedicated tab (`useActiveTab` false, Req 18.1) or designating the active tab (`useActiveTab` true, Req 18.2).
- A new `chrome.tabs.onRemoved` listener clears `controlledTabId` when the controlled tab closes (Req 18.3).
- `tabs.list/new/activate/close` operate on tabs and report a `controlled` flag (Req 18.4, 18.5).

### Module responsibilities after this change

- `agent-protocol.js` — protocol constants **plus** `encodeMessage`, `decodeMessage`, `OBSERVATION_METHODS`, `SENSITIVE_METHODS`, `isSensitiveAction(method, params, currentHost)`, and a pure `evaluatePolicy(...)`.
- `agent-bridge.js` — transport, pause/resume, confirmation orchestration, navigation-event emission, executor, ingest routing; delegates pure decisions to `agent-protocol.js`.
- `agent-storage.js` — settings/runtime/log **plus** `paused`, `confirmRequired`, `confirmTimeoutMs`, `taskLabel`, and a centralized `truncateLogText`.
- `agent-dom.js` — interactions/observations **plus** `upload` and a current-document-state-bearing stale-ref error.
- `service_worker.js` — message handlers **plus** `agent:pause`/`agent:resume`/`agent:confirmResponse`/`agent:setTask`, the navigation listener wiring, and `ingest` dispatch into the existing `dispatch()`.
- `popup.js`/`options.js` — pause/resume, task label, and the confirmation prompt.

## Components and Interfaces

### Protocol_Codec (`agent-protocol.js`)

```
encodeMessage(message: object): string        // JSON.stringify; never throws for protocol-shaped objects
decodeMessage(text: string): object | null    // JSON.parse; returns null on invalid JSON (Req 6.3)
```

Message shapes (wire format):

```
request:  { id, method, params?, token? }
response: { id, ok: true, result } | { id, ok: false, error: { message, name?, stack? } }
event:    { type: "event", event, data }
hello:    { type: "hello", protocol, token?, capabilities }
meta:     { type: "ping" } -> { type: "pong" } ; { type: "ack" }
```

### Allowlist_Matcher (`agent-protocol.js`, existing)

```
matchHost(host: string, pattern: string): boolean         // exact, "*", leading-wildcard "*.base"
isAllowedHost(url, allowlist: string[], allowAll: boolean): boolean
```

Behavior (Req 12): `allowAll` permits any host; otherwise the host must match an entry; `*.base` matches `base` and any subdomain; comparison is lower-cased; unparseable URLs are denied.

### Method classification (`agent-protocol.js`)

- `METHODS` — full supported set used for validation (Req 5.1).
- `MUTATING_METHODS` (State_Changing_Method) — blocked by observe-only and pause (Req 13.1, 17.2).
- `OBSERVATION_METHODS` (Observation_Method) — `getState`, `snapshot`, `extract`, `screenshot`, `ping`, `waitFor`, `tabs.list` — always allowed by mode gates (Req 13.2, 17.3).
- `EVAL_METHODS` — gated by `allowEval` (Req 14).
- `SENSITIVE_METHODS` + `isSensitiveAction(method, params, currentHost)` — `evaluate`, `upload`, and `navigate` **when target host ≠ current host** (Req 16, glossary). Same-host navigation is not sensitive.

`METHODS` and `MUTATING_METHODS` are reconciled: `upload` is added to `METHODS` and implemented in the DOM_Agent; `drag` is removed from `MUTATING_METHODS` (not a required method) to keep the classification sets consistent.

### Pure policy decision (`agent-protocol.js`)

```
evaluatePolicy(method, params, state): { allow: boolean, error?: string, sensitive: boolean }
  state = { paused, observeOnly, allowEval, allowlist, allowAllDomains, currentHost }
```

This is the side-effect-free core of the pipeline (token, rate-limit, confirmation, and execution are handled by the bridge). It validates method membership, pause, observe-only, eval gate, and allowlist (target + current host), and reports whether the action is sensitive.

### AgentBridge (`agent-bridge.js`)

```
start() / stop(reason)                         // lifecycle, emergency stop (Req 2, 17.1)
pause() / resume()                             // Req 17.2-17.4
setTask(label) / clearTask()                   // Req 21.4
connectWebSocket() / connectLongPoll()         // transports (Req 2)
scheduleReconnect()                            // Req 4
handleRequest(msg) -> response|null            // request lifecycle + logging
rateLimit()                                    // Req 15
requestConfirmation(method, params) -> bool    // Req 16 (UI round-trip + timeout)
execute(method, params) -> result              // executor
emitEvent(event, data)                         // unsolicited events (Req 21.3)
ingest(params) -> result                       // Capture_Pipeline (Req 22)
callDom(action, params)                        // DOM_Agent bridge w/ inject+retry (Req 20.1/20.2)
```

State the bridge holds in memory and mirrors to `Agent_Runtime`: `status`, `paused`, `controlledTabId`, `taskLabel`, `lastError`, `actionTimes` (rate window), `pendingConfirmations`.

### DOM_Agent (`agent-dom.js`)

Message contract (unchanged): `{ target: "agent-dom", action, params } -> { ok, result } | { ok: false, error }`.

Actions: `getState`, `snapshot`, `extract`, `click`, `type`, `pressKey`, `hover`, `selectOption`, `scroll`, `waitFor`, `upload` (new), `clearMarks`. Element resolution `resolve(params)` honors `ref` → `selector` → `text` precedence (Req 9); a stale/detached ref error includes the current document state and a re-snapshot request (Req 9.4).

### Agent_Control_Surface (`popup.js`, `options.js`)

- Popup: status pill, connect, emergency stop, **pause/resume**, link to settings.
- Options: full `Agent_Settings` form, token generation/masking, host-permission grant, manual executor, Activity_Log view, **task-label input**, **confirmation prompt** (approve/decline) for Sensitive_Actions.
- Both subscribe to `agent:status`, `agent:log`, and `agent:confirm` runtime messages.

### Service worker message API (additions in **bold**)

`agent:get`, `agent:set`, `agent:generateToken`, `agent:connect`, `agent:disconnect`, `agent:status`, `agent:log`, `agent:clearLog`, `agent:neededOrigins`, `agent:execute`, **`agent:pause`**, **`agent:resume`**, **`agent:setTask`**, **`agent:confirmResponse`**.

## Data Models

### Agent_Settings (sync storage `agentConfig`; token in local `agentToken`)

```
{
  enabled: boolean,            // default false (Req 1.1)
  transport: "websocket" | "longpoll",
  endpoint: string,            // ws(s)://… or https://…
  observeOnly: boolean,        // default true  (Req 1.2)
  allowEval: boolean,          // default false (Req 1.3)
  allowAllDomains: boolean,    // default false (Req 1.4)
  allowlist: string[],         // hosts + "*.base" wildcards
  useActiveTab: boolean,       // default false -> dedicated tab (Req 18.1)
  foreground: boolean,         // controlled tab visible (needed for screenshots)
  homeUrl: string,
  autoReconnect: boolean,      // default true  (Req 4.1)
  autoConnectOnStartup: boolean, // default false (Req 4.3)
  maxActionsPerSecond: number, // default 8 (Req 15.2)
  logLimit: number,            // default 500 (Req 19.3)

  // NEW
  confirmRequired: boolean,    // default true  (Req 16.1)
  confirmTimeoutMs: number,    // default 30000 (Req 16.4)
  taskLabel: string            // default ""    (Req 21.4)
  // token: returned only as a masked hint to the UI (Req 1.8); raw stays in local storage (Req 1.7)
}
```

### Agent_Runtime (local storage `agentRuntime`)

```
{
  status: "disconnected" | "connecting" | "connected" | "error",
  paused: boolean,             // NEW (Req 17)
  controlledTabId: number | null,
  taskLabel: string,           // NEW (Req 21.4)
  lastError: string | null,
  updatedAt: number
}
```

### Activity_Log entry (local storage `agentLog`, newest-first, capped at `logLimit`)

```
{
  id: string,
  ts: number,                  // timestamp (Req 19.1)
  kind: "action" | "system",
  method?: string,             // for actions (Req 19.1)
  params?: object,             // redacted; text truncated to <= 80 chars (Req 19.2)
  ok?: boolean,                // outcome (Req 19.1)
  error?: string,
  message?: string,            // for system entries
  task?: string                // attached when a task label is set (Req 21.4)
}
```

### Snapshot / Element_Reference (DOM_Agent output, Req 10)

```
Snapshot {
  url: string, title: string, count: number,
  elements: ElementNode[],
  text?: string                // when withText requested (Req 10.4)
}
ElementNode {
  ref: number,                 // unique within snapshot (Req 10.1, 10.2)
  role: string,                // Req 10.1
  name: string,                // accessible name (Req 10.1)
  rect: { x, y, w, h },        // bounding rectangle (Req 10.1)
  tag, type?, value?, checked?, disabled?, href?, placeholder?, inViewport, selector
}
```

`refToEl: Map<number, Element>` and `elToRef: WeakMap<Element, number>` index the **most recent** snapshot; a fresh snapshot resets the index (the basis for ref-based resolution and stale-ref detection, Req 9.1/9.4).

### Observation shapes (Req 11)

```
PageState  { url, title, readyState, scrollX, scrollY, scrollHeight, viewport:{w,h}, selection, hasModal }  // Req 11.1
Extraction { url, title, text, html? }                                                                       // Req 11.2/11.3
Screenshot { dataUrl, marks?: { ref, role, name, rect }[] }                                                  // Req 11.4/11.5
```

### Protocol message objects

As defined in Protocol_Codec above (request / response / event / hello / meta). The codec preserves these exactly through encode→decode (the round-trip property).

### Ingest input (Req 22)

```
ingest params: { mode?: "article"|"page"|"selection"|"extract", backendId?: string, dryRun?: boolean }
-> { historyId, status, backendName }    // result of routing a capture through dispatch()
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

This feature is a strong fit for property-based testing: the protocol codec, the Allowlist_Matcher, the policy decision core, the rate-limit window, timeout clamping, the snapshot/resolution logic, and the log/origin transforms are all pure or near-pure functions with large input spaces and universal invariants. The properties below were derived from the prework analysis and consolidated to remove redundancy (e.g. the codec round-trip subsumes separate encode/decode criteria; the matcher and host-guard collapse the allowlist criteria; one snapshot property folds in field-shape, ref-uniqueness, max-count, and viewport containment). Orchestration and external-API criteria (transport open, `chrome.tabs`/`scripting` calls, UI prompts) are covered by example/integration tests in the Testing Strategy, not by properties.

### Property 1: Protocol round-trip

*For any* valid protocol message (request, response, event, or hello with JSON-serializable params/result), encoding the message to text and then decoding that text SHALL produce a message deep-equal to the original.

**Validates: Requirements 6.1, 6.2, 6.4**

### Property 2: Invalid JSON is discarded

*For any* string that is not valid JSON, decoding SHALL return null and no Action_Command SHALL be executed as a result.

**Validates: Requirements 6.3**

### Property 3: Unknown methods are rejected by name

*For any* method string that is not a member of the supported method set, policy evaluation SHALL refuse the command with an error whose message identifies that method.

**Validates: Requirements 5.1, 5.2**

### Property 4: Responses are correlated to their request id

*For any* Action_Command carrying a request id, the produced response SHALL carry the same id, whether the command succeeds (`ok: true`) or fails (`ok: false` with a JSON-serializable error).

**Validates: Requirements 5.3, 5.4, 7.6**

### Property 5: Config persistence separates the token

*For any* valid Agent_Settings object (including a token), saving then loading the configuration SHALL return equivalent values for the transport, endpoint, allowlist, and policy flags, AND the synchronized payload SHALL NOT contain the token while local storage SHALL contain it.

**Validates: Requirements 1.5, 1.7**

### Property 6: Token is exposed only as a masked hint

*For any* configured token, the configuration returned to the Agent_Control_Surface SHALL NOT equal the raw token value and SHALL be a masked hint.

**Validates: Requirements 1.8**

### Property 7: Generated tokens carry sufficient entropy and are unique

*For any* sequence of token generations, each token SHALL encode at least 24 bytes of entropy (48 lowercase hex characters) and distinct generations SHALL produce distinct tokens.

**Validates: Requirements 3.4**

### Property 8: WebSocket connection carries the token as a query parameter

*For any* configured token, the WebSocket connection URL built for a configured endpoint SHALL include that token as the `token` query parameter.

**Validates: Requirements 3.1**

### Property 9: Inbound token mismatch is rejected

*For any* pair of configured and supplied tokens, an inbound message SHALL be rejected with an authentication error exactly when the supplied token is present and not equal to the configured token; otherwise it SHALL proceed.

**Validates: Requirements 3.3**

### Property 10: Capabilities reflect configuration

*For any* Agent_Settings, the hello message capability set SHALL include the supported method set, the `observeOnly` and `allowEval` flags, and the effective allowlist (`["*"]` when allow-all-domains is enabled), alongside the protocol version.

**Validates: Requirements 2.4**

### Property 11: Allowlist matcher permits exactly the intended hosts

*For any* host, allowlist, and allow-all flag: when allow-all is enabled every host is permitted; otherwise a host is permitted exactly when it matches some entry, where a `*.base` entry matches `base` and any subdomain of `base` (but not a different domain that merely contains `base`), exact entries match only that host, comparison is case-insensitive, and unparseable URLs are denied.

**Validates: Requirements 12.1, 12.2, 12.3, 12.4**

### Property 12: Host guard refuses disallowed target and current hosts

*For any* allowlist configuration: a navigation or tab-creation request whose target host is not permitted SHALL be refused, AND a State_Changing_Method SHALL be refused whenever the controlled tab's current host is not permitted.

**Validates: Requirements 12.5, 12.6**

### Property 13: Observe-only mode refuses every State_Changing_Method

*For any* State_Changing_Method, while Observe_Only_Mode is enabled the policy SHALL refuse the method with an error.

**Validates: Requirements 13.1**

### Property 14: Observe-only mode permits every Observation_Method

*For any* Observation_Method, while Observe_Only_Mode is enabled (and the host is permitted) the policy SHALL allow the method.

**Validates: Requirements 13.2**

### Property 15: Paused mode refuses every State_Changing_Method

*For any* State_Changing_Method, while agent control is paused the policy SHALL refuse the method with a paused error.

**Validates: Requirements 17.2**

### Property 16: Paused mode permits every Observation_Method

*For any* Observation_Method, while agent control is paused (and the host is permitted) the policy SHALL allow the method.

**Validates: Requirements 17.3**

### Property 17: Pause then resume restores the prior decision

*For any* policy state and any State_Changing_Method, pausing and then resuming SHALL yield the same allow/refuse decision as before pausing.

**Validates: Requirements 17.4**

### Property 18: JavaScript evaluation is gated

*For any* policy state in which the JavaScript-evaluation permission is disabled, an evaluation request SHALL be refused with an error.

**Validates: Requirements 14.1**

### Property 19: Sensitive-action classification

*For any* method, parameters, and current host, the action SHALL be classified as sensitive exactly when it is a JavaScript evaluation, a file upload, or a navigation whose target host differs from the current host.

**Validates: Requirements 16.1**

### Property 20: Rate limit bounds actions per window

*For any* configured maximum and any sequence of action attempts, the number of actions permitted within any 1-second sliding window SHALL never exceed the configured maximum, and an attempt SHALL be refused with a rate-limit error exactly when admitting it would exceed the maximum.

**Validates: Requirements 15.1, 15.3**

### Property 21: Wait timeouts are clamped to 30000 ms

*For any* requested timeout, the effective navigation-load wait and the effective DOM wait SHALL equal the smaller of the requested timeout and 30000 milliseconds.

**Validates: Requirements 7.3, 20.4**

### Property 22: Snapshot well-formedness

*For any* page and any requested maximum, a Snapshot SHALL return at most the requested maximum of visible interactable elements; each element SHALL have a numeric Element_Reference, a role, an accessible name, and a bounding rectangle; all Element_References within the Snapshot SHALL be unique; and when viewport-only is requested every returned element SHALL lie within the viewport.

**Validates: Requirements 10.1, 10.2, 10.3, 10.5**

### Property 23: Snapshot references resolve to their indexed elements

*For any* page, after taking a Snapshot, resolving each returned Element_Reference SHALL return the same element that was indexed for that reference.

**Validates: Requirements 9.1**

### Property 24: Text targets resolve to a matching accessible name

*For any* visible interactable element with a known accessible name, resolving a target by that text SHALL return an element whose accessible name matches the target text (preferring an exact match).

**Validates: Requirements 9.3**

### Property 25: Text entry sets the value and dispatches input and change

*For any* text string entered into a text-editable element, after entry the element's value SHALL equal the entered text and both an input event and a change event SHALL have been dispatched.

**Validates: Requirements 8.2**

### Property 26: Per-character entry dispatches keydown, input, and keyup per character

*For any* text string entered with a per-character delay, the element SHALL receive exactly one keydown, one input, and one keyup event for each character of the string.

**Validates: Requirements 8.3**

### Property 27: Option selection sets the value and dispatches input and change

*For any* select element and any option chosen from it, after selection the select's value SHALL equal the chosen option and both an input event and a change event SHALL have been dispatched; a request for an option that does not exist SHALL produce an error.

**Validates: Requirements 8.6**

### Property 28: Every handled command produces a log entry with task framing

*For any* handled Action_Command (executed or refused), exactly one Activity_Log entry SHALL be appended recording the method, the outcome, and a timestamp; and when a non-empty task label is set, that entry SHALL carry the task label.

**Validates: Requirements 19.1, 21.4**

### Property 29: Logged text input is truncated

*For any* recorded text input, the text stored in the Activity_Log entry SHALL be at most 80 characters (plus a truncation marker) and SHALL preserve the leading characters of the original.

**Validates: Requirements 19.2**

### Property 30: Activity_Log retention is bounded

*For any* sequence of appended entries, the stored Activity_Log SHALL retain at most the configured number of entries and SHALL keep the most recent ones.

**Validates: Requirements 19.3**

### Property 31: Tab list reports identity and the controlled flag

*For any* set of open tabs and any controlled-tab identifier, the tab list SHALL include each tab's identifier, URL, and title, and SHALL mark the controlled flag true exactly for the tab whose identifier equals the controlled-tab identifier.

**Validates: Requirements 18.4**

### Property 32: Needed origins map the allowlist

*For any* allowlist configuration, the computed host-permission origins SHALL map each exact host `h` to `*://h/*` and each leading-wildcard entry `*.base` to `*://*.base/*`, and SHALL be `["<all_urls>"]` when allow-all-domains is enabled.

**Validates: Requirements 22.4**

### Property 33: Command failures are isolated

*For any* Action_Command whose execution fails, the bridge SHALL produce an error response for that command and SHALL keep the channel connected for subsequent commands (the failure SHALL NOT propagate as an unhandled error).

**Validates: Requirements 21.2**

## Error Handling

All errors that reach the Remote_Agent are normalized by `toError(err)` into `{ message, name?, stack? }` and returned as `{ id, ok: false, error }`, correlated to the request id (Req 5.4). The bridge never throws out of `handleRequest`; a thrown error becomes an error response and is logged, keeping the channel alive (Req 21.2).

Error categories and handling:

- **Malformed transport input** — non-JSON messages are discarded by `decodeMessage` (returns null); no response, no execution (Req 6.3).
- **Authentication** — per-message token mismatch returns an auth error without executing (Req 3.3); a bad token on the WebSocket handshake is closed by the server side and surfaces as a disconnect.
- **Policy refusals** — unknown method (Req 5.2), observe-only block (Req 13.1), paused block (Req 17.2), eval-disabled block (Req 14.1), allowlist refusal for target or current host (Req 12.5, 12.6), and rate-limit refusal (Req 15.3) each return a descriptive, distinct error message. These are refusals, not failures: they are logged with `ok: false` and do not affect the connection.
- **Confirmation outcomes** — a declined Sensitive_Action returns a declined error; no response within `confirmTimeoutMs` returns a timeout error; in both cases the action is not executed (Req 16.3, 16.4).
- **Navigation/history errors** — `goBack`/`goForward` with no history entry returns a descriptive error (Req 7.5); navigation setup failure returns a descriptive error correlated to the id (Req 7.6); the load wait is bounded by `min(timeout, 30000)` and resolves on either completion or timeout (Req 7.2, 7.3).
- **Element resolution errors** — a stale or detached Element_Reference returns an error that requests a fresh Snapshot and includes the current document state (Req 9.4); a targeted action with no `ref`/`selector`/`text` returns a descriptive error (Req 9.5); an unmatched selector/text returns a not-found error.
- **Content-script reachability** — if the DOM_Agent does not respond, the bridge injects `content/agent-dom.js` and retries once; if still unreachable it returns a descriptive error (Req 20.1, 20.2).
- **DOM wait timeout** — `waitFor` rejects with a timeout error after `min(timeout, 30000)` ms when the condition is never met (Req 20.3, 20.4).
- **Evaluate errors** — an empty expression returns a descriptive error (Req 14.3); a thrown evaluation error is surfaced as the error message.
- **Screenshot degradation** — if the marks overlay fails when marks are requested, the screenshot is captured without marks and still returns a successful result (Req 11.6); if `captureVisibleTab` fails (e.g. the controlled tab is not visible) a descriptive error explains the `foreground` requirement.
- **Configuration persistence failure** — when `setAgentConfig` rejects, the Agent_Control_Surface notifies the user and names the field that failed to save (Req 1.6).
- **Capture_Pipeline / history failure** — if the history store is unavailable while recording a dispatch result, the content dispatch still completes and the recording failure is reported (Req 22.3).
- **Connection loss** — unexpected close while running schedules a reconnect within 2000 ms when `autoReconnect` is enabled; otherwise the bridge reports disconnected status (Req 4.1, 4.2).

## Testing Strategy

A dual approach is used: **property-based tests** verify the universal invariants enumerated in Correctness Properties across many generated inputs, and **example/integration tests** cover specific behaviors, orchestration, and external-API wiring that do not vary meaningfully with input.

### Tooling

- Test runner: extend the existing plain-Node test scripts (`scripts/test-*.mjs`, run via `npm test`). Add `scripts/test-agent-properties.mjs` for property tests and `scripts/test-agent-*.mjs` for example/integration tests.
- Property-based library: **fast-check** (the standard JS PBT library). Do not hand-roll generators or iteration. Each property test runs **a minimum of 100 iterations** (`fc.assert(fc.property(...), { numRuns: 100 })`).
- DOM-dependent tests (snapshot, resolution, interactions, `getState`, `extract`) run under **jsdom** so the DOM_Agent functions operate on a real DOM. `chrome.*` APIs are replaced with lightweight mocks (a stub `chrome` object capturing calls); `WebSocket` and `fetch` are mocked for transport tests; timers are faked for reconnect/timeout/confirmation tests.
- To make pure logic testable without the extension runtime, the side-effect-free core is exported from `agent-protocol.js`: `encodeMessage`, `decodeMessage`, `evaluatePolicy`, `isSensitiveAction`, `isAllowedHost`/`matchHost`, plus a pure `withinRateLimit(times, now, max)` helper and a pure `clampTimeout(t)` helper. Storage transforms (`truncateLogText`, the sync/local split, `agentNeededOrigins`, the tab-list mapping, token masking) are exported as pure functions operating on plain data.

### Property tests

Each correctness property maps to a **single** property-based test, tagged with a comment in the format:

`// Feature: agent-browsing, Property {number}: {property_text}`

| Property | Generators (sketch) |
| --- | --- |
| 1 Protocol round-trip | `fc` record/oneof building request/response/event/hello with JSON-safe params |
| 2 Invalid-JSON discard | `fc.string()` filtered to non-JSON, plus crafted malformed JSON |
| 3 Unknown-method error | `fc.string()` excluding members of `METHODS` |
| 4 Request-id correlation | random ids + methods; executor mocked to succeed/throw |
| 5 Config persistence + token split | generated settings + token over a mock storage |
| 6 Token masking | `fc.hexaString()` tokens |
| 7 Token entropy/uniqueness | repeated `generateToken()` calls |
| 8 WS token-in-URL | endpoints + tokens |
| 9 Inbound token auth | pairs of configured/supplied tokens |
| 10 Capabilities reflect config | generated settings |
| 11 Allowlist matcher | hosts + allowlists incl. wildcards, mixed case, bad URLs |
| 12 Host guard (target + current) | target/current hosts + allowlists + method set |
| 13 / 14 Observe-only refuse/allow | iterate `MUTATING_METHODS` / `OBSERVATION_METHODS` |
| 15 / 16 Paused refuse/allow | iterate method sets |
| 17 Pause/resume round-trip | generated policy state + mutating method |
| 18 Eval gate | generated state with `allowEval=false` |
| 19 Sensitivity classification | method/params/currentHost tuples |
| 20 Rate-limit window | random max + timestamp sequences |
| 21 Timeout clamp | `fc.integer()` incl. negatives and > 30000 |
| 22 Snapshot well-formedness | generated DOM trees (jsdom) + random max + viewportOnly |
| 23 Ref resolution round-trip | generated DOM (jsdom) |
| 24 Text-target resolution | generated interactables with accessible names |
| 25 / 26 Type value+events / per-char counts | `fc.string()` incl. unicode (jsdom) |
| 27 Select option | generated `<select>` option sets |
| 28 Logging entry + task | random commands/outcomes + task label, mock storage |
| 29 Log text truncation | `fc.string()` of varied length |
| 30 Log retention cap | append sequences longer than the limit |
| 31 Tab-list mapping | generated tab arrays + controlled id |
| 32 Needed-origins mapping | generated allowlists incl. wildcards and allow-all |
| 33 Command-failure isolation | failing methods; assert error response + status unchanged |

The two properties the task calls out explicitly are first-class: **Property 1** (protocol encode/decode round-trip, Req 6.4) and **Property 11** (Allowlist_Matcher, Req 12.1–12.4). The existing `scripts/test-agent-protocol.mjs` already example-tests `matchHost`/`isAllowedHost`; Property 11 generalizes it to randomized inputs and is added alongside.

### Example and edge-case tests

- **Defaults** (Req 1.1–1.4, 15.2): assert `AGENT_DEFAULTS` flag values.
- **Connect refusals** (Req 2.5, 2.6): `start()` rejects when disabled or endpoint-less.
- **Long-poll header / WS** auth shapes (Req 3.2): `authHeaders(token)` shape; empty token omits header.
- **Reconnect** (Req 4.1, 4.2): fake-timer tests for scheduled reopen and the disabled case.
- **Interactions** (Req 8.1, 8.4, 8.5, 8.7): jsdom spies asserting the event sequences for click, pressKey, scroll, hover.
- **Resolution edges** (Req 9.2, 9.4, 9.5): selector resolution, stale/detached ref error with document state, missing-target error.
- **Observations** (Req 11.1, 11.2, 11.3): `getState`/`extract` field presence, raw-HTML toggle.
- **Screenshot** (Req 11.5, 11.6): order of overlay→capture→clear; overlay-failure fallback (edge).
- **Eval edges** (Req 14.3): empty-expression error.
- **Confirmation** (Req 16.2, 16.3, 16.4): controllable confirm promise + fake timers for withhold/decline/timeout.
- **Stop / pause** (Req 17.1, 17.5, 17.6): `stop()` closes the channel, clears marks, halts execution; surface exposes a stop control.
- **Controlled tab** (Req 18.1, 18.2, 18.3): dedicated vs active tab; `onRemoved` clears the reference.
- **Recovery** (Req 20.1, 20.2, 20.3): inject-and-retry-once; descriptive error after retry; `waitFor` resolve vs timeout.
- **Post-action observation** (Req 21.5): type then `getState` reflects the mutation.

### Integration tests (1–3 representative examples each)

These exercise `chrome.*`, `WebSocket`, and `fetch` wiring against mocks rather than universal properties:

- Transport open on connect for both transports (Req 2.1, 2.2, 2.3); startup autostart gating (Req 4.3).
- Navigation/history/tab operations call the correct `chrome.tabs` APIs (Req 7.1, 7.4, 18.5).
- Evaluate executes via `chrome.scripting.executeScript` and returns a serializable value when enabled (Req 14.2).
- Screenshot returns a data URL via `captureVisibleTab` (Req 11.4).
- Continuous processing of multiple inbound commands (Req 21.1); navigation-complete event emission (Req 21.3).
- Status broadcast on change (Req 19.4); clear-log empties the store (Req 19.5).
- Ingest routes through the existing `dispatch()` Capture_Pipeline and records history (Req 22.1, 22.2); history-unavailable still completes dispatch and reports the failure (Req 22.3, edge).
- Config-persistence-failure surfaces the failing field (Req 1.6).

### Mapping to existing modules

| Requirement area | Exists today | Add / change |
| --- | --- | --- |
| Defaults, settings, token split, masking (1) | `agent-storage.js`, `agent:get` masking | add `confirmRequired`, `confirmTimeoutMs`, `taskLabel`; surface persist-failure messaging (1.6) |
| Transport, hello, auth (2, 3) | `connectWebSocket`, `connectLongPoll`, `authHeaders`, `capabilities` | none functional; extract codec use |
| Reconnect / autostart (4) | `scheduleReconnect`, `maybeAutostartAgent` | none |
| Validate / route (5) | `enforcePolicy` method check, `handleRequest` id correlation | route decision through pure `evaluatePolicy` |
| Codec (6) | inline `JSON.parse`/`stringify` | **add `encodeMessage`/`decodeMessage`** + invalid-JSON discard |
| Navigation/history (7) | `execute` navigate/goBack/goForward/reload, `waitForTabLoad` | none |
| DOM interactions (8) | `agent-dom.js` click/type/pressKey/scroll/hover/selectOption | **add `upload`** |
| Resolution (9) | `resolve` ref/selector/text | **stale-ref error carries document state** (9.4) |
| Snapshot (10) | `buildSnapshot`, marks | none |
| Page-state/extract/screenshot (11) | `getState`, `extract`, `screenshot` | **marks-overlay failure fallback** (11.6) |
| Allowlist (12) | `isAllowedHost`/`matchHost`; navigate/tabs.new guards | **current-host guard for all mutating methods** via `evaluatePolicy` (12.6) |
| Observe-only (13) | `enforcePolicy` observe-only | move into `evaluatePolicy` |
| Eval gate (14) | `enforcePolicy` eval gate, `evaluate` | move gate into `evaluatePolicy` |
| Rate limit (15) | `rateLimit` | factor pure `withinRateLimit` for testing |
| Sensitive confirm (16) | — | **add `isSensitiveAction`, confirmation flow, UI prompt** |
| Pause/resume/stop (17) | `stop`, `clearMarks`, popup stop | **add `pause`/`resume` + paused gate + popup controls** |
| Controlled tab (18) | `ensureControlledTab`, `tabs.*` | **add `onRemoved` listener** (18.3) |
| Logging/status (19) | `appendAgentLog`, `redact`, `setStatus` broadcast | **centralize 80-char truncation** (19.2) |
| Recovery (20) | `callDom` inject+retry, `waitFor` | none |
| Loop / task framing (21) | continuous `handleRequest`, isolation | **add navigation-event emit + task label on log** (21.3, 21.4) |
| Capture reuse (22) | `dispatch()`, `agentNeededOrigins`, host permission | **add `ingest` method routing to `dispatch()`** (22.1) |
