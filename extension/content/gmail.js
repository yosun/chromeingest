// Gmail-aware capture content script.
// Listens for messages from the background service worker and extracts the
// currently open thread/message.

(function () {
  const htmlToMarkdown = window.__chromeIngestHtmlToMarkdown;
  const elementToText = window.__chromeIngestElementToText;

  function findThreadContainer() {
    // Gmail uses h7W as the open conversation container in most layouts.
    return (
      document.querySelector(".nH .if .h7") ||
      document.querySelector("[role='main'] .nH .if") ||
      document.querySelector("[role='main']") ||
      document.body
    );
  }

  function getSubject() {
    const h2 = document.querySelector("h2.hP");
    if (h2) return h2.textContent.trim();
    const data = document.querySelector("[data-thread-perm-id] h2");
    if (data) return data.textContent.trim();
    return document.title.replace(/\s*-\s*Gmail.*$/, "").trim();
  }

  function parseAddress(text) {
    if (!text) return null;
    const m = text.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
    if (m) return { name: m[1].replace(/^"|"$/g, "").trim(), email: m[2].trim() };
    if (text.includes("@")) return { name: "", email: text.trim() };
    return { name: text.trim(), email: "" };
  }

  function extractMessageBlock(block) {
    // Gmail message: header element ".gE", body ".a3s.aiL" or ".ii.gt"
    const headerEl = block.querySelector(".gE");
    const bodyEl = block.querySelector(".a3s") || block.querySelector(".ii.gt");
    const dateEl = block.querySelector(".g3, .gK .g3, [data-tooltip-contained]");
    const fromName = block.querySelector(".gD")?.getAttribute("name") || block.querySelector(".gD")?.textContent?.trim() || "";
    const fromEmail = block.querySelector(".gD")?.getAttribute("email") || "";

    const recipients = Array.from(block.querySelectorAll(".g2 .gI .g2, .g2 .akl, .g2 span[email]"))
      .map((n) => parseAddress(n.getAttribute("email") || n.textContent))
      .filter(Boolean);

    const html = bodyEl ? bodyEl.innerHTML : "";
    const text = bodyEl ? elementToText(bodyEl) : "";
    const markdown = bodyEl ? htmlToMarkdown(bodyEl) : "";

    const attachments = Array.from(block.querySelectorAll(".aZo, .aQH .aV3"))
      .map((a) => {
        const name = a.querySelector(".aV3, .aQA, [download]")?.textContent?.trim() ||
          a.getAttribute("download") || "";
        const link = a.querySelector("a[download]")?.href || "";
        return name || link ? { name, url: link } : null;
      })
      .filter(Boolean);

    return {
      from: { name: fromName, email: fromEmail },
      recipients,
      date: dateEl?.getAttribute("title") || dateEl?.textContent?.trim() || "",
      html,
      text,
      markdown,
      attachments
    };
  }

  function extractThread() {
    const subject = getSubject();
    const container = findThreadContainer();
    // Each open message in a thread is `.gs` or `.adn`; collapsed messages are `.kQ` (skip).
    const messageBlocks = Array.from(container.querySelectorAll(".gs, .adn"));
    const messages = messageBlocks.length
      ? messageBlocks.map(extractMessageBlock)
      : [extractMessageBlock(container)];
    const url = location.href;
    const threadId = (url.match(/#[^/]+\/([A-Za-z0-9]+)/) || [])[1] || "";

    const combinedMarkdown = messages
      .map((m) => {
        const header = `**From:** ${m.from?.name || ""} <${m.from?.email || ""}>\n**Date:** ${m.date}`;
        return `### Message\n${header}\n\n${m.markdown}`;
      })
      .join("\n\n---\n\n");

    return {
      kind: "gmail.thread",
      source: "gmail",
      url,
      title: subject,
      meta: {
        threadId,
        subject,
        messageCount: messages.length,
        participants: Array.from(
          new Set(messages.map((m) => m.from?.email).filter(Boolean))
        )
      },
      payload: {
        subject,
        threadId,
        messages
      },
      text: messages.map((m) => `From: ${m.from?.email || ""}\nDate: ${m.date}\n\n${m.text}`).join("\n\n---\n\n"),
      markdown: `# ${subject}\n\n${combinedMarkdown}`
    };
  }

  function extractCurrentMessage() {
    // Find the currently expanded message (Gmail marks the open one with .h7 or .ads with .gs visible).
    const open = document.querySelector(".gs.adn:not(.kQ)") ||
      document.querySelector(".gs:not(.kQ)") ||
      document.querySelector(".adn");
    if (!open) return extractThread();
    const msg = extractMessageBlock(open);
    return {
      kind: "gmail.message",
      source: "gmail",
      url: location.href,
      title: getSubject(),
      meta: { subject: getSubject(), from: msg.from, date: msg.date },
      payload: msg,
      text: msg.text,
      markdown: `# ${getSubject()}\n\n**From:** ${msg.from?.name || ""} <${msg.from?.email || ""}>\n**Date:** ${msg.date}\n\n${msg.markdown}`
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.target !== "gmail-content") return false;
    try {
      if (message.action === "extractThread") {
        sendResponse({ ok: true, capture: extractThread() });
      } else if (message.action === "extractMessage") {
        sendResponse({ ok: true, capture: extractCurrentMessage() });
      } else {
        sendResponse({ ok: false, error: `Unknown action ${message.action}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
    }
    return true;
  });
})();
