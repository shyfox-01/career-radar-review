// Reading JSON out of a model's text: the last JSON object in a reply, and tool calls a local
// model wrote as text instead of using its tool-calling channel ({"name": "fill", "arguments":
// {...}}, a list of them, or <tool_call>...</tool_call> blocks).

export function lastJsonObject(text) {
  const value = String(text ?? "");
  for (let end = value.lastIndexOf("}"); end >= 0; end = value.lastIndexOf("}", end - 1)) {
    let depth = 0;
    let inString = false;
    for (let i = end; i >= 0; i--) {
      const ch = value[i];
      if (inString) {
        if (ch === '"' && value[i - 1] !== "\\") inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "}") depth++;
      else if (ch === "{" && --depth === 0) {
        try {
          return JSON.parse(value.slice(i, end + 1));
        } catch {
          break;
        }
      }
    }
  }
  return null;
}

// Every balanced top-level JSON value ({...} or [...]) in the text, in order.
function jsonValues(text) {
  const out = [];
  const value = String(text ?? "");
  for (let start = 0; start < value.length; start++) {
    const open = value[start];
    if (open !== "{" && open !== "[") continue;
    let depth = 0;
    let inString = false;
    for (let i = start; i < value.length; i++) {
      const ch = value[i];
      if (inString) {
        if (ch === "\\") i++;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{" || ch === "[") depth++;
      else if ((ch === "}" || ch === "]") && --depth === 0) {
        try {
          out.push(JSON.parse(value.slice(start, i + 1)));
          start = i;
        } catch {}
        break;
      }
    }
  }
  return out;
}

const callOf = (value, names) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const inner = value.function && typeof value.function === "object" ? value.function : value;
  const name = inner.name ?? inner.tool ?? inner.tool_name;
  if (typeof name !== "string" || !names.includes(name)) return null;
  let args = inner.arguments ?? inner.parameters ?? inner.args ?? inner.input ?? {};
  if (typeof args === "string")
    try {
      args = JSON.parse(args);
    } catch {
      args = {};
    }
  return { name, arguments: args && typeof args === "object" ? args : {} };
};

// Tool calls written as text, only for tools that exist (`names`). [] when there are none.
export function textToolCalls(text, names) {
  const calls = [];
  for (const value of jsonValues(text)) {
    const list = Array.isArray(value) ? value : [value];
    for (const item of list) {
      const call = callOf(item, names);
      if (call) calls.push(call);
    }
  }
  return calls;
}
