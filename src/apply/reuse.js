import { COMMON_QUESTIONS, commonQuestion } from "./common-questions.js";
import { canPromote, regionalQuestion } from "./question-kinds.js";
import { normalizeQuestion, normalizeField, sectionCategory, questionSignature } from "./field.js";

export const commonReuse = (id) => COMMON_QUESTIONS.find((c) => c.id === id)?.reuse ?? "never";
export function factReusable(fact, field, context) {
  const reuse = fact.reuse ?? commonReuse(fact.commonId);
  if (reuse === "never") return false;
  if (reuse === "market" && (!context.market || fact.market !== context.market)) return false;
  if (
    reuse === "type" &&
    (!context.type ||
      fact.applicationType !== context.type ||
      (fact.market && fact.market !== context.market))
  )
    return false;
  // The meaning the matcher settled on (the rules', or a checked model decision) when given.
  const known = context.known !== undefined ? context.known : commonQuestion(field.question, field);
  const phrasing = fact.phrasings?.find((p) => p.normalized === normalizeQuestion(field.question));
  if (known && known.common.reuse !== "never") return known.common.id === fact.commonId;
  return Boolean(
    phrasing?.confirmed &&
      (!phrasing.signature || phrasing.signature === questionSignature(field)) &&
      canPromote(field, context) &&
      (!regionalQuestion(field.question) || fact.market === context.market),
  );
}

export const personalId = (field) => {
  const id = commonQuestion(field.question, field)?.common.id;
  return /^(?:(?:full|legal|first|last|middle|preferred|chinese)_name|email|phone(?:_country_code)?|address(?:_line2)?|city|region|postal_code|country)$/u.test(
    id ?? "",
  )
    ? id
    : null;
};

// Use the same deterministic numbering in the queue and the runner. History contains
// previously observed pages, so a second contact field on a later page also asks.
export function applicationFields(inputs, history = []) {
  const counts = new Map();
  const personal = new Map();
  const records = new Set();
  const identity = (f) => JSON.stringify([f.pageIdentity ?? "", f.key]);
  const prior = new Map(history.map((f) => [identity(f), f]));
  // Reserve existing slots even when DOM order changes or a new repeated control
  // appears before an old one. Rereads recover their slot from prior below.
  for (const f of prior.values()) {
    const id = personalId(f);
    if (id) personal.set(id, Math.max(personal.get(id) ?? 0, (f.selfOccurrence ?? 0) + 1));
    const slot = JSON.stringify([sectionCategory(f), normalizeQuestion(f.question)]);
    counts.set(slot, Math.max(counts.get(slot) ?? 0, (f.occurrence ?? 0) + 1));
  }
  return inputs.map((raw) => {
    // Preserve malformed inputs for buildTodo's per-field diagnostic boundary.
    let field;
    try {
      field = normalizeField(raw);
    } catch {
      return raw;
    }
    const slot = JSON.stringify([sectionCategory(field), normalizeQuestion(field.question)]);
    const n = counts.get(slot) ?? 0;
    field.occurrence = prior.get(identity(field))?.occurrence ?? raw.occurrence ?? n;
    counts.set(slot, Math.max(n, field.occurrence + 1));
    if (["education", "employment"].includes(field.sectionCategory))
      field.repeatIndex ??= prior.get(identity(field))?.repeatIndex ?? n;
    const record = JSON.stringify([slot, field.repeatIndex]);
    if (field.repeatIndex !== null && records.has(record)) field.recordCollision = true;
    records.add(record);
    const id = personalId(field);
    if (id) {
      field.selfOccurrence =
        prior.get(identity(field))?.selfOccurrence ?? raw.selfOccurrence ?? personal.get(id) ?? 0;
      personal.set(id, Math.max(personal.get(id) ?? 0, field.selfOccurrence + 1));
    }
    return field;
  });
}
