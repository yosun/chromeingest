import { isAllowedHost, matchHost, MUTATING_METHODS, EVAL_METHODS, METHODS } from "../extension/lib/agent-protocol.js";

let failures = 0;
function ok(name, cond) {
  if (cond) console.log("ok   ", name);
  else { console.log("FAIL ", name); failures++; }
}

// matchHost
ok("exact match", matchHost("example.com", "example.com"));
ok("exact mismatch", !matchHost("evil.com", "example.com"));
ok("wildcard sub", matchHost("en.wikipedia.org", "*.wikipedia.org"));
ok("wildcard base", matchHost("wikipedia.org", "*.wikipedia.org"));
ok("wildcard no cross-domain", !matchHost("wikipedia.org.evil.com", "*.wikipedia.org"));
ok("star matches all", matchHost("anything.net", "*"));

// isAllowedHost
ok("allow listed", isAllowedHost("https://example.com/path", ["example.com"], false));
ok("block unlisted", !isAllowedHost("https://evil.com/", ["example.com"], false));
ok("allowAll overrides", isAllowedHost("https://evil.com/", [], true));
ok("empty allowlist blocks", !isAllowedHost("https://example.com/", [], false));
ok("subdomain via wildcard", isAllowedHost("https://en.wikipedia.org/wiki/X", ["*.wikipedia.org"], false));
ok("bad url blocked", !isAllowedHost("not a url", ["example.com"], false));
ok("port-insensitive host", isAllowedHost("https://example.com:8443/x", ["example.com"], false));

// method sets sanity
ok("click is mutating", MUTATING_METHODS.has("click"));
ok("snapshot is not mutating", !MUTATING_METHODS.has("snapshot"));
ok("evaluate gated", EVAL_METHODS.has("evaluate"));
ok("methods include navigate", METHODS.has("navigate"));

if (failures) { console.log(`\n${failures} test(s) failed`); process.exit(1); }
console.log("\nall agent-protocol tests passed");
