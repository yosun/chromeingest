// Feature: agent-browsing, Property 31: Tab list reports identity and the controlled flag
//
// Property 31: Tab list reports identity and the controlled flag
// Validates: Requirements 18.4
//
// For any set of open tabs and any controlled-tab identifier, the tab list view
// SHALL include each tab's identifier, URL, and title, and SHALL mark the
// `controlled` flag true exactly for the tab whose identifier equals the
// controlled-tab identifier.

import fc from "fast-check";
import { tabListView } from "../extension/lib/agent-protocol.js";
import { ok } from "./agent-test-helpers.mjs";

// A single raw tab: a unique id is assigned by the array generator below, so
// here we only generate the url/title/active fields.
const tabFieldsArb = fc.record({
  url: fc.webUrl(),
  title: fc.string(),
  active: fc.boolean()
});

fc.assert(
  fc.property(
    // Generate a list of tabs with distinct ids so the controlled flag can be
    // checked unambiguously, plus a controlled id that may or may not match.
    fc.uniqueArray(fc.integer({ min: 0, max: 1000 }), { minLength: 0, maxLength: 8 }),
    fc.array(tabFieldsArb, { minLength: 0, maxLength: 8 }),
    fc.integer({ min: 0, max: 1000 }),
    (ids, fields, controlledTabId) => {
      // Pair each generated id with a set of fields (truncate to the shorter).
      const n = Math.min(ids.length, fields.length);
      const tabs = [];
      for (let i = 0; i < n; i++) {
        tabs.push({ id: ids[i], ...fields[i] });
      }

      const view = tabListView(tabs, controlledTabId);

      // The view must be 1:1 with the input tabs.
      if (view.length !== tabs.length) return false;

      for (let i = 0; i < tabs.length; i++) {
        const src = tabs[i];
        const out = view[i];
        // Identity fields are preserved.
        if (out.id !== src.id) return false;
        if (out.url !== src.url) return false;
        if (out.title !== src.title) return false;
        if (out.active !== src.active) return false;
        // controlled is true exactly when this tab's id matches the controlled id.
        const expectedControlled = src.id === controlledTabId;
        if (out.controlled !== expectedControlled) return false;
      }

      return true;
    }
  ),
  { numRuns: 100 }
);

ok("Property 31: tab list reports identity and the controlled flag", true);

console.log("\nall test-agent-prop-31 tests passed");
