// Send captured payloads to a configured backend.

import { renderTemplate } from "./template.js";

function buildAuthHeaders(auth) {
  if (!auth || auth.type === "none" || !auth.type) return {};
  if (auth.type === "bearer" && auth.token) {
    return { Authorization: `Bearer ${auth.token}` };
  }
  if (auth.type === "basic" && (auth.username || auth.password)) {
    const encoded = btoa(`${auth.username ?? ""}:${auth.password ?? ""}`);
    return { Authorization: `Basic ${encoded}` };
  }
  if (auth.type === "header" && auth.headerName) {
    return { [auth.headerName]: auth.headerValue ?? "" };
  }
  return {};
}

export async function sendToBackend(backend, capture) {
  if (!backend) throw new Error("No backend configured");
  if (!backend.url) throw new Error(`Backend "${backend.name}" has no URL`);

  const ctx = {
    ...capture,
    capturedAt: capture.capturedAt ?? new Date().toISOString()
  };

  const rendered = renderTemplate(backend.bodyTemplate ?? "{{json:payload}}", ctx);
  const isJson = (backend.contentType ?? "application/json").includes("json");
  const body = typeof rendered === "string" ? rendered : JSON.stringify(rendered);

  const headers = {
    "Content-Type": backend.contentType || "application/json",
    ...(backend.headers || {}),
    ...buildAuthHeaders(backend.auth)
  };

  const method = (backend.method || "POST").toUpperCase();
  const init = { method, headers };
  if (method !== "GET" && method !== "HEAD") {
    init.body = isJson ? body : body;
  }

  const started = Date.now();
  let response, responseText, ok = false, status = 0;
  try {
    response = await fetch(backend.url, init);
    status = response.status;
    ok = response.ok;
    responseText = await response.text();
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: String(err && err.message ? err.message : err),
      durationMs: Date.now() - started,
      requestBody: body,
      requestHeaders: headers,
      responseText: ""
    };
  }

  return {
    ok,
    status,
    durationMs: Date.now() - started,
    requestBody: body,
    requestHeaders: headers,
    responseText: responseText.slice(0, 8000)
  };
}
