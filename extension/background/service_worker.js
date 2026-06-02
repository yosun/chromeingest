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
});

chrome.runtime.onStartup?.addListener?.(async () => {
  await chrome.contextMenus.removeAll();
  for (const item of CONTEXT_MENUS) {
    try { await chrome.contextMenus.create(item); } catch {}
  }
});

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
