// JSON-RPC 2.0 dialect tests: the bridge accepts both wire dialects and
// answers each request in the dialect it arrived in (docs/PROTOCOL.md).
//
//   - A { jsonrpc: "2.0", id, method } request gets a { jsonrpc: "2.0", id,
//     result } success or a { jsonrpc: "2.0", id, error: { code, message } }
//     error with the documented domain code.
//   - A legacy { id, method } request keeps getting the legacy
//     { id, ok, result|error } shape (backward compatibility).
//   - Helper-level: successResponse / errorResponse / rpcError /
//     isJsonRpcRequest round-trip correctly in both dialects.

import { installChromeMock, ok, eq } from "./agent-test-helpers.mjs";
import { AgentBridge } from "../extension/lib/agent-bridge.js";
import {
  RPC_ERROR_CODES,
  isJsonRpcRequest,
  successResponse,
  errorResponse,
  rpcError
} from "../extension/lib/agent-protocol.js";

// ---------------------------------------------------------------------------
// helper-level
// ---------------------------------------------------------------------------

ok("isJsonRpcRequest accepts a 2.0 request", isJsonRpcRequest({ jsonrpc: "2.0", id: 1, method: "ping" }));
ok("isJsonRpcRequest rejects a legacy request", !isJsonRpcRequest({ id: 1, method: "ping" }));
ok("isJsonRpcRequest rejects junk", !isJsonRpcRequest(null) && !isJsonRpcRequest({ jsonrpc: "1.0", method: "x" }));

eq("successResponse legacy shape", successResponse("a", { x: 1 }, false), { id: "a", ok: true, result: { x: 1 } });
eq("successResponse jsonrpc shape", successResponse("a", { x: 1 }, true), { jsonrpc: "2.0", id: "a", result: { x: 1 } });

const legacyErr = errorResponse("b", new Error("boom"), false);
eq("errorResponse legacy ok flag", legacyErr.ok, false);
eq("errorResponse legacy message", legacyErr.error.message, "boom");

const rpcErr = errorResponse("b", rpcError("nope", RPC_ERROR_CODES.POLICY_BLOCKED), true);
eq("errorResponse jsonrpc envelope", { jsonrpc: rpcErr.jsonrpc, id: rpcErr.id }, { jsonrpc: "2.0", id: "b" });
eq("errorResponse jsonrpc carries the code", rpcErr.error.code, RPC_ERROR_CODES.POLICY_BLOCKED);
eq("errorResponse jsonrpc carries the message", rpcErr.error.message, "nope");

const defaultCode = errorResponse("c", new Error("plain"), true);
eq("errorResponse defaults to EXECUTION_FAILED", defaultCode.error.code, RPC_ERROR_CODES.EXECUTION_FAILED);

// ---------------------------------------------------------------------------
// bridge-level: dialect of the response matches the dialect of the request
// ---------------------------------------------------------------------------

const { restore } = installChromeMock();
try {
  const bridge = new AgentBridge();
  bridge.config = {
    token: "",
    observeOnly: false,
    allowEval: true,
    allowlist: ["*"],
    allowAllDomains: true,
    maxActionsPerSecond: 1e9,
    confirmRequired: false
  };
  bridge.controlledTabId = 1;
  bridge.currentHost = async () => "example.com";
  bridge.execute = async () => ({ done: true });

  // JSON-RPC request -> JSON-RPC success.
  const rpcOk = await bridge.handleRequest({ jsonrpc: "2.0", id: 7, method: "ping", params: {} });
  eq("jsonrpc request gets a jsonrpc success", { jsonrpc: rpcOk.jsonrpc, id: rpcOk.id, result: rpcOk.result }, { jsonrpc: "2.0", id: 7, result: { done: true } });
  ok("jsonrpc success has no legacy ok flag", !("ok" in rpcOk));

  // Legacy request -> legacy success.
  const legacyOk = await bridge.handleRequest({ id: "L1", method: "ping", params: {} });
  eq("legacy request keeps the legacy shape", legacyOk, { id: "L1", ok: true, result: { done: true } });

  // Unknown method -> METHOD_NOT_FOUND in jsonrpc, ok:false in legacy.
  const rpcUnknown = await bridge.handleRequest({ jsonrpc: "2.0", id: 8, method: "noSuchMethod" });
  eq("jsonrpc unknown method -> METHOD_NOT_FOUND", rpcUnknown.error.code, RPC_ERROR_CODES.METHOD_NOT_FOUND);
  const legacyUnknown = await bridge.handleRequest({ id: "L2", method: "noSuchMethod" });
  eq("legacy unknown method -> ok:false", legacyUnknown.ok, false);

  // Policy refusal -> POLICY_BLOCKED.
  bridge.config.observeOnly = true;
  const rpcBlocked = await bridge.handleRequest({ jsonrpc: "2.0", id: 9, method: "click", params: { ref: 1 } });
  eq("jsonrpc observe-only refusal -> POLICY_BLOCKED", rpcBlocked.error.code, RPC_ERROR_CODES.POLICY_BLOCKED);
  bridge.config.observeOnly = false;

  // Execution failure -> EXECUTION_FAILED.
  bridge.execute = async () => { throw new Error("dom exploded"); };
  const rpcFail = await bridge.handleRequest({ jsonrpc: "2.0", id: 10, method: "ping" });
  eq("jsonrpc execution failure -> EXECUTION_FAILED", rpcFail.error.code, RPC_ERROR_CODES.EXECUTION_FAILED);
  eq("jsonrpc execution failure carries the message", rpcFail.error.message, "dom exploded");

  // Bad per-message token -> AUTH_FAILED.
  bridge.config.token = "secret";
  const rpcBadToken = await bridge.handleRequest({ jsonrpc: "2.0", id: 11, method: "ping", token: "wrong" });
  eq("jsonrpc bad token -> AUTH_FAILED", rpcBadToken.error.code, RPC_ERROR_CODES.AUTH_FAILED);
} finally {
  restore();
}

console.log("\nall test-agent-jsonrpc tests passed");
