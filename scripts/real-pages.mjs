// Shared by the capture script and the offline real-page check: where the saved public
// pages live and how a field's question is judged unreadable.
import { fileURLToPath } from "node:url";
import path from "node:path";

export const REAL_PAGES_DIR = fileURLToPath(
  new URL("../test/fixtures/apply/real/", import.meta.url),
);
export const REAL_PAGES_LIST = path.join(REAL_PAGES_DIR, "pages.json");

// Words a form shows in place of a question: input hints, menu prompts and upload buttons.
const STAND_INS = new Set(
  [
    "type your response",
    "type here",
    "your answer",
    "enter your answer",
    "select",
    "select...",
    "select one",
    "select an option",
    "please select",
    "choose",
    "choose one",
    "choose file",
    "attach",
    "upload",
    "upload file",
    "browse",
    "yes",
    "no",
  ].map((text) => text.toLowerCase()),
);

const fold = (value) =>
  String(value ?? "")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();

export function fieldTarget(field) {
  try {
    return JSON.parse(field.key)[1] ?? null;
  } catch {
    return null;
  }
}

// Returns why the question cannot be read, or null when it reads as a real question.
export function unreadableReason(field, placeholders = []) {
  const question = fold(field.question);
  if (!question) return "empty";
  if (STAND_INS.has(question)) return "stand_in";
  if (placeholders.some((text) => fold(text) === question)) return "placeholder";
  const options = (field.options ?? []).map((option) =>
    fold(typeof option === "string" ? option : (option?.label ?? option?.text ?? option?.value)),
  );
  if (options.includes(question)) return "option_label";
  // A name like "email" may also be the label; only a machine-made name counts.
  const target = fieldTarget(field);
  if (
    target &&
    ["id", "name"].includes(target.by) &&
    fold(target.value) === question &&
    /[[\]_]|\d{3,}|[a-z][A-Z]/u.test(String(target.value))
  )
    return "internal_name";
  if (
    /^[\w-]+\[[^\]]*\]/u.test(question) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/u.test(question) ||
    /^question_\d+$/u.test(question)
  )
    return "internal_name";
  return null;
}

export function summarizePage(snapshot, placeholders = []) {
  const fields = snapshot.fields ?? [];
  const unreadable = fields
    .map((field) => ({ field, reason: unreadableReason(field, placeholders) }))
    .filter((row) => row.reason);
  return {
    platform: snapshot.platform ?? null,
    fields: fields.length,
    unreadable: unreadable.length,
    unreadableFields: unreadable.map(({ field, reason }) => ({
      question: field.question,
      type: field.type,
      reason,
    })),
    entries: (snapshot.entries ?? []).length,
    entryTexts: (snapshot.entries ?? []).map((entry) => `${entry.kind}: ${entry.text}`),
  };
}

// Runs inside a page: every placeholder the page shows, including inside open shadow roots.
export function pagePlaceholders() {
  const out = new Set();
  const walk = (root) => {
    for (const element of root.querySelectorAll("*")) {
      const hint = element.getAttribute("placeholder") || element.getAttribute("data-placeholder");
      if (hint) out.add(hint);
      if (element.shadowRoot) walk(element.shadowRoot);
    }
  };
  walk(document);
  return [...out];
}
