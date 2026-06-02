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
