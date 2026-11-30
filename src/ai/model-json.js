// The JSON in a model's reply. Small local models wrap it in ``` fences, put words around it,
// or write it loosely (trailing commas, single quotes, comments, True/None); jsonrepair fixes
// the loose writing. A reply cut off before its last bracket is never completed: a list the
// model did not finish would read as a shorter list, so it stays unreadable and is asked again.
// Each caller still checks the shape and values it needs. Throws SyntaxError when nothing
// readable is found.
import { jsonrepair } from "jsonrepair";

// Whether every { and [ outside strings is closed, in order.
function closed(text) {
  const open = [];
  let inString = false;
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === quote) inString = false;
    } else if (c === '"' || c === "'") {
      inString = true;
      quote = c;
    } else if (c === "{" || c === "[") open.push(c === "{" ? "}" : "]");
    else if (c === "}" || c === "]") {
      if (open.pop() !== c) return false;
    }
  }
  return !inString && open.length === 0;
}

// The text from the first { to the last }, and from the first [ to the last ], the one that
// starts earlier first: words around the JSON may hold a bracket of the other kind.
function spans(text) {
  const out = [];
  for (const [open, close] of [
    ["{", "}"],
    ["[", "]"],
  ]) {
    const start = text.indexOf(open);
    const end = text.lastIndexOf(close);
    if (start >= 0 && end > start) out.push({ start, open, body: text.slice(start, end + 1) });
  }
  return out.sort((a, b) => a.start - b.start);
}

export function readModelJson(text) {
  const raw = String(text ?? "")
    .replace(/```(?:json)?/giu, "")
    .trim();
  try {
    return JSON.parse(raw);
  } catch {
    // Words around the JSON, or loose writing: below.
  }
  const candidates = spans(raw);
  for (const { body } of candidates) {
    try {
      return JSON.parse(body);
    } catch {
      // The other span, or loose writing: below.
    }
  }
  for (const { open, body } of candidates) {
    if (!closed(body)) continue;
    try {
      const value = JSON.parse(jsonrepair(body));
      // Two objects in one reply come back from jsonrepair as a list: that is not an answer.
      if (Array.isArray(value) === (open === "[")) return value;
    } catch {
      // Not repairable.
    }
  }
  throw new SyntaxError("No readable JSON in the model's reply");
}
