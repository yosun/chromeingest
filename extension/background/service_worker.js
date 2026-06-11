// Service worker (MV3). Coordinates UI surfaces (popup, side panel, options),
// content scripts (Gmail, page capture, picker), context menus, commands, and
// dispatch to backends.

import { sendToBackend } from "../lib/backends.js";
import {
  appendHistory,
  getBackend,
  getConfig,
  getHistory,
  resetConfig,
  setConfig,
  STORAGE_DEFAULTS,
  updateHistoryEntry
} from "../lib/storage.js";
import { pageCapture } from "../lib/inject-page-capture.js";
import { agentBridge } from "../lib/agent-bridge.js";
import { agentNeededOrigins as agentNeededOriginsPure, evaluatePolicy } from "../lib/agent-protocol.js";
import {
  clearAgentLog,
  generateToken,
  getAgentConfig,
  getAgentLog,
  getAgentRuntime,
  maskToken,
  setAgentConfig
} from "../lib/agent-storage.js";

const CONTEXT_MENUS = [
  { id: "ingest-selection", title: "Ingest selection", contexts: ["selection"] },
  { id: "ingest-page", title: "Ingest entire page", contexts: ["page"] },
  { id: "ingest-article", title: "Ingest article (main content)", contexts: ["page"] },
  { id: "ingest-pick", title: "Pick element to ingest…", contexts: ["page", "selection"] },
  { id: "ingest-link", title: "Ingest link target", contexts: ["link"] },
  { id: "ingest-image", title: "Ingest image", contexts: ["image"] },
  { id: "ingest-gmail", title: "Ingest Gmail thread", contexts: ["page"], documentUrlPatterns: ["https://mail.google.com/*"] }
];

chrome.runtime.onInstalled.addListener(async () => {
  const cfg = await getConfig();
  if (!cfg.backends?.length) await setConfig(STORAGE_DEFAULTS);
  await chrome.contextMenus.removeAll();
  for (const item of CONTEXT_MENUS) {
    try { await chrome.contextMenus.create(item); } catch { /* ignore duplicate */ }
  }
  await maybeAutostartAgent();
});

chrome.runtime.onStartup?.addListener?.(async () => {
  await chrome.contextMenus.removeAll();
  for (const item of CONTEXT_MENUS) {
    try { await chrome.contextMenus.create(item); } catch {}
  }
  await maybeAutostartAgent();
});

async function maybeAutostartAgent() {
  try {
    const cfg = await getAgentConfig();
    if (cfg.enabled && cfg.autoConnectOnStartup && cfg.endpoint) {
      await agentBridge.start();
    }
  } catch (e) {
    // surfaced via runtime status; don't crash the worker
  }
}

// ---------- Agent ingest -> existing Capture_Pipeline ----------
// Route the bridge's `ingest` method through the existing dispatch() so agent
// captures flow through the same backend + history infrastructure (Req 22.1,
// 22.2). The bridge passes a capture-spec { mode, backendId, dryRun }; here we
// produce a real capture from the controlled tab and dispatch it.
//
// Map the requested ingest mode to a captureFromPage action. Unknown / missing
// modes fall back to "auto".
function ingestActionForMode(mode) {
  switch (mode) {
    case "article": return "article";
    case "page": return "page";
    case "selection": return "selection";
    case "extract": return "article";
    default: return "auto";
  }
}

agentBridge.ingestHandler = async (params = {}) => {
  const tabId = agentBridge.controlledTabId;
  if (tabId == null) throw new Error("No controlled tab to ingest from");
  const action = ingestActionForMode(params.mode);
  const capture = await captureFromPage(tabId, action);
  if (!capture) throw new Error("Nothing captured from the controlled tab");

  // dispatch() records history (appendHistory) and sends to the backend. The
  // dispatch result carries the recorded history entry id, status, and backend
  // name to return to the Remote_Agent (Req 22.2).
  const out = await dispatch(capture, { backendId: params.backendId, dryRun: params.dryRun });
  return {
    historyId: out?.entry?.id ?? null,
    status: out?.entry?.status ?? null,
    backendName: out?.entry?.backendName ?? ""
  };
};

// ---------- Capture dispatchers ----------

async function captureFromPage(tabId, action) {
  // Self-contained function injection - no extra content script file needed.
  // ISOLATED world (default) is fine: we only touch document, window.getSelection,
  // window.getComputedStyle which all work cross-world.
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: false },
    func: pageCapture,
    args: [action]
  });
  return results?.[0]?.result || null;
}

async function captureGmail(tabId, action = "extractThread") {
  // The gmail content script is registered statically. Modern Gmail UI lives
  // in the top frame, so a single sendMessage covers the common case. If the
  // top frame fails, we fall back to broadcasting to any frame the script may
  // be loaded in via scripting.executeScript ping.
  try {
    const res = await chrome.tabs.sendMessage(tabId, { target: "gmail-content", action });
    if (res?.ok && res.capture) return res.capture;
    if (res?.error) throw new Error(res.error);
  } catch (e) {
    // Try ensuring scripts are injected (e.g. on first install before reload).
    try {
      await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: ["content/html-to-markdown.js", "content/gmail.js"]
      });
      const res = await chrome.tabs.sendMessage(tabId, { target: "gmail-content", action });
      if (res?.ok && res.capture) return res.capture;
    } catch {}
  }
  return null;
}

async function captureLink(info, tab) {
  return {
    kind: "link",
    source: "page",
    url: info.linkUrl,
    title: info.selectionText || info.linkUrl,
    meta: { fromPage: tab?.url, pageTitle: tab?.title },
    payload: { href: info.linkUrl, anchorText: info.selectionText || "" },
    text: info.linkUrl,
    markdown: `[${info.selectionText || info.linkUrl}](${info.linkUrl})`
  };
}

async function captureImage(info, tab) {
  return {
    kind: "image",
    source: "page",
    url: info.srcUrl,
    title: info.srcUrl,
    meta: { fromPage: tab?.url, pageTitle: tab?.title },
    payload: { src: info.srcUrl },
    text: info.srcUrl,
    markdown: `![](${info.srcUrl})`
  };
}

// ---------- Picker ----------

let pickerActiveTabId = null;

async function startPicker(tabId) {
  pickerActiveTabId = tabId;
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content/picker.js"]
  });
  await chrome.scripting.insertCSS({
    target: { tabId },
    files: ["content/picker.css"]
  }).catch(() => {});
}

// ---------- Dispatch ----------

function makeId() {
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
}

async function dispatch(capture, { backendId, dryRun = false } = {}) {
  if (!capture) throw new Error("Nothing captured");
  const backend = await getBackend(backendId);
  const id = makeId();
  const entry = {
    id,
    capturedAt: capture.capturedAt || new Date().toISOString(),
    backendId: backend?.id ?? null,
    backendName: backend?.name ?? "",
    kind: capture.kind,
    source: capture.source,
    url: capture.url,
    title: capture.title,
    status: dryRun ? "dry-run" : "pending",
    capture
  };
  await appendHistory(entry);
  if (dryRun) return { entry, result: null };

  try {
    const result = await sendToBackend(backend, capture);
    await updateHistoryEntry(id, {
      status: result.ok ? "sent" : "failed",
      httpStatus: result.status,
      durationMs: result.durationMs,
      response: result.responseText,
      requestBody: result.requestBody,
      error: result.error || null
    });
    notify(result.ok ? "Sent" : "Failed", result.ok
      ? `${capture.kind} → ${backend.name} (${result.status})`
      : `${capture.kind} → ${backend.name}: ${result.error || result.status}`);
    return { entry: { ...entry, status: result.ok ? "sent" : "failed" }, result };
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    await updateHistoryEntry(id, { status: "failed", error: msg });
    notify("Failed", msg);
    throw err;
  }
}

async function notify(title, message) {
  const { settings } = await getConfig();
  if (!settings.showNotifications) return;
  try {
    await chrome.notifications.create({
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: `Chrome Ingest – ${title}`,
      message: message?.slice(0, 240) ?? ""
    });
  } catch {
    // notifications may not be available; ignore.
  }
}

// ---------- Event wiring ----------

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab?.id) return;
  try {
    let capture = null;
    switch (info.menuItemId) {
      case "ingest-selection":
        capture = await captureFromPage(tab.id, "selection");
        break;
      case "ingest-page":
        capture = await captureFromPage(tab.id, "page");
        break;
      case "ingest-article":
        capture = await captureFromPage(tab.id, "article");
        break;
      case "ingest-link":
        capture = await captureLink(info, tab);
        break;
      case "ingest-image":
        capture = await captureImage(info, tab);
        break;
      case "ingest-gmail":
        capture = await captureGmail(tab.id, "extractThread");
        break;
      case "ingest-pick":
        await startPicker(tab.id);
        return;
      default:
        return;
    }
    if (!capture) {
      notify("Nothing to ingest", "No selection or content found.");
      return;
    }
    const cfg = await getConfig();
    if (cfg.settings.autoSendFromContextMenu) {
      await dispatch(capture);
    } else {
      // Stash a "pending" capture for the popup/sidepanel to review.
      await chrome.storage.session.set({ pendingCapture: capture });
      notify("Captured", "Open the popup to review and send.");
    }
  } catch (err) {
    notify("Error", String(err && err.message ? err.message : err));
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id) return;
  try {
    if (command === "ingest-selection") {
      const cap = await captureFromPage(tab.id, "auto");
      if (cap) await dispatch(cap);
    } else if (command === "ingest-gmail-thread") {
      const cap = await captureGmail(tab.id, "extractThread");
      if (cap) await dispatch(cap);
    } else if (command === "ingest-pick") {
      await startPicker(tab.id);
    } else if (command === "open-side-panel") {
      await chrome.sidePanel.open({ tabId: tab.id });
    } else if (command === "agent-stop") {
      await agentBridge.stop("emergency stop (shortcut)");
      notify("Agent stopped", "Browser control channel closed.");
    }
  } catch (err) {
    notify("Error", String(err && err.message ? err.message : err));
  }
});

chrome.action.onClicked?.addListener?.(async (tab) => {
  // Action has a popup, so this only fires when popup is unavailable. Safe no-op.
  if (tab?.id) await chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
});

// Allow the side panel to open with the action button when no popup is set per-site.
chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: false }).catch(() => {});

// Clear the controlled-tab reference when that tab is closed, so the agent does
// not keep driving a dead tab (Req 18.3).
chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === agentBridge.controlledTabId) {
    agentBridge.controlledTabId = null;
  }
});

// ---------- Runtime messages from UIs and content scripts ----------

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      if (!message || typeof message !== "object") return sendResponse({ ok: false, error: "Bad message" });
      switch (message.type) {
        case "capture:current": {
          const tabId = message.tabId ?? sender.tab?.id ?? (await activeTabId());
          const cap = await captureFromPage(tabId, message.action || "auto");
          return sendResponse({ ok: true, capture: cap });
        }
        case "capture:gmail": {
          const tabId = message.tabId ?? sender.tab?.id ?? (await activeTabId());
          const cap = await captureGmail(tabId, message.action || "extractThread");
          return sendResponse({ ok: true, capture: cap });
        }
        case "capture:dispatch": {
          const result = await dispatch(message.capture, { backendId: message.backendId, dryRun: message.dryRun });
          return sendResponse({ ok: true, ...result });
        }
        case "capture:test-backend": {
          const backend = message.backend;
          const ctx = message.capture || {
            kind: "test",
            source: "test",
            url: "https://example.com/",
            title: "Chrome Ingest connection test",
            text: "hello",
            markdown: "# Hello",
            meta: {},
            payload: { sample: true },
            capturedAt: new Date().toISOString()
          };
          const result = await sendToBackend(backend, ctx);
          return sendResponse({ ok: true, result });
        }
        case "picker:start": {
          const tabId = message.tabId ?? sender.tab?.id ?? (await activeTabId());
          await startPicker(tabId);
          return sendResponse({ ok: true });
        }
        case "picker:captured": {
          const cap = message.capture;
          const cfg = await getConfig();
          if (cfg.settings.autoSendFromContextMenu) {
            const out = await dispatch(cap);
            return sendResponse({ ok: true, ...out });
          } else {
            await chrome.storage.session.set({ pendingCapture: cap });
            return sendResponse({ ok: true });
          }
        }
        case "picker:cancelled": {
          return sendResponse({ ok: true });
        }
        case "history:get": {
          return sendResponse({ ok: true, history: await getHistory() });
        }
        case "history:retry": {
          const all = await getHistory();
          const entry = all.find((h) => h.id === message.id);
          if (!entry) return sendResponse({ ok: false, error: "Not found" });
          const out = await dispatch(entry.capture, { backendId: entry.backendId });
          return sendResponse({ ok: true, ...out });
        }
        case "config:get": {
          return sendResponse({ ok: true, config: await getConfig() });
        }
        case "config:set": {
          await setConfig(message.partial || {});
          return sendResponse({ ok: true, config: await getConfig() });
        }
        case "config:reset": {
          const cfg = await resetConfig();
          return sendResponse({ ok: true, config: cfg });
        }
        case "permissions:requestAllUrls": {
          const granted = await chrome.permissions.request({ origins: ["<all_urls>"] });
          return sendResponse({ ok: true, granted });
        }

        // ---------- Agent bridge ----------
        case "agent:get": {
          const config = await getAgentConfig();
          const runtime = await getAgentRuntime();
          // Don't leak the raw token to UI beyond a masked hint.
          const masked = maskToken(config.token);
          return sendResponse({ ok: true, config: { ...config, token: config.token ? "__SET__" : "", tokenHint: masked }, runtime, status: agentBridge.status });
        }
        case "agent:set": {
          const partial = { ...(message.partial || {}) };
          // "__SET__" sentinel means "leave token unchanged".
          if (partial.token === "__SET__") delete partial.token;
          const config = await setAgentConfig(partial);
          await agentBridge.loadConfig();
          return sendResponse({ ok: true, config: { ...config, token: config.token ? "__SET__" : "" } });
        }
        case "agent:generateToken": {
          const token = generateToken();
          await setAgentConfig({ token });
          await agentBridge.loadConfig();
          return sendResponse({ ok: true, token });
        }
        case "agent:connect": {
          try {
            // Host permissions must already be granted (requested from the UI
            // during the click gesture). Verify and give a clear error if not.
            await verifyAgentHostPermissions();
            await agentBridge.start();
            return sendResponse({ ok: true, status: agentBridge.status });
          } catch (err) {
            return sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
          }
        }
        case "agent:neededOrigins": {
          return sendResponse({ ok: true, origins: await agentNeededOrigins() });
        }
        case "agent:disconnect": {
          await agentBridge.stop(message.reason || "stopped by user");
          return sendResponse({ ok: true, status: agentBridge.status });
        }
        case "agent:status": {
          return sendResponse({ ok: true, status: agentBridge.status, controlledTabId: agentBridge.controlledTabId, runtime: await getAgentRuntime() });
        }
        case "agent:log": {
          return sendResponse({ ok: true, log: await getAgentLog() });
        }
        case "agent:clearLog": {
          await clearAgentLog();
          return sendResponse({ ok: true });
        }
        case "agent:execute": {
          // Manual one-off action from the UI (useful for testing the executor
          // without a live agent connection). Runs the same pure policy gate the
          // live request path uses (enforcePolicy was removed in favor of the
          // pure evaluatePolicy, task 7.1).
          try {
            agentBridge.config = await getAgentConfig();
            const state = await agentBridge.policyState();
            const decision = evaluatePolicy(message.method, message.params, state);
            if (!decision.allow) throw new Error(decision.error);
            const result = await agentBridge.execute(message.method, message.params || {});
            return sendResponse({ ok: true, result });
          } catch (err) {
            return sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
          }
        }
        case "agent:pause": {
          await agentBridge.pause();
          return sendResponse({ ok: true, status: agentBridge.status, paused: agentBridge.paused });
        }
        case "agent:resume": {
          await agentBridge.resume();
          return sendResponse({ ok: true, status: agentBridge.status, paused: agentBridge.paused });
        }
        case "agent:setTask": {
          // An empty/missing label clears the task framing.
          await agentBridge.setTask(message.label || "");
          return sendResponse({ ok: true, taskLabel: agentBridge.taskLabel });
        }
        case "agent:confirmResponse": {
          const resolved = agentBridge.resolveConfirmation(message.id, !!message.approved);
          return sendResponse({ ok: true, resolved });
        }

        default:
          return sendResponse({ ok: false, error: `Unknown message ${message.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
    }
  })();
  return true; // async
});

async function activeTabId() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab?.id;
}

// Compute the minimum host origins the agent needs based on its allowlist.
// Delegates to the shared pure transform so the service worker and bridge stay
// consistent (Req 22.4).
async function agentNeededOrigins() {
  const cfg = await getAgentConfig();
  return agentNeededOriginsPure(cfg.allowlist, cfg.allowAllDomains);
}

// Verify (don't request) that host permissions are present. Requests must come
// from a UI gesture (popup/options), not the service worker.
async function verifyAgentHostPermissions() {
  const origins = await agentNeededOrigins();
  if (!origins.length) return true; // activeTab still allows per-tab access
  const has = await chrome.permissions.contains({ origins }).catch(() => false);
  if (!has) {
    throw new Error("Host permission for the allowlisted domains hasn't been granted yet. Click \"Grant agent domains\" in settings first.");
  }
  return true;
}
