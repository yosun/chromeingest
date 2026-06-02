# Chrome Ingest

A Manifest V3 Chrome extension that captures content from the active page and sends it to any backend you configure (webhooks, internal APIs, Slack, Discord, Notion, Raindrop, Zapier, etc.). Built for the cases where copy/paste is painful: Gmail threads, infinite-scroll feeds, hard-to-select page regions.

## Features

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
- **Workflow surfaces**
  - Action popup, side panel, options page, context menu, keyboard shortcuts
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

Customize in `chrome://extensions/shortcuts`.

## Permissions

By default the extension only has host access to `mail.google.com`. Use the **Grant access to all URLs** button on the options page to enable right-click ingest on any site. You can revoke at any time.

## Project layout

```
extension/
  manifest.json
  background/service_worker.js   # MV3 worker
  content/
    gmail.js                     # Gmail extractor (thread + message)
    html-to-markdown.js          # shared HTML → Markdown helper
    picker.js                    # element picker (injected on demand)
    picker.css
  lib/
    backends.js                  # fetch dispatch
    storage.js                   # config + history
    template.js                  # mustache-lite renderer
    inject-page-capture.js       # exported pageCapture() injected via scripting
    ui-common.css
  popup/                         # action popup
  sidepanel/                     # side panel
  options/                       # options page
  icons/icon.svg                 # source SVG (PNGs generated at install time)
```
