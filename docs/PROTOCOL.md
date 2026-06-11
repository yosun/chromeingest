# Chrome Ingest Agent Protocol (v1.1)

The extension is the **hands and eyes**; your server (the *agent*) is the
**brain**. The extension dials out to the agent over one of two transports and
executes the browser actions the agent requests, subject to the user's safety
policy (allowlist, observe-only, eval gate, rate limit, sensitive-action
confirmation). All policy is enforced **inside the extension** — never trust a
remote to police itself.

- Transport: **WebSocket** (extension is the WS client) or **HTTP long-poll**.
- Encoding: UTF-8 JSON, one message per WS frame / HTTP body.
- Wire dialect: **JSON-RPC 2.0** (preferred) or the **legacy** pre-1.1 shape.
  The extension auto-detects per message and replies in the same dialect, so
  old agents keep working unchanged.

## 1. Connection and authentication

### WebSocket

The extension connects to the configured `ws(s)://` endpoint with the shared
token as a query parameter:

```
GET wss://agent.example.com/browser?token=<token>
```

On open, the extension sends a **hello** frame (not a JSON-RPC message):

```json
{
  "type": "hello",
  "protocol": "1.1",
  "token": "<token>",
  "capabilities": {
    "protocol": "1.1",
    "methods": ["ping", "describe", "getState", "..."],
    "observeOnly": true,
    "allowEval": false,
    "allowlist": ["example.com", "*.wikipedia.org"]
  }
}
```

Your server should verify `token` and may then start sending requests.

### HTTP long-poll

The extension authenticates with `Authorization: Bearer <token>` and loops:

| Step | Request | Meaning |
| --- | --- | --- |
| 1 | `GET {endpoint}` | Fetch one pending agent request. `200` + JSON body = a request; `204` = nothing pending (poll again). |
| 2 | `POST {endpoint}` | Deliver the id-correlated response (or an unsolicited event). |

### Reconnection

With auto-reconnect enabled the extension retries with exponential backoff
(2 s doubling to a 30 s cap, reset on successful connect).

## 2. Requests and responses

### JSON-RPC 2.0 (preferred)

```jsonc
// agent -> extension
{ "jsonrpc": "2.0", "id": 1, "method": "click", "params": { "ref": 12 } }

// extension -> agent (success)
{ "jsonrpc": "2.0", "id": 1, "result": { "clicked": true, "ref": 12 } }

// extension -> agent (error)
{ "jsonrpc": "2.0", "id": 1, "error": { "code": -32001, "message": "Blocked: \"click\" is not allowed in observe-only mode" } }
```

Error codes:

| Code | Name | Meaning |
| --- | --- | --- |
| `-32700` | PARSE_ERROR | Reserved (unparseable frames are silently discarded). |
| `-32600` | INVALID_REQUEST | Malformed request. |
| `-32601` | METHOD_NOT_FOUND | Unknown method. |
| `-32602` | INVALID_PARAMS | Parameters failed validation. |
| `-32603` | INTERNAL_ERROR | Unexpected internal failure. |
| `-32000` | EXECUTION_FAILED | The action ran but failed (e.g. stale ref, element not found, timeout). |
| `-32001` | POLICY_BLOCKED | Refused by policy: paused, observe-only, eval gate, or allowlist. |
| `-32002` | RATE_LIMITED | Exceeded the user's max-actions-per-second budget. |
| `-32003` | CONFIRMATION_DECLINED | The user declined (or timed out) a sensitive-action confirmation. |
| `-32004` | AUTH_FAILED | Per-message token mismatch. |

`POLICY_BLOCKED`, `RATE_LIMITED`, and `CONFIRMATION_DECLINED` are *not*
retryable as-is; an LLM driver should treat the message text as feedback and
choose a different action. `RATE_LIMITED` may be retried after backing off.

### Legacy dialect (pre-1.1, still supported)

```jsonc
{ "id": "1", "method": "click", "params": { "ref": 12 } }
{ "id": "1", "ok": true, "result": { } }
{ "id": "1", "ok": false, "error": { "message": "..." } }
```

### Events (extension → agent, unsolicited)

Emitted when the controlled tab finishes a navigation:

```jsonc
// legacy shape (current default on the wire)
{ "type": "event", "event": "navigation", "data": { "url": "...", "title": "..." } }
```

JSON-RPC consumers may also accept the notification form
`{ "jsonrpc": "2.0", "method": "event", "params": { "event", "data" } }`.
On the long-poll transport events are POSTed to the endpoint.

### Keepalive

The agent may send `{ "type": "ping" }`; the extension answers
`{ "type": "pong" }`. (Distinct from the `ping` *method*, which goes through
the normal request/response flow.)

## 3. Methods

The agent refers to page elements by the numeric `ref` assigned by the most
recent `snapshot`. Refs are invalidated by anything that changes the DOM —
re-snapshot after every mutating action.

| Method | Mutating | Params | Result |
| --- | --- | --- | --- |
| `ping` | no | — | `{ pong, protocol, ts }` |
| `describe` | no | — | `{ protocol, capabilities, tools }` — the machine-readable tool manifest (§4) |
| `getState` | no | — | `{ url, title, readyState, scrollX, scrollY, scrollHeight, viewport, selection, hasModal }` |
| `snapshot` | no | `{ viewportOnly?, withText?, marks?, max? }` | `{ url, title, elements: [{ ref, role, name, tag, value?, href?, rect, selector, ... }], count, text? }` |
| `extract` | no | `{ limit?, withHtml? }` | `{ url, title, text, html? }` |
| `screenshot` | no | `{ format?, quality?, marks? }` | `{ dataUrl, marks? }` |
| `navigate` | yes | `{ url, waitForLoad? }` | `{ url }` |
| `goBack` / `goForward` / `reload` | yes | — | `{ ok: true }` |
| `click` | yes | `{ ref \| selector \| text, button?, clickCount? }` | `{ clicked, ref?, name }` |
| `type` | yes | `{ ref \| selector, text, clear?, pressEnter?, delay? }` | `{ typed, ref? }` |
| `pressKey` | yes | `{ key, ref?, selector?, ctrl?, meta?, shift?, alt? }` | `{ pressed }` |
| `scroll` | yes | `{ dy? \| direction? \| top? \| bottom? \| ref? \| selector? }` | `{ scrollY }` or `{ scrolledTo }` |
| `hover` | yes | `{ ref \| selector }` | `{ hovered: true }` |
| `selectOption` | yes | `{ ref \| selector, value? \| label? }` | `{ selected }` |
| `upload` | yes | `{ ref \| selector, files: [{ name, type, content }] }` | `{ uploaded, count }` |
| `waitFor` | no | `{ selector? \| text? \| gone? \| readyState? \| ms?, timeout? }` | `{ matched }` |
| `evaluate` | yes | `{ expression }` | the JSON-serialized value (requires the user's JS-eval opt-in) |
| `ingest` | yes | `{ mode?, backendId?, dryRun? }` | `{ historyId, status, backendName }` |
| `tabs.list` | no | — | `[{ id, url, title, active, controlled }]` |
| `tabs.new` | yes | `{ url?, active?, control? }` | `{ id }` |
| `tabs.activate` | yes | `{ tabId, control? }` | `{ ok: true }` |
| `tabs.close` | yes | `{ tabId }` | `{ ok: true }` |

Timeouts (`waitFor.timeout`, `navigate` load waits) are clamped to 30 000 ms.

### Policy gates (evaluated in order, inside the extension)

1. **Method membership** — unknown methods → METHOD_NOT_FOUND.
2. **Pause** — mutating methods refused while paused.
3. **Observe-only** — mutating methods refused when observe-only is on (default).
4. **Eval gate** — `evaluate` refused unless the user enabled JS eval.
5. **Allowlist** — `navigate`/`tabs.new` target host and the controlled tab's
   current host must match the user's allowlist (`*.example.com` wildcards
   supported), unless allow-all is set.
6. **Rate limit** — sliding 1-second window, user-configurable max.
7. **Sensitive-action confirmation** — `evaluate`, `upload`, and cross-host
   `navigate` require interactive user approval when confirmation mode is on
   (default). No response within the timeout auto-declines.

## 4. Tool manifest (`describe`)

`describe` returns the protocol's methods as a provider-neutral **tool
manifest**: `{ method, description, parameters }` where `parameters` is a JSON
Schema restricted to the subset every major LLM provider accepts
(`type/properties/required/description/enum/items`). The same manifest ships
in `extension/lib/agent-tools.js` together with adapters:

| Adapter | Target |
| --- | --- |
| `toGeminiFunctionDeclarations()` | Gemini API `tools[].functionDeclarations` |
| `toBedrockTools()` | Amazon Bedrock Converse `toolConfig.tools[].toolSpec` |
| `toAnthropicTools()` | Anthropic Messages API `tools` |
| `toOpenAITools()` | OpenAI-compatible `tools[].function` |

Tool names replace `.` with `_` (`tabs.list` → `tabs_list`) because Bedrock
restricts tool names to `[a-zA-Z0-9_-]`; convert back with
`methodForToolName()`. See [CLOUD-AGENTS.md](CLOUD-AGENTS.md) for end-to-end
examples.

## 5. Recommended agent loop

```
hello → describe → navigate(task URL) → loop:
  snapshot (or screenshot{marks:true} for vision)
  → model decides next tool call
  → execute → observe result/error
until the model produces a final text answer
```

Feed policy errors back to the model verbatim — they are written to be
actionable ("Blocked: evil.com is not in the allowlist").
