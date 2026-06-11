const $ = (s) => document.querySelector(s);
let cfg = null;
let activeId = null;

function send(msg) { return new Promise((r) => chrome.runtime.sendMessage(msg, r)); }
function uid() { return Math.random().toString(36).slice(2, 10); }

const PRESETS = {
  custom: {
    name: "Custom backend",
    method: "POST",
    contentType: "application/json",
    headers: {},
    auth: { type: "none" },
    bodyTemplate: '{\n  "url": "{{url}}",\n  "title": "{{title}}",\n  "kind": "{{kind}}",\n  "text": "{{text}}",\n  "markdown": "{{markdown}}",\n  "meta": "{{json:meta}}",\n  "payload": "{{json:payload}}"\n}'
  },
  webhook_slack: {
    name: "Slack webhook",
    method: "POST",
    contentType: "application/json",
    headers: {},
    auth: { type: "none" },
    bodyTemplate: '{\n  "text": "*{{title}}*\\n{{url}}\\n\\n{{text}}"\n}'
  },
  webhook_discord: {
    name: "Discord webhook",
    method: "POST",
    contentType: "application/json",
    headers: {},
    auth: { type: "none" },
    bodyTemplate: '{\n  "content": "**{{title}}**\\n{{url}}\\n\\n{{text}}"\n}'
  },
  notion: {
    name: "Notion (custom proxy)",
    method: "POST",
    contentType: "application/json",
    headers: { "Notion-Version": "2022-06-28" },
    auth: { type: "bearer", token: "" },
    bodyTemplate: '{\n  "parent": { "database_id": "REPLACE_ME" },\n  "properties": {\n    "Name": { "title": [{ "text": { "content": "{{title}}" } }] },\n    "URL": { "url": "{{url}}" }\n  },\n  "children": [\n    { "object": "block", "type": "paragraph", "paragraph": { "rich_text": [{ "type": "text", "text": { "content": "{{text}}" } }] } }\n  ]\n}'
  },
  raindrop: {
    name: "Raindrop.io",
    url: "https://api.raindrop.io/rest/v1/raindrop",
    method: "POST",
    contentType: "application/json",
    headers: {},
    auth: { type: "bearer", token: "" },
    bodyTemplate: '{\n  "link": "{{url}}",\n  "title": "{{title}}",\n  "excerpt": "{{text}}"\n}'
  },
  zapier: {
    name: "Zapier catch hook",
    method: "POST",
    contentType: "application/json",
    headers: {},
    auth: { type: "none" },
    bodyTemplate: '{{json:capture}}'
  }
};

async function load() {
  const { config } = await send({ type: "config:get" });
  cfg = config;
  if (!activeId) activeId = cfg.defaultBackendId || cfg.backends[0]?.id;
  renderList();
  renderEditor();
  renderSettings();
  await refreshAllUrlsStatus();
}

function renderList() {
  const list = $("#backends-list");
  list.innerHTML = "";
  for (const b of cfg.backends) {
    const item = document.createElement("div");
    item.className = "backend-item" + (b.id === activeId ? " active" : "");
    item.innerHTML = `<strong>${escapeHtml(b.name)}</strong><small>${escapeHtml(b.url || "(no url)")}</small>`;
    item.addEventListener("click", () => { activeId = b.id; renderList(); renderEditor(); });
    list.appendChild(item);
  }

  const ds = $("#default-backend");
  ds.innerHTML = "";
  for (const b of cfg.backends) {
    const o = document.createElement("option");
    o.value = b.id; o.textContent = b.name;
    if (b.id === cfg.defaultBackendId) o.selected = true;
    ds.appendChild(o);
  }
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function renderEditor() {
  const ed = $("#editor");
  const b = cfg.backends.find((x) => x.id === activeId);
  if (!b) { ed.innerHTML = '<div class="muted">No backend selected.</div>'; return; }

  const headersRows = Object.entries(b.headers || {}).map(([k, v]) => headerRow(k, v)).join("") || headerRow("", "");

  ed.innerHTML = `
    <div class="field row">
      <div style="flex:2;">
        <label>Name</label>
        <input id="f-name" value="${escapeHtml(b.name)}" />
      </div>
      <div style="flex:0 0 130px;">
        <label>Preset</label>
        <select id="f-preset">
          <option value="">— Apply preset —</option>
          ${Object.entries(PRESETS).map(([k, p]) => `<option value="${k}">${escapeHtml(p.name)}</option>`).join("")}
        </select>
      </div>
    </div>

    <div class="field row">
      <div style="flex:0 0 110px;">
        <label>Method</label>
        <select id="f-method">
          ${["POST","PUT","PATCH","GET","DELETE"].map((m) => `<option ${m===b.method?"selected":""}>${m}</option>`).join("")}
        </select>
      </div>
      <div style="flex:1;">
        <label>URL</label>
        <input id="f-url" value="${escapeHtml(b.url || "")}" placeholder="https://example.com/ingest" />
      </div>
    </div>

    <div class="field">
      <label>Content-Type</label>
      <input id="f-ct" value="${escapeHtml(b.contentType || "application/json")}" />
    </div>

    <div class="field">
      <label>Auth</label>
      <div class="row">
        <select id="f-auth-type" style="flex: 0 0 140px;">
          ${["none","bearer","basic","header"].map((t) => `<option ${(b.auth?.type || "none") === t ? "selected" : ""}>${t}</option>`).join("")}
        </select>
        <div id="auth-fields" style="flex:1;"></div>
      </div>
    </div>

    <div class="field">
      <label>Headers</label>
      <div id="headers" class="headers-rows">${headersRows}</div>
      <button class="secondary" id="add-header" type="button" style="margin-top:6px;">+ Add header</button>
    </div>

    <div class="field">
      <label>Body template</label>
      <textarea id="f-body" rows="14">${escapeHtml(b.bodyTemplate || "")}</textarea>
    </div>

    <div class="toolbar">
      <button id="save">Save</button>
      <button class="secondary" id="duplicate">Duplicate</button>
      <button class="secondary" id="test">Send test</button>
      <button class="danger" id="delete" ${cfg.backends.length <= 1 ? "disabled" : ""}>Delete</button>
      <span id="save-status" class="muted"></span>
    </div>
    <div id="test-result" class="test-result" hidden></div>
  `;

  renderAuthFields(b.auth || { type: "none" });

  $("#f-auth-type").addEventListener("change", (e) => {
    renderAuthFields({ type: e.target.value });
  });
  $("#add-header").addEventListener("click", () => {
    $("#headers").insertAdjacentHTML("beforeend", headerRow("", ""));
    bindHeaderRowEvents();
  });
  bindHeaderRowEvents();

  $("#f-preset").addEventListener("change", (e) => {
    const p = PRESETS[e.target.value];
    if (!p) return;
    if (!confirm("Apply preset? This will overwrite the current backend's fields.")) return;
    Object.assign(b, JSON.parse(JSON.stringify(p)));
    if (!b.url) b.url = p.url || "";
    renderEditor();
  });

  $("#save").addEventListener("click", saveCurrent);
  $("#duplicate").addEventListener("click", () => {
    const copy = JSON.parse(JSON.stringify(b));
    copy.id = uid();
    copy.name = b.name + " (copy)";
    cfg.backends.push(copy);
    activeId = copy.id;
    persistAndReload();
  });
  $("#test").addEventListener("click", testCurrent);
  $("#delete").addEventListener("click", deleteCurrent);
}

function headerRow(k, v) {
  return `<div class="headers-row">
    <input class="hk" placeholder="Header" value="${escapeHtml(k)}" />
    <input class="hv" placeholder="Value" value="${escapeHtml(v)}" />
    <button class="secondary hr-del" type="button">×</button>
  </div>`;
}

function bindHeaderRowEvents() {
  document.querySelectorAll(".hr-del").forEach((b) => {
    b.onclick = () => b.closest(".headers-row").remove();
  });
}

function renderAuthFields(auth) {
  const wrap = $("#auth-fields");
  if (!wrap) return;
  if (auth.type === "bearer") {
    wrap.innerHTML = `<input id="a-token" placeholder="Bearer token" value="${escapeHtml(auth.token || "")}" />`;
  } else if (auth.type === "basic") {
    wrap.innerHTML = `<div class="row">
      <input id="a-user" placeholder="Username" value="${escapeHtml(auth.username || "")}" />
      <input id="a-pass" placeholder="Password" type="password" value="${escapeHtml(auth.password || "")}" />
    </div>`;
  } else if (auth.type === "header") {
    wrap.innerHTML = `<div class="row">
      <input id="a-h-name" placeholder="Header name (e.g. X-API-Key)" value="${escapeHtml(auth.headerName || "")}" />
      <input id="a-h-val" placeholder="Header value" value="${escapeHtml(auth.headerValue || "")}" />
    </div>`;
  } else {
    wrap.innerHTML = '<div class="muted">No auth</div>';
  }
}

function readCurrentForm() {
  const b = cfg.backends.find((x) => x.id === activeId);
  if (!b) return null;
  b.name = $("#f-name").value.trim() || "Untitled";
  b.method = $("#f-method").value;
  b.url = $("#f-url").value.trim();
  b.contentType = $("#f-ct").value.trim() || "application/json";
  b.bodyTemplate = $("#f-body").value;
  const headers = {};
  document.querySelectorAll(".headers-row").forEach((row) => {
    const k = row.querySelector(".hk").value.trim();
    const v = row.querySelector(".hv").value;
    if (k) headers[k] = v;
  });
  b.headers = headers;
  const at = $("#f-auth-type").value;
  if (at === "bearer") b.auth = { type: "bearer", token: $("#a-token")?.value || "" };
  else if (at === "basic") b.auth = { type: "basic", username: $("#a-user")?.value || "", password: $("#a-pass")?.value || "" };
  else if (at === "header") b.auth = { type: "header", headerName: $("#a-h-name")?.value || "", headerValue: $("#a-h-val")?.value || "" };
  else b.auth = { type: "none" };
  return b;
}

async function saveCurrent() {
  readCurrentForm();
  await persist();
  $("#save-status").textContent = "Saved.";
  setTimeout(() => $("#save-status").textContent = "", 1500);
}

async function persist() {
  await send({ type: "config:set", partial: { backends: cfg.backends, defaultBackendId: cfg.defaultBackendId } });
}

async function persistAndReload() {
  await persist();
  await load();
}

async function testCurrent() {
  const b = readCurrentForm();
  if (!b) return;
  $("#test-result").hidden = false;
  $("#test-result").textContent = "Sending test…";
  const res = await send({ type: "capture:test-backend", backend: b });
  if (!res?.ok) { $("#test-result").textContent = "Error: " + (res?.error || "?"); return; }
  const r = res.result;
  $("#test-result").textContent =
    `HTTP ${r.status} (${r.durationMs}ms)\n` +
    `OK: ${r.ok}\n` +
    (r.error ? `Error: ${r.error}\n` : "") +
    `\n--- Request body ---\n${r.requestBody}\n\n--- Response ---\n${r.responseText}`;
}

async function deleteCurrent() {
  if (cfg.backends.length <= 1) return;
  if (!confirm("Delete this backend?")) return;
  cfg.backends = cfg.backends.filter((b) => b.id !== activeId);
  if (cfg.defaultBackendId === activeId) cfg.defaultBackendId = cfg.backends[0].id;
  activeId = cfg.backends[0].id;
  await persistAndReload();
}

function renderSettings() {
  $("#auto-send").checked = cfg.settings.autoSendFromContextMenu;
  $("#show-notifications").checked = cfg.settings.showNotifications;
  $("#history-limit").value = cfg.settings.historyLimit ?? 200;
  $("#default-backend").value = cfg.defaultBackendId;
}

async function refreshAllUrlsStatus() {
  const has = await chrome.permissions.contains({ origins: ["<all_urls>"] });
  $("#all-urls-status").textContent = has ? "✓ Granted" : "Not granted";
}

document.addEventListener("DOMContentLoaded", () => {
  load();

  $("#add-backend").addEventListener("click", () => {
    const id = uid();
    cfg.backends.push({
      id,
      name: "New backend",
      url: "",
      method: "POST",
      contentType: "application/json",
      headers: {},
      auth: { type: "none" },
      bodyTemplate: PRESETS.custom.bodyTemplate
    });
    activeId = id;
    persistAndReload();
  });

  $("#reset-config").addEventListener("click", async () => {
    if (!confirm("Reset all backends and settings to defaults?")) return;
    await send({ type: "config:reset" });
    activeId = null;
    await load();
  });

  $("#save-settings").addEventListener("click", async () => {
    cfg.settings.autoSendFromContextMenu = $("#auto-send").checked;
    cfg.settings.showNotifications = $("#show-notifications").checked;
    cfg.settings.historyLimit = parseInt($("#history-limit").value, 10) || 200;
    cfg.defaultBackendId = $("#default-backend").value;
    await send({ type: "config:set", partial: { settings: cfg.settings, defaultBackendId: cfg.defaultBackendId } });
    $("#settings-saved").textContent = "Saved.";
    setTimeout(() => $("#settings-saved").textContent = "", 1500);
  });

  $("#grant-all").addEventListener("click", async () => {
    const res = await send({ type: "permissions:requestAllUrls" });
    await refreshAllUrlsStatus();
    if (!res?.granted) alert("Permission was not granted.");
  });
});

// ===================== AI Agent browser control =====================

let agentCfg = null;
let pendingToken = "__SET__"; // "__SET__" = unchanged

function agStatusPill(status) {
  const el = $("#ag-status");
  if (!el) return;
  el.textContent = status;
  el.className = "pill" + (status === "connected" ? " ok" : status === "error" ? " fail" : "");
}

async function loadAgent() {
  const res = await send({ type: "agent:get" });
  if (!res?.ok) return;
  agentCfg = res.config;
  pendingToken = "__SET__";
  $("#ag-transport").value = agentCfg.transport || "websocket";
  $("#ag-endpoint").value = agentCfg.endpoint || "";
  $("#ag-token").value = agentCfg.token === "__SET__" ? "" : "";
  $("#ag-token").placeholder = agentCfg.token === "__SET__" ? `set (${agentCfg.tokenHint || "••••"})` : "not set";
  $("#ag-allowlist").value = (agentCfg.allowlist || []).join("\n");
  $("#ag-allow-all").checked = !!agentCfg.allowAllDomains;
  $("#ag-observe").checked = !!agentCfg.observeOnly;
  $("#ag-eval").checked = !!agentCfg.allowEval;
  $("#ag-active-tab").checked = !!agentCfg.useActiveTab;
  $("#ag-foreground").checked = agentCfg.foreground !== false;
  $("#ag-autoreconnect").checked = agentCfg.autoReconnect !== false;
  $("#ag-autostart").checked = !!agentCfg.autoConnectOnStartup;
  $("#ag-confirm").checked = agentCfg.confirmRequired !== false;
  $("#ag-home").value = agentCfg.homeUrl || "about:blank";
  $("#ag-rate").value = agentCfg.maxActionsPerSecond || 8;
  if ($("#ag-task-label")) $("#ag-task-label").value = res.runtime?.taskLabel || agentCfg.taskLabel || "";
  agStatusPill(res.status || res.runtime?.status || "disconnected");
  await loadAgentLog();
}

function readAgentForm() {
  const allowlist = $("#ag-allowlist").value.split("\n").map((s) => s.trim()).filter(Boolean);
  const partial = {
    transport: $("#ag-transport").value,
    endpoint: $("#ag-endpoint").value.trim(),
    allowlist,
    allowAllDomains: $("#ag-allow-all").checked,
    observeOnly: $("#ag-observe").checked,
    allowEval: $("#ag-eval").checked,
    useActiveTab: $("#ag-active-tab").checked,
    foreground: $("#ag-foreground").checked,
    autoReconnect: $("#ag-autoreconnect").checked,
    autoConnectOnStartup: $("#ag-autostart").checked,
    confirmRequired: $("#ag-confirm").checked,
    homeUrl: $("#ag-home").value.trim() || "about:blank",
    maxActionsPerSecond: parseInt($("#ag-rate").value, 10) || 8
  };
  // Token: only send if the user typed a new one.
  const typed = $("#ag-token").value.trim();
  if (typed) partial.token = typed;
  else partial.token = "__SET__";
  return partial;
}

async function saveAgent(extra = {}) {
  const partial = { ...readAgentForm(), ...extra };
  const res = await send({ type: "agent:set", partial });
  if (!res?.ok) {
    // Surface a config-persistence failure by naming the setting(s) that failed
    // to save (Req 1.6). Don't echo token values; just name the field.
    const fields = Object.keys(partial).filter((k) => k !== "token");
    const fieldList = fields.length ? fields.join(", ") : "agent settings";
    const detail = res?.error ? ` (${res.error})` : "";
    const errMsg = `Failed to save: ${fieldList}${detail}`;
    $("#ag-saved").textContent = errMsg;
    alert(errMsg);
    return false;
  }
  $("#ag-saved").textContent = "Saved.";
  setTimeout(() => $("#ag-saved").textContent = "", 1500);
  await loadAgent();
  return true;
}

async function loadAgentLog() {
  const res = await send({ type: "agent:log" });
  if (!res?.ok) return;
  const wrap = $("#ag-log");
  if (!wrap) return;
  wrap.innerHTML = "";
  if (!res.log.length) { wrap.innerHTML = '<div class="muted">No activity yet.</div>'; return; }
  for (const e of res.log.slice(0, 200)) {
    const div = document.createElement("div");
    div.className = "row-log" + (e.ok === false ? " fail" : "");
    const time = new Date(e.ts).toLocaleTimeString();
    const detail = e.kind === "system" ? escapeHtml(e.message || "")
      : `${escapeHtml(JSON.stringify(e.params || {}))}${e.error ? " — " + escapeHtml(e.error) : ""}`;
    div.innerHTML = `<span class="ts">${time}</span><span class="mth">${escapeHtml(e.method || e.kind)}</span><span style="flex:1; word-break:break-all;">${detail}</span>`;
    wrap.appendChild(div);
  }
}

function initAgentControls() {
  if (!$("#agent-section")) return;
  $("#ag-save").addEventListener("click", () => saveAgent());
  $("#ag-grant").addEventListener("click", async () => {
    // Must save first so the allowlist is current, then request during gesture.
    await saveAgent();
    const res = await send({ type: "agent:neededOrigins" });
    const origins = res?.origins || [];
    if (!origins.length) { alert("No domains to grant. Add domains to the allowlist (or enable Allow all)."); return; }
    let granted = false;
    try {
      granted = await chrome.permissions.request({ origins });
    } catch (e) {
      alert("Permission request failed: " + (e.message || e));
      return;
    }
    $("#ag-saved").textContent = granted ? "Domains granted." : "Not granted.";
    setTimeout(() => $("#ag-saved").textContent = "", 2000);
  });
  $("#ag-connect").addEventListener("click", async () => {
    if (!(await saveAgent({ enabled: true }))) return;
    // Ensure host permissions are present before connecting (request on gesture).
    const res = await send({ type: "agent:neededOrigins" });
    const origins = res?.origins || [];
    if (origins.length) {
      const has = await chrome.permissions.contains({ origins }).catch(() => false);
      if (!has) {
        try {
          const granted = await chrome.permissions.request({ origins });
          if (!granted) { alert("Host permission for the allowlisted domains is required to drive those pages."); return; }
        } catch (e) { alert("Permission request failed: " + (e.message || e)); return; }
      }
    }
    const conn = await send({ type: "agent:connect" });
    if (!conn?.ok) alert(conn?.error || "Connect failed");
    agStatusPill(conn?.status || "error");
  });
  $("#ag-disconnect").addEventListener("click", async () => {
    await send({ type: "agent:set", partial: { enabled: false } });
    const res = await send({ type: "agent:disconnect" });
    agStatusPill(res?.status || "disconnected");
  });
  $("#ag-gen-token").addEventListener("click", async () => {
    const res = await send({ type: "agent:generateToken" });
    if (res?.ok) {
      $("#ag-token").value = res.token;
      $("#ag-saved").textContent = "Token generated & saved.";
      setTimeout(() => $("#ag-saved").textContent = "", 2000);
    }
  });
  $("#ag-copy-token").addEventListener("click", async () => {
    const v = $("#ag-token").value.trim();
    if (v) { await navigator.clipboard.writeText(v); $("#ag-saved").textContent = "Copied."; setTimeout(() => $("#ag-saved").textContent = "", 1200); }
    else alert("Type or generate a token first (existing tokens are hidden for safety).");
  });
  $("#ag-refresh-log").addEventListener("click", loadAgentLog);
  $("#ag-clear-log").addEventListener("click", async () => { await send({ type: "agent:clearLog" }); await loadAgentLog(); });

  // Task label: persist via agent:setTask on change/blur (Req 21.4).
  const taskInput = $("#ag-task-label");
  if (taskInput) {
    const sendTask = async () => {
      const label = taskInput.value.trim();
      const res = await send({ type: "agent:setTask", label });
      if (res?.ok) {
        $("#ag-saved").textContent = label ? "Task label set." : "Task label cleared.";
        setTimeout(() => $("#ag-saved").textContent = "", 1500);
      }
    };
    taskInput.addEventListener("change", sendTask);
    taskInput.addEventListener("blur", sendTask);
  }

  $("#ag-test-run").addEventListener("click", async () => {
    const method = $("#ag-test-method").value;
    let params = {};
    const raw = $("#ag-test-params").value.trim();
    if (raw) { try { params = JSON.parse(raw); } catch { alert("Params must be valid JSON"); return; } }
    $("#ag-test-result").hidden = false;
    $("#ag-test-result").textContent = "Running…";
    const res = await send({ type: "agent:execute", method, params });
    if (!res?.ok) { $("#ag-test-result").textContent = "Error: " + (res?.error || "?"); return; }
    let out = res.result;
    // Trim large screenshot data URLs for display.
    if (out && typeof out.dataUrl === "string") out = { ...out, dataUrl: out.dataUrl.slice(0, 64) + `… (${out.dataUrl.length} chars)` };
    $("#ag-test-result").textContent = JSON.stringify(out, null, 2);
  });

  // Live updates from the bridge.
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "agent:status") agStatusPill(msg.status);
    if (msg?.type === "agent:log") loadAgentLog();
    if (msg?.type === "agent:confirm") enqueueConfirmation(msg);
  });

  initConfirmPrompt();

  loadAgent();
}

// ---------- Sensitive-action confirmation prompt (Req 16.1-16.3) ----------
// Confirmations are queued and shown one at a time. Each carries an id we must
// echo back via agent:confirmResponse so the bridge can settle the right one.
const confirmQueue = [];

function enqueueConfirmation(msg) {
  // msg: { type:"agent:confirm", id, method, params } (params already redacted).
  if (!msg || msg.id == null) return;
  if (confirmQueue.some((c) => c.id === msg.id)) return; // dedupe
  confirmQueue.push(msg);
  if (confirmQueue.length === 1) showNextConfirmation();
}

function showNextConfirmation() {
  const prompt = $("#ag-confirm-prompt");
  if (!prompt) return;
  const current = confirmQueue[0];
  if (!current) { prompt.hidden = true; return; }
  $("#ag-confirm-method").textContent = current.method || "(unknown)";
  let paramsText = "";
  try { paramsText = JSON.stringify(current.params ?? {}, null, 2); }
  catch { paramsText = String(current.params); }
  $("#ag-confirm-params").textContent = paramsText;
  const extra = confirmQueue.length - 1;
  $("#ag-confirm-queue").textContent = extra > 0 ? `${extra} more awaiting approval` : "";
  prompt.hidden = false;
}

async function respondToConfirmation(approved) {
  const current = confirmQueue.shift();
  if (current) {
    await send({ type: "agent:confirmResponse", id: current.id, approved: !!approved });
  }
  if (confirmQueue.length) showNextConfirmation();
  else { const p = $("#ag-confirm-prompt"); if (p) p.hidden = true; }
}

function initConfirmPrompt() {
  const approve = $("#ag-confirm-approve");
  const decline = $("#ag-confirm-decline");
  if (approve) approve.addEventListener("click", () => respondToConfirmation(true));
  if (decline) decline.addEventListener("click", () => respondToConfirmation(false));
}

initAgentControls();
