# Chrome Ingest

A Manifest V3 Chrome extension with two jobs:

1. **Ingest** content from any page (Gmail threads, infinite feeds, hard-to-select regions, articles) to any backend you configure.
2. **Act as the hands and eyes of an AI agent** — let a remote agent autonomously browse in a real, logged-in browser tab: navigate, click, type, scroll, read the page, and take annotated screenshots.

## Features

### Ingestion
- **Universal capture**
  - Selection (works inside `contenteditable`/email panes)
  - Article (auto-detect main content)
  - Whole page (rendered to Markdown)
  - Element picker with hover highlight + parent/child navigation (↑/↓)
  - Right-click on links and images to capture them directly
- **Gmail-aware**
  - Extracts the open thread (or just the active message): subject, from/to, date, body as text + Markdown, attachment list
- **Configurable backends**
  - Multiple named backends, each with method/URL/headers/auth/body template
  - Auth: none / bearer / basic / custom header
  - Mustache-lite body templates with JSON-aware substitution
  - Built-in presets: Slack, Discord, Notion, Raindrop, Zapier
  - Send-test button shows full request/response inline

### AI agent browser control
- A remote agent connects to the extension and drives a tab like a real user.
- High-level, user-like action protocol (navigate / click / type / scroll / snapshot / screenshot…) — **JSON-RPC 2.0** on the wire, fully specified in [docs/PROTOCOL.md](docs/PROTOCOL.md).
- **Provider-neutral tool manifest** + adapters so cloud-hosted LLMs (Gemini API, Amazon Bedrock, Anthropic, OpenAI-compatible) can drive the browser via ordinary function calling — see [docs/CLOUD-AGENTS.md](docs/CLOUD-AGENTS.md).
- **Indexed snapshots**: each interactable element gets a numeric `ref` so the agent says `click(12)` instead of fighting brittle selectors.
- **Set-of-marks screenshots**: numbered overlays for vision models.
- Two transports: **WebSocket** (server push) or **HTTP long-poll**.
- Reference agent server + scripted demo, Gemini, and Bedrock drivers in `agent-server/`.

#### Safety (enforced in the extension, not the remote)
- **Disabled by default.** You must turn it on and connect.
- **Token auth** on every connection.
- **Domain allowlist** (supports `*.example.com`); navigation/actions off-allowlist are refused.
- **Observe-only mode** (default ON): the agent can read and screenshot but not click/type/navigate.
- **JS-eval opt-in**: arbitrary `evaluate` is off unless you enable it.
- **Rate limiting**, **dedicated-tab isolation** (agent gets its own tab unless you opt into the active tab), full **activity log**, and an **emergency stop** (`Alt+Shift+S`).

### Workflow surfaces
- Action popup (capture + agent status/stop), side panel, options page, context menu, keyboard shortcuts
- Auto-send or review-then-send modes
- Local history with retry, copy, view, and filter

## Install (developer mode)

1. Open `chrome://extensions`, enable **Developer mode**.
2. Click **Load unpacked** and select the `extension/` folder.
3. Pin the toolbar icon. Open the popup or right-click anywhere on a page to ingest.

The default backend posts to `https://httpbin.org/post` so you can verify everything works without any setup.

## Configure a backend

Open the options page (right-click the toolbar icon → Options, or press the gear in the popup):

- **URL & method** – your endpoint
- **Headers** – key/value pairs (e.g. `X-Source: chrome-ingest`)
- **Auth** – bearer / basic / custom header
- **Body template** – mustache-lite, see below

### Template variables

```
{{source}}       gmail | page | test | …
{{kind}}         selection | article | page | picked | gmail.thread | gmail.message | link | image
{{url}}          source URL
{{title}}        page title / email subject / link text
{{text}}         plain text representation
{{markdown}}     markdown representation
{{capturedAt}}   ISO timestamp
{{meta.foo}}     dotted paths into meta
{{json:meta}}    embed the meta object as JSON literal
{{json:payload}} embed the payload object as JSON literal
{{json:capture}} embed the entire capture
{{title || "untitled"}}  fallback strings
```

Inside JSON-shaped templates, scalar placeholders are escaped automatically so the result stays valid JSON. `{{json:…}}` placeholders splice raw JSON values, replacing the surrounding string quotes if present, e.g.:

```json
{ "meta": "{{json:meta}}" }
```

becomes

```json
{ "meta": { "subject": "Hi", "messageCount": 2 } }
```

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Capture selection / article and send | `Alt+Shift+I` |
| Capture current Gmail thread and send | `Alt+Shift+G` |
| Pick element to capture | `Alt+Shift+P` |
| Emergency stop AI agent control | `Alt+Shift+S` |

Customize in `chrome://extensions/shortcuts`.

## AI agent browser control

The extension can be the "hands and eyes" of an AI agent. The agent (your server) is the brain; the extension executes browser actions and streams back observations.

### 1. Run a server the extension can connect to

A reference WebSocket server lives in `agent-server/`:

```bash
cd agent-server
npm install
export TOKEN=$(openssl rand -hex 16)
echo "$TOKEN"      # paste this into the extension options
npm start          # listens on ws://localhost:8787
```

### 2. Configure the extension

Options page → **AI Agent browser control**:

- Transport: WebSocket, Endpoint: `ws://localhost:8787`
- Paste the token (or click Generate and use that value in your server's `TOKEN`)
- Add the domains the agent may visit to the **allowlist** (e.g. `example.com`)
- Leave **Observe-only** on for the first run, then **Connect**

### 3. Drive it

Type ad-hoc JSON into the server's stdin:

```json
{"method":"navigate","params":{"url":"https://example.com"}}
{"method":"snapshot","params":{"withText":true}}
{"method":"click","params":{"ref":3}}
```

Or run the scripted demo (turn off Observe-only so it can click):

```bash
TOKEN=yourtoken npm run demo
```

### Protocol

The wire protocol is **JSON-RPC 2.0** (the legacy `{id, ok, result|error}`
dialect from pre-1.1 versions is still accepted and answered in kind):

```jsonc
// agent -> extension
{ "jsonrpc": "2.0", "id": 1, "method": "click", "params": { "ref": 12 } }
// extension -> agent
{ "jsonrpc": "2.0", "id": 1, "result": { /* ... */ } }
{ "jsonrpc": "2.0", "id": 1, "error": { "code": -32001, "message": "Blocked: evil.com is not in the allowlist" } }
```

Methods (the agent refers to elements by the numeric `ref` from the latest `snapshot`):

| Method | Purpose |
| --- | --- |
| `ping` / `describe` | Health check / protocol version, capabilities, and the machine-readable tool manifest |
| `getState` | URL, title, scroll position, selection, modal presence |
| `snapshot {viewportOnly?, withText?, marks?, max?}` | Indexed list of interactable elements (+ optional page text) |
| `extract {limit?, withHtml?}` | Readable page text (and optional raw HTML) |
| `screenshot {format?, quality?, marks?}` | JPEG/PNG data URL, optionally with numbered marks |
| `navigate {url, waitForLoad?}` | Go to a URL (allowlist-checked) |
| `goBack` / `goForward` / `reload` | History + reload |
| `click {ref\|selector\|text, button?, clickCount?}` | User-like click |
| `type {ref\|selector, text, clear?, pressEnter?, delay?}` | Type into a field |
| `pressKey {key, ctrl?, meta?, shift?, alt?, ref?}` | Keyboard event |
| `scroll {dy?\|direction?\|top?\|bottom?\|ref?}` | Scroll page or to an element |
| `hover {ref\|selector}` | Hover |
| `selectOption {ref\|selector, value?\|label?}` | Pick a `<select>` option |
| `upload {ref\|selector, files}` | Attach synthesized files to a file input |
| `waitFor {selector?\|text?\|gone?\|readyState?\|ms?, timeout?}` | Wait for a condition |
| `evaluate {expression}` | Run JS (requires the JS-eval opt-in) |
| `ingest {mode?, backendId?, dryRun?}` | Capture the page through the configured ingest backend |
| `tabs.list` / `tabs.new` / `tabs.activate` / `tabs.close` | Tab management |

Typical loop: `snapshot` → decide → `click`/`type` → `waitFor` → `snapshot` …

Full spec — transports, auth, error codes, policy gates: **[docs/PROTOCOL.md](docs/PROTOCOL.md)**.

### Driving it from a cloud LLM (Gemini, Bedrock, …)

Every protocol method is published as a provider-neutral tool manifest
(`extension/lib/agent-tools.js`, or live via the `describe` method), with
adapters for Gemini function declarations, Bedrock Converse `toolSpec`,
Anthropic tools, and OpenAI-compatible tools. Reference drivers:

```bash
cd agent-server
npm install @google/genai            # Gemini
GEMINI_API_KEY=... TOKEN=<token> TASK="Find the heading on example.com" npm run gemini

npm install @aws-sdk/client-bedrock-runtime   # Bedrock
AWS_REGION=us-east-1 TOKEN=<token> TASK="..." npm run bedrock
```

The full guide — relay hosting, vision/screenshot wiring, prompt advice —
is in **[docs/CLOUD-AGENTS.md](docs/CLOUD-AGENTS.md)**.

## Permissions

By default the extension only has host access to `mail.google.com`. Use the **Grant access to all URLs** button on the options page to enable right-click ingest on any site. You can revoke at any time.

## Project layout

```
extension/
  manifest.json
  background/service_worker.js   # MV3 worker (ingest + agent bridge wiring)
  content/
    gmail.js                     # Gmail extractor (thread + message)
    html-to-markdown.js          # shared HTML → Markdown helper
    picker.js                    # element picker (injected on demand)
    picker.css
    agent-dom.js                 # agent automation: actions + indexed snapshots
  lib/
    backends.js                  # fetch dispatch
    storage.js                   # ingest config + history
    template.js                  # mustache-lite renderer
    inject-page-capture.js       # exported pageCapture() injected via scripting
    agent-protocol.js            # method set, JSON-RPC codec, allowlist, policy
    agent-tools.js               # provider-neutral tool manifest + adapters
    agent-storage.js             # agent config / runtime / activity log
    agent-bridge.js              # connection + policy + action executor
    ui-common.css
  popup/                         # action popup (capture + agent status/stop)
  sidepanel/                     # side panel
  options/                       # options page (backends + agent control)
  icons/icon.svg                 # source SVG (PNGs generated at install time)

docs/
  PROTOCOL.md                    # formal wire-protocol spec (JSON-RPC 2.0)
  CLOUD-AGENTS.md                # using Gemini / Bedrock / other cloud LLMs

agent-server/                    # reference agent server (Node + ws)
  server.js                      # WebSocket server + promise-based browser API
  demo-driver.js                 # scripted autonomous task example
  gemini-driver.js               # Gemini API function-calling driver
  bedrock-driver.js              # Amazon Bedrock Converse toolSpec driver
  package.json

scripts/
  test-template.mjs              # template engine tests
  test-agent-protocol.mjs        # allowlist + policy tests
  run-agent-tests.mjs            # discovers and runs every test-agent-*.mjs file
  agent-test-helpers.mjs         # shared mocks (chrome/WebSocket/fetch), jsdom + fake timers
  test-agent-prop-*.mjs          # property-based tests (fast-check), one per property
  test-agent-*-examples.mjs      # example/edge tests (DOM agent, storage defaults)
```

## Tests

```bash
npm install   # dev deps: fast-check, jsdom
npm test
```

Runs the template-engine tests plus the full agent suite: property-based tests
(protocol codec, allowlist matcher, policy decisions, rate limiting, snapshot
well-formedness, DOM interactions, storage/log transforms) via
[fast-check](https://github.com/dubzzz/fast-check) at 100+ iterations each, and
example/edge tests under [jsdom](https://github.com/jsdom/jsdom). New
`scripts/test-agent-*.mjs` files are discovered automatically by
`run-agent-tests.mjs`.

## License

[MIT](LICENSE) © Yosun Chang
