#!/usr/bin/env node
// Demo: a scripted "agent" that drives the browser through the extension.
// Run the server (this file imports and starts it), connect the extension,
// and watch it navigate + read a page autonomously.
//
//   TOKEN=yourtoken node demo-driver.js
//
// This is a non-LLM scripted loop to prove out the channel. Swap the
// decide() function for an LLM call to make it autonomous. See README.

import { onConnect } from "./server.js";

onConnect(async (browser) => {
  console.log("\n[demo] extension connected — starting scripted task\n");
  try {
    // 1. Go somewhere on the allowlist (add example.com in the extension).
    await browser.navigate("https://example.com");
    await browser.waitFor({ readyState: "complete" });

    // 2. Observe.
    const state = await browser.getState();
    console.log("[demo] at:", state.url, "—", state.title);

    const snap = await browser.snapshot({ withText: true, max: 50 });
    console.log(`[demo] ${snap.count} interactable elements`);
    for (const el of snap.elements.slice(0, 10)) {
      console.log(`   [${el.ref}] ${el.role} "${(el.name || "").slice(0, 60)}"`);
    }
    console.log("\n[demo] page text (first 300 chars):\n", (snap.text || "").slice(0, 300));

    // 3. Act like a user: click the first link if present.
    const link = snap.elements.find((e) => e.role === "link" && e.href);
    if (link) {
      console.log(`\n[demo] clicking [${link.ref}] "${link.name}"`);
      await browser.click(link.ref);
      await browser.waitFor({ readyState: "complete", timeout: 8000 }).catch(() => {});
      const after = await browser.getState();
      console.log("[demo] now at:", after.url);
    }

    // 4. Take an annotated screenshot (numbered marks) for a vision model.
    const shot = await browser.screenshot({ marks: true, quality: 50 });
    console.log(`[demo] screenshot captured (${shot.dataUrl.length} chars), ${shot.marks?.length || 0} marks`);

    console.log("\n[demo] done.\n");
  } catch (e) {
    console.error("[demo] error:", e.message);
  }
});
