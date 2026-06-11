const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

let pending = null;

async function send(message) {
  return new Promise((resolve) => chrome.runtime.sendMessage(message, resolve));
}

async function refreshConfig() {
  const { config } = await send({ type: "config:get" });
  const select = $("#backend");
  select.innerHTML = "";
  for (const b of config.backends) {
    const opt = document.createElement("option");
    opt.value = b.id;
    opt.textContent = b.name + (b.id === config.defaultBackendId ? " (default)" : "");
    if (b.id === config.defaultBackendId) opt.selected = true;
    select.appendChild(opt);
  }
}

async function refreshHistory() {
  const { history = [] } = await send({ type: "history:get" });
  const wrap = $("#history");
  wrap.innerHTML = "";
  if (!history.length) {
    wrap.innerHTML = '<div class="muted">No captures yet.</div>';
    return;
  }
  for (const h of history.slice(0, 6)) {
    const div = document.createElement("div");
    div.className = "entry";
    const status = h.status === "sent" ? '<span class="pill ok">sent</span>' :
      h.status === "failed" ? '<span class="pill fail">failed</span>' :
      `<span class="pill">${h.status}</span>`;
    div.innerHTML = `
      <div class="meta">
        <span>${h.kind} • ${h.backendName || "?"}</span>
        <span>${status} ${new Date(h.capturedAt).toLocaleTimeString()}</span>
      </div>
      <div class="title">${escapeHtml(h.title || h.url || "(untitled)")}</div>
      <div class="muted" style="font-size:11px; word-break: break-all;">${escapeHtml(h.url || "")}</div>
    `;
    wrap.appendChild(div);
  }
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function setPending(cap) {
  pending = cap;
  await chrome.storage.session.set({ pendingCapture: cap || null });
  renderPending();
}

function renderPending() {
  const info = $("#pending-info");
  const pre = $("#pending-preview");
  $("#send").disabled = !pending;
  $("#discard").disabled = !pending;
  if (!pending) {
    info.textContent = "Nothing captured yet.";
    pre.hidden = true;
    return;
  }
  info.innerHTML = `<strong>${escapeHtml(pending.title || pending.url || "(untitled)")}</strong> · <span class="pill">${pending.kind}</span>`;
  pre.hidden = false;
  const preview = pending.markdown || pending.text || JSON.stringify(pending.payload, null, 2);
  pre.textContent = preview.length > 4000 ? preview.slice(0, 4000) + "\n…" : preview;
}

async function loadPending() {
  const { pendingCapture } = await chrome.storage.session.get("pendingCapture");
  if (pendingCapture) pending = pendingCapture;
  renderPending();
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

async function captureAndSetPending(action) {
  const tab = await activeTab();
  if (!tab?.id) return;
  if (action === "pick") {
    await send({ type: "picker:start", tabId: tab.id });
    window.close();
    return;
  }
  const res = await send({ type: "capture:current", tabId: tab.id, action });
  if (!res?.ok) { alert(res?.error || "Capture failed"); return; }
  if (!res.capture) { alert("Nothing to capture (try selecting text)."); return; }
  await setPending(res.capture);
}

async function captureGmail(action) {
  const tab = await activeTab();
  if (!tab?.id) return;
  if (!/^https:\/\/mail\.google\.com\//.test(tab.url || "")) {
    alert("Open a Gmail tab first.");
    return;
  }
  const res = await send({ type: "capture:gmail", tabId: tab.id, action });
  if (!res?.ok || !res.capture) { alert(res?.error || "No Gmail content found."); return; }
  await setPending(res.capture);
}

async function init() {
  await refreshConfig();
  await loadPending();
  await refreshHistory();

  $$("#popup, .actions [data-action]").forEach(() => {});
  $$('[data-action]').forEach((btn) => {
    btn.addEventListener("click", () => captureAndSetPending(btn.dataset.action));
  });
  $("#gmail-thread").addEventListener("click", () => captureGmail("extractThread"));
  $("#gmail-message").addEventListener("click", () => captureGmail("extractMessage"));

  $("#send").addEventListener("click", async () => {
    if (!pending) return;
    $("#send").disabled = true;
    const backendId = $("#backend").value;
    const res = await send({ type: "capture:dispatch", capture: pending, backendId });
    if (!res?.ok) { alert(res?.error || "Failed"); $("#send").disabled = false; return; }
    await setPending(null);
    await refreshHistory();
  });
  $("#discard").addEventListener("click", () => setPending(null));
  $("#open-options").addEventListener("click", () => chrome.runtime.openOptionsPage());
  $("#open-side-panel").addEventListener("click", async () => {
    const tab = await activeTab();
    if (tab?.id) await chrome.sidePanel.open({ tabId: tab.id });
    window.close();
  });

  await initAgentControl();
}

function agentPill(status, paused) {
  const el = $("#agent-status");
  if (el) {
    const connected = status === "connected";
    const label = connected && paused ? "paused" :
      connected ? "live" : status === "connecting" ? "connecting" : status === "error" ? "error" : "off";
    el.textContent = label;
    el.className = "pill" + (connected && paused ? " warn" : connected ? " ok" : status === "error" ? " fail" : "");
  }
  const btn = $("#agent-pause");
  if (btn) {
    btn.textContent = (status === "connected" && paused) ? "Resume" : "Pause";
    btn.dataset.paused = (status === "connected" && paused) ? "1" : "";
  }
}

async function refreshAgent() {
  const res = await send({ type: "agent:get" });
  if (!res?.ok) return;
  const c = res.config;
  agentPill(res.status || res.runtime?.status || "disconnected", res.runtime?.paused);
  const parts = [];
  parts.push(c.observeOnly ? "observe-only" : "full control");
  parts.push(c.allowAllDomains ? "all domains" : `${(c.allowlist || []).length} domain(s)`);
  if (c.controlledTabId || res.runtime?.controlledTabId) parts.push("tab #" + (res.runtime?.controlledTabId));
  $("#agent-summary").textContent = (c.endpoint ? "" : "No endpoint set. ") + parts.join(" · ");
}

async function initAgentControl() {
  await refreshAgent();
  $("#agent-connect").addEventListener("click", async () => {
    const res = await send({ type: "agent:connect" });
    if (!res?.ok) { alert(res?.error || "Connect failed. Open settings to configure the endpoint."); }
    await refreshAgent();
  });
  $("#agent-pause").addEventListener("click", async () => {
    const paused = $("#agent-pause").dataset.paused === "1";
    await send({ type: paused ? "agent:resume" : "agent:pause" });
    await refreshAgent();
  });
  $("#agent-stop").addEventListener("click", async () => {
    await send({ type: "agent:set", partial: { enabled: false } });
    await send({ type: "agent:disconnect" });
    await refreshAgent();
  });
  $("#agent-settings").addEventListener("click", () => chrome.runtime.openOptionsPage());
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "agent:status") { agentPill(msg.status, msg.paused); refreshAgent(); }
  });
}

init();
