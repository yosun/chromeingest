#!/usr/bin/env node
// Amazon Bedrock-driven browsing agent (Converse API).
//
// Connects the Chrome Ingest extension (via server.js) to a model hosted on
// Amazon Bedrock: the protocol's tool manifest is exposed via the Converse
// toolConfig (toolSpec), the model picks the next browser action as a toolUse
// block, the extension executes it, and the result goes back as a toolResult
// block — looping until the model answers in plain text. Screenshots are
// attached as image blocks so vision-capable models can see the page.
//
// Setup:
//   npm install @aws-sdk/client-bedrock-runtime    # optional dep, only for this driver
//   # AWS credentials via the usual chain (env vars, ~/.aws, SSO, IMDS)
//   AWS_REGION=us-east-1 TOKEN=yourtoken TASK="..." node bedrock-driver.js
//
// Env:
//   AWS_REGION       required (or AWS_DEFAULT_REGION)
//   BEDROCK_MODEL_ID default "anthropic.claude-haiku-4-5" (any Converse
//                    tool-use-capable model works, e.g. amazon.nova-pro-v1:0)
//   TASK             the instruction given to the model
//   MAX_STEPS        safety cap on tool-call rounds (default 25)

import { onConnect } from "./server.js";
import {
  TOOL_DEFINITIONS,
  toBedrockTools,
  methodForToolName
} from "../extension/lib/agent-tools.js";

const MODEL_ID = process.env.BEDROCK_MODEL_ID || "anthropic.claude-haiku-4-5";
const TASK = process.env.TASK || "Go to https://example.com and tell me the page's main heading.";
const MAX_STEPS = Number(process.env.MAX_STEPS || 25);

const SYSTEM = `You are a web-browsing agent controlling a real Chrome tab through tools.
Rules:
- Call snapshot first to see the page; refer to elements by their numeric ref.
- After any action that changes the page (click, type, navigate), take a fresh snapshot before acting again.
- Only visit hosts the user has allowlisted; blocked actions return an error explaining why.
- When the task is complete, reply in plain text with the answer instead of using a tool.`;

// Pull a screenshot data URL out of a tool result and convert it to a
// Converse image block (raw bytes) so vision models can see the page.
function splitImage(result) {
  if (result && typeof result.dataUrl === "string" && result.dataUrl.startsWith("data:image/")) {
    const [, format, base64] = result.dataUrl.match(/^data:image\/([a-z]+);base64,(.*)$/s) || [];
    if (base64) {
      return {
        result: { ...result, dataUrl: `(attached image, ${result.dataUrl.length} chars)` },
        image: { format: format === "jpg" ? "jpeg" : format, source: { bytes: Buffer.from(base64, "base64") } }
      };
    }
  }
  return { result, image: null };
}

onConnect(async (browser) => {
  let BedrockRuntimeClient, ConverseCommand;
  try {
    ({ BedrockRuntimeClient, ConverseCommand } = await import("@aws-sdk/client-bedrock-runtime"));
  } catch {
    console.error("[bedrock] @aws-sdk/client-bedrock-runtime is not installed. Run: npm install @aws-sdk/client-bedrock-runtime");
    process.exit(1);
  }

  const client = new BedrockRuntimeClient({});
  const toolConfig = { tools: toBedrockTools(TOOL_DEFINITIONS) };

  console.log(`\n[bedrock] extension connected — task: ${TASK}\n`);
  const messages = [{ role: "user", content: [{ text: TASK }] }];

  for (let step = 0; step < MAX_STEPS; step++) {
    const response = await client.send(new ConverseCommand({
      modelId: MODEL_ID,
      system: [{ text: SYSTEM }],
      messages,
      toolConfig
    }));

    const output = response.output?.message;
    if (!output) throw new Error("Bedrock returned no message");
    messages.push(output);

    if (response.stopReason !== "tool_use") {
      const text = (output.content || []).filter((b) => b.text).map((b) => b.text).join("\n");
      console.log("\n[bedrock] final answer:\n" + (text || "(no text)"));
      return;
    }

    const resultBlocks = [];
    for (const block of output.content || []) {
      if (!block.toolUse) continue;
      const { toolUseId, name, input } = block.toolUse;
      const method = methodForToolName(name);
      console.log(`[bedrock] -> ${method} ${JSON.stringify(input || {})}`);
      try {
        const outcome = await browser.call(method, input || {});
        const { result, image } = splitImage(outcome);
        const content = [{ json: { result } }];
        if (image) content.push({ image });
        resultBlocks.push({ toolResult: { toolUseId, content } });
      } catch (e) {
        resultBlocks.push({ toolResult: { toolUseId, content: [{ text: e.message }], status: "error" } });
      }
    }
    messages.push({ role: "user", content: resultBlocks });
  }
  console.error(`[bedrock] stopped after ${MAX_STEPS} steps without a final answer`);
});

console.log("[bedrock-driver] waiting for the extension to connect…");
