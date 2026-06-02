// This module exports a single function that is injected into the page via
// chrome.scripting.executeScript({ func: pageCapture, args: [action] }). It
// must be self-contained (no imports, no closures from the outer module) and
// JSON-serializable on call.
//
// Returns a capture object: { kind, source, url, title, meta, payload, text, markdown }
// or null if no selection was found in selection mode.

export function pageCapture(action) {
  function htmlToMarkdown(rootEl) {
    if (!rootEl) return "";
    const BLOCKS = new Set(["DIV","P","SECTION","ARTICLE","HEADER","FOOTER","MAIN","NAV","ASIDE","UL","OL","BLOCKQUOTE","PRE","TABLE","FIGURE"]);
    const esc = (s) => s.replace(/([\\`*_{}\[\]()#+\-.!>])/g, "\\$1");
    function walk(node, ctx) {
      if (node.nodeType === Node.TEXT_NODE) {
        const t = node.nodeValue.replace(/\s+/g, " ");
        if (!t.trim() && !ctx.preserveSpace) return "";
        return ctx.inCode ? t : esc(t);
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return "";
      const el = node;
      const view = el.ownerDocument.defaultView;
      const style = view ? view.getComputedStyle(el) : null;
      if (style && (style.display === "none" || style.visibility === "hidden")) return "";
      const tag = el.tagName;
      if (["SCRIPT","STYLE","NOSCRIPT","TEMPLATE","IFRAME"].includes(tag)) return "";
      const kids = () => Array.from(el.childNodes).map((n) => walk(n, ctx)).join("");
      switch (tag) {
        case "BR": return "  \n";
        case "HR": return "\n\n---\n\n";
        case "H1": return `\n\n# ${kids()}\n\n`;
        case "H2": return `\n\n## ${kids()}\n\n`;
        case "H3": return `\n\n### ${kids()}\n\n`;
        case "H4": return `\n\n#### ${kids()}\n\n`;
        case "H5": return `\n\n##### ${kids()}\n\n`;
        case "H6": return `\n\n###### ${kids()}\n\n`;
        case "STRONG": case "B": return `**${kids()}**`;
        case "EM": case "I": return `*${kids()}*`;
        case "CODE":
          if (ctx.inPre) return kids();
          return "`" + Array.from(el.childNodes).map((n) => walk(n, { ...ctx, inCode: true })).join("") + "`";
        case "PRE":
          return "\n\n```\n" + Array.from(el.childNodes).map((n) => walk(n, { ...ctx, inPre: true, inCode: true, preserveSpace: true })).join("").replace(/\n$/, "") + "\n```\n\n";
        case "BLOCKQUOTE":
          return "\n\n" + kids().trim().split("\n").map((l) => "> " + l).join("\n") + "\n\n";
        case "A": {
          const href = el.getAttribute("href") || "";
          const txt = kids().trim();
          if (!href) return txt;
          if (!txt) return `<${href}>`;
          return `[${txt}](${href})`;
        }
        case "IMG": {
          const alt = el.getAttribute("alt") || "";
          const src = el.getAttribute("src") || "";
          if (!src) return "";
          return `![${alt}](${src})`;
        }
        case "UL": case "OL": {
          const items = Array.from(el.children).filter((c) => c.tagName === "LI");
          const ord = tag === "OL";
          return "\n\n" + items.map((li, i) => {
            const inner = Array.from(li.childNodes).map((n) => walk(n, ctx)).join("").trim();
            return (ord ? `${i + 1}. ` : "- ") + inner.replace(/\n/g, "\n  ");
          }).join("\n") + "\n\n";
        }
        case "TABLE": {
          const rows = Array.from(el.querySelectorAll("tr"));
          if (!rows.length) return "";
          const cells = rows.map((r) => Array.from(r.querySelectorAll("th,td")).map((c) => walk(c, ctx).replace(/\n+/g, " ").trim()));
          const fmt = (cols) => "| " + cols.join(" | ") + " |";
          const header = cells[0]; const sep = header.map(() => "---");
          return "\n\n" + [fmt(header), fmt(sep), ...cells.slice(1).map(fmt)].join("\n") + "\n\n";
        }
        default:
          return BLOCKS.has(tag) ? `\n\n${kids()}\n\n` : kids();
      }
    }
    return walk(rootEl, { inCode: false, inPre: false, preserveSpace: false }).replace(/\u00a0/g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  function pageMeta() {
    const get = (s) => document.querySelector(s)?.getAttribute("content") || "";
    const og = (k) => get(`meta[property="og:${k}"]`) || get(`meta[name="og:${k}"]`);
    return {
      description: get('meta[name="description"]') || og("description"),
      ogTitle: og("title"),
      ogImage: og("image"),
      siteName: og("site_name"),
      author: get('meta[name="author"]'),
      publishedTime: og("article:published_time") || get('meta[name="article:published_time"]'),
      lang: document.documentElement.lang || ""
    };
  }

  function findArticleRoot() {
    const candidates = [
      document.querySelector("article"),
      document.querySelector("[role='main'] article"),
      document.querySelector("main article"),
      document.querySelector("main"),
      document.querySelector("[role='main']")
    ].filter(Boolean);
    let best = candidates[0] || document.body;
    let bestScore = (best.innerText || "").length;
    for (const c of candidates) {
      const s = (c.innerText || "").length;
      if (s > bestScore) { best = c; bestScore = s; }
    }
    return best;
  }

  function captureSelection() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    const frag = range.cloneContents();
    const div = document.createElement("div");
    div.appendChild(frag);
    return {
      kind: "selection",
      source: "page",
      url: location.href,
      title: document.title,
      meta: pageMeta(),
      payload: { html: div.innerHTML },
      text: sel.toString(),
      markdown: htmlToMarkdown(div)
    };
  }

  function captureArticle() {
    const root = findArticleRoot();
    return {
      kind: "article",
      source: "page",
      url: location.href,
      title: document.title,
      meta: pageMeta(),
      payload: { rootTag: root.tagName.toLowerCase() },
      text: (root.innerText || "").trim(),
      markdown: htmlToMarkdown(root)
    };
  }

  function capturePage() {
    return {
      kind: "page",
      source: "page",
      url: location.href,
      title: document.title,
      meta: pageMeta(),
      payload: {},
      text: (document.body?.innerText || "").trim(),
      markdown: htmlToMarkdown(document.body)
    };
  }

  let capture = null;
  if (action === "selection") capture = captureSelection();
  else if (action === "article") capture = captureArticle();
  else if (action === "page") capture = capturePage();
  else capture = captureSelection() || captureArticle();
  return capture;
}
