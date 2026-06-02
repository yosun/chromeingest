import { renderTemplate } from "../extension/lib/template.js";

function eq(name, got, want) {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a === b) console.log("ok   ", name);
  else { console.log("FAIL ", name, "\n  got:  ", a, "\n  want: ", b); process.exit(1); }
}

// Plain string template
eq("plain",
  renderTemplate("Hello {{title}} ({{kind || \"-\"}})", { title: "Foo", kind: "" }),
  "Hello Foo (-)");

// JSON template, scalars
eq("json scalar",
  renderTemplate('{"t":"{{title}}","u":"{{url}}"}', { title: 'A "B"', url: "https://x" }),
  { t: 'A "B"', u: "https://x" });

// JSON template with raw json:meta
eq("json:meta",
  renderTemplate('{"meta":"{{json:meta}}"}', { meta: { a: 1, b: [2,3] } }),
  { meta: { a: 1, b: [2, 3] } });

// dotted path
eq("dotted",
  renderTemplate("{{meta.subject}}", { meta: { subject: "Hi" } }),
  "Hi");

// fallback
eq("fallback",
  renderTemplate('{"x":"{{missing || \\"def\\"}}"}', {}),
  { x: "def" });

// nested raw json with surrounding quotes
eq("array raw",
  renderTemplate('{"list":"{{json:items}}"}', { items: [1, 2, 3] }),
  { list: [1, 2, 3] });

console.log("all template tests passed");
