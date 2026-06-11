// Feature: agent-browsing, Property 11: Allowlist matcher permits exactly the intended hosts
//
// Property 11: Allowlist matcher permits exactly the intended hosts
// Validates: Requirements 12.1, 12.2, 12.3, 12.4
//
// For any host, allowlist, and allow-all flag:
//   - when allow-all is enabled every host is permitted (Req 12.2);
//   - otherwise a host is permitted exactly when it matches some entry (Req 12.1),
//     where a "*.base" entry matches base and any subdomain of base, but NOT a
//     different domain that merely contains base (Req 12.3);
//   - exact entries match only that host (Req 12.1);
//   - comparison is case-insensitive (Req 12.4);
//   - unparseable URLs are denied.
//
// Runs its assertions on import and throws on failure.

import fc from "fast-check";
import { isAllowedHost, matchHost } from "../extension/lib/agent-protocol.js";
import { ok } from "./agent-test-helpers.mjs";

const NUM_RUNS = 100;

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

// A single DNS label (no dots, non-empty). Kept simple/lowercase at the source;
// case variation is applied separately so we can assert case-insensitivity.
// Alphanumeric only (no hyphens) so we never generate IDNA-special labels like
// "xn--" that the URL parser would normalize, which is irrelevant to this
// property.
const label = fc.stringMatching(/^[a-z][a-z0-9]{0,9}$/);

// A registrable-ish base domain: at least two labels joined by dots.
const baseDomain = fc
  .array(label, { minLength: 2, maxLength: 4 })
  .map((labels) => labels.join("."));

// A plain host (one or more labels). Used both as candidate hosts and as exact
// allowlist entries.
const plainHost = fc
  .array(label, { minLength: 1, maxLength: 5 })
  .map((labels) => labels.join("."));

// Randomly re-case a host string so we exercise the case-insensitive rule.
function reCase(s, mask) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const flip = mask[i % mask.length];
    out += flip ? s[i].toUpperCase() : s[i].toLowerCase();
  }
  return out;
}
const caseMask = fc.array(fc.boolean(), { minLength: 1, maxLength: 8 });

// An allowlist entry: either an exact host or a leading-wildcard "*.base".
const allowlistEntry = fc.oneof(
  plainHost,
  baseDomain.map((b) => "*." + b)
);

// A whole allowlist (possibly empty), with random casing/whitespace applied to
// some entries to confirm normalization in the matcher.
const allowlist = fc
  .array(
    fc.tuple(allowlistEntry, caseMask, fc.boolean()).map(([entry, mask, pad]) => {
      const cased = reCase(entry, mask);
      return pad ? `  ${cased}  ` : cased;
    }),
    { minLength: 0, maxLength: 6 }
  );

// ---------------------------------------------------------------------------
// Reference model: what *should* an allowlist permit for a given host?
// Mirrors the spec semantics independently of the implementation under test.
// ---------------------------------------------------------------------------

function refMatch(host, pattern) {
  const h = String(host).trim().toLowerCase();
  const p = String(pattern).trim().toLowerCase();
  if (!p) return false;
  if (p === "*") return true;
  if (p.startsWith("*.")) {
    const base = p.slice(2);
    return h === base || h.endsWith("." + base);
  }
  return h === p;
}

function refAllowed(host, list, allowAll) {
  if (allowAll) return true;
  if (!Array.isArray(list) || list.length === 0) return false;
  return list.some((p) => refMatch(host, p));
}

// ---------------------------------------------------------------------------
// Property 11
// ---------------------------------------------------------------------------

// Core: isAllowedHost agrees with the reference model for parseable URLs, with
// random casing on both the host and the allowlist entries.
fc.assert(
  fc.property(plainHost, allowlist, fc.boolean(), caseMask, (host, list, allowAll, mask) => {
    const casedHost = reCase(host, mask);
    const url = `https://${casedHost}/some/path?q=1`;
    const got = isAllowedHost(url, list, allowAll);
    const want = refAllowed(host, list, allowAll);
    return got === want;
  }),
  { numRuns: NUM_RUNS }
);
ok("isAllowedHost matches reference model (case-insensitive, wildcards)", true);

// allow-all permits any host regardless of the allowlist contents.
fc.assert(
  fc.property(plainHost, allowlist, (host, list) => {
    return isAllowedHost(`https://${host}/`, list, true) === true;
  }),
  { numRuns: NUM_RUNS }
);
ok("allow-all permits any host (Req 12.2)", true);

// "*.base" matches the base domain and any subdomain of it.
fc.assert(
  fc.property(baseDomain, label, caseMask, (base, sub, mask) => {
    const pattern = "*." + base;
    const baseAllowed = isAllowedHost(`https://${reCase(base, mask)}/`, [pattern], false);
    const subAllowed = isAllowedHost(`https://${sub}.${base}/`, [pattern], false);
    return baseAllowed === true && subAllowed === true;
  }),
  { numRuns: NUM_RUNS }
);
ok("wildcard matches base and subdomains (Req 12.3)", true);

// "*.base" does NOT match a different domain that merely contains base as a
// substring/suffix-without-dot (e.g. base="example.com", host="evilexample.com"
// or "example.com.evil.com").
fc.assert(
  fc.property(baseDomain, label, (base, prefix) => {
    const pattern = "*." + base;
    // host that ends with base but is not a dot-delimited subdomain
    const glued = `${prefix}${base}`; // e.g. "evilexample.com"
    const suffixed = `${base}.evil.tld`; // base appears but is not the suffix
    const gluedDenied = isAllowedHost(`https://${glued}/`, [pattern], false) === false;
    const suffixedDenied = isAllowedHost(`https://${suffixed}/`, [pattern], false) === false;
    return gluedDenied && suffixedDenied;
  }),
  { numRuns: NUM_RUNS }
);
ok("wildcard rejects domains that merely contain base (Req 12.3)", true);

// Exact entries match only that host. A host that is a subdomain of an exact
// entry (without a wildcard) is NOT permitted.
fc.assert(
  fc.property(plainHost, label, caseMask, (host, sub, mask) => {
    const entry = reCase(host, mask);
    const exactAllowed = isAllowedHost(`https://${host}/`, [entry], false) === true;
    const subHost = `${sub}.${host}`;
    const subDenied = isAllowedHost(`https://${subHost}/`, [entry], false) === false;
    return exactAllowed && subDenied;
  }),
  { numRuns: NUM_RUNS }
);
ok("exact entries match only that host, case-insensitively (Req 12.1, 12.4)", true);

// matchHost is case-insensitive at the boundary the impl expects (lower-cased
// host + lower-cased pattern), agreeing with the reference matcher.
fc.assert(
  fc.property(plainHost, allowlistEntry, (host, pattern) => {
    const h = host.toLowerCase();
    const p = pattern.toLowerCase();
    return matchHost(h, p) === refMatch(host, pattern);
  }),
  { numRuns: NUM_RUNS }
);
ok("matchHost agrees with reference matcher", true);

// Unparseable URLs are denied (unless allow-all is set, which short-circuits).
fc.assert(
  fc.property(
    fc.oneof(
      fc.constant("not a url"),
      fc.constant(""),
      fc.constant("http://"),
      fc.constant("///bad"),
      fc.constant(":::"),
      fc.string()
    ),
    allowlist,
    (bad, list) => {
      // With allow-all disabled, an unparseable URL must be denied. We only
      // assert when the string truly fails URL parsing (some random strings may
      // parse, e.g. a bare word can be a valid relative... but new URL() with a
      // single arg requires an absolute URL, so bare words throw).
      let parseable = true;
      try {
        new URL(bad);
      } catch {
        parseable = false;
      }
      if (parseable) return true; // skip: not an unparseable case
      return isAllowedHost(bad, list, false) === false;
    }
  ),
  { numRuns: NUM_RUNS }
);
ok("unparseable URLs are denied (Req 12.1)", true);

console.log("\ntest-agent-prop-11: Property 11 (allowlist matcher) passed");
