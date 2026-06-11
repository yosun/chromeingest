// Discovery runner for the agent-browsing test suite.
//
// Discovers and imports every `scripts/test-agent-*.mjs` file so new
// per-property/example/integration files are picked up automatically without
// having to register them anywhere. Each discovered file is expected to run
// its assertions on import and to throw (or call process.exit(1)) on failure.
//
// This runner exits non-zero if any discovered file throws during import.
//
// Excluded from discovery:
//   - this runner itself (`run-agent-tests.mjs`)
//   - shared helpers (`agent-test-helpers.mjs`), which export utilities only
//   - `test-agent-protocol.mjs`, which the `test` script runs on its own

import { readdir } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const scriptsDir = dirname(fileURLToPath(import.meta.url));

const EXCLUDE = new Set([
  "run-agent-tests.mjs",
  "agent-test-helpers.mjs",
  "test-agent-protocol.mjs"
]);

function isDiscoverable(name) {
  return name.startsWith("test-agent-") && name.endsWith(".mjs") && !EXCLUDE.has(name);
}

const entries = await readdir(scriptsDir);
const files = entries.filter(isDiscoverable).sort();

if (files.length === 0) {
  console.log("run-agent-tests: no test-agent-*.mjs files discovered yet");
  process.exit(0);
}

let failures = 0;
for (const file of files) {
  const href = pathToFileURL(join(scriptsDir, file)).href;
  try {
    await import(href);
    console.log(`PASS ${file}`);
  } catch (err) {
    failures++;
    console.error(`FAIL ${file}`);
    console.error(err && err.stack ? err.stack : String(err));
  }
}

console.log(`\nrun-agent-tests: ${files.length - failures}/${files.length} files passed`);
if (failures) process.exit(1);
