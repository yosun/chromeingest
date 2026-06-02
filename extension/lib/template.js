// Tiny mustache-lite template engine. Supports:
//   {{var}}              -> string value
//   {{json:var}}         -> JSON literal of value (object/array/etc.)
//   {{var.path.to}}      -> dotted path
//   {{var || "fallback"}} -> fallback if value is missing/empty
//
// If the template is JSON-shaped, we substitute carefully (escaping strings),
// then attempt JSON.parse on the result. {{json:...}} placeholders inside a
// JSON string literal will replace the surrounding quotes so you can write:
//
//   { "meta": "{{json:meta}}" }
//
// and get a real object/array in the meta field.

function getPath(obj, path) {
  if (!obj || !path) return undefined;
  return path.split(".").reduce((acc, key) => (acc == null ? acc : acc[key]), obj);
}

function jsonStringInner(value) {
  if (value === undefined || value === null) return "";
  const s = typeof value === "string" ? value : JSON.stringify(value);
  return JSON.stringify(s).slice(1, -1);
}

const RAW_OPEN = "\u0001RAW\u0001";
const RAW_CLOSE = "\u0001ENDRAW\u0001";

export function renderTemplate(template, ctx) {
  if (typeof template !== "string") return template;
  const trimmed = template.trim();
  const looksJson = trimmed.startsWith("{") || trimmed.startsWith("[");

  const substituted = template.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_match, expr) => {
    let key = expr.trim();
    let fallback = "";
    const fbIdx = key.indexOf("||");
    if (fbIdx !== -1) {
      fallback = key.slice(fbIdx + 2).trim();
      key = key.slice(0, fbIdx).trim();
      if ((fallback.startsWith('"') && fallback.endsWith('"')) || (fallback.startsWith("'") && fallback.endsWith("'"))) {
        fallback = fallback.slice(1, -1);
      }
    }

    let asJson = false;
    if (key.startsWith("json:")) {
      asJson = true;
      key = key.slice(5).trim();
    }

    // Strip wrapping quotes (single/double) and any leading backslash escape
    // produced when authors write fallbacks inside a JSON string field, e.g.
    //   { "x": "{{missing || \"def\"}}" }
    if (fallback) {
      const stripWrapping = (s) => {
        if (s.length >= 2) {
          const first = s[0], last = s[s.length - 1];
          if ((first === '"' && last === '"') || (first === "'" && last === "'")) return s.slice(1, -1);
        }
        return s;
      };
      fallback = stripWrapping(fallback);
      // Also strip leading/trailing escaped-quote pairs: \"def\"
      if (fallback.startsWith('\\"') && fallback.endsWith('\\"')) {
        fallback = fallback.slice(2, -2);
      } else if (fallback.startsWith("\\'") && fallback.endsWith("\\'")) {
        fallback = fallback.slice(2, -2);
      }
    }

    const value = getPath(ctx, key);
    const resolved = value === undefined || value === null || value === "" ? fallback : value;

    if (asJson) {
      const literal = JSON.stringify(resolved ?? null);
      return looksJson ? `${RAW_OPEN}${literal}${RAW_CLOSE}` : literal;
    }
    if (looksJson) return jsonStringInner(resolved);
    return resolved == null ? "" : String(resolved);
  });

  let final = substituted;
  if (looksJson) {
    // If the raw JSON literal is wrapped in quotes (e.g. "<RAW>...</RAW>"),
    // drop those quotes so the literal is spliced in as a value.
    final = final.replace(
      new RegExp(`"?${RAW_OPEN}([\\s\\S]*?)${RAW_CLOSE}"?`, "g"),
      (_, lit) => lit
    );
  }

  if (looksJson) {
    try {
      return JSON.parse(final);
    } catch {
      return final;
    }
  }
  return final;
}
