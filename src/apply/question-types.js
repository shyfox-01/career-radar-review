// The person's own additions to the question-type catalog, and the template answers they
// confirmed. A new type is one the model proposed for a question no catalog type means and
// the person confirmed once; a template is the short answer the person accepted for a type,
// reused by later applications in both choice and text forms. Kept beside the answer bank in
// its own versioned file; `migrateQuestionTypes` brings older data up to date on every load.
import { COMMON_QUESTIONS } from "./common-questions.js";
import { normalizeQuestion } from "./field.js";
import { regionalQuestion } from "./question-kinds.js";
import { TIME_TYPES, templateStanding } from "./retrieve.js";
import { createApplyStore } from "./storage.js";
import { foldSpaces, stripMarks } from "../../public/text-fold.js";

export const QUESTION_TYPES_VERSION = 1;
export const DRAFT_FORMS = Object.freeze(["yes_no", "choice", "date", "number", "short_text"]);
export const MAX_ANSWER_LENGTH = 120;
const MAX_ABOUT = 100;
const MAX_PHRASINGS = 30;
const MAX_WORDINGS = 500;

export const emptyQuestionTypes = () => ({
  version: QUESTION_TYPES_VERSION,
  types: [],
  // Other wordings the person confirmed for a catalog type ("Which company do you work for
  // now?" is the current employer), so the rules know them next time.
  wordings: [],
  templates: [],
});

const commonById = new Map(COMMON_QUESTIONS.map((c) => [c.id, c]));
const oneLine = foldSpaces;

// Older shapes: nothing saved yet, a bare list of types (before templates existed), or an
// object without a version. Unknown entries are dropped rather than trusted.
export function migrateQuestionTypes(data) {
  if (data == null || (typeof data === "object" && !Object.keys(data).length))
    return emptyQuestionTypes();
  const raw = Array.isArray(data) ? { types: data } : structuredClone(data);
  if (Number(raw.version) > QUESTION_TYPES_VERSION)
    throw new TypeError("Question types were saved by a newer version / 题型清单来自更新的版本");
  const types = (Array.isArray(raw.types) ? raw.types : [])
    .filter((t) => t && typeof t.id === "string" && t.id.startsWith("custom:"))
    .map((t) => ({
      id: t.id,
      about: oneLine(t.about, MAX_ABOUT),
      aboutZh: oneLine(t.aboutZh ?? t.about_zh, MAX_ABOUT),
      form: DRAFT_FORMS.includes(t.form) ? t.form : "short_text",
      phrasings: (t.phrasings ?? [])
        .map((p) => (typeof p === "string" ? { text: p } : p))
        .filter((p) => typeof p?.text === "string" && p.text.trim())
        .map((p) => ({ text: p.text, normalized: normalizeQuestion(p.text) })),
      confirmedAt: t.confirmedAt ?? null,
    }))
    .filter((t) => t.about);
  const wordings = (Array.isArray(raw.wordings) ? raw.wordings : [])
    .filter((w) => w && commonById.has(w.typeId) && typeof w.text === "string" && w.text.trim())
    .map((w) => ({
      typeId: w.typeId,
      text: w.text,
      normalized: normalizeQuestion(w.text),
      confirmedAt: w.confirmedAt ?? null,
    }));
  const templates = (Array.isArray(raw.templates) ? raw.templates : [])
    .filter(
      (t) => t && typeof t.typeId === "string" && typeof t.answer === "string" && t.answer.trim(),
    )
    .map((t) => ({
      ...t,
      market: typeof t.market === "string" ? t.market : null,
      jobType: typeof t.jobType === "string" ? t.jobType : null,
      standing: typeof t.standing === "string" ? t.standing : null,
    }));
  return { version: QUESTION_TYPES_VERSION, types, wordings, templates };
}

const slug = (value) =>
  stripMarks(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .slice(0, 40) || "question";

// A proposal from the model, checked: a short description in English and Chinese and one of
// the answer forms. It is not saved until the person confirms it.
export function proposalFrom({ about, aboutZh, form } = {}) {
  const text = oneLine(about, MAX_ABOUT);
  if (!text) return null;
  return {
    about: text,
    aboutZh: oneLine(aboutZh, MAX_ABOUT),
    form: DRAFT_FORMS.includes(form) ? form : "short_text",
  };
}

export function confirmType(data, proposal, { at, question } = {}) {
  const checked = proposalFrom(proposal);
  if (!at || !checked) throw new TypeError("Invalid question type");
  const next = migrateQuestionTypes(data);
  let id = `custom:${slug(checked.about)}`;
  for (let n = 2; next.types.some((t) => t.id === id); n += 1)
    id = `custom:${slug(checked.about)}_${n}`;
  const type = {
    id,
    ...checked,
    phrasings: question ? [{ text: question, normalized: normalizeQuestion(question) }] : [],
    confirmedAt: at,
  };
  next.types.push(type);
  return { data: next, type };
}

// Another company's wording of a type the person already confirmed.
export function addTypePhrasing(data, typeId, question) {
  const next = migrateQuestionTypes(data);
  const type = next.types.find((t) => t.id === typeId);
  if (!type || !String(question ?? "").trim()) throw new TypeError("Unknown question type");
  const normalized = normalizeQuestion(question);
  if (!type.phrasings.some((p) => p.normalized === normalized))
    type.phrasings = [...type.phrasings, { text: question, normalized }].slice(-MAX_PHRASINGS);
  return next;
}

// Another wording of a catalog type, confirmed by the person on a card.
export function addCatalogWording(data, typeId, question, { at } = {}) {
  const next = migrateQuestionTypes(data);
  if (!commonById.has(typeId) || !String(question ?? "").trim() || !at)
    throw new TypeError("Unknown question type");
  const normalized = normalizeQuestion(question);
  next.wordings = next.wordings
    .filter((w) => w.normalized !== normalized)
    .concat({ typeId, text: question, normalized, confirmedAt: at })
    .slice(-MAX_WORDINGS);
  return next;
}

// The catalog type the person confirmed this very wording for, if any.
export function matchCatalogWording(data, question) {
  const normalized = normalizeQuestion(question);
  return (
    (data?.wordings ?? []).find((w) => w.confirmedAt && w.normalized === normalized)?.typeId ?? null
  );
}

export function findType(data, typeId) {
  return (data?.types ?? []).find((t) => t.id === typeId && t.confirmedAt) ?? null;
}

// The confirmed custom type a question is worded exactly like, if any (the rules' fast path).
export function matchCustomType(data, question) {
  const normalized = normalizeQuestion(question);
  return (
    (data?.types ?? []).find(
      (t) => t.confirmedAt && t.phrasings.some((p) => p.normalized === normalized),
    ) ?? null
  );
}

// Catalog types whose answer depends on the company asking (referral, worked here before), on
// the form's money units, or on which past job a dated record is about: no template.
const NO_TEMPLATE = new Set([
  "previous_employment",
  "referral_source",
  "employment_start",
  "employment_end",
]);

// Whether a type may hold a template at all: never a declaration, consent or voluntary
// disclosure, and never one of the types above. A template is the person's own "use this for
// every question of this kind", so a type the answer bank does not reuse by itself (a current
// company, say) may still hold one.
export function templateAllowed(typeId, data) {
  const common = commonById.get(typeId);
  if (common)
    return (
      !["declaration", "consent", "voluntary"].includes(common.kind) &&
      !NO_TEMPLATE.has(common.id) &&
      common.valueType !== "money"
    );
  return Boolean(findType(data, typeId));
}

// Which applications one template may serve. A work-rights answer holds for one market only,
// and a start date or notice period for one kind of job (the answer bank keeps those apart the
// same way): "market" and "type" templates are kept per market or per kind of job. A type the
// person added is a market one when it asks about work rights.
export function templateScope(typeId, data) {
  const common = commonById.get(typeId);
  if (common) {
    if (common.reuse === "market") return "market";
    // An expected graduation date is the person's own record, kept current by the facts it
    // stands on (templateStands), whatever the job.
    return common.reuse === "type" && !TIME_TYPES.has(common.id) ? "type" : null;
  }
  const custom = findType(data, typeId);
  if (!custom) return null;
  const words = [custom.about, ...custom.phrasings.map((p) => p.text)].join(" ");
  return regionalQuestion(words) ? "market" : null;
}
const inScope = (template, scope, { market, jobType } = {}) =>
  scope === "market"
    ? Boolean(market) && template.market === market
    : scope === "type"
      ? Boolean(jobType) && template.jobType === jobType
      : true;

// Whether a template's facts are still what they were when the person confirmed it (see
// templateStanding in retrieve.js). A template saved without that record stands only when it
// rests on no fact and its type does not change with time.
export function templateStands(template, { bank, now } = {}) {
  if (!template.standing) return !TIME_TYPES.has(template.typeId) && !template.basis?.length;
  return (
    template.standing === templateStanding(template.typeId, bank, { basis: template.basis, now })
  );
}

export function confirmTemplate(
  data,
  { typeId, answer, evidence = "", basis = [], at, market = null, jobType = null, bank, now } = {},
) {
  const next = migrateQuestionTypes(data);
  const text = String(answer ?? "").trim();
  if (!at || !text || /[\r\n]/u.test(text) || text.length > MAX_ANSWER_LENGTH)
    throw new TypeError("A template is one short line / 模板答案要一行短答案");
  if (!templateAllowed(typeId, next)) throw new TypeError("This question type takes no template");
  const scope = templateScope(typeId, next);
  const where = {
    market: scope === "market" ? market || null : null,
    jobType: scope === "type" ? jobType || null : null,
  };
  if (scope && !inScope(where, scope, where))
    throw new TypeError(
      "This template needs one market or kind of job / 这类题要按地区或职位类型分开",
    );
  const ids = basis.map(String).slice(0, 5);
  next.templates = next.templates
    .filter(
      (t) => !(t.typeId === typeId && t.market === where.market && t.jobType === where.jobType),
    )
    .concat({
      typeId,
      answer: text,
      evidence: oneLine(evidence, 160),
      basis: ids,
      ...where,
      standing: templateStanding(typeId, bank, { basis: ids, now: now ?? at }),
      confirmedAt: at,
    });
  return next;
}

// The person's template for a type as it applies to one application: of its market or kind
// of job, and only while the facts it stood on are unchanged. `context` is
// { market, jobType, bank, now }; without a bank a template that rests on facts is not used.
export function templateFor(data, typeId, context = {}) {
  if (!templateAllowed(typeId, data)) return null;
  const scope = templateScope(typeId, data);
  const template = (data?.templates ?? []).find(
    (t) => t.typeId === typeId && t.confirmedAt && inScope(t, scope, context),
  );
  return template && templateStands(template, context) ? template : null;
}

// With a memory store (memory/store.js) the types are its records, and question-types.json
// is kept as their mirror; without one, the file itself.
export function createQuestionTypes(dataRoot, { memory = null } = {}) {
  if (memory) return questionTypesOver(memory.typesStore());
  return questionTypesOver(createApplyStore(dataRoot, "question-types.json", emptyQuestionTypes()));
}

// The same store kept in memory only (tests, and a runner given no data folder).
export function createMemoryQuestionTypes(initial = emptyQuestionTypes()) {
  let saved = structuredClone(initial);
  return questionTypesOver({
    load: async () => structuredClone(saved),
    update: async (change) => {
      saved = structuredClone(await change(structuredClone(saved)));
      return structuredClone(saved);
    },
  });
}

function questionTypesOver(store) {
  const update = (change) => store.update((data) => change(migrateQuestionTypes(data)));
  return {
    load: async () => migrateQuestionTypes(await store.load()),
    update,
    confirmType: async (proposal, options) => {
      let type;
      const data = await update((current) => {
        const result = confirmType(current, proposal, options);
        type = result.type;
        return result.data;
      });
      return { data, type };
    },
    addPhrasing: (typeId, question) => update((data) => addTypePhrasing(data, typeId, question)),
    addWording: (typeId, question, options) =>
      update((data) => addCatalogWording(data, typeId, question, options)),
    confirmTemplate: (input) => update((data) => confirmTemplate(data, input)),
  };
}
