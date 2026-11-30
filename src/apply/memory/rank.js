// How memory records are ordered for one question. A ranker is any object with
// `score(queryText, record) -> number`; the default counts shared words. A vector ranker can
// replace it later without touching the store or its callers.
import { lexicalWords } from "../retrieve.js";

const cache = new WeakMap();

// The words a record is searched by: its rendered text, kept per record object.
function recordWords(record) {
  let words = cache.get(record);
  if (!words) {
    words = lexicalWords(recordText(record));
    cache.set(record, words);
  }
  return words;
}

// The text a record is matched and shown by. Facts by their question wordings and value,
// chunks and job sections by their own text.
export function recordText(record) {
  const c = record?.content ?? {};
  if (typeof c.text === "string") return `${c.heading ?? ""} ${c.text}`;
  const parts = [];
  for (const key of ["commonId", "about", "aboutZh", "typeId", "answer", "heading", "kind"])
    if (typeof c[key] === "string") parts.push(c[key].replace(/_/gu, " "));
  for (const p of c.phrasings ?? []) parts.push(typeof p === "string" ? p : (p?.text ?? ""));
  const value = c.value;
  if (Array.isArray(value)) parts.push(value.join(" "));
  else if (value != null && typeof value !== "object") parts.push(String(value));
  return parts.join(" ");
}

export const lexicalRanker = Object.freeze({
  name: "lexical",
  score(queryText, record) {
    const asked = lexicalWords(queryText);
    if (!asked.size) return 0;
    let n = 0;
    for (const word of recordWords(record)) if (asked.has(word)) n += 1;
    return n;
  },
});

export function validRanker(ranker) {
  return Boolean(ranker) && typeof ranker.score === "function";
}
