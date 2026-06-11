# Driving the browser from cloud-hosted agents (Gemini, Bedrock, …)

The extension speaks a small JSON-RPC protocol ([PROTOCOL.md](PROTOCOL.md))
whose methods are also published as a **provider-neutral tool manifest**
(`extension/lib/agent-tools.js`, or at runtime via the `describe` method).
That makes wiring a cloud LLM in a three-step recipe:

1. Run a relay your browser can reach (the reference `agent-server/` works
   as-is) and connect the extension to it.
2. Declare the manifest to your model in its native function-calling format
   (adapters provided for Gemini, Bedrock Converse, Anthropic, OpenAI).
3. Loop: model emits a tool call → relay forwards it to the extension →
   result (JSON and/or screenshot) goes back to the model — until the model
   answers in plain text.

The extension enforces all safety policy locally (allowlist, observe-only,
eval gate, rate limit, confirmations), so a confused or hostile model cannot
exceed what the user configured.

```
┌────────────┐  function call   ┌──────────────┐  JSON-RPC (WS)  ┌────────────┐
│  Gemini /  │ ───────────────▶ │  your relay  │ ──────────────▶ │  extension │
│  Bedrock   │ ◀─────────────── │ (agent-server)│ ◀────────────── │  (policy)  │
└────────────┘  tool result     └──────────────┘    response     └────────────┘
```

## Prerequisites (one-time)

1. `cd agent-server && npm install`
2. Generate a token: `openssl rand -hex 16`
3. Extension options → **AI Agent browser control**: endpoint
   `ws://localhost:8787`, paste the token, add the hosts the agent may visit
   to the allowlist, and turn **Observe-only off** when you want it to click.
4. Click **Connect** (or enable auto-connect on startup).

If your relay runs in the cloud rather than on localhost, use `wss://` behind
TLS and keep token auth on — the token is a bearer credential.

## Gemini API

Reference driver: [`agent-server/gemini-driver.js`](../agent-server/gemini-driver.js)

```bash
cd agent-server
npm install @google/genai
GEMINI_API_KEY=... TOKEN=<token> TASK="Find the main heading on example.com" npm run gemini
```

The driver is ~100 lines; the core is:

```js
import { GoogleGenAI } from "@google/genai";
import { toGeminiFunctionDeclarations, methodForToolName } from "../extension/lib/agent-tools.js";
import { onConnect } from "./server.js";

onConnect(async (browser) => {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const tools = [{ functionDeclarations: toGeminiFunctionDeclarations() }];
  const contents = [{ role: "user", parts: [{ text: TASK }] }];

  while (true) {
    const res = await ai.models.generateContent({ model: "gemini-2.5-flash", contents, config: { tools } });
    const calls = res.functionCalls || [];
    if (!calls.length) return console.log(res.text);          // done

    contents.push({ role: "model", parts: calls.map((c) => ({ functionCall: c })) });
    const parts = [];
    for (const call of calls) {
      const result = await browser.call(methodForToolName(call.name), call.args || {})
        .catch((e) => ({ error: e.message }));               // feed policy errors back
      parts.push({ functionResponse: { name: call.name, response: { result } } });
    }
    contents.push({ role: "user", parts });
  }
});
```

**Vision:** call `screenshot { marks: true }` and attach the image as an
`inlineData` part next to the function response (the reference driver does
this automatically). The numbered marks correspond to snapshot refs, so the
model can answer "click 12".

## Amazon Bedrock (Converse API)

Reference driver: [`agent-server/bedrock-driver.js`](../agent-server/bedrock-driver.js)

```bash
cd agent-server
npm install @aws-sdk/client-bedrock-runtime
AWS_REGION=us-east-1 TOKEN=<token> TASK="..." npm run bedrock
# pick any tool-capable model: BEDROCK_MODEL_ID=anthropic.claude-haiku-4-5 (default),
# amazon.nova-pro-v1:0, etc. AWS credentials come from the standard chain.
```

Core loop with the Converse API's `toolSpec` format:

```js
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { toBedrockTools, methodForToolName } from "../extension/lib/agent-tools.js";

const client = new BedrockRuntimeClient({});
const toolConfig = { tools: toBedrockTools() };   // [{ toolSpec: { name, description, inputSchema: { json } } }]
const messages = [{ role: "user", content: [{ text: TASK }] }];

while (true) {
  const res = await client.send(new ConverseCommand({ modelId: MODEL_ID, system: [{ text: SYSTEM }], messages, toolConfig }));
  messages.push(res.output.message);
  if (res.stopReason !== "tool_use") break;                  // final text answer

  const results = [];
  for (const block of res.output.message.content) {
    if (!block.toolUse) continue;
    const { toolUseId, name, input } = block.toolUse;
    try {
      const result = await browser.call(methodForToolName(name), input || {});
      results.push({ toolResult: { toolUseId, content: [{ json: { result } }] } });
    } catch (e) {
      results.push({ toolResult: { toolUseId, content: [{ text: e.message }], status: "error" } });
    }
  }
  messages.push({ role: "user", content: results });
}
```

**Vision:** Converse accepts raw image bytes —
`{ image: { format: "jpeg", source: { bytes } } }` inside the `toolResult`
content (the reference driver converts the screenshot data URL for you).

## Anthropic / OpenAI-compatible APIs

The same manifest adapts to both:

- `toAnthropicTools()` → the Messages API `tools` array
  (`{ name, description, input_schema }`); execute `tool_use` blocks and
  reply with `tool_result` blocks.
- `toOpenAITools()` → chat-completions `tools`
  (`{ type: "function", function: { name, description, parameters } }`);
  execute `tool_calls` and reply with `role: "tool"` messages. Note OpenAI
  delivers `arguments` as a JSON **string** — `JSON.parse` it first.

## Hosting the relay in the cloud

The reference server is intentionally minimal. For production:

- **TLS + token**: serve `wss://`, set a long random `TOKEN`, rotate it like
  any bearer credential. The reference server compares tokens in constant
  time and warns when run without one.
- **The extension dials out**, so no inbound connectivity to the user's
  machine is needed — the relay just needs a public WS endpoint. The
  long-poll transport exists for networks where WebSockets are blocked:
  implement `GET` (return one queued request or 204) and `POST` (receive the
  response) per [PROTOCOL.md](PROTOCOL.md) §1.
- **One extension per relay session**: a second extension connection replaces
  the first in the reference server. Add multiplexing yourself if you need a
  fleet.
- **Budget the loop**: cap tool-call rounds (the drivers default to 25), cap
  per-call timeouts (the extension clamps waits to 30 s), and surface policy
  errors to the model — they are written to be actionable.

## Writing prompts for browsing agents

The drivers ship a system prompt with the rules that matter in practice:

- take a `snapshot` before acting, and a fresh one after anything mutates the page;
- target elements by `ref`, not invented CSS selectors;
- treat `Blocked: …` errors as policy feedback, not transient failures;
- finish with a plain-text answer instead of another tool call.

For vision models, prefer `screenshot { marks: true }` + `snapshot` together:
the marks give grounding, the snapshot gives the ref → element mapping.
