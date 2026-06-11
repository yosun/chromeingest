// Shared test helpers for the agent-browsing suite.
//
// These utilities let the per-property and example/integration test files run
// the extension modules under plain Node: they mock the `chrome.*` extension
// APIs, `WebSocket`, and `fetch`, bootstrap a jsdom `window`/`document`, and
// provide a small fake-timer harness for reconnect/timeout/confirmation tests.
//
// All mocks capture the calls made against them so tests can assert on them.

// ---------------------------------------------------------------------------
// tiny assertion utilities (kept dependency-free, shared across test files)
// ---------------------------------------------------------------------------

export function ok(name, cond) {
  if (cond) {
    console.log("ok   ", name);
  } else {
    throw new Error(`assertion failed: ${name}`);
  }
}

export function eq(name, got, want) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a === b) {
    console.log("ok   ", name);
  } else {
    throw new Error(`assertion failed: ${name}\n  got:  ${a}\n  want: ${b}`);
  }
}

// ---------------------------------------------------------------------------
// chrome.* mock
// ---------------------------------------------------------------------------

/**
 * Build a stub `chrome` object covering the surfaces the agent modules touch:
 * `tabs`, `scripting`, `storage` (sync/local/session), `runtime`, and
 * `permissions`. Every method records its arguments on `chrome.calls` (a flat
 * array of { api, args }) so tests can assert on the interaction.
 *
 * Options:
 *   tabs:        seed array of tab objects ({ id, url, title, active, windowId })
 *   domResponse: function(message) -> response, used by tabs.sendMessage
 *   captureData: data URL returned by tabs.captureVisibleTab
 *   evalResult:  value returned by scripting.executeScript ([{ result }])
 */
export function makeChromeMock(options = {}) {
  const calls = [];
  const record = (api, args) => { calls.push({ api, args }); };

  const syncStore = { ...(options.syncStore || {}) };
  const localStore = { ...(options.localStore || {}) };
  const sessionStore = { ...(options.sessionStore || {}) };

  const tabsById = new Map();
  let nextTabId = 1;
  for (const t of options.tabs || []) {
    const id = t.id != null ? t.id : nextTabId++;
    tabsById.set(id, { id, windowId: 1, status: "complete", ...t });
    if (id >= nextTabId) nextTabId = id + 1;
  }

  const onUpdatedListeners = new Set();
  const onRemovedListeners = new Set();

  function makeArea(store) {
    return {
      async get(keys) {
        record("storage.get", [keys]);
        if (keys == null) return { ...store };
        if (typeof keys === "string") {
          return keys in store ? { [keys]: store[keys] } : {};
        }
        if (Array.isArray(keys)) {
          const out = {};
          for (const k of keys) if (k in store) out[k] = store[k];
          return out;
        }
        // object of defaults
        const out = {};
        for (const k of Object.keys(keys)) out[k] = k in store ? store[k] : keys[k];
        return out;
      },
      async set(items) {
        record("storage.set", [items]);
        Object.assign(store, items);
      },
      async remove(keys) {
        record("storage.remove", [keys]);
        const arr = Array.isArray(keys) ? keys : [keys];
        for (const k of arr) delete store[k];
      },
      async clear() {
        record("storage.clear", []);
        for (const k of Object.keys(store)) delete store[k];
      }
    };
  }

  const chrome = {
    calls,
    _syncStore: syncStore,
    _localStore: localStore,
    _sessionStore: sessionStore,
    _tabs: tabsById,
    storage: {
      sync: makeArea(syncStore),
      local: makeArea(localStore),
      session: makeArea(sessionStore)
    },
    runtime: {
      lastError: null,
      sendMessage(msg) {
        record("runtime.sendMessage", [msg]);
        // mirror the extension's `.catch(() => {})` usage
        return Promise.resolve();
      },
      onMessage: { addListener() {}, removeListener() {} },
      onStartup: { addListener() {} },
      onInstalled: { addListener() {} },
      getURL(p) { return `chrome-extension://test/${p}`; }
    },
    tabs: {
      async get(id) {
        record("tabs.get", [id]);
        const t = tabsById.get(id);
        if (!t) throw new Error(`No tab with id ${id}`);
        return { ...t };
      },
      async query(info) {
        record("tabs.query", [info]);
        let list = [...tabsById.values()];
        if (info && info.active) list = list.filter((t) => t.active);
        return list.map((t) => ({ ...t }));
      },
      async create(props) {
        record("tabs.create", [props]);
        const id = nextTabId++;
        const tab = { id, windowId: 1, status: "complete", ...props };
        tabsById.set(id, tab);
        return { ...tab };
      },
      async update(id, props) {
        record("tabs.update", [id, props]);
        const t = tabsById.get(id) || {};
        const updated = { ...t, id, ...props };
        tabsById.set(id, updated);
        return { ...updated };
      },
      async remove(id) {
        record("tabs.remove", [id]);
        tabsById.delete(id);
        for (const fn of onRemovedListeners) fn(id, { windowId: 1, isWindowClosing: false });
      },
      async reload(id) { record("tabs.reload", [id]); },
      async goBack(id) { record("tabs.goBack", [id]); },
      async goForward(id) { record("tabs.goForward", [id]); },
      async sendMessage(id, message) {
        record("tabs.sendMessage", [id, message]);
        if (typeof options.domResponse === "function") return options.domResponse(message, id);
        return { ok: true, result: {} };
      },
      async captureVisibleTab(windowId, opts) {
        record("tabs.captureVisibleTab", [windowId, opts]);
        return options.captureData || "data:image/jpeg;base64,TEST";
      },
      onUpdated: {
        addListener(fn) { record("tabs.onUpdated.addListener", []); onUpdatedListeners.add(fn); },
        removeListener(fn) { onUpdatedListeners.delete(fn); }
      },
      onRemoved: {
        addListener(fn) { record("tabs.onRemoved.addListener", []); onRemovedListeners.add(fn); },
        removeListener(fn) { onRemovedListeners.delete(fn); }
      }
    },
    scripting: {
      async executeScript(injection) {
        record("scripting.executeScript", [injection]);
        if (typeof options.executeScript === "function") return options.executeScript(injection);
        if (options.evalResult !== undefined) return [{ result: options.evalResult }];
        return [{ result: undefined }];
      }
    },
    permissions: {
      async contains(perms) { record("permissions.contains", [perms]); return options.permissionsGranted !== false; },
      async request(perms) { record("permissions.request", [perms]); return options.permissionsGranted !== false; },
      async getAll() { record("permissions.getAll", []); return { permissions: [], origins: [] }; }
    },
    // test-only helpers to drive listeners
    _fireTabUpdated(id, info) { for (const fn of onUpdatedListeners) fn(id, info, tabsById.get(id)); },
    _fireTabRemoved(id, info) { for (const fn of onRemovedListeners) fn(id, info || { windowId: 1, isWindowClosing: false }); }
  };

  return chrome;
}

/** Install a chrome mock on globalThis and return a restore function. */
export function installChromeMock(options = {}) {
  const prev = globalThis.chrome;
  const chrome = makeChromeMock(options);
  globalThis.chrome = chrome;
  return { chrome, restore() { globalThis.chrome = prev; } };
}

// ---------------------------------------------------------------------------
// WebSocket mock
// ---------------------------------------------------------------------------

/**
 * Returns a WebSocket mock class plus an `instances` array capturing every
 * socket created. Each instance records sent frames on `.sent`, exposes the
 * connection `url`, and offers `serverOpen()`, `serverMessage(data)`, and
 * `serverClose(code, reason)` to drive the event handlers from the test.
 */
export function makeWebSocketMock() {
  const instances = [];

  class MockWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = MockWebSocket.CONNECTING;
      this.sent = [];
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
      instances.push(this);
    }

    send(data) {
      this.sent.push(data);
    }

    close(code, reason) {
      this.readyState = MockWebSocket.CLOSED;
      if (this.onclose) this.onclose({ code, reason });
    }

    // ---- test drivers ----
    serverOpen() {
      this.readyState = MockWebSocket.OPEN;
      if (this.onopen) this.onopen({});
    }

    serverMessage(data) {
      const payload = typeof data === "string" ? data : JSON.stringify(data);
      if (this.onmessage) this.onmessage({ data: payload });
    }

    serverError() {
      if (this.onerror) this.onerror({});
    }

    serverClose(code = 1006, reason = "") {
      this.readyState = MockWebSocket.CLOSED;
      if (this.onclose) this.onclose({ code, reason });
    }
  }

  MockWebSocket.CONNECTING = 0;
  MockWebSocket.OPEN = 1;
  MockWebSocket.CLOSING = 2;
  MockWebSocket.CLOSED = 3;

  return { MockWebSocket, instances };
}

/** Install a WebSocket mock on globalThis and return a restore function. */
export function installWebSocketMock() {
  const prev = globalThis.WebSocket;
  const { MockWebSocket, instances } = makeWebSocketMock();
  globalThis.WebSocket = MockWebSocket;
  return { MockWebSocket, instances, restore() { globalThis.WebSocket = prev; } };
}

// ---------------------------------------------------------------------------
// fetch mock
// ---------------------------------------------------------------------------

/**
 * Build a `fetch` mock. `handler(url, init)` should return a response
 * descriptor `{ status?, ok?, json?, text? }` (or a Promise of one). When no
 * handler is supplied, a queue of scripted responses is consumed in order.
 * Every call is captured on `fetchMock.calls`.
 */
export function makeFetchMock(handler) {
  const calls = [];
  const queue = Array.isArray(handler) ? [...handler] : null;

  async function fetchMock(url, init = {}) {
    calls.push({ url: String(url), init });
    let desc;
    if (queue) {
      desc = queue.length ? queue.shift() : { status: 204 };
    } else if (typeof handler === "function") {
      desc = await handler(String(url), init);
    } else {
      desc = { status: 204 };
    }
    desc = desc || { status: 204 };
    const status = desc.status != null ? desc.status : 200;
    return {
      status,
      ok: desc.ok != null ? desc.ok : status >= 200 && status < 300,
      async json() {
        if (desc.json !== undefined) return desc.json;
        if (desc.text !== undefined) return JSON.parse(desc.text);
        return {};
      },
      async text() {
        if (desc.text !== undefined) return desc.text;
        if (desc.json !== undefined) return JSON.stringify(desc.json);
        return "";
      }
    };
  }

  fetchMock.calls = calls;
  return fetchMock;
}

/** Install a fetch mock on globalThis and return a restore function. */
export function installFetchMock(handler) {
  const prev = globalThis.fetch;
  const fetchMock = makeFetchMock(handler);
  globalThis.fetch = fetchMock;
  return { fetchMock, restore() { globalThis.fetch = prev; } };
}

// ---------------------------------------------------------------------------
// jsdom bootstrap
// ---------------------------------------------------------------------------

/**
 * Bootstrap a jsdom environment and expose `window`, `document`, and the
 * common DOM globals on `globalThis` so the DOM_Agent content script and
 * DOM-dependent property tests can run under Node.
 *
 * Returns { window, document, restore() } where restore() tears the globals
 * back down and closes the jsdom window.
 */
export async function bootstrapDom(html = "<!DOCTYPE html><html><body></body></html>", options = {}) {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM(html, {
    url: options.url || "https://example.com/",
    pretendToBeVisual: true,
    ...options
  });

  const { window } = dom;
  const GLOBAL_KEYS = [
    "window", "document", "navigator", "location",
    "HTMLElement", "Element", "Node", "Event", "CustomEvent",
    "MouseEvent", "KeyboardEvent", "PointerEvent", "InputEvent",
    "getComputedStyle", "DOMParser", "NodeFilter"
  ];

  // Some globals (e.g. `navigator` on newer Node) are defined with only a
  // getter, so a plain assignment throws. Use defineProperty and fall back to
  // skipping a global we cannot override.
  function setGlobal(key, value) {
    try {
      Object.defineProperty(globalThis, key, {
        value,
        writable: true,
        configurable: true,
        enumerable: true
      });
      return true;
    } catch {
      try {
        globalThis[key] = value;
        return true;
      } catch {
        return false;
      }
    }
  }

  const prev = {};
  const applied = [];
  for (const key of GLOBAL_KEYS) {
    if (window[key] === undefined) continue;
    prev[key] = { had: key in globalThis, value: globalThis[key] };
    if (setGlobal(key, window[key])) applied.push(key);
  }
  setGlobal("window", window);
  setGlobal("document", window.document);

  return {
    window,
    document: window.document,
    restore() {
      for (const key of applied) {
        const p = prev[key];
        if (p && p.had) setGlobal(key, p.value);
        else { try { delete globalThis[key]; } catch { /* ignore */ } }
      }
      window.close();
    }
  };
}

// ---------------------------------------------------------------------------
// fake timers (for reconnect / timeout / confirmation tests)
// ---------------------------------------------------------------------------

/**
 * A minimal deterministic fake-timer harness. Installs replacements for
 * setTimeout/clearTimeout/setInterval/clearInterval/Date.now on globalThis and
 * lets the test advance virtual time with `tick(ms)`.
 *
 * Usage:
 *   const timers = installFakeTimers();
 *   ...code that schedules timers...
 *   await timers.tick(2000);   // fire everything due within 2000ms
 *   timers.restore();
 */
export function installFakeTimers(startTime = 0) {
  let now = startTime;
  let seq = 1;
  const scheduled = new Map(); // id -> { time, fn, args, interval }

  const prev = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    dateNow: Date.now
  };

  function schedule(fn, delay, args, interval) {
    const id = seq++;
    scheduled.set(id, { time: now + Math.max(0, delay || 0), fn, args, interval });
    return id;
  }

  globalThis.setTimeout = (fn, delay, ...args) => schedule(fn, delay, args, 0);
  globalThis.clearTimeout = (id) => { scheduled.delete(id); };
  globalThis.setInterval = (fn, delay, ...args) => schedule(fn, delay, args, delay || 0);
  globalThis.clearInterval = (id) => { scheduled.delete(id); };
  Date.now = () => now;

  async function tick(ms) {
    const target = now + ms;
    // Fire timers in chronological order until we pass the target time.
    while (true) {
      let nextId = null;
      let nextEntry = null;
      for (const [id, entry] of scheduled) {
        if (entry.time <= target && (nextEntry == null || entry.time < nextEntry.time)) {
          nextId = id;
          nextEntry = entry;
        }
      }
      if (nextId == null) break;
      now = nextEntry.time;
      if (nextEntry.interval > 0) {
        nextEntry.time = now + nextEntry.interval;
      } else {
        scheduled.delete(nextId);
      }
      await nextEntry.fn(...(nextEntry.args || []));
      // allow microtasks (awaited promises) to settle between timers
      await Promise.resolve();
    }
    now = target;
  }

  return {
    tick,
    now: () => now,
    pending: () => scheduled.size,
    restore() {
      globalThis.setTimeout = prev.setTimeout;
      globalThis.clearTimeout = prev.clearTimeout;
      globalThis.setInterval = prev.setInterval;
      globalThis.clearInterval = prev.clearInterval;
      Date.now = prev.dateNow;
    }
  };
}
