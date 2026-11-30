import { companyKey } from "../domain/shortlist.js";
import {
  normalizeQuestion,
  sectionCategory,
  thirdPartySection,
  questionSignature,
} from "./field.js";
import { commonReuse } from "./reuse.js";
import {
  QUESTION_KINDS,
  classifyQuestion,
  companyQuestion,
  regionalQuestion,
  sensitiveQuestion,
} from "./question-kinds.js";
import { COMMON_QUESTIONS, commonQuestion } from "./common-questions.js";
import { moneyAmount } from "./money.js";
import { createApplyStore } from "./storage.js";

export const VALUE_TYPES = Object.freeze([
  "text",
  "boolean",
  "choice",
  "date",
  "number",
  "money",
  "list",
]);
export const emptyAnswerBank = () => ({ version: 1, facts: [], references: [] });
export const normalizeOrg = (name) => companyKey(name);

export function normalizeMoney({ currency, amount, period }) {
  amount = moneyAmount(amount);
  if (
    !["month", "year"].includes(period) ||
    typeof amount !== "number" ||
    !Number.isFinite(amount) ||
    amount < 0
  )
    throw new TypeError("Money needs an explicit amount and month/year unit");
  return validateValue("money", {
    currency: String(currency ?? "").toUpperCase(),
    monthlyAmount: amount / (period === "year" ? 12 : 1),
  });
}

export function normalizeScope(scope, orgKey = normalizeOrg) {
  if (scope === "global") return scope;
  const org = typeof scope?.org === "string" && orgKey(scope.org);
  if (!org) throw new TypeError("A company scope needs a stable org key");
  return { org };
}

export function normalizePhrasing(input) {
  const text = typeof input === "string" ? input : input?.text;
  const polarity = input?.polarity ?? "same";
  if (!text?.trim() || !["same", "inverted"].includes(polarity))
    throw new TypeError("Invalid phrasing");
  return {
    text,
    normalized: normalizeQuestion(text),
    polarity,
    ...(input.confirmed ? { confirmed: true } : {}),
    ...(input.signature ? { signature: input.signature } : {}),
    ...(input.org ? { org: normalizeOrg(input.org) } : {}),
    ...(input.optionMap ? { optionMap: structuredClone(input.optionMap) } : {}),
  };
}

export function validateValue(valueType, value) {
  const valid =
    valueType === "boolean"
      ? typeof value === "boolean"
      : valueType === "number"
        ? typeof value === "number" && Number.isFinite(value)
        : valueType === "money"
          ? value &&
            /^[A-Z]{3}$/u.test(value.currency) &&
            typeof value.monthlyAmount === "number" &&
            Number.isFinite(value.monthlyAmount) &&
            value.monthlyAmount >= 0
          : valueType === "list"
            ? Array.isArray(value) && value.every((v) => typeof v === "string")
            : ["text", "choice", "date"].includes(valueType) && typeof value === "string";
  if (!valid) throw new TypeError(`Invalid ${valueType} value`);
  if (valueType === "date" && !/^\d{4}-\d{2}(?:-\d{2})?$/u.test(value))
    throw new TypeError("Date needs ISO month or day precision");
  if (valueType === "date") {
    const day = value.length === 7 ? `${value}-01` : value;
    const parsed = new Date(`${day}T00:00:00.000Z`);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day)
      throw new TypeError("Invalid calendar date");
  }
  return structuredClone(value);
}

function usage(input, at) {
  return { org: input?.org ? normalizeOrg(input.org) : null, type: input?.type ?? null, at };
}

const usedAt = (variant) => {
  const time = Date.parse(variant.lastUsed?.at ?? "");
  return Number.isFinite(time) ? time : 0;
};

export function selectPreference(fact, { org, type } = {}) {
  const rank = (v) =>
    org && v.lastUsed?.org === normalizeOrg(org) ? 2 : type && v.lastUsed?.type === type ? 1 : 0;
  return (
    [...(fact.variants ?? [])].sort((a, b) => rank(b) - rank(a) || usedAt(b) - usedAt(a))[0] ?? fact
  );
}

export function putFact(bank, input, { at, lastUsed } = {}) {
  if (
    !at ||
    !input.id ||
    !QUESTION_KINDS.includes(input.kind) ||
    ["ask", "declaration", "consent", "voluntary"].includes(input.kind)
  )
    throw new TypeError("Invalid reusable fact");
  const next = structuredClone(bank);
  const prior = next.facts.find((fact) => fact.id === input.id);
  const valueType = input.valueType ?? prior?.valueType;
  const value = validateValue(valueType, input.value);
  const scope = normalizeScope(input.scope ?? prior?.scope ?? "global");
  if (
    scope === "global" &&
    (input.kind === "open" ||
      thirdPartySection(input) ||
      (input.phrasings ?? []).some((p) => companyQuestion(typeof p === "string" ? p : p.text)))
  )
    throw new TypeError("This answer requires company scope");
  if (
    prior &&
    (prior.kind !== input.kind ||
      prior.valueType !== valueType ||
      JSON.stringify(scope) !== JSON.stringify(prior.scope))
  )
    throw new TypeError("Fact identity cannot change scope or type");
  const phrasings = [...(prior?.phrasings ?? [])];
  for (const raw of input.phrasings ?? []) {
    const phrasing = normalizePhrasing(raw);
    const index = phrasings.findIndex((p) => p.normalized === phrasing.normalized);
    if (index < 0) phrasings.push(phrasing);
    else phrasings[index] = phrasing;
  }
  const fact = {
    ...prior,
    ...structuredClone(input),
    valueType,
    value,
    scope,
    sectionCategory: sectionCategory(
      input.sectionType || input.context || input.sectionCategory ? input : prior,
    ),
    confirmedAt: at,
    source: input.source ?? "user",
    phrasings,
    history: [
      ...(prior?.history ?? []),
      ...(prior
        ? [{ at, value: prior.value, confirmedAt: prior.confirmedAt, source: prior.source }]
        : []),
    ],
  };
  if (fact.kind === "preference") {
    const variants = (prior?.variants ?? []).filter(
      (v) => JSON.stringify(v.value) !== JSON.stringify(value),
    );
    variants.push({ value, confirmedAt: at, lastUsed: usage(lastUsed, at) });
    fact.variants = variants.sort((a, b) => usedAt(b) - usedAt(a)).slice(0, 3);
  } else if (lastUsed?.org) {
    // Given for an application (a checklist answer): that is a use, shown in the library.
    fact.lastUsed = usage(lastUsed, at);
  }
  canonicalizeFact(fact);
  fact.reuse = input.reuse ?? prior?.reuse ?? commonReuse(fact.commonId);
  if (!["global", "market", "type", "never"].includes(fact.reuse))
    throw new TypeError("Invalid reuse policy");
  fact.applicationType = input.applicationType ?? prior?.applicationType ?? lastUsed?.type ?? null;
  fact.excludedPhrasings = (fact.excludedPhrasings ?? []).filter(
    (p) =>
      !(input.phrasings ?? []).some(
        (raw) => normalizeQuestion(typeof raw === "string" ? raw : raw.text) === p.normalized,
      ),
  );
  next.facts = next.facts.filter((f) => f.id !== fact.id).concat(fact);
  return next;
}

export function addPhrasing(bank, factId, phrasing) {
  const next = structuredClone(bank);
  const fact = next.facts.find((f) => f.id === factId);
  if (!fact) throw new TypeError("Unknown fact");
  const normalized = normalizePhrasing({ ...phrasing, confirmed: true });
  fact.phrasings = fact.phrasings
    .filter((p) => p.normalized !== normalized.normalized)
    .concat(normalized);
  if (fact.canonicalDirection === false) delete fact.commonId;
  canonicalizeFact(fact);
  fact.reuse =
    commonReuse(fact.commonId) !== "never" ? commonReuse(fact.commonId) : (fact.reuse ?? "never");
  return next;
}

function canonicalizeFact(fact) {
  if (fact.commonId) {
    fact.canonicalDirection ??= true;
    return;
  }
  const linked = fact.phrasings
    .map((p) => ({ p, known: commonQuestion(p.text, fact) }))
    .find((x) => x.known);
  if (!linked) return;
  const flip = linked.p.polarity !== linked.known.phrasing.polarity;
  if (flip && fact.valueType !== "boolean") return;
  if (flip) {
    fact.value = !fact.value;
    for (const v of fact.variants ?? []) v.value = !v.value;
    for (const p of fact.phrasings) p.polarity = p.polarity === "same" ? "inverted" : "same";
  }
  fact.commonId = linked.known.common.id;
  fact.canonicalDirection = true;
}

export function markFactUsed(bank, factId, { value, org, type, at }) {
  if (!at) throw new TypeError("Usage timestamp required");
  const next = structuredClone(bank);
  const fact = next.facts.find((f) => f.id === factId);
  if (!fact) throw new TypeError("Unknown fact");
  const variant =
    fact.kind === "preference"
      ? fact.variants.find((v) => JSON.stringify(v.value) === JSON.stringify(value))
      : fact;
  if (!variant) throw new TypeError("Unknown preference variant");
  variant.lastUsed = usage({ org, type }, at);
  return next;
}

export function putReference(bank, { org, text, kind, value, at, applicationId, field }) {
  if (!text || !at) throw new TypeError("Invalid reference");
  const orgId = normalizeOrg(org);
  if (!orgId) throw new TypeError("Reference needs company");
  const next = structuredClone(bank);
  // Declarations and consents are decided in each application and never kept (decision 2);
  // a sensitive question is kept, and asked again every time.
  if (["declaration", "consent"].includes(kind) && !sensitiveQuestion(text)) return next;
  // One answer per company and wording: a new one replaces the old, so nothing is listed twice.
  const signature = field ? questionSignature(field) : null;
  next.references = next.references.filter(
    (r) =>
      !(
        r.org === orgId &&
        normalizeQuestion(r.text) === normalizeQuestion(text) &&
        // One kept without its field's signature is the same answer as one kept with it.
        (r.signature == null || signature == null || r.signature === signature)
      ),
  );
  next.references.push({
    org: orgId,
    text,
    kind,
    value: structuredClone(value),
    at,
    applicationId,
    ...(field ? { signature: questionSignature(field), company: org } : {}),
  });
  return next;
}

export function referenceFor(bank, org, text) {
  return (
    [...(bank.references ?? [])]
      .reverse()
      .find((r) =>
        typeof text === "object"
          ? r.signature === questionSignature(text)
          : r.org === normalizeOrg(org) && r.text === text,
      ) ?? null
  );
}

export function createAnswerBank(dataRoot) {
  const store = createApplyStore(dataRoot, "answer-bank.json", emptyAnswerBank());
  return {
    ...store,
    putFact: (input, options) => store.update((bank) => putFact(bank, input, options)),
    addPhrasing: (id, phrasing) => store.update((bank) => addPhrasing(bank, id, phrasing)),
    markUsed: (id, details) => store.update((bank) => markFactUsed(bank, id, details)),
    putReference: (input) => store.update((bank) => putReference(bank, input)),
  };
}

export function booleanValue(value) {
  if (typeof value === "boolean") return value;
  const text = normalizeQuestion(value);
  if (["yes", "true", "是", "有", "需要"].includes(text)) return true;
  if (["no", "false", "否", "无", "不需要"].includes(text)) return false;
  return undefined;
}

// No IO here. Legacy regex-like patterns are retained only as literal phrasings;
// they never become executable matching rules.
export function importJobSearchBank(json) {
  const entries = Array.isArray(json) ? json : json?.entries;
  if (!Array.isArray(entries)) throw new TypeError("Expected legacy entries array");
  let bank = emptyAnswerBank();
  const skipped = [];
  for (const [index, entry] of entries.entries()) {
    const skip = (reason) => skipped.push({ id: entry?.id ?? index, reason });
    if (!entry || entry.superseded || entry.superseded_by) {
      skip("superseded");
      continue;
    }
    const text = entry.question;
    const classified = classifyQuestion(text);
    const kind = ["legal", "consent"].includes(entry.kind)
      ? entry.kind === "legal"
        ? "declaration"
        : "consent"
      : classified;
    if (["declaration", "consent", "voluntary"].includes(kind)) {
      // Global legacy legal records stay quarantined, never shown as a company match.
      bank.references.push({
        org: entry.scope === "global" ? null : normalizeOrg(entry.scope?.org ?? entry.scope),
        text,
        kind,
        value: structuredClone(entry.answer),
        at: entry.confirmedAt ?? entry.source?.date ?? null,
        source: "job-search-import",
        legacyId: entry.id,
      });
      continue;
    }
    if (
      entry.scope !== "global" ||
      entry.confirmed !== true ||
      entry.autofill !== true ||
      !["fact", "preference"].includes(entry.kind) ||
      !text ||
      companyQuestion(text) ||
      classified === "open" ||
      (regionalQuestion(text) && !["SG", "HK", "CN"].includes(entry.market))
    ) {
      skip("not_reusable");
      continue;
    }
    const common = COMMON_QUESTIONS.find((c) =>
      [text, ...(entry.patterns ?? []), ...(entry.exact_wording ?? [])].some((t) =>
        c.phrasings.some((p) => normalizeQuestion(p.text) === normalizeQuestion(t)),
      ),
    );
    const sourcePhrasing = common?.phrasings.find(
      (p) => normalizeQuestion(p.text) === normalizeQuestion(text),
    );
    let value = entry.answer;
    const valueType =
      common?.valueType ??
      (typeof value === "boolean"
        ? "boolean"
        : typeof value === "number"
          ? "number"
          : Array.isArray(value)
            ? "list"
            : "text");
    if (valueType === "boolean") {
      value = booleanValue(value);
      const anchor =
        sourcePhrasing ??
        common?.phrasings.find((p) =>
          [...(entry.patterns ?? []), ...(entry.exact_wording ?? [])].some(
            (t) => normalizeQuestion(t) === normalizeQuestion(p.text),
          ),
        );
      if (value !== undefined && anchor?.polarity === "inverted") value = !value;
    }
    try {
      const phrasings = [
        ...new Set([text, ...(entry.patterns ?? []), ...(entry.exact_wording ?? [])]),
      ]
        .filter((p) => typeof p === "string")
        .filter(
          (p) =>
            !common ||
            p === text ||
            common.phrasings.some((s) => normalizeQuestion(s.text) === normalizeQuestion(p)),
        )
        .map((p) => ({
          text: p,
          polarity:
            common?.phrasings.find((s) => normalizeQuestion(s.text) === normalizeQuestion(p))
              ?.polarity ??
            sourcePhrasing?.polarity ??
            common?.phrasings.find((s) => (entry.patterns ?? []).includes(s.text))?.polarity ??
            "same",
        }));
      bank = putFact(
        bank,
        {
          id: `import:${entry.id ?? index}`,
          kind: entry.kind,
          valueType,
          value,
          scope: "global",
          commonId: common?.id,
          market: entry.market ?? null,
          phrasings,
          source: "job-search-import",
        },
        { at: entry.confirmedAt ?? entry.source?.date ?? "legacy-confirmed" },
      );
    } catch {
      skip("unsupported_value");
    }
  }
  return { facts: bank.facts, references: bank.references, skipped };
}
