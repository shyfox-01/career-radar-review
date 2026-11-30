import {
  normalizeField,
  normalizeQuestion,
  sectionCategory,
  thirdPartySection,
  resolutionSignature,
} from "./field.js";
import {
  classifyQuestion,
  companyQuestion,
  regionalQuestion,
  ageRule,
  isSalary,
} from "./question-kinds.js";
import { COMMON_QUESTIONS, commonQuestion } from "./common-questions.js";
import { moneyForField, moneyUnits } from "./money.js";
export { commonQuestion } from "./common-questions.js";
export { moneyForField } from "./money.js";
import { booleanValue, normalizeOrg, referenceFor, selectPreference } from "./answer-bank.js";
import { factReusable, personalId } from "./reuse.js";

export function textSimilarity(left, right) {
  const a = [...normalizeQuestion(left)],
    b = [...normalizeQuestion(right)];
  if (!a.length || !b.length) return a.length === b.length ? 1 : 0;
  let row = b.map((_, i) => i + 1);
  row.unshift(0);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1)
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return 1 - row[b.length] / Math.max(a.length, b.length);
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const aliasesForBoolean = {
  true: ["Yes", "True", "是", "有", "需要"],
  false: ["No", "False", "否", "无", "不需要"],
};

export function matchOptions(value, field, { optionMap = {}, optionAliases = {} } = {}) {
  const find = (candidate) => {
    const exact = field.options.filter(
      (o) => normalizeQuestion(o) === normalizeQuestion(candidate),
    );
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) return undefined;
    const mapped = field.options.filter(
      (o) => Object.hasOwn(optionMap, o) && same(optionMap[o], candidate),
    );
    if (mapped.length === 1) return mapped[0];
    if (mapped.length > 1) return undefined;
    const groups =
      typeof candidate === "boolean"
        ? [aliasesForBoolean[String(candidate)]]
        : Object.entries(optionAliases)
            .filter(([canonical, aliases]) =>
              [canonical, ...aliases].some(
                (v) => normalizeQuestion(v) === normalizeQuestion(candidate),
              ),
            )
            .map(([key, aliases]) => [key, ...aliases]);
    const matching = field.options.filter((o) =>
      groups.some((group) => group.some((v) => normalizeQuestion(v) === normalizeQuestion(o))),
    );
    return matching.length === 1 ? matching[0] : undefined;
  };
  if (Array.isArray(value)) {
    if (field.type === "checkboxgroup") {
      const mapped = value.map(find);
      return mapped.every((v) => v !== undefined)
        ? { ok: true, value: mapped }
        : { ok: false, reason: "option_missing" };
    }
    // A ranked list is a preference fallback, never proof an incomplete menu lacks
    // the person's first choice.
    if (!field.optionsComplete) return { ok: false, reason: "incomplete_options" };
    const selected = value.map(find).find((v) => v !== undefined);
    return selected === undefined
      ? { ok: false, reason: "option_missing" }
      : { ok: true, value: selected };
  }
  const selected = find(value);
  return selected === undefined
    ? { ok: false, reason: "option_missing" }
    : { ok: true, value: selected };
}

// Whether a school or job record's fact may answer a field outside any school or job section
// (a one-page form's "Current company", "What university do you attend?", "GPA"): only when the
// program can tell which record the field means. A school: the only one, or the latest by its
// (expected) graduation. A job: the only one without an end date, the current one; a past job
// never answers it.
const RECORD_END = {
  education: ["graduation", "expected_graduation"],
  employment: ["employment_end"],
};
const NOW_WORDS = /\b(?:current(?:ly)?|presently|now|at the moment)\b|目前|现在|現在|在读|在讀/iu;
export function recordFactFits(fact, field, facts = [], { now = new Date().toISOString() } = {}) {
  const section = sectionCategory(fact);
  if (!RECORD_END[section] || !fact?.confirmedAt) return false;
  if (["education", "employment"].includes(field.sectionCategory) || field.repeatIndex != null)
    return false;
  const records = facts.filter(
    (f) => f.commonId === fact.commonId && sectionCategory(f) === section && f.confirmedAt,
  );
  const endOf = (f) =>
    facts.find(
      (e) =>
        RECORD_END[section].includes(e.commonId) &&
        sectionCategory(e) === section &&
        (e.repeatIndex ?? null) === (f.repeatIndex ?? null),
    )?.value ?? null;
  if (section === "employment") {
    const current = records.filter((f) => endOf(f) === null);
    return current.length === 1 && current[0] === fact;
  }
  // "Which university do you currently attend?": only a school not finished yet.
  if (NOW_WORDS.test(String(field.question ?? ""))) {
    const end = String(endOf(fact) ?? "");
    if (!end || end < String(now).slice(0, end.length)) return false;
  }
  if (records.length === 1) return records[0] === fact;
  const ends = records.map((f) => String(endOf(f) ?? ""));
  if (ends.some((e) => !e)) return false;
  const latest = [...ends].sort().at(-1);
  return ends.filter((e) => e === latest).length === 1 && String(endOf(fact)) === latest;
}

export function matchQuestion(input, bank, context = {}) {
  const field = normalizeField(input);
  if (
    bank.withheld?.some(
      (h) =>
        h.applicationId === context.applicationId && h.signature === resolutionSignature(field),
    )
  )
    return { status: "ask", reason: "application_not_selected" };
  const classified = classifyQuestion(field, { kindGuess: context.kindGuess ?? input.kind_guess });
  // The rules' own meaning first; a model's decision only for a question they do not know,
  // and never for a declaration, consent, disclosure or open question.
  const hinted = COMMON_QUESTIONS.find((c) => c.id === context.commonHint);
  const known =
    commonQuestion(field.question, field) ??
    (hinted && !["declaration", "consent", "voluntary", "open"].includes(classified)
      ? {
          common: hinted,
          phrasing: {
            text: field.question,
            normalized: normalizeQuestion(field.question),
            polarity: "same",
          },
        }
      : null);
  const kind = ["declaration", "consent", "voluntary"].includes(classified)
    ? classified
    : (known?.common.kind ?? classified);
  if (["declaration", "consent", "voluntary"].includes(kind))
    return {
      status: "user_only",
      reason: kind,
      reference: referenceFor(bank, context.org, field),
    };
  if (kind === "open") return { status: "ask", reason: "open_question" };
  if (thirdPartySection(field)) return { status: "ask", reason: "third_party_section" };
  if (personalId(field) && field.selfOccurrence > 0)
    return { status: "ask", reason: "repeated_personal_field" };
  if (field.recordCollision || (field.occurrence > 0 && field.repeatIndex === null))
    return { status: "ask", reason: "repeated_field" };
  if (["education", "employment"].includes(field.sectionCategory) && field.repeatIndex === null)
    return { status: "ask", reason: "repeat_record_unknown" };
  if (field.type === "file") return { status: "ask", reason: "attachment_requires_runtime" };
  const regional = regionalQuestion(field.question, known?.common.id);
  if (regional && !["SG", "HK", "CN"].includes(context.market))
    return { status: "ask", reason: "market_required" };
  const companyOnly = companyQuestion(field.question, context.org);
  // A school or job record the agent pointed this one-page field at, when the program can
  // tell which record such a field means (recordFactFits).
  const recordFact =
    context.recordFact && known
      ? (bank.facts ?? []).find(
          (f) =>
            f.id === context.recordFact &&
            f.commonId === known.common.id &&
            recordFactFits(f, field, bank.facts, { now: context.now }),
        )
      : null;
  const eligible = (bank.facts ?? []).filter(
    (fact) =>
      ["fact", "preference"].includes(fact.kind) &&
      (fact.valueType !== "money" ||
        !moneyUnits(field).currency ||
        fact.value.currency === moneyUnits(field).currency) &&
      !(fact.excludedPhrasings ?? []).some(
        (p) =>
          p.normalized === normalizeQuestion(field.question) &&
          (!p.market || p.market === context.market) &&
          (!p.type || p.type === context.type) &&
          (!p.org || p.org === normalizeOrg(context.org)),
      ) &&
      (fact.scope === "global" || (context.org && fact.scope?.org === normalizeOrg(context.org))) &&
      (!companyOnly || fact.scope?.org === normalizeOrg(context.org)) &&
      (!regional || fact.market === context.market) &&
      (!regionalQuestion("", fact.commonId) ||
        (["SG", "HK", "CN"].includes(context.market) && fact.market === context.market)) &&
      (fact === recordFact ||
        ((sectionCategory(fact) === field.sectionCategory ||
          (fact.commonId === "start_date" &&
            known?.common.id === "start_date" &&
            ["applicant", "availability"].includes(field.sectionCategory))) &&
          (fact.repeatIndex ?? null) === field.repeatIndex)),
  );
  const ageQuery = ageRule(field.question);
  if (ageQuery !== null) {
    const births = eligible.filter(
      (f) => f.commonId === "birth_date" && f.confirmedAt && /^\d{4}-\d{2}-\d{2}$/u.test(f.value),
    );
    if (births.length !== 1) return { status: "ask", reason: "birth_date_required" };
    const today = String(context.now ?? new Date().toISOString()).slice(0, 10);
    const birth = births[0].value;
    const age =
      Number(today.slice(0, 4)) -
      Number(birth.slice(0, 4)) -
      Number(today.slice(5) < birth.slice(5));
    const value =
      ageQuery.operator === "lt"
        ? age < ageQuery.age
        : ageQuery.operator === "gt"
          ? age > ageQuery.age
          : age >= ageQuery.age;
    if (field.options.length) {
      const mapped = matchOptions(value, field);
      return mapped.ok
        ? { status: "fill", value: mapped.value, reason: "age_at_filling" }
        : { status: "ask", reason: mapped.reason };
    }
    return {
      status: "fill",
      value: field.type === "checkbox" ? value : value ? "Yes" : "No",
      reason: "age_at_filling",
    };
  }
  if (known?.common.id === "legal_name" && !eligible.some((f) => f.commonId === "legal_name")) {
    const names = eligible.filter((f) => f.commonId === "full_name" && f.confirmedAt);
    if (names.length === 1)
      return {
        status: "confirm",
        reason: "legal_name_confirmation",
        fact: names[0],
        phrasing: { polarity: "same" },
      };
  }
  let layer = 1;
  let candidates = eligible.flatMap((fact) =>
    fact.phrasings
      .filter(
        (p) =>
          p.normalized === normalizeQuestion(field.question) &&
          (!p.org || p.org === normalizeOrg(context.org)),
      )
      .map((phrasing) => ({ fact, phrasing, score: 1 })),
  );
  if (!candidates.length && known) {
    layer = 2;
    candidates = eligible
      .filter(
        (fact) =>
          fact.commonId === known.common.id ||
          (!fact.commonId &&
            fact.phrasings.some(
              (p) => !p.org && commonQuestion(p.text)?.common.id === known.common.id,
            )),
      )
      .map((fact) => ({ fact, phrasing: known.phrasing, score: 1 }));
  }
  if (!candidates.length) {
    layer = 3;
    candidates = eligible
      .map((fact) => {
        const best = fact.phrasings
          .map((phrasing) => ({
            fact,
            phrasing,
            score: textSimilarity(phrasing.text, field.question),
          }))
          .sort((a, b) => b.score - a.score)[0];
        return best;
      })
      .filter((candidate) => candidate?.score >= 0.88);
  }
  if (!candidates.length) return { status: "ask", reason: "no_match" };
  candidates.sort(
    (a, b) =>
      b.score - a.score || Number(b.fact.scope !== "global") - Number(a.fact.scope !== "global"),
  );
  if (layer < 3 && candidates.some((c) => c.fact.scope !== "global"))
    candidates = candidates.filter((c) => c.fact.scope !== "global");
  const [best, second] = candidates;
  const { fact, phrasing } = best;
  const selected = fact.kind === "preference" ? selectPreference(fact, context) : fact;
  const result = { fact, phrasing, reason: `layer_${layer}` };
  if (layer === 2 && (!fact.canonicalDirection || fact.commonId !== known?.common.id))
    return { ...result, status: "confirm", reason: "direction_unconfirmed" };
  const other =
    second &&
    (second.fact.kind === "preference" ? selectPreference(second.fact, context) : second.fact);
  if (
    second &&
    best.score - second.score < 0.07 &&
    (!same(selected.value, other.value) || phrasing.polarity !== second.phrasing.polarity)
  )
    return {
      ...result,
      status: "confirm",
      reason: "ambiguous",
      candidates: candidates.map((c) => ({
        fact: c.fact,
        phrasing: c.phrasing,
        value: (c.fact.kind === "preference" ? selectPreference(c.fact, context) : c.fact).value,
      })),
    };
  if (layer === 3) return { ...result, status: "confirm", reason: "similar_question" };
  if (!factReusable(fact, field, { ...context, known }))
    return {
      status: "ask",
      reason: "reuse_not_allowed",
      reference: referenceFor(bank, context.org, field),
    };
  if (!fact.confirmedAt || !selected.confirmedAt)
    return { ...result, status: "confirm", reason: "unconfirmed_answer" };
  if (
    field.repeatIndex != null &&
    (fact.repeatIndex !== field.repeatIndex || sectionCategory(fact) !== field.sectionCategory)
  )
    return { ...result, status: "confirm", reason: "repeat_record_unknown" };
  let value = selected.value;
  if (
    (fact.kind === "preference" || fact.commonId === "expected_graduation") &&
    fact.valueType === "date" &&
    String(value) < String(context.now ?? new Date().toISOString()).slice(0, String(value).length)
  )
    return {
      ...result,
      status: "ask",
      reason: "past_preference_date",
      explanation_zh: "你上次填的日期已经过了",
    };
  if (
    field.type === "number" &&
    fact.valueType !== "money" &&
    !/^[-+]?\d+(?:\.\d+)?$/u.test(String(value))
  )
    return { ...result, status: "ask", reason: "numeric_value_required" };
  if (
    ["notice_period", "gpa"].includes(fact.commonId) &&
    fact.unitContext !== `${field.question} ${field.hint} ${field.context}` &&
    /weeks?|months?|days?|scale|out of|满分|周|月|天|[45]\.0/iu.test(
      `${field.question} ${field.hint} ${field.context} ${fact.unitContext ?? ""}`,
    )
  )
    return { ...result, status: "ask", reason: "unit_context_changed" };
  if (isSalary(field.question) && fact.valueType !== "money")
    return { ...result, status: "ask", reason: "money_unit_or_currency_unknown" };
  if (fact.valueType === "boolean") {
    if (typeof value !== "boolean")
      return { ...result, status: "confirm", reason: "invalid_boolean" };
    if (phrasing.polarity === "inverted") value = !value;
  } else if (phrasing.polarity === "inverted")
    return { ...result, status: "confirm", reason: "invalid_polarity" };
  if (fact.valueType === "money") {
    const money = moneyForField(value, field);
    if (!money.ok) return { ...result, status: "ask", reason: money.reason };
    value = money.value;
    result.converted = money.converted;
  }
  if (field.type === "combobox" && context.searchOptions === true && !field.options.length) {
    // A search menu shows its choices only while typing; the page accepts an exact
    // match of this text or hands the field to the person, never a near choice.
    if (typeof value === "boolean") value = value ? "Yes" : "No";
    else if (typeof value !== "string" || !value.trim())
      return { ...result, status: "confirm", reason: "option_missing" };
  } else if (["select", "combobox", "radio", "checkboxgroup"].includes(field.type)) {
    let option = matchOptions(value, field, {
      optionMap: phrasing.optionMap,
      optionAliases:
        known?.common.optionAliases ??
        COMMON_QUESTIONS.find((c) => c.id === fact.commonId)?.optionAliases,
    });
    // An option the model picked for exactly this saved answer, checked by the program.
    const picked =
      !option.ok && !Array.isArray(value) && context.pickOption?.(value, field.options);
    if (picked) option = { ok: true, value: picked };
    if (!option.ok)
      return { ...result, status: "confirm", reason: option.reason, optionValue: value };
    value = option.value;
  } else if (typeof value === "boolean" && field.type !== "checkbox") value = value ? "Yes" : "No";
  else if (Array.isArray(value))
    return { ...result, status: "confirm", reason: "list_needs_options" };
  if (field.type === "checkbox" && typeof value !== "boolean")
    return { ...result, status: "confirm", reason: "checkbox_needs_boolean" };
  if (field.type === "date" && !/^\d{4}-\d{2}-\d{2}$/u.test(String(value)))
    return { ...result, status: "confirm", reason: "date_precision" };
  if (field.type === "month" && /^\d{4}-\d{2}-\d{2}$/u.test(String(value)))
    value = value.slice(0, 7);
  if (field.maxLength != null && String(value).length > field.maxLength)
    return { ...result, status: "confirm", reason: "max_length" };
  const current = typeof value === "boolean" ? booleanValue(field.value) : field.value;
  if (field.prefilled && !same(current, value) && String(current) !== String(value))
    return { ...result, status: "confirm", value, reason: "prefilled_conflict" };
  return { ...result, status: "fill", value };
}
