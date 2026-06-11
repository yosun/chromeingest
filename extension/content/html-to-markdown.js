// Pragmatic HTML-to-Markdown converter shared by content scripts.
// Not bulletproof; aimed at "good enough" for emails, articles, and selections.

(function () {
  const BLOCKS = new Set([
    "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DETAILS", "DIV", "DL", "FIELDSET",
    "FIGCAPTION", "FIGURE", "FOOTER", "FORM", "HEADER", "HGROUP", "HR", "MAIN",
    "NAV", "OL", "P", "PRE", "SECTION", "TABLE", "UL", "BR"
  ]);

  function isVisible(el) {
    if (!(el instanceof Element)) return true;
    // Detached documents (e.g. DOMParser output) have no defaultView; treat
    // their elements as visible rather than crashing.
    const view = el.ownerDocument.defaultView;
    if (!view) return true;
    const style = view.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return true;
  }

  function escapeMd(text) {
    return text.replace(/([\\`*_{}\[\]()#+\-.!>])/g, "\\$1");
  }

  function walk(node, ctx) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.nodeValue.replace(/\s+/g, " ");
      if (!text.trim() && !ctx.preserveSpace) return "";
      if (ctx.inCode) return text;
      return escapeMd(text);
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const el = node;
    if (!isVisible(el)) return "";
    const tag = el.tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEMPLATE") return "";

    const childText = () => Array.from(el.childNodes).map((n) => walk(n, ctx)).join("");

    switch (tag) {
      case "BR": return "  \n";
      case "HR": return "\n\n---\n\n";
      case "H1": return `\n\n# ${childText()}\n\n`;
      case "H2": return `\n\n## ${childText()}\n\n`;
      case "H3": return `\n\n### ${childText()}\n\n`;
      case "H4": return `\n\n#### ${childText()}\n\n`;
      case "H5": return `\n\n##### ${childText()}\n\n`;
      case "H6": return `\n\n###### ${childText()}\n\n`;
      case "STRONG":
      case "B": return `**${childText()}**`;
      case "EM":
      case "I": return `*${childText()}*`;
      case "CODE": {
        if (ctx.inPre) return childText();
        const next = { ...ctx, inCode: true };
        const inner = Array.from(el.childNodes).map((n) => walk(n, next)).join("");
        return "`" + inner + "`";
      }
      case "PRE": {
        const next = { ...ctx, inPre: true, inCode: true, preserveSpace: true };
        const inner = Array.from(el.childNodes).map((n) => walk(n, next)).join("");
        return "\n\n```\n" + inner.replace(/\n$/, "") + "\n```\n\n";
      }
      case "BLOCKQUOTE": {
        const inner = childText().trim();
        return "\n\n" + inner.split("\n").map((l) => "> " + l).join("\n") + "\n\n";
      }
      case "A": {
        const href = el.getAttribute("href") || "";
        const text = childText().trim();
        if (!href) return text;
        if (!text) return `<${href}>`;
        return `[${text}](${href})`;
      }
      case "IMG": {
        const alt = el.getAttribute("alt") || "";
        const src = el.getAttribute("src") || "";
        if (!src) return "";
        return `![${alt}](${src})`;
      }
      case "UL":
      case "OL": {
        const items = Array.from(el.children).filter((c) => c.tagName === "LI");
        const ordered = tag === "OL";
        const lines = items.map((li, i) => {
          const inner = Array.from(li.childNodes).map((n) => walk(n, ctx)).join("").trim();
          const prefix = ordered ? `${i + 1}. ` : `- `;
          return prefix + inner.replace(/\n/g, "\n  ");
        });
        return "\n\n" + lines.join("\n") + "\n\n";
      }
      case "TABLE": {
        const rows = Array.from(el.querySelectorAll("tr"));
        if (!rows.length) return "";
        const cells = rows.map((r) =>
          Array.from(r.querySelectorAll("th,td")).map((c) =>
            walk(c, ctx).replace(/\n+/g, " ").trim()
          )
        );
        if (!cells[0]?.length) return "";
        const header = cells[0];
        const sep = header.map(() => "---");
        const body = cells.slice(1);
        const fmt = (cols) => "| " + cols.join(" | ") + " |";
        return "\n\n" + [fmt(header), fmt(sep), ...body.map(fmt)].join("\n") + "\n\n";
      }
      default: {
        const text = childText();
        if (BLOCKS.has(tag)) return `\n\n${text}\n\n`;
        return text;
      }
    }
  }

  function htmlToMarkdown(input) {
    let root;
    if (typeof input === "string") {
      const doc = new DOMParser().parseFromString(input, "text/html");
      root = doc.body;
    } else if (input instanceof Element) {
      root = input;
    } else if (input instanceof DocumentFragment) {
      root = input;
    } else {
      return "";
    }
    const md = walk(root, { inCode: false, inPre: false, preserveSpace: false });
    return md
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function elementToText(el) {
    if (!el) return "";
    return (el.innerText || el.textContent || "").replace(/\u00a0/g, " ").replace(/\s+\n/g, "\n").trim();
  }

  // Expose on window so other content scripts in the same document can use it.
  window.__chromeIngestHtmlToMarkdown = htmlToMarkdown;
  window.__chromeIngestElementToText = elementToText;
})();
