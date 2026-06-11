// Tool-manifest tests: the provider-neutral manifest covers the executable
// protocol surface, schemas stay within the provider-safe JSON Schema subset,
// and each adapter (Gemini / Bedrock / Anthropic / OpenAI) emits the right
// native shape with names valid for that provider.

import { ok, eq } from "./agent-test-helpers.mjs";
import { METHODS } from "../extension/lib/agent-protocol.js";
import {
  TOOL_DEFINITIONS,
  toolNameForMethod,
  methodForToolName,
  toGeminiFunctionDeclarations,
  toBedrockTools,
  toAnthropicTools,
  toOpenAITools
} from "../extension/lib/agent-tools.js";

// Every protocol method has a manifest entry, and vice versa.
const manifestMethods = new Set(TOOL_DEFINITIONS.map((t) => t.method));
for (const m of METHODS) {
  ok(`manifest covers protocol method "${m}"`, manifestMethods.has(m));
}
for (const m of manifestMethods) {
  ok(`manifest method "${m}" exists in the protocol`, METHODS.has(m));
}

// Name mapping is a bijection over the manifest and round-trips.
const names = TOOL_DEFINITIONS.map((t) => toolNameForMethod(t.method));
eq("tool names are unique", names.length, new Set(names).size);
for (const t of TOOL_DEFINITIONS) {
  const name = toolNameForMethod(t.method);
  ok(`tool name "${name}" is provider-safe ([a-zA-Z0-9_-])`, /^[a-zA-Z0-9_-]+$/.test(name));
  eq(`name "${name}" round-trips to its method`, methodForToolName(name), t.method);
}

// Schemas stay within the subset every provider accepts.
const ALLOWED_KEYS = new Set(["type", "properties", "required", "description", "enum", "items"]);
function checkSchema(label, schema) {
  ok(`${label} is an object schema`, schema && schema.type === "object");
  for (const [prop, sub] of Object.entries(schema.properties || {})) {
    walk(`${label}.${prop}`, sub);
  }
  if (schema.required) {
    for (const r of schema.required) {
      ok(`${label} required "${r}" exists in properties`, r in (schema.properties || {}));
    }
  }
}
function walk(label, node) {
  for (const key of Object.keys(node)) {
    ok(`${label} uses only provider-safe schema keys (${key})`, ALLOWED_KEYS.has(key));
  }
  if (node.properties) for (const [p, s] of Object.entries(node.properties)) walk(`${label}.${p}`, s);
  if (node.items) walk(`${label}[]`, node.items);
}
for (const t of TOOL_DEFINITIONS) {
  checkSchema(`schema for ${t.method}`, t.parameters);
  ok(`description for ${t.method} is non-empty`, typeof t.description === "string" && t.description.length > 10);
}

// Adapter shapes.
const gemini = toGeminiFunctionDeclarations();
eq("gemini adapter emits one declaration per tool", gemini.length, TOOL_DEFINITIONS.length);
ok("gemini declarations carry name/description/parameters",
  gemini.every((d) => d.name && d.description && d.parameters && d.parameters.type === "object"));

const bedrock = toBedrockTools();
eq("bedrock adapter emits one tool per tool", bedrock.length, TOOL_DEFINITIONS.length);
ok("bedrock tools wrap a toolSpec with inputSchema.json",
  bedrock.every((t) => t.toolSpec && t.toolSpec.name && t.toolSpec.inputSchema && t.toolSpec.inputSchema.json));

const anthropic = toAnthropicTools();
ok("anthropic tools carry input_schema",
  anthropic.every((t) => t.name && t.input_schema && t.input_schema.type === "object"));

const openai = toOpenAITools();
ok("openai tools are type:function with nested function",
  openai.every((t) => t.type === "function" && t.function && t.function.name && t.function.parameters));

// The dotted methods specifically must be underscored on the wire.
eq("tabs.list maps to tabs_list", toolNameForMethod("tabs.list"), "tabs_list");
eq("tabs_list maps back to tabs.list", methodForToolName("tabs_list"), "tabs.list");

console.log("\nall test-agent-tools-manifest tests passed");
