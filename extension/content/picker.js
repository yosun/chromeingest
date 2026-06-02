// Element picker. Injected on-demand by the service worker via
// chrome.scripting.executeScript. Highlights elements on hover and on click
// captures the chosen element, posting it back via chrome.runtime.sendMessage.

(() => {
  if (window.__chromeIngestPickerActive) return "already-active";
  window.__chromeIngestPickerActive = true;

  const overlay = document.createElement("div");
  overlay.id = "__chrome-ingest-overlay";
  Object.assign(overlay.style, {
    position: "fixed",
    pointerEvents: "none",
    zIndex: "2147483647",
    border: "2px solid #1a73e8",
    background: "rgba(26,115,232,0.12)",
    transition: "all 60ms ease",
    boxSizing: "border-box",
    top: "0", left: "0", width: "0", height: "0"
  });
  const hint = document.createElement("div");
  hint.id = "__chrome-ingest-hint";
  Object.assign(hint.style, {
    position: "fixed",
    bottom: "16px",
    left: "16px",
    zIndex: "2147483647",
    background: "#1a1a1a",
    color: "#fff",
    padding: "8px 12px",
    borderRadius: "6px",
    font: "12px/1.4 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif",
    pointerEvents: "none",
    boxShadow: "0 2px 12px rgba(0,0,0,0.25)"
  });
  hint.textContent = "Click to capture · Esc to cancel · ↑/↓ to widen/narrow";
  document.documentElement.appendChild(overlay);
  document.documentElement.appendChild(hint);

  let current = null;

  function position(el) {
    if (!el) { overlay.style.width = "0"; overlay.style.height = "0"; return; }
    const r = el.getBoundingClientRect();
    overlay.style.top = `${r.top}px`;
    overlay.style.left = `${r.left}px`;
    overlay.style.width = `${r.width}px`;
    overlay.style.height = `${r.height}px`;
  }

  function move(e) {
    const x = e.clientX, y = e.clientY;
    overlay.style.display = "none";
    const el = document.elementFromPoint(x, y);
    overlay.style.display = "";
    if (!el || el === overlay || el === hint) return;
    current = el;
    position(el);
  }

  function htmlToMarkdown(rootEl) {
    if (!rootEl) return "";
    function esc(s) { return s.replace(/([\\`*_{}\[\]()#+\-.!>])/g, "\\$1"); }
    const BLOCKS = new Set(["DIV", "P", "SECTION", "ARTICLE", "UL", "OL", "BLOCKQUOTE", "PRE", "TABLE", "FIGURE", "HEADER", "FOOTER", "MAIN", "NAV", "ASIDE"]);
    function walk(node, ctx) {
      if (node.nodeType === Node.TEXT_NODE) {
        const t = node.nodeValue.replace(/\s+/g, " ");
        if (!t.trim() && !ctx.preserveSpace) return "";
        return ctx.inCode ? t : esc(t);
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return "";
      const el = node;
      const tag = el.tagName;
      if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "IFRAME"].includes(tag)) return "";
      const kids = () => Array.from(el.childNodes).map((n) => walk(n, ctx)).join("");
      switch (tag) {
        case "BR": return "  \n";
        case "HR": return "\n\n---\n\n";
        case "H1": return `\n\n# ${kids()}\n\n`;
        case "H2": return `\n\n## ${kids()}\n\n`;
        case "H3": return `\n\n### ${kids()}\n\n`;
        case "STRONG": case "B": return `**${kids()}**`;
        case "EM": case "I": return `*${kids()}*`;
        case "CODE": return ctx.inPre ? kids() : "`" + Array.from(el.childNodes).map((n) => walk(n, { ...ctx, inCode: true })).join("") + "`";
        case "PRE": return "\n\n```\n" + Array.from(el.childNodes).map((n) => walk(n, { ...ctx, inPre: true, inCode: true, preserveSpace: true })).join("") + "\n```\n\n";
        case "A": {
          const href = el.getAttribute("href") || "";
          const txt = kids().trim();
          return href ? `[${txt}](${href})` : txt;
        }
        case "IMG": {
          const src = el.getAttribute("src") || "";
          const alt = el.getAttribute("alt") || "";
          return src ? `![${alt}](${src})` : "";
        }
        case "UL": case "OL": {
          const items = Array.from(el.children).filter((c) => c.tagName === "LI");
          const ord = tag === "OL";
          return "\n\n" + items.map((li, i) => (ord ? `${i + 1}. ` : "- ") + Array.from(li.childNodes).map((n) => walk(n, ctx)).join("").trim()).join("\n") + "\n\n";
        }
        default:
          return BLOCKS.has(tag) ? `\n\n${kids()}\n\n` : kids();
      }
    }
    return walk(rootEl, { inCode: false, inPre: false, preserveSpace: false }).replace(/\u00a0/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  }

  function uniqueSelector(el) {
    if (!(el instanceof Element)) return "";
    if (el.id) return `#${CSS.escape(el.id)}`;
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && parts.length < 6) {
      let part = cur.tagName.toLowerCase();
      const cls = (cur.className || "").toString().trim().split(/\s+/).filter(Boolean).slice(0, 2);
      if (cls.length) part += "." + cls.map(CSS.escape).join(".");
      const parent = cur.parentNode;
      if (parent) {
        const sibs = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
        if (sibs.length > 1) part += `:nth-of-type(${sibs.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      cur = cur.parentElement;
    }
    return parts.join(" > ");
  }

  function cleanup() {
    overlay.remove();
    hint.remove();
    document.removeEventListener("mousemove", move, true);
    document.removeEventListener("click", click, true);
    document.removeEventListener("keydown", key, true);
    window.__chromeIngestPickerActive = false;
  }

  function capture(el) {
    if (!el) return;
    const capture = {
      kind: "picked",
      source: "page",
      url: location.href,
      title: document.title,
      meta: { selector: uniqueSelector(el), tag: el.tagName.toLowerCase() },
      payload: { html: el.outerHTML },
      text: (el.innerText || "").trim(),
      markdown: htmlToMarkdown(el)
    };
    chrome.runtime.sendMessage({ type: "picker:captured", capture });
  }

  function click(e) {
    e.preventDefault();
    e.stopPropagation();
    capture(current);
    cleanup();
  }

  function key(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      cleanup();
      chrome.runtime.sendMessage({ type: "picker:cancelled" });
    } else if (e.key === "ArrowUp") {
      if (current?.parentElement && current.parentElement !== document.body) {
        current = current.parentElement;
        position(current);
        e.preventDefault();
      }
    } else if (e.key === "ArrowDown") {
      const child = current?.querySelector("*");
      if (child) {
        current = child;
        position(current);
        e.preventDefault();
      }
    }
  }

  document.addEventListener("mousemove", move, true);
  document.addEventListener("click", click, true);
  document.addEventListener("keydown", key, true);
  return "picker-armed";
})();
