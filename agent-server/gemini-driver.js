#!/usr/bin/env node
// Gemini-driven browsing agent.
//
// Connects the Chrome Ingest extension (via server.js) to the Gemini API:
// the protocol's tool manifest is exposed to Gemini as function declarations,
// Gemini picks the next browser action, the extension executes it, and the
// result is fed back as a function response — looping until Gemini answers in
// plain text. Screenshots are attached as inline images so vision works.
//
// Setup:
//   npm install @google/genai          # optional dep, only for this driver
//   GEMINI_API_KEY=... TOKEN=yourtoken TASK="Find the heading on example.com" node gemini-driver.js
//
// Env:
//   GEMINI_API_KEY  required
//   GEMINI_MODEL    default "gemini-2.5-flash"
//   TASK            the instruction given to the model
//   MAX_STEPS       safety cap on tool-call rounds (default 25)

import { onConnect } from "./server.js";
import {
  TOOL_DEFINITIONS,
  toGeminiFunctionDeclarations,
  methodForToolName
} from "../extension/lib/agent-tools.js";

const MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const TASK = process.env.TASK || "Go to https://example.com and tell me the page's main heading.";
const MAX_STEPS = Number(process.env.MAX_STEPS || 25);

const SYSTEM = `You are a web-browsing agent controlling a real Chrome tab through function calls.
Rules:
- Call snapshot first to see the page; refer to elements by their numeric ref.
- After any action that changes the page (click, type, navigate), take a fresh snapshot before acting again.
- Only visit hosts the user has allowlisted; blocked actions return an error explaining why.
- When the task is complete, reply in plain text with the answer instead of calling a function.`;

// Pull a screenshot data URL out of a tool result so it can be attached as an
// inline image part (and keep the JSON response small).
function splitImage(result) {
  if (result && typeof result.dataUrl === "string" && result.dataUrl.startsWith("data:image/")) {
    const [, meta, base64] = result.dataUrl.match(/^data:(image\/[a-z]+);base64,(.*)$/s) || [];
    if (base64) {
      return {
        result: { ...result, dataUrl: `(attached image, ${result.dataUrl.length} chars)` },
        image: { mimeType: meta, data: base64 }
      };
    }
  }
  return { result, image: null };
}

onConnect(async (browser) => {
  let GoogleGenAI;
  try {
    ({ GoogleGenAI } = await import("@google/genai"));
  } catch {
    console.error("[gemini] @google/genai is not installed. Run: npm install @google/genai");
    process.exit(1);
  }
  if (!process.env.GEMINI_API_KEY) {
    console.error("[gemini] GEMINI_API_KEY is not set");
    process.exit(1);
  }

  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const tools = [{ functionDeclarations: toGeminiFunctionDeclarations(TOOL_DEFINITIONS) }];

  console.log(`\n[gemini] extension connected — task: ${TASK}\n`);
  const contents = [{ role: "user", parts: [{ text: TASK }] }];

  for (let step = 0; step < MAX_STEPS; step++) {
    const response = await ai.models.generateContent({
      model: MODEL,
      contents,
      config: { tools, systemInstruction: SYSTEM }
    });

    const calls = response.functionCalls || [];
    if (!calls.length) {
      console.log("\n[gemini] final answer:\n" + (response.text || "(no text)"));
      return;
    }

    contents.push({ role: "model", parts: calls.map((c) => ({ functionCall: c })) });

    const parts = [];
    for (const call of calls) {
      const method = methodForToolName(call.name);
      console.log(`[gemini] -> ${method} ${JSON.stringify(call.args || {})}`);
      let outcome;
      try {
        outcome = await browser.call(method, call.args || {});
      } catch (e) {
        outcome = { error: e.message };
      }
      const { result, image } = splitImage(outcome);
      parts.push({ functionResponse: { name: call.name, response: { result } } });
      if (image) parts.push({ inlineData: image });
    }
    contents.push({ role: "user", parts });
  }
  console.error(`[gemini] stopped after ${MAX_STEPS} steps without a final answer`);
});

console.log("[gemini-driver] waiting for the extension to connect…");
