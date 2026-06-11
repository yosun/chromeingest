// Provider-neutral tool manifest for the agent browser-control protocol.
//
// Each protocol method is described once as a tool: a name, a description
// written for an LLM, and a JSON Schema for its parameters (restricted to the
// subset every major provider accepts: type/properties/required/description/
// enum/items). Adapters at the bottom convert the manifest into the native
// tool-declaration format of Gemini, Amazon Bedrock (Converse), Anthropic, and
// OpenAI-compatible APIs, so a cloud-hosted agent can drive the extension via
// ordinary function calling. See docs/CLOUD-AGENTS.md.
//
// Tool names use "_" where the protocol method uses "." (e.g. tabs.list ->
// tabs_list) because Bedrock tool names only allow [a-zA-Z0-9_-]. Use
// methodForToolName()/toolNameForMethod() to convert.

const REF_TARGET = {
  ref: { type: "integer", description: "Element ref number from the latest snapshot (preferred)." },
  selector: { type: "string", description: "CSS selector, used when no ref is available." }
};

export const TOOL_DEFINITIONS = [
  {
    method: "ping",
    description: "Health check. Returns pong, the protocol version, and a timestamp.",
    parameters: { type: "object", properties: {} }
  },
  {
    method: "describe",
    description: "Return the protocol version, supported methods, and this tool manifest.",
    parameters: { type: "object", properties: {} }
  },
  {
    method: "getState",
    description: "Get the current page state: URL, title, ready state, scroll position, viewport size, text selection, and whether a modal dialog is open.",
    parameters: { type: "object", properties: {} }
  },
  {
    method: "snapshot",
    description: "Take an indexed snapshot of the page: every visible interactable element (links, buttons, inputs...) with a numeric ref, role, accessible name, and bounding rect. Use the refs with click/type/hover instead of CSS selectors. Always re-snapshot after the page changes.",
    parameters: {
      type: "object",
      properties: {
        viewportOnly: { type: "boolean", description: "Only include elements currently inside the viewport." },
        withText: { type: "boolean", description: "Also include the readable page text." },
        max: { type: "integer", description: "Maximum number of elements to return (default 200)." }
      }
    }
  },
  {
    method: "extract",
    description: "Extract the readable text of the page (main content when detectable).",
    parameters: {
      type: "object",
      properties: {
        limit: { type: "integer", description: "Maximum number of characters to return (default 20000)." },
        withHtml: { type: "boolean", description: "Also include the raw HTML (truncated)." }
      }
    }
  },
  {
    method: "screenshot",
    description: "Capture a screenshot of the controlled tab as a data URL. With marks=true, interactable elements are annotated with their numbered refs (set-of-marks) so a vision model can pick targets.",
    parameters: {
      type: "object",
      properties: {
        format: { type: "string", enum: ["jpeg", "png"], description: "Image format (default jpeg)." },
        quality: { type: "integer", description: "JPEG quality 0-100 (default 60)." },
        marks: { type: "boolean", description: "Overlay numbered ref markers on interactable elements." }
      }
    }
  },
  {
    method: "navigate",
    description: "Navigate the controlled tab to a URL. The host must be on the user's allowlist.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Absolute URL to open." },
        waitForLoad: { type: "boolean", description: "Wait for the page to finish loading (default true)." }
      },
      required: ["url"]
    }
  },
  {
    method: "goBack",
    description: "Go back one entry in the tab's history.",
    parameters: { type: "object", properties: {} }
  },
  {
    method: "goForward",
    description: "Go forward one entry in the tab's history.",
    parameters: { type: "object", properties: {} }
  },
  {
    method: "reload",
    description: "Reload the current page.",
    parameters: { type: "object", properties: {} }
  },
  {
    method: "click",
    description: "Click an element like a user would. Target by ref (from snapshot), CSS selector, or visible text.",
    parameters: {
      type: "object",
      properties: {
        ...REF_TARGET,
        text: { type: "string", description: "Visible text of the element to click (fallback when no ref)." },
        button: { type: "string", enum: ["left", "right"], description: "Mouse button (default left)." },
        clickCount: { type: "integer", description: "2 for double-click." }
      }
    }
  },
  {
    method: "type",
    description: "Type text into an input, textarea, or contenteditable element.",
    parameters: {
      type: "object",
      properties: {
        ...REF_TARGET,
        text: { type: "string", description: "Text to type." },
        clear: { type: "boolean", description: "Clear the field first (default true)." },
        pressEnter: { type: "boolean", description: "Press Enter after typing." },
        delay: { type: "integer", description: "Per-character delay in ms (0 = paste instantly)." }
      },
      required: ["text"]
    }
  },
  {
    method: "pressKey",
    description: "Send a keyboard key (e.g. Enter, Escape, Tab, ArrowDown) to an element or the focused element.",
    parameters: {
      type: "object",
      properties: {
        ...REF_TARGET,
        key: { type: "string", description: "Key name, e.g. Enter, Escape, Tab, ArrowDown, a." },
        ctrl: { type: "boolean" },
        meta: { type: "boolean" },
        shift: { type: "boolean" },
        alt: { type: "boolean" }
      },
      required: ["key"]
    }
  },
  {
    method: "scroll",
    description: "Scroll the page (by amount/direction, to top/bottom) or scroll an element into view.",
    parameters: {
      type: "object",
      properties: {
        ...REF_TARGET,
        dy: { type: "integer", description: "Vertical scroll amount in pixels (negative = up)." },
        direction: { type: "string", enum: ["up", "down"], description: "Scroll one screen up or down." },
        top: { type: "boolean", description: "Scroll to the top of the page." },
        bottom: { type: "boolean", description: "Scroll to the bottom of the page." }
      }
    }
  },
  {
    method: "hover",
    description: "Hover over an element (fires pointerover/mouseover/mousemove).",
    parameters: { type: "object", properties: { ...REF_TARGET } }
  },
  {
    method: "selectOption",
    description: "Select an option of a <select> dropdown by value or label.",
    parameters: {
      type: "object",
      properties: {
        ...REF_TARGET,
        value: { type: "string", description: "Option value to select." },
        label: { type: "string", description: "Option label/text to select." }
      }
    }
  },
  {
    method: "upload",
    description: "Set synthesized files on a file input. Files are described inline (name, MIME type, text content).",
    parameters: {
      type: "object",
      properties: {
        ...REF_TARGET,
        files: {
          type: "array",
          description: "Files to attach.",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              type: { type: "string", description: "MIME type." },
              content: { type: "string", description: "File content as text." }
            }
          }
        }
      }
    }
  },
  {
    method: "waitFor",
    description: "Wait until a condition holds: a selector appears, text appears, a selector disappears (gone), the document reaches a readyState, or a fixed delay (ms).",
    parameters: {
      type: "object",
      properties: {
        selector: { type: "string", description: "Wait until this CSS selector matches." },
        text: { type: "string", description: "Wait until this text appears on the page." },
        gone: { type: "string", description: "Wait until this CSS selector no longer matches." },
        readyState: { type: "string", enum: ["loading", "interactive", "complete"] },
        ms: { type: "integer", description: "Fixed delay in milliseconds (when no other condition given)." },
        timeout: { type: "integer", description: "Give up after this many ms (default 8000, max 30000)." }
      }
    }
  },
  {
    method: "evaluate",
    description: "Evaluate a JavaScript expression on the page and return its JSON-serializable result. Disabled unless the user enables JS eval.",
    parameters: {
      type: "object",
      properties: {
        expression: { type: "string", description: "JavaScript expression to evaluate." }
      },
      required: ["expression"]
    }
  },
  {
    method: "ingest",
    description: "Capture the current page (selection/article/page) and send it through the user's configured ingest backend. Returns the history id and send status.",
    parameters: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["auto", "selection", "article", "page"], description: "What to capture (default auto)." },
        backendId: { type: "string", description: "Backend id to send to (default backend when omitted)." },
        dryRun: { type: "boolean", description: "Capture and record but do not send." }
      }
    }
  },
  {
    method: "tabs.list",
    description: "List open tabs (id, url, title, active, and which one the agent controls).",
    parameters: { type: "object", properties: {} }
  },
  {
    method: "tabs.new",
    description: "Open a new tab (URL must be on the allowlist).",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "URL to open (default about:blank)." },
        active: { type: "boolean", description: "Focus the new tab." },
        control: { type: "boolean", description: "Make the new tab the controlled tab." }
      }
    }
  },
  {
    method: "tabs.activate",
    description: "Focus a tab by id.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer", description: "Tab id from tabs.list." },
        control: { type: "boolean", description: "Also make it the controlled tab." }
      },
      required: ["tabId"]
    }
  },
  {
    method: "tabs.close",
    description: "Close a tab by id.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer", description: "Tab id from tabs.list." }
      },
      required: ["tabId"]
    }
  }
];

export function toolNameForMethod(method) {
  return method.replace(/\./g, "_");
}

export function methodForToolName(name) {
  const def = TOOL_DEFINITIONS.find((t) => toolNameForMethod(t.method) === name || t.method === name);
  return def ? def.method : name;
}

// ---------- provider adapters ----------

// Gemini API function declarations:
//   config.tools = [{ functionDeclarations: toGeminiFunctionDeclarations() }]
export function toGeminiFunctionDeclarations(tools = TOOL_DEFINITIONS) {
  return tools.map((t) => ({
    name: toolNameForMethod(t.method),
    description: t.description,
    parameters: t.parameters
  }));
}

// Amazon Bedrock Converse API tool config:
//   toolConfig = { tools: toBedrockTools() }
export function toBedrockTools(tools = TOOL_DEFINITIONS) {
  return tools.map((t) => ({
    toolSpec: {
      name: toolNameForMethod(t.method),
      description: t.description,
      inputSchema: { json: t.parameters }
    }
  }));
}

// Anthropic Messages API tools.
export function toAnthropicTools(tools = TOOL_DEFINITIONS) {
  return tools.map((t) => ({
    name: toolNameForMethod(t.method),
    description: t.description,
    input_schema: t.parameters
  }));
}

// OpenAI-compatible chat-completions tools.
export function toOpenAITools(tools = TOOL_DEFINITIONS) {
  return tools.map((t) => ({
    type: "function",
    function: {
      name: toolNameForMethod(t.method),
      description: t.description,
      parameters: t.parameters
    }
  }));
}
