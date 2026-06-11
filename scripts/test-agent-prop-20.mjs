// Feature: agent-browsing, Property 20: Rate limit bounds actions per window
//
// Property 20: Rate limit bounds actions per window
// Validates: Requirements 15.1, 15.3
//
// For any configured maximum and any sequence of action attempts, the number of
// actions permitted within any 1-second sliding window never exceeds the
// configured maximum, and an attempt is refused exactly when admitting it would
// exceed the maximum.
//
// `withinRateLimit(times, now, max)` returns true when admitting an action at
// `now` keeps the count within the 1000 ms window at or below `max`. We drive a
// reference model: process a non-decreasing sequence of attempt timestamps,
// only adding admitted attempts to the `times` list, and assert (a) the
// implementation's admit/refuse decision matches an independent oracle derived
// from the acceptance criteria, and (b) no 1-second sliding window over the
// admitted timestamps ever exceeds `max`.
//
// This file runs its assertions on import and throws on failure.

import fc from "fast-check";
import { withinRateLimit } from "../extension/lib/agent-protocol.js";
import { ok } from "./agent-test-helpers.mjs";

const WINDOW_MS = 1000;

// Oracle for a single admit decision, derived directly from Req 15.1/15.3
// rather than reusing the implementation: count prior admitted timestamps that
// fall within the (now - 1000, now] window and admit only while that count is
// below `max`.
function oracleAdmits(admitted, now, max) {
  const recent = admitted.filter((t) => now - t < WINDOW_MS);
  return recent.length < max;
}

// Generate a configured maximum >= 1 (a sane rate limit ceiling).
const maxArb = fc.integer({ min: 1, max: 12 });

// Generate a sequence of attempt timestamps as a non-decreasing arrival order
// by accumulating non-negative gaps. Gaps deliberately straddle the 1000 ms
// window boundary so attempts both inside and outside the window are exercised.
const timesArb = fc
  .array(fc.integer({ min: 0, max: 1500 }), { minLength: 0, maxLength: 60 })
  .map((gaps) => {
    let t = 0;
    return gaps.map((g) => (t += g));
  });

// ---------------------------------------------------------------------------
// Property: the implementation's per-attempt admit/refuse decision matches the
// acceptance-criteria oracle, and the resulting admitted set never exceeds
// `max` in any 1-second sliding window.
// ---------------------------------------------------------------------------
fc.assert(
  fc.property(timesArb, maxArb, (attempts, max) => {
    const admitted = [];

    for (const now of attempts) {
      const expected = oracleAdmits(admitted, now, max);
      const got = withinRateLimit(admitted, now, max);
      // Refusal happens exactly when admitting would exceed the maximum.
      if (got !== expected) return false;
      if (got) admitted.push(now);
    }

    // Invariant: for every admitted timestamp treated as the window's right
    // edge, the count of admitted attempts within (end - 1000, end] is <= max.
    for (const end of admitted) {
      const inWindow = admitted.filter((t) => end - t < WINDOW_MS && t <= end).length;
      if (inWindow > max) return false;
    }
    return true;
  }),
  { numRuns: 100 }
);
ok("Property 20: rate limit bounds admitted actions per 1s window", true);

// ---------------------------------------------------------------------------
// Property: refusal is exact at the boundary. With exactly `max` admitted
// timestamps inside the current window, the next attempt at the same instant is
// refused; once the oldest of them falls out of the window, an attempt is
// admitted again.
// ---------------------------------------------------------------------------
fc.assert(
  fc.property(fc.integer({ min: 1, max: 12 }), fc.integer({ min: 0, max: 100000 }), (max, base) => {
    // Pack `max` admitted timestamps within the window ending at `now`.
    const times = [];
    for (let i = 0; i < max; i++) times.push(base + i);
    const now = base + max; // all `max` entries satisfy now - t < 1000 for max <= 12

    // At capacity: the next attempt must be refused.
    if (withinRateLimit(times, now, max) !== false) return false;

    // Advance time so the entire window's worth of entries ages out (the oldest
    // entry t=base is now >= 1000 ms in the past): an attempt must be admitted.
    const later = base + WINDOW_MS;
    return withinRateLimit(times, later, max) === true;
  }),
  { numRuns: 100 }
);
ok("Property 20: attempt is refused exactly at capacity and admitted once the window advances", true);

console.log("\nall Property 20 (rate-limit window) tests passed");
