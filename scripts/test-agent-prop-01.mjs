// Feature: agent-browsing, Property 1: Protocol round-trip
//
// Property 1: Protocol round-trip
// Validates: Requirements 6.1, 6.2, 6.4
//
// For any valid protocol message (request, response, event, or hello with
// JSON-serializable params/result/data), encoding the message to text and then
// decoding that text produces a message deep-equal to the original.
//
// Runs its assertions on import (throws on failure) so the discovery runner
// `scripts/run-agent-tests.mjs` picks it up automatically.

import fc from "fast-check";
import { encodeMessage, decodeMessage, PROTOCOL_VERSION, METHODS } from "../extension/lib/agent-protocol.js";
import { ok } from "./agent-test-helpers.mjs";

// JSON round-trips IEEE-754 doubles exactly, but JSON.stringify(-0) === "0",
// so a generated -0 would decode to 0 and break deep equality. Normalize -0 to
// 0 recursively in generated JSON-safe values so the original and the decoded
// message remain genuinely comparable.
function normalizeMinusZero(value) {
  if (typeof value === "number") return Object.is(value, -0) ? 0 : value;
  if (Array.isArray(value)) return value.map(normalizeMinusZero);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value)) out[key] = normalizeMinusZero(value[key]);
    return out;
  }
  return value;
}

// A JSON-serializable value generator (objects, arrays, strings, numbers,
// booleans, null), normalized so it survives an encode -> decode round-trip.
const jsonSafe = fc.jsonValue().map(normalizeMinusZero);

// Request/response ids are strings or numbers on the wire.
const idArb = fc.oneof(fc.string(), fc.integer());

// Methods: a mix of real supported methods and arbitrary strings (the codec is
// agnostic to method validity).
const methodArb = fc.oneof(fc.constantFrom(...METHODS), fc.string());

// request:  { id, method, params?, token? }
const requestArb = fc.record(
  { id: idArb, method: methodArb, params: jsonSafe, token: fc.string() },
  { requiredKeys: ["id", "method"] }
);

// response (success): { id, ok: true, result }
const responseOkArb = fc.record(
  { id: idArb, ok: fc.constant(true), result: jsonSafe },
  { requiredKeys: ["id", "ok"] }
);

// response (error): { id, ok: false, error: { message, name?, stack? } }
const responseErrArb = fc.record(
  {
    id: idArb,
    ok: fc.constant(false),
    error: fc.record(
      { message: fc.string(), name: fc.string(), stack: fc.string() },
      { requiredKeys: ["message"] }
    )
  },
  { requiredKeys: ["id", "ok", "error"] }
);

// event: { type: "event", event, data }
const eventArb = fc.record(
  { type: fc.constant("event"), event: fc.string(), data: jsonSafe },
  { requiredKeys: ["type", "event"] }
);

// hello: { type: "hello", protocol, token?, capabilities }
const helloArb = fc.record(
  {
    type: fc.constant("hello"),
    protocol: fc.oneof(fc.constant(PROTOCOL_VERSION), fc.string()),
    token: fc.string(),
    capabilities: jsonSafe
  },
  { requiredKeys: ["type", "protocol", "capabilities"] }
);

const messageArb = fc.oneof(requestArb, responseOkArb, responseErrArb, eventArb, helloArb);

// Deep equality via canonical JSON: for protocol messages (pure JSON data) two
// messages are equivalent exactly when their JSON encodings match, and key
// order is preserved through stringify -> parse -> stringify.
function deepEqualJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

fc.assert(
  fc.property(messageArb, (message) => {
    const decoded = decodeMessage(encodeMessage(message));
    return deepEqualJson(decoded, message);
  }),
  { numRuns: 100 }
);

ok("Property 1: protocol round-trip (encode then decode is deep-equal)", true);
