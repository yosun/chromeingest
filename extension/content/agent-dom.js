// Agent DOM automation content script.
//
// Injected into pages on demand. Performs user-like actions and produces
// observations (an indexed snapshot of interactable elements + page text).
// Each interactable element gets a stable-ish numeric "ref" for the current
// snapshot so the agent can say click(ref) without brittle selectors.
//
// Communicates only with the extension service worker via chrome.runtime
// messages of the form { target: "agent-dom", action, params }.

(() => {
  if (window.__chromeIngestAgentDom) return;
  window.__chromeIngestAgentDom = true;

  // ----- snapshot index -----
  /** @type {Map<number, Element>} */
  let refToEl = new Map();
  /** @type {WeakMap<Element, number>} */
  let elToRef = new WeakMap();
  let refCounter = 0;

  const INTERACTABLE_SELECTOR = [
    "a[href]", "button", "input", "select", "textarea",
    "[role=button]", "[role=link]", "[role=checkbox]", "[role=radio]",
    "[role=tab]", "[role=menuitem]", "[role=switch]", "[role=combobox]",
    "[role=textbox]", "[role=option]", "[contenteditable=true]",
    "[onclick]", "[tabindex]", "summary", "label[for]"
  ].join(",");

  function isVisible(el) {
    if (!(el instanceof Element)) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 1 && rect.height <= 1) return false;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    if (el.hasAttribute("disabled") || el.getAttribute("aria-hidden") === "true") return false;
    return true;
  }

  function inViewport(el) {
    const r = el.getBoundingClientRect();
    const vh = window.innerHeight || document.documentElement.clientHeight;
    const vw = window.innerWidth || document.documentElement.clientWidth;
    return r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw;
  }

  function accessibleName(el) {
    const aria = el.getAttribute("aria-label");
    if (aria) return aria.trim();
    const labelledby = el.getAttribute("aria-labelledby");
    if (labelledby) {
      const txt = labelledby.split(/\s+/).map((id) => document.getElementById(id)?.textContent || "").join(" ").trim();
      if (txt) return txt;
    }
    if (el.id) {
      const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lbl?.textContent) return lbl.textContent.trim();
    }
    const closestLabel = el.closest("label");
    if (closestLabel?.textContent) return closestLabel.textContent.trim();
    if (el.tagName === "INPUT" && (el.type === "submit" || el.type === "button")) return el.value || "";
    const placeholder = el.getAttribute("placeholder");
    if (placeholder) return placeholder.trim();
    const title = el.getAttribute("title");
    if (title) return title.trim();
    const alt = el.getAttribute("alt");
    if (alt) return alt.trim();
    const text = (el.innerText || el.textContent || "").trim();
    return text.slice(0, 200);
  }

  function roleOf(el) {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button") return "button";
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "summary") return "disclosure";
    if (tag === "input") {
      const t = (el.type || "text").toLowerCase();
      if (["button", "submit", "reset", "image"].includes(t)) return "button";
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      return "textbox";
    }
    if (el.isContentEditable) return "textbox";
    return "generic";
  }

  function cssPath(el) {
    if (!(el instanceof Element)) return "";
    if (el.id) return `#${CSS.escape(el.id)}`;
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && parts.length < 8) {
      let part = cur.tagName.toLowerCase();
      const parent = cur.parentElement;
      if (parent) {
        const sibs = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
        if (sibs.length > 1) part += `:nth-of-type(${sibs.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      if (cur.id) { parts[0] = `#${CSS.escape(cur.id)}`; break; }
      cur = cur.parentElement;
    }
    return parts.join(" > ");
  }

  function buildSnapshot(opts = {}) {
    const { viewportOnly = false, max = 200 } = opts;
    refToEl = new Map();
    elToRef = new WeakMap();
    refCounter = 0;

    const all = Array.from(document.querySelectorAll(INTERACTABLE_SELECTOR));
    const nodes = [];
    for (const el of all) {
      if (!isVisible(el)) continue;
      if (viewportOnly && !inViewport(el)) continue;
      const ref = ++refCounter;
      refToEl.set(ref, el);
      elToRef.set(el, ref);
      const r = el.getBoundingClientRect();
      const node = {
        ref,
        role: roleOf(el),
        name: accessibleName(el),
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute("type") || undefined,
        value: ("value" in el && typeof el.value === "string") ? el.value.slice(0, 200) : undefined,
        checked: ("checked" in el) ? !!el.checked : undefined,
        disabled: !!el.disabled || el.getAttribute("aria-disabled") === "true",
        href: el.getAttribute("href") || undefined,
        placeholder: el.getAttribute("placeholder") || undefined,
        inViewport: inViewport(el),
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
        selector: cssPath(el)
      };
      // prune empty fields
      Object.keys(node).forEach((k) => node[k] === undefined && delete node[k]);
      nodes.push(node);
      if (nodes.length >= max) break;
    }
    return nodes;
  }

  function pageText(limit = 12000) {
    const main = document.querySelector("main, [role=main], article") || document.body;
    return (main?.innerText || document.body?.innerText || "").replace(/\n{3,}/g, "\n\n").trim().slice(0, limit);
  }

  function getState() {
    const sel = window.getSelection?.();
    return {
      url: location.href,
      title: document.title,
      readyState: document.readyState,
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      scrollHeight: document.documentElement.scrollHeight,
      viewport: { w: window.innerWidth, h: window.innerHeight },
      selection: sel && !sel.isCollapsed ? sel.toString().slice(0, 2000) : "",
      hasModal: !!document.querySelector("[role=dialog], [aria-modal=true]")
    };
  }

  // Describe the live document so a stale/detached ref error tells the agent
  // what page it is actually looking at, alongside the re-snapshot request.
  function docStateSuffix() {
    return ` Take a fresh snapshot. Current document state: ` +
      `url=${location.href}, title=${JSON.stringify(document.title)}, readyState=${document.readyState}.`;
  }

  // ----- element resolution -----
  function resolve(params) {
    if (params == null) throw new Error("Missing target");
    if (typeof params.ref === "number") {
      const el = refToEl.get(params.ref);
      if (!el) throw new Error(`Stale ref ${params.ref}: not in the current page state.` + docStateSuffix());
      if (!el.isConnected) throw new Error(`Element for ref ${params.ref} is detached from the document.` + docStateSuffix());
      return el;
    }
    if (typeof params.selector === "string") {
      const el = document.querySelector(params.selector);
      if (!el) throw new Error(`No element matches selector: ${params.selector}`);
      return el;
    }
    if (typeof params.text === "string") {
      const el = findByText(params.text);
      if (!el) throw new Error(`No clickable element with text: ${params.text}`);
      return el;
    }
    throw new Error("Target must include ref, selector, or text");
  }

  function findByText(text) {
    const needle = text.trim().toLowerCase();
    const candidates = Array.from(document.querySelectorAll(INTERACTABLE_SELECTOR)).filter(isVisible);
    // exact first, then contains
    let best = candidates.find((el) => accessibleName(el).trim().toLowerCase() === needle);
    if (best) return best;
    return candidates.find((el) => accessibleName(el).toLowerCase().includes(needle));
  }

  // ----- user-like helpers -----
  function delay(ms) { return new Promise((r) => setTimeout(r, ms)); }

  async function scrollIntoView(el) {
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" in document.documentElement.style ? "instant" : "auto" });
    await delay(30);
  }

  function fireMouse(el, type, opts = {}) {
    const r = el.getBoundingClientRect();
    const ev = new MouseEvent(type, {
      bubbles: true, cancelable: true, view: window,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
      ...opts
    });
    el.dispatchEvent(ev);
  }

  async function clickEl(el, params = {}) {
    await scrollIntoView(el);
    if (params.button === "right") {
      fireMouse(el, "contextmenu", { button: 2 });
      return;
    }
    fireMouse(el, "pointerdown");
    fireMouse(el, "mousedown");
    el.focus?.({ preventScroll: true });
    fireMouse(el, "pointerup");
    fireMouse(el, "mouseup");
    if (params.clickCount === 2) {
      fireMouse(el, "click", { detail: 1 });
      fireMouse(el, "dblclick", { detail: 2 });
    } else {
      fireMouse(el, "click", { detail: 1 });
    }
    // For anchors that rely on default nav and weren't triggered by synthetic click.
    if (el.tagName === "A" && el.href && params.followHref !== false) {
      // Let the synthetic click's default happen; if SPA intercepts, fine.
    }
  }

  function setNativeValue(el, value) {
    const proto = el.tagName === "TEXTAREA"
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;
  }

  async function typeInto(el, text, params = {}) {
    await scrollIntoView(el);
    el.focus?.({ preventScroll: true });
    const editable = el.isContentEditable;
    if (!editable && !("value" in el)) throw new Error("Element is not text-editable");

    if (params.clear !== false) {
      if (editable) el.textContent = "";
      else setNativeValue(el, "");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }

    const perChar = params.delay ?? 0;
    if (perChar > 0) {
      for (const ch of text) {
        el.dispatchEvent(new KeyboardEvent("keydown", { key: ch, bubbles: true }));
        if (editable) el.textContent += ch;
        else setNativeValue(el, (el.value || "") + ch);
        el.dispatchEvent(new InputEvent("input", { bubbles: true, data: ch, inputType: "insertText" }));
        el.dispatchEvent(new KeyboardEvent("keyup", { key: ch, bubbles: true }));
        await delay(perChar);
      }
    } else {
      if (editable) el.textContent = text;
      else setNativeValue(el, text);
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    }
    el.dispatchEvent(new Event("change", { bubbles: true }));
    if (params.pressEnter) {
      pressKeyOn(el, "Enter");
    }
  }

  async function uploadTo(el, params = {}) {
    // Resolve to the actual <input type=file>: the target may be a label or
    // wrapper, so fall back to a descendant file input when needed.
    let input = el;
    if (!(input.tagName === "INPUT" && (input.type || "").toLowerCase() === "file")) {
      input = el.querySelector?.('input[type="file"]') || null;
    }
    if (!input) throw new Error("upload target is not a file input");

    await scrollIntoView(input);
    input.focus?.({ preventScroll: true });

    // Build the file list from provided descriptors. Each file may specify a
    // name, MIME type, and text content; the browser blocks setting a raw path,
    // so synthesized File objects stand in for user-picked files.
    const specs = params.files || (params.name != null || params.content != null ? [params] : []);
    if (!specs.length) throw new Error("upload requires at least one file descriptor");
    const dt = new DataTransfer();
    for (const spec of specs) {
      const name = spec.name || "upload.bin";
      const type = spec.type || spec.mimeType || "application/octet-stream";
      const content = spec.content != null ? String(spec.content) : "";
      dt.items.add(new File([content], name, { type }));
    }

    if (!params.multiple && dt.files.length > 1) {
      throw new Error("upload received multiple files for a single-file input");
    }
    input.files = dt.files;

    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return { uploaded: Array.from(dt.files).map((f) => f.name), count: dt.files.length };
  }

  function pressKeyOn(el, key, params = {}) {
    const target = el || document.activeElement || document.body;
    const init = {
      key,
      code: keyToCode(key),
      bubbles: true,
      cancelable: true,
      ctrlKey: !!params.ctrl,
      metaKey: !!params.meta,
      shiftKey: !!params.shift,
      altKey: !!params.alt
    };
    target.dispatchEvent(new KeyboardEvent("keydown", init));
    target.dispatchEvent(new KeyboardEvent("keypress", init));
    target.dispatchEvent(new KeyboardEvent("keyup", init));
  }

  function keyToCode(key) {
    if (key.length === 1) {
      const c = key.toUpperCase();
      if (c >= "A" && c <= "Z") return "Key" + c;
      if (c >= "0" && c <= "9") return "Digit" + c;
    }
    const map = { Enter: "Enter", Tab: "Tab", Escape: "Escape", " ": "Space", Backspace: "Backspace", ArrowUp: "ArrowUp", ArrowDown: "ArrowDown", ArrowLeft: "ArrowLeft", ArrowRight: "ArrowRight" };
    return map[key] || key;
  }

  async function waitFor(params = {}) {
    const timeout = Math.min(params.timeout ?? 8000, 30000);
    const start = Date.now();
    const poll = 120;
    while (Date.now() - start < timeout) {
      if (params.selector && document.querySelector(params.selector)) return { matched: "selector" };
      if (params.text) {
        const bodyText = document.body?.innerText || "";
        if (bodyText.toLowerCase().includes(params.text.toLowerCase())) return { matched: "text" };
      }
      if (params.gone && !document.querySelector(params.gone)) return { matched: "gone" };
      if (params.readyState && document.readyState === params.readyState) return { matched: "readyState" };
      if (!params.selector && !params.text && !params.gone && !params.readyState) {
        await delay(Math.min(timeout, params.ms ?? 500));
        return { matched: "delay" };
      }
      await delay(poll);
    }
    throw new Error("waitFor timed out");
  }

  function highlightMarks(nodes) {
    // Draw numbered boxes for screenshot "set-of-marks". Removed by clearMarks.
    clearMarks();
    const layer = document.createElement("div");
    layer.id = "__chrome-ingest-marks";
    Object.assign(layer.style, { position: "fixed", inset: "0", zIndex: "2147483646", pointerEvents: "none" });
    for (const n of nodes) {
      if (!n.inViewport) continue;
      const box = document.createElement("div");
      Object.assign(box.style, {
        position: "fixed", left: n.rect.x + "px", top: n.rect.y + "px",
        width: n.rect.w + "px", height: n.rect.h + "px",
        outline: "2px solid #e8453c", boxSizing: "border-box", pointerEvents: "none"
      });
      const tag = document.createElement("span");
      tag.textContent = String(n.ref);
      Object.assign(tag.style, {
        position: "absolute", top: "-2px", left: "-2px", background: "#e8453c",
        color: "#fff", font: "10px/1 sans-serif", padding: "1px 3px", borderRadius: "0 0 3px 0"
      });
      box.appendChild(tag);
      layer.appendChild(box);
    }
    document.documentElement.appendChild(layer);
  }

  function clearMarks() {
    document.getElementById("__chrome-ingest-marks")?.remove();
  }

  // ----- dispatch -----
  async function handle(action, params = {}) {
    switch (action) {
      case "getState":
        return getState();
      case "snapshot": {
        const nodes = buildSnapshot(params);
        const result = { url: location.href, title: document.title, elements: nodes, count: nodes.length };
        if (params.withText) result.text = pageText(params.textLimit);
        if (params.marks) highlightMarks(nodes);
        return result;
      }
      case "clearMarks":
        clearMarks();
        return { ok: true };
      case "extract":
        return {
          url: location.href,
          title: document.title,
          text: pageText(params.limit ?? 20000),
          html: params.withHtml ? document.documentElement.outerHTML.slice(0, 500000) : undefined
        };
      case "click": {
        const el = resolve(params);
        await clickEl(el, params);
        return { clicked: true, ref: params.ref, name: accessibleName(el) };
      }
      case "type": {
        const el = resolve(params);
        await typeInto(el, params.text ?? "", params);
        return { typed: true, ref: params.ref };
      }
      case "upload": {
        const el = resolve(params);
        return await uploadTo(el, params);
      }
      case "pressKey": {
        const el = params.ref != null || params.selector ? resolve(params) : null;
        pressKeyOn(el, params.key, params);
        return { pressed: params.key };
      }
      case "hover": {
        const el = resolve(params);
        await scrollIntoView(el);
        fireMouse(el, "pointerover");
        fireMouse(el, "mouseover");
        fireMouse(el, "mousemove");
        return { hovered: true };
      }
      case "selectOption": {
        const el = resolve(params);
        if (el.tagName !== "SELECT") throw new Error("selectOption target is not a <select>");
        const wanted = params.value ?? params.label;
        let matched = false;
        for (const opt of el.options) {
          if (opt.value === params.value || opt.label === params.label || opt.text === params.label) {
            opt.selected = true; matched = true; break;
          }
        }
        if (!matched) throw new Error(`No option matches ${JSON.stringify(wanted)}`);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return { selected: wanted };
      }
      case "scroll": {
        if (params.ref != null || params.selector) {
          const el = resolve(params);
          await scrollIntoView(el);
          return { scrolledTo: params.ref ?? params.selector };
        }
        const dy = params.dy ?? (params.direction === "up" ? -window.innerHeight * 0.8 : window.innerHeight * 0.8);
        const dx = params.dx ?? 0;
        if (params.top) window.scrollTo({ top: 0 });
        else if (params.bottom) window.scrollTo({ top: document.documentElement.scrollHeight });
        else window.scrollBy({ top: dy, left: dx });
        await delay(60);
        return { scrollY: window.scrollY };
      }
      case "waitFor":
        return await waitFor(params);
      default:
        throw new Error(`Unknown agent-dom action: ${action}`);
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.target !== "agent-dom") return false;
    (async () => {
      try {
        const result = await handle(message.action, message.params || {});
        sendResponse({ ok: true, result });
      } catch (err) {
        sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
      }
    })();
    return true;
  });
})();
