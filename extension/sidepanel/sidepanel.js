const $ = (s) => document.querySelector(s);
let pending = null;
let historyAll = [];
let cfg = null;

function send(msg) { return new Promise((r) => chrome.runtime.sendMessage(msg, r)); }
function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function loadConfig() {
  const { config } = await send({ type: "config:get" });
  cfg = config;
  const sel = $("#backend");
  sel.innerHTML = "";
  for (const b of cfg.backends) {
    const o = document.createElement("option");
    o.value = b.id; o.textContent = b.name + (b.id === cfg.defaultBackendId ? " (default)" : "");
    if (b.id === cfg.defaultBackendId) o.selected = true;
    sel.appendChild(o);
  }
}

async function loadPending() {
  const { pendingCapture } = await chrome.storage.session.get("pendingCapture");
  pending = pendingCapture || null;
  renderPending();
}

function renderPending() {
  $("#send").disabled = !pending;
  $("#discard").disabled = !pending;
  if (!pending) {
    $("#pending-info").textContent = "Nothing captured.";
    $("#pending-preview").hidden = true;
    return;
  }
  $("#pending-info").innerHTML = `<strong>${escapeHtml(pending.title || pending.url || "(untitled)")}</strong> · <span class="pill">${escapeHtml(pending.kind)}</span>`;
  $("#pending-preview").hidden = false;
  $("#pending-preview").textContent = (pending.markdown || pending.text || JSON.stringify(pending.payload, null, 2)).slice(0, 8000);
}

async function loadHistory() {
  const { history = [] } = await send({ type: "history:get" });
  historyAll = history;
  renderHistory();
}

function renderHistory() {
  const q = $("#filter").value.toLowerCase();
  const wrap = $("#history");
  wrap.innerHTML = "";
  const filtered = historyAll.filter((h) => {
    if (!q) return true;
    return [h.title, h.url, h.kind, h.backendName].some((v) => (v || "").toLowerCase().includes(q));
  });
  if (!filtered.length) {
    wrap.innerHTML = '<div class="muted">No matches.</div>';
    return;
  }
  for (const h of filtered.slice(0, 100)) {
    const div = document.createElement("div");
    div.className = "entry";
    const status = h.status === "sent" ? '<span class="pill ok">sent</span>' :
      h.status === "failed" ? '<span class="pill fail">failed</span>' :
      `<span class="pill">${escapeHtml(h.status)}</span>`;
    div.innerHTML = `
      <div class="meta">
        <span>${escapeHtml(h.kind)} • ${escapeHtml(h.backendName || "?")}</span>
        <span>${status} ${new Date(h.capturedAt).toLocaleString()}</span>
      </div>
      <div class="title">${escapeHtml(h.title || h.url || "(untitled)")}</div>
      <div class="muted" style="font-size:11px; word-break: break-all;">${escapeHtml(h.url || "")}</div>
      <div class="row" style="margin-top:6px;">
        <button class="secondary" data-act="view" data-id="${escapeHtml(h.id)}">View</button>
        <button class="secondary" data-act="copy" data-id="${escapeHtml(h.id)}">Copy MD</button>
        <button data-act="retry" data-id="${escapeHtml(h.id)}">Retry</button>
      </div>
    `;
    wrap.appendChild(div);
  }
  wrap.querySelectorAll("[data-act]").forEach((b) => {
    b.addEventListener("click", () => onHistoryAction(b.dataset.act, b.dataset.id));
  });
}

async function onHistoryAction(act, id) {
  const h = historyAll.find((x) => x.id === id);
  if (!h) return;
  if (act === "view") {
    pending = h.capture;
    await chrome.storage.session.set({ pendingCapture: pending });
    renderPending();
  } else if (act === "copy") {
    await navigator.clipboard.writeText(h.capture?.markdown || h.capture?.text || "");
  } else if (act === "retry") {
    const res = await send({ type: "history:retry", id });
    if (!res?.ok) alert(res?.error || "Failed");
    await loadHistory();
  }
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

async function captureAction(action) {
  const tab = await activeTab();
  if (!tab?.id) return;
  if (action === "pick") {
    await send({ type: "picker:start", tabId: tab.id });
    return;
  }
  const res = await send({ type: "capture:current", tabId: tab.id, action });
  if (!res?.ok) return alert(res?.error || "Capture failed");
  if (!res.capture) return alert("Nothing to capture.");
  pending = res.capture;
  await chrome.storage.session.set({ pendingCapture: pending });
  renderPending();
}

async function captureGmail() {
  const tab = await activeTab();
  if (!tab?.id) return;
  if (!/^https:\/\/mail\.google\.com\//.test(tab.url || "")) return alert("Open a Gmail tab first.");
  const res = await send({ type: "capture:gmail", tabId: tab.id, action: "extractThread" });
  if (!res?.ok || !res.capture) return alert(res?.error || "No Gmail content found");
  pending = res.capture;
  await chrome.storage.session.set({ pendingCapture: pending });
  renderPending();
}

document.addEventListener("DOMContentLoaded", async () => {
  await loadConfig();
  await loadPending();
  await loadHistory();

  document.querySelectorAll("[data-action]").forEach((b) => {
    b.addEventListener("click", () => captureAction(b.dataset.action));
  });
  $("#gmail-thread").addEventListener("click", captureGmail);
  $("#open-options").addEventListener("click", () => chrome.runtime.openOptionsPage());

  $("#send").addEventListener("click", async () => {
    if (!pending) return;
    $("#send").disabled = true;
    const res = await send({ type: "capture:dispatch", capture: pending, backendId: $("#backend").value });
    if (!res?.ok) { alert(res?.error || "Failed"); $("#send").disabled = false; return; }
    pending = null;
    await chrome.storage.session.set({ pendingCapture: null });
    renderPending();
    await loadHistory();
  });
  $("#discard").addEventListener("click", async () => {
    pending = null;
    await chrome.storage.session.set({ pendingCapture: null });
    renderPending();
  });
  $("#filter").addEventListener("input", renderHistory);

  // Refresh history when storage changes (e.g. after a context-menu ingest).
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.history) {
      historyAll = changes.history.newValue || [];
      renderHistory();
    }
    if (area === "session" && changes.pendingCapture) {
      pending = changes.pendingCapture.newValue || null;
      renderPending();
    }
  });
});
