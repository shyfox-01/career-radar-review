import { createHash } from "node:crypto";
import { confirmResumeReview } from "./resume-seed.js";
import {
  normalizeField,
  questionSignature,
  explanationSignature,
  sectionCategory,
  thirdPartySection,
  normalizeQuestion,
  resolutionSignature,
} from "./field.js";
import {
  classifyQuestion,
  companyQuestion,
  regionalQuestion,
  isSalary,
  canPromote,
  ageRule,
} from "./question-kinds.js";
import { applicationFields, commonReuse } from "./reuse.js";
import { moneyUnits, moneyForField, moneyAmount } from "./money.js";
import { matchQuestion, commonQuestion } from "./match.js";
import { choiceContext } from "./choices.js";
import {
  addPhrasing,
  booleanValue,
  normalizeOrg,
  putFact,
  putReference,
  selectPreference,
  normalizeMoney,
  markFactUsed,
  referenceFor,
} from "./answer-bank.js";

const keyOf = (value) => createHash("sha256").update(value).digest("hex");

export function siteKey(address) {
  const url = new URL(address);
  if (!["https:", "http:"].includes(url.protocol)) throw new TypeError("Login needs an HTTP URL");
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean);
  let tenant = null;
  if (/(^|\.)greenhouse\.io$/u.test(host))
    tenant = url.searchParams.get("for") || (parts[0] === "embed" ? null : parts[0]);
  else if (/(^|\.)lever\.co$/u.test(host)) tenant = parts[0];
  else if (/(^|\.)(?:successfactors\.(?:com|eu)|successfactors\.com\.cn)$/u.test(host))
    tenant = url.searchParams.get("company");
  else if (/(^|\.)(?:myworkdayjobs|myworkdaysite)\.com$/u.test(host)) {
    tenant = host.endsWith("myworkdaysite.com")
      ? parts.includes("recruiting")
        ? parts[parts.indexOf("recruiting") + 1]
        : null
      : host.split(".")[0];
  }
  if (
    /(^|\.)(?:greenhouse\.io|lever\.co|successfactors\.(?:com|eu|com\.cn)|myworkdayjobs\.com|myworkdaysite\.com)$/u.test(
      host,
    ) &&
    !tenant
  )
    throw new TypeError("ATS login needs a tenant");
  return tenant ? `${host}:${tenant.toLowerCase()}` : host;
}

// The application system behind a siteKey, from its host only; null for a company's own site.
export function sitePlatform(key) {
  const host = String(key ?? "")
    .split(":")[0]
    .toLowerCase();
  if (/(^|\.)(?:myworkdayjobs|myworkdaysite)\.com$/u.test(host)) return "workday";
  if (/(^|\.)greenhouse\.io$/u.test(host)) return "greenhouse";
  if (/(^|\.)lever\.co$/u.test(host)) return "lever";
  if (/(^|\.)successfactors\.(?:com|eu|com\.cn)$/u.test(host)) return "successfactors";
  return null;
}

export function buildTodo(
  applications,
  bank,
  {
    explanations = [],
    resumeReview = null,
    diagnostics = [],
    now,
    // (app, field) => true when the field is answered from a template the person confirmed.
    templated = () => false,
  } = {},
) {
  const explained = new Map(explanations.map((item) => [item.id, item]));
  const items = new Map();
  const add = (id, item, member) => {
    if (!items.has(id)) items.set(id, { id, ...item, waiting: [], members: [] });
    const target = items.get(id);
    if (!target.waiting.includes(member.applicationId)) target.waiting.push(member.applicationId);
    target.members.push(member);
    target.waitingCount = target.waiting.length;
  };
  for (const app of applications) {
    try {
      const member = { applicationId: app.id, org: app.org, type: app.type, market: app.market };
      if (app.state === "needs_login") {
        const site = siteKey(app.entryUrl);
        add(`login:${site}`, { type: "login", site }, member);
        continue;
      }
      if (app.state === "ready_for_approval") {
        const answers = structuredClone(app.answers ?? []);
        add(
          `approval:${app.id}`,
          {
            type: "approval",
            questionCount: answers.length,
            answers,
            // A form's Next that sends what is filled (it may be the application itself).
            ...(app.reason === "step_sends" ? { stepSends: true } : {}),
          },
          member,
        );
        continue;
      }
      if (!["filling", "waiting_answers", "queued"].includes(app.state)) continue;
      const own = app.fields ?? [];
      for (const [index, raw] of applicationFields(own, app.observedFields ?? []).entries()) {
        // The person fills these in the application window (a manual_page task).
        if (own[index]?.windowOnly) continue;
        try {
          const field = normalizeField(raw);
          // Uploads are never typed answers: the program uploads the resume itself, and any
          // other required file is asked for in the application window (manual_upload).
          if (field.type === "file") continue;
          const explanation =
            explained.get(keyOf(`explain-v1:${explanationSignature(field)}`)) ?? null;
          const context = {
            org: app.org,
            applicationId: app.id,
            type: app.type,
            market: app.market,
            now,
            kindGuess: explanation?.kind_guess ?? raw.kind_guess,
            // A Workday search menu is filled by typing its exact answer.
            searchOptions: own[index]?.searchable === true,
            // What the model layer settled for this application, checked by the program.
            ...choiceContext(app, field),
          };
          let result = matchQuestion(field, bank, context);
          if (
            (app.resolved ?? []).some(
              (r) => r.fieldKey === field.key && r.signature === resolutionSignature(field),
            ) ||
            // Written by the application agent and read back: the review list shows it.
            (app.agentFills ?? []).some(
              (r) => r.fieldKey === field.key && r.signature === resolutionSignature(field),
            )
          )
            continue;
          if (
            ["no_match", "reuse_not_allowed"].includes(result.reason) &&
            explanation?.advisoryOnly === true &&
            explanation.confidence > 0
          ) {
            const candidates = bank.facts.filter(
              (fact) =>
                fact.commonId === explanation.suggested_common_id &&
                ["fact", "preference"].includes(fact.kind) &&
                fact.confirmedAt &&
                (fact.scope === "global" || fact.scope?.org === normalizeOrg(app.org)) &&
                sectionCategory(fact) === field.sectionCategory &&
                (!regionalQuestion(field.question, fact.commonId) || fact.market === app.market) &&
                (!companyQuestion(field.question, app.org) ||
                  fact.scope?.org === normalizeOrg(app.org)) &&
                (fact.repeatIndex ?? null) === field.repeatIndex,
            );
            if (candidates.length)
              result = {
                status: "confirm",
                reason: "ai_suggestion",
                fact: candidates[0],
                phrasing: {
                  polarity:
                    /without|无需|毋须|毋須/iu.test(field.question) &&
                    explanation.suggested_common_id === "needs_sponsorship"
                      ? "inverted"
                      : "same",
                },
                candidates: candidates.map((fact) => ({
                  fact,
                  phrasing: {
                    polarity:
                      /without|无需|毋须|毋須/iu.test(field.question) &&
                      fact.commonId === "needs_sponsorship"
                        ? "inverted"
                        : "same",
                  },
                  value:
                    fact.kind === "preference" ? selectPreference(fact, app).value : fact.value,
                })),
              };
          }
          if (result.status === "fill") continue;
          if (result.status === "ask" && result.reason === "no_match" && templated(app, raw))
            continue;
          const type =
            result.status === "user_only"
              ? "declaration"
              : result.status === "confirm"
                ? "confirm"
                : "question";
          const signature = questionSignature(field);
          // Repeated records can ask identical labels about different jobs or degrees.
          // Keep their slots apart while deduplicating the same slot across applications.
          const local =
            result.reason === "open_question" ||
            thirdPartySection(field) ||
            companyQuestion(field.question, app.org);
          const slot = JSON.stringify([
            field.occurrence,
            field.sectionCategory,
            field.repeatIndex,
            commonReuse(commonQuestion(field.question, field)?.common.id) === "type"
              ? (app.type ?? app.id)
              : null,
            local ? normalizeOrg(app.org) : null,
            regionalQuestion(
              field.question,
              commonQuestion(field.question, field)?.common.id ?? result.fact?.commonId,
            )
              ? (app.market ?? app.id)
              : null,
            isSalary(field.question) ? [moneyUnits(field), field.context] : null,
            ["notice_period", "gpa"].includes(commonQuestion(field.question, field)?.common.id)
              ? [field.hint, field.context]
              : null,
            result.status === "confirm"
              ? [
                  result.reason,
                  field.value,
                  field.maxLength,
                  result.fact?.kind === "preference"
                    ? selectPreference(result.fact, context).value
                    : null,
                ]
              : null,
          ]);
          let id =
            type === "declaration"
              ? `declaration:${app.id}:${field.key}`
              : `${type}:${keyOf(signature + slot)}${type === "confirm" ? `:${result.fact?.id ?? ""}` : ""}`;
          if (items.get(id)?.members.some((m) => m.applicationId === app.id))
            id += `:${app.id}:${field.key}`;
          add(
            id,
            {
              type,
              field,
              signature,
              result,
              explanation,
              reference: result.reference ?? referenceFor(bank, app.org, field),
              canReuse: canPromote(field, context),
              candidate: result.fact ?? null,
              candidateAnswer: displayAnswer(result.fact, result.phrasing, context),
              candidates: (result.candidates ?? []).map((c) => ({
                ...c,
                value: displayAnswer(c.fact, c.phrasing, context),
              })),
            },
            { ...member, field },
          );
        } catch (error) {
          diagnostics.push({ applicationId: app.id, fieldKey: raw?.key, reason: error.message });
        }
      }
    } catch (error) {
      diagnostics.push({ applicationId: app?.id, reason: error.message });
    }
  }
  const sourceReview = resumeReview ?? bank.resumeReview;
  const review = sourceReview
    ? {
        ...sourceReview,
        members: applications
          .filter((a) => ["waiting_answers", "filling", "queued"].includes(a.state))
          .flatMap((a) =>
            applicationFields(a.fields ?? [], a.observedFields ?? []).map((field) => ({
              applicationId: a.id,
              org: a.org,
              market: a.market,
              type: a.type,
              field,
            })),
          ),
      }
    : null;
  if (review) review.waiting = [...new Set(review.members.map((m) => m.applicationId))];
  const list = [...(review ? [review] : []), ...items.values()];
  Object.defineProperty(list, "diagnostics", { value: diagnostics });
  return list;
}

function displayAnswer(fact, phrasing, context) {
  if (!fact) return undefined;
  const value = fact.kind === "preference" ? selectPreference(fact, context).value : fact.value;
  return typeof value === "boolean" && phrasing?.polarity === "inverted" ? !value : value;
}
const identityReasons = [
  "similar_question",
  "ai_suggestion",
  "ambiguous",
  "direction_unconfirmed",
  "unconfirmed_answer",
];

// Returns a new bank and the exact applications to resume. The runtime persists this
// inside answerBank.update(); it must not resume any application before that save.
function answerItem(item, answer, bank, { at, workspace } = {}) {
  if (!at) throw new TypeError("Answer timestamp required");
  if (item.type === "resume_review") {
    const result = confirmResumeReview(item, answer, bank, { at, workspace });
    result.affected = [
      ...new Set(
        (item.members ?? [])
          .filter((m) =>
            ["fill", "confirm"].includes(
              matchQuestion(m.field, result.bank, { ...m, now: at }).status,
            ),
          )
          .map((m) => m.applicationId),
      ),
    ];
    return result;
  }
  if (!["question", "confirm", "declaration"].includes(item.type))
    throw new TypeError("Login and approval use runtime actions");
  if (item.type === "confirm" && answer.same === false)
    return {
      bank,
      affected: [],
      item: {
        ...item,
        type: "question",
        id: item.id.replace(/^confirm:/u, "question:"),
        candidate: null,
        candidateAnswer: undefined,
        candidates: [],
        oneOff: !identityReasons.includes(item.result.reason),
      },
    };
  const orgs = [...new Set(item.members.map((m) => normalizeOrg(m.org)))];
  const defaultOrg = answer.org ? normalizeOrg(answer.org) : orgs.length === 1 ? orgs[0] : null;
  const companyOnly =
    item.result?.reason === "open_question" ||
    thirdPartySection(item.field) ||
    item.members.some((m) => companyQuestion(item.field.question, m.org));
  const scope = companyOnly ? "org" : (answer.scope ?? "global");
  if (scope !== "global" && !defaultOrg)
    throw new TypeError("Choose which company this answer is for");
  const members = item.members.filter(
    (m) => scope === "global" || normalizeOrg(m.org) === defaultOrg,
  );
  if (!members.length) throw new TypeError("Company is not waiting for this item");
  const affected = [...new Set(members.map((m) => m.applicationId))];
  let next = bank;
  const resolved = (value) =>
    members.map((m) => ({
      applicationId: m.applicationId,
      fieldKey: m.field.key,
      signature: resolutionSignature(m.field),
      value,
    }));
  const knownPolicy = commonQuestion(item.field.question, item.field);
  const promoting = answer.reuse === true || ["global", "market"].includes(answer.reuse);
  if (
    promoting &&
    !canPromote(item.field, { org: members[0]?.org, kindGuess: item.explanation?.kind_guess })
  )
    throw new TypeError("This question cannot be reused / 此题不能设为以后都用");
  const identity =
    item.type === "confirm" &&
    answer.same === true &&
    identityReasons.includes(item.result.reason) &&
    canPromote(item.field, { org: members[0]?.org });
  if (
    identity &&
    !promoting &&
    (item.candidate?.reuse ?? commonReuse(item.candidate?.commonId)) === "never"
  ) {
    const candidate = answer.factId
      ? item.candidates.find((c) => c.fact.id === answer.factId)
      : null;
    const fact = candidate?.fact ?? item.candidate;
    if (answer.factId && !candidate) throw new TypeError("Choose a listed candidate");
    if (fact.valueType === "boolean" && !["same", "inverted"].includes(answer.polarity))
      throw new TypeError("Confirm the boolean direction as shown to the user");
    let value = candidate?.value ?? item.candidateAnswer;
    if (typeof value === "boolean" && answer.polarity === "inverted") value = !value;
    return { bank, affected, resolved: resolved(value) };
  }
  const forcedOneOff =
    thirdPartySection(item.field) ||
    item.field.selfOccurrence > 0 ||
    item.field.recordCollision ||
    (item.field.occurrence > 0 && item.field.repeatIndex === null) ||
    Boolean(ageRule(item.field.question));
  if (
    (forcedOneOff ||
      (!identity && !promoting && (knownPolicy?.common.reuse ?? "never") === "never")) &&
    item.type !== "declaration"
  ) {
    const value =
      answer.same === true && !Object.hasOwn(answer, "value") ? item.candidateAnswer : answer.value;
    if (isSalary(item.field.question) && value && typeof value === "object") {
      const money = value.period ? normalizeMoney(value) : value;
      const converted = members.flatMap((m) => {
        const result = moneyForField(money, m.field);
        return result.ok
          ? [
              {
                applicationId: m.applicationId,
                fieldKey: m.field.key,
                signature: resolutionSignature(m.field),
                value: result.value,
              },
            ]
          : [];
      });
      return {
        bank,
        affected: [...new Set(converted.map((r) => r.applicationId))],
        resolved: converted,
      };
    }
    return { bank, affected, resolved: resolved(value) };
  }
  if (item.oneOff) return { bank, affected, resolved: resolved(answer.value) };
  if (item.type === "declaration") {
    const member = item.members[0];
    next = putReference(bank, {
      org: member.org,
      text: item.field.question,
      kind: item.result.reason,
      value: answer.value,
      at,
      applicationId: member.applicationId,
    });
    return {
      bank: next,
      affected: [member.applicationId],
      resolved: [
        {
          applicationId: member.applicationId,
          fieldKey: item.field.key,
          signature: resolutionSignature(item.field),
          value: answer.value,
        },
      ],
    };
  }
  if (item.type === "confirm" && answer.same === true) {
    if (!identityReasons.includes(item.result.reason)) {
      const value = Object.hasOwn(answer, "value")
        ? answer.value
        : (item.result.value ?? item.candidateAnswer);
      const invalid =
        value === undefined ||
        (item.field.maxLength != null && String(value).length > item.field.maxLength) ||
        [
          "money_unit_or_currency_unknown",
          "date_precision",
          "option_missing",
          "incomplete_options",
          "repeat_record_unknown",
          "invalid_boolean",
          "invalid_polarity",
          "list_needs_options",
          "checkbox_needs_boolean",
        ].includes(item.result.reason);
      if (invalid && !Object.hasOwn(answer, "value"))
        return {
          bank,
          affected: [],
          item: {
            ...item,
            type: "question",
            oneOff: true,
            candidate: null,
            candidateAnswer: undefined,
            candidates: [],
          },
        };
      return { bank, affected, resolved: resolved(value) };
    }
    const fact = answer.factId ? bank.facts.find((f) => f.id === answer.factId) : item.candidate;
    if (
      !fact ||
      (answer.factId &&
        ![item.candidate?.id, ...item.candidates.map((c) => c.fact.id)].includes(answer.factId))
    )
      throw new TypeError("Choose a listed candidate");
    if (fact.valueType === "boolean" && !["same", "inverted"].includes(answer.polarity))
      throw new TypeError("Confirm the boolean direction as shown to the user");
    const phrasing = {
      text: item.field.question,
      confirmed: true,
      signature: questionSignature(item.field),
      polarity:
        ((answer.polarity ?? "same") === "inverted") !==
        ((item.candidates.find((c) => c.fact.id === fact.id)?.phrasing ?? item.result.phrasing)
          ?.polarity ===
          "inverted")
          ? "inverted"
          : "same",
      optionMap: answer.optionMap,
      ...(scope !== "global" ? { org: defaultOrg } : {}),
    };
    next = addPhrasing(bank, fact.id, phrasing);
    if (fact.kind === "preference")
      next = markFactUsed(next, fact.id, {
        value: selectPreference(
          next.facts.find((f) => f.id === fact.id),
          { org: defaultOrg, type: members[0]?.type },
        ).value,
        org: defaultOrg,
        type: members[0]?.type,
        at,
      });
    for (const other of next.facts.filter(
      (f) => f.id !== fact.id && item.candidates.some((c) => c.fact.id === f.id),
    )) {
      (other.excludedPhrasings ??= []).push({
        normalized: normalizeQuestion(item.field.question),
        org: scope === "global" ? null : defaultOrg,
        market: members[0]?.market ?? null,
        type: members[0]?.type ?? null,
      });
    }
    const updated = next.facts.find((f) => f.id === fact.id);
    if ((updated.reuse ?? "never") === "never" && answer.reuse)
      updated.reuse = regionalQuestion(item.field.question, updated.commonId) ? "market" : "global";
    updated.confirmedAt = at;
    if (updated.kind === "preference") {
      const selected = selectPreference(updated, { org: defaultOrg, type: members[0]?.type });
      selected.confirmedAt = at;
    }
    updated.excludedPhrasings = (updated.excludedPhrasings ?? []).filter(
      (p) => p.normalized !== normalizeQuestion(item.field.question),
    );
    return {
      bank: next,
      affected: members
        .filter((m) => fact.scope === "global" || fact.scope.org === normalizeOrg(m.org))
        .map((m) => m.applicationId)
        .filter((id, i, all) => all.indexOf(id) === i),
    };
  }
  const known = commonQuestion(item.field.question, item.field);
  const valueType =
    (isSalary(item.field.question) ? "money" : answer.valueType) ??
    known?.common.valueType ??
    (typeof answer.value === "boolean" ? "boolean" : "text");
  const polarity = answer.polarity ?? known?.phrasing.polarity ?? "same";
  let value = answer.value;
  if (valueType === "money" && (typeof value === "string" || typeof value === "number")) {
    const units = moneyUnits(item.field);
    if (!units.currency || !units.period || !units.scale)
      throw new TypeError("Money needs currency and period / 请填写币种和周期");
    value = normalizeMoney({
      currency: units.currency,
      period: units.period,
      amount:
        moneyAmount(value) *
        (typeof value === "string" && /(?:k|thousand|千|万|million|mil|m)\s*$/iu.test(value)
          ? 1
          : units.scale),
    });
  }
  if (valueType === "money" && value?.period) value = normalizeMoney(value);
  if (valueType === "boolean") {
    value = booleanValue(value);
    if (value === undefined) throw new TypeError("Expected a boolean answer");
    if (polarity === "inverted") value = !value;
  }
  const factScope = scope === "global" ? "global" : { org: defaultOrg };
  const id =
    answer.factId ??
    `answer:${keyOf(JSON.stringify([known?.common.id ?? item.signature, factScope, known?.common.id === "start_date" ? "availability" : item.field.sectionCategory, item.field.repeatIndex, members[0]?.market, known?.common.reuse === "type" ? members[0]?.type : null]))}`;
  next = putFact(
    bank,
    {
      id,
      kind:
        known?.common.kind ??
        (item.result?.reason === "open_question"
          ? "open"
          : isSalary(item.field.question)
            ? classifyQuestion(item.field)
            : "fact"),
      valueType,
      value,
      commonId: known?.common.id,
      scope: factScope,
      reuse:
        known && known.common.reuse !== "never"
          ? known.common.reuse
          : promoting
            ? regionalQuestion(item.field.question, known?.common.id)
              ? "market"
              : "global"
            : "never",
      applicationType: known?.common.reuse === "type" ? members[0]?.type : null,
      sectionType: item.field.sectionType,
      sectionCategory:
        known?.common.id === "start_date" ? "availability" : sectionCategory(item.field),
      market: regionalQuestion(item.field.question, known?.common.id)
        ? (members[0]?.market ?? null)
        : null,
      unitContext: ["notice_period", "gpa"].includes(known?.common.id)
        ? `${item.field.question} ${item.field.hint} ${item.field.context}`
        : undefined,
      repeatIndex: item.field.repeatIndex,
      phrasings: [
        {
          text: item.field.question,
          polarity,
          optionMap: answer.optionMap,
          confirmed: true,
          signature: questionSignature(item.field),
        },
      ],
      source: "user",
    },
    { at, lastUsed: { org: defaultOrg, type: members[0]?.type } },
  );
  return {
    bank: next,
    affected,
    resolved: members.flatMap((m) => {
      const money = valueType === "money" ? moneyForField(value, m.field) : null;
      if (money && !money.ok) return [];
      return [
        {
          applicationId: m.applicationId,
          fieldKey: m.field.key,
          signature: resolutionSignature(m.field),
          value: money ? money.value : answer.value,
        },
      ];
    }),
  };
}

// Selection and per-member constraints are enforced before any fact mutation. A
// reusable answer must not bypass an unchecked application on the next queue rebuild.
export function answerTodo(item, answer, bank, options = {}) {
  if (item.type === "resume_review") return answerItem(item, answer, bank, options);
  if (
    answer.reuse &&
    !canPromote(item.field, { org: item.members[0]?.org, kindGuess: item.explanation?.kind_guess })
  )
    throw new TypeError("This question cannot be reused / 此题不能设为以后都用");
  if (answer.useReference) {
    if (!item.reference) throw new TypeError("No reference answer");
    answer = { ...answer, value: structuredClone(item.reference.value) };
  }
  if (item.result?.reason === "legal_name_confirmation" && answer.same === true) {
    answer = { ...answer, value: answer.value ?? item.candidateAnswer };
    item = { ...item, type: "question" };
  }
  const selected = answer.applicationIds ?? item.waiting;
  if (!Array.isArray(selected) || selected.some((id) => !item.waiting.includes(id)))
    throw new TypeError("Choose waiting applications");
  const value = Object.hasOwn(answer, "value")
    ? answer.value
    : (item.result?.value ?? item.candidateAnswer);
  const rejected = item.members
    .filter(
      (m) =>
        selected.includes(m.applicationId) &&
        m.field.maxLength != null &&
        value != null &&
        String(value).length > m.field.maxLength,
    )
    .map((m) => ({
      applicationId: m.applicationId,
      fieldKey: m.field.key,
      reason: "max_length",
      maxLength: m.field.maxLength,
    }));
  const members = item.members.filter(
    (m) =>
      selected.includes(m.applicationId) &&
      !rejected.some((r) => r.applicationId === m.applicationId && r.fieldKey === m.field.key),
  );
  if (!members.length)
    return {
      bank,
      affected: [],
      resolved: [],
      rejected,
      ...(rejected.length
        ? {
            item: {
              ...item,
              type: "question",
              oneOff: true,
              candidate: null,
              candidateAnswer: undefined,
              candidates: [],
            },
          }
        : {}),
    };
  const result = answerItem(
    { ...item, members, waiting: [...new Set(members.map((m) => m.applicationId))] },
    answer,
    bank,
    options,
  );
  result.bank = structuredClone(result.bank);
  result.rejected = rejected;
  // Rejecting a proposed equivalence is local to the selected applications; no
  // shared fact was changed, so the others must retain their confirmation card.
  if (item.type === "confirm" && answer.same === false) return result;
  const held = result.bank.withheld ?? [];
  result.bank.withheld = held.filter(
    (h) =>
      !members.some(
        (m) => m.applicationId === h.applicationId && resolutionSignature(m.field) === h.signature,
      ),
  );
  for (const m of item.members.filter((m) => !members.includes(m)))
    result.bank.withheld.push({
      applicationId: m.applicationId,
      signature: resolutionSignature(m.field),
    });
  for (const r of result.resolved ?? []) {
    const m = members.find(
      (m) => m.applicationId === r.applicationId && m.field.key === r.fieldKey,
    );
    result.bank = putReference(result.bank, {
      org: m.org,
      text: m.field.question,
      kind: classifyQuestion(m.field),
      field: m.field,
      value: r.value,
      at: options.at,
      applicationId: m.applicationId,
    });
  }
  return result;
}
