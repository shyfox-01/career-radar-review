// Form memory: for one site's one form, what each field was filled from the last time every
// field on the page was read back as written. It holds references only, never values: a
// saved answer by its memory id and kind, "the person typed it in the window", or the option a
// saved answer stood for. The next application on the same site and the same form gets a
// plan from it; nothing is written from the plan until the person has seen it in the preview,
// and every value written is still read back.
import { createHash } from "node:crypto";
import { normalizeQuestion, sectionCategory } from "./field.js";
import { recordId } from "./memory/records.js";

const sha = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// A field as the form asks it, with no value and nothing tied to one application.
export function formFieldSignature(field = {}) {
  return sha([
    normalizeQuestion(field.question),
    field.type ?? null,
    sectionCategory(field),
    normalizeQuestion(field.context),
    field.sectionType ?? null,
    field.occurrence ?? 0,
  ]).slice(0, 24);
}

// The form a page shows: its step and its fields' signatures (not their values or order).
export function formKeyOf(page = {}) {
  return sha([
    normalizeQuestion(page.step),
    (page.fields ?? [])
      .filter((f) => f.type !== "file")
      .map(formFieldSignature)
      .sort(),
  ]).slice(0, 24);
}

export const formMemoryId = (siteKey, formKey) =>
  recordId("procedure/form_memory", `${siteKey}:${formKey}`);
// The memory id of a saved answer (the record views.js keeps an answer-bank fact in).
export const factRecordId = (factId) => recordId("fact/about_you", `bank:id:${factId}`);

const SOURCES = new Set(["memory", "person", "window"]);

// The form memory of one page that was read back in full. `filled` lists, per field written
// on this page, { field, source, factId?, commonId?, option? }: source "memory" for a saved
// answer (an answer-bank fact or the resume's), "person" for a card answer kept for this
// company only, "window" for what the person typed in the window.
export function formMemoryFrom({ siteKey, page, filled = [], at, prior = null }) {
  const fields = [];
  for (const entry of filled) {
    if (!entry?.field || !SOURCES.has(entry.source)) continue;
    fields.push({
      signature: formFieldSignature(entry.field),
      question: String(entry.field.question ?? "").slice(0, 200),
      type: entry.field.type ?? null,
      source: entry.source,
      ...(entry.source === "memory" && entry.factId
        ? { ref: factRecordId(entry.factId), factId: entry.factId }
        : {}),
      ...(entry.commonId ? { commonId: entry.commonId } : {}),
      ...(typeof entry.option === "string" ? { option: entry.option } : {}),
    });
  }
  return {
    siteKey,
    formKey: formKeyOf(page),
    step: String(page?.step ?? "").slice(0, 120),
    fieldCount: (page?.fields ?? []).filter((f) => f.type !== "file").length,
    fields,
    lastFilledAt: at,
    applications: (prior?.applications ?? 0) + 1,
  };
}

// What the memory says for this page: usable only when it is the same form (every field the
// page shows is a field it remembers, and no more); then one entry per remembered field still
// on the page, with the page's own field key. A form whose fields changed gets no plan.
export function planFromMemory(memory, page) {
  if (!memory) return { usable: false, reason: "none", fields: [] };
  if (memory.formKey !== formKeyOf(page))
    return { usable: false, reason: "form_changed", fields: [] };
  const bySignature = new Map(memory.fields.map((f) => [f.signature, f]));
  const fields = [];
  for (const field of (page.fields ?? []).filter((f) => f.type !== "file")) {
    const kept = bySignature.get(formFieldSignature(field));
    if (!kept) continue;
    fields.push({
      fieldKey: field.key,
      question: field.question,
      source: kept.source,
      ...(kept.ref ? { ref: kept.ref } : {}),
      ...(kept.factId ? { factId: kept.factId } : {}),
      ...(kept.commonId ? { commonId: kept.commonId } : {}),
      ...(kept.option ? { option: kept.option } : {}),
    });
  }
  const digest = sha([memory.formKey, memory.lastFilledAt, fields]).slice(0, 24);
  return { usable: true, formKey: memory.formKey, digest, fields };
}

// Whether a plan may be used to fill: only after the person confirmed this very plan in the
// preview (its digest), and only for fields filled from a saved answer.
export function prefillAllowed(plan, confirmedDigest) {
  return Boolean(plan?.usable && confirmedDigest && plan.digest === confirmedDigest);
}

// The rows the preview shows for a plan, with the saved answer's value worked out by the
// program from the answer bank (never stored in the form memory).
export function previewRows(plan, bank) {
  return (plan?.fields ?? []).map((f) => {
    const fact = f.factId ? (bank?.facts ?? []).find((x) => x.id === f.factId) : null;
    return {
      fieldKey: f.fieldKey,
      question: f.question,
      source: f.source,
      value: fact && fact.confirmedAt ? fact.value : null,
      missing: f.source === "memory" && !(fact && fact.confirmedAt),
    };
  });
}
