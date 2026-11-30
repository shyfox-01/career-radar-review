// Picks what the local model is shown when it identifies a question's type and drafts an
// answer: the list of question types, and the person's confirmed facts that bear on one type.
//
// One interface, two modes. While the catalog and the facts are small (61 types, a few dozen
// facts: about 300 and 1,000 tokens) the whole list goes to the model. When the catalog grows
// past `catalogLimit` types, or a prompt would pass `promptBudget` tokens, the retriever keeps
// only the best lexical candidates (top K) instead. The budget stays far below the window the
// app opens on Ollama (16,384 tokens, see src/providers/local/ollama.js), so nothing at the
// start of a prompt is ever cut off.
import { createHash } from "node:crypto";
import { COMMON_QUESTIONS } from "./common-questions.js";
import { normalizeOrg } from "./answer-bank.js";
import { estimateTokens } from "../ai/screen.js";
import { recordStatus } from "./memory/time.js";
import { wordSet } from "../../public/text-fold.js";

export const MODEL_WINDOW_TOKENS = 16_384;
export const RETRIEVE_DEFAULTS = Object.freeze({
  catalogLimit: 300,
  catalogTopK: 25,
  // A type the catalog does not have sees every confirmed fact up to this many, else the
  // factTopK best lexical matches.
  factLimit: 60,
  factTopK: 20,
  // A prompt this size still answers in a few seconds on an 8B model; far below the window.
  promptBudget: 6_000,
  windowTokens: MODEL_WINDOW_TOKENS,
  reserveTokens: 1_024,
});

const commonById = new Map(COMMON_QUESTIONS.map((c) => [c.id, c]));

// --- Which facts bear on which type ------------------------------------------------------

const EDUCATION = [
  "school",
  "major",
  "degree",
  "graduation",
  "expected_graduation",
  "gpa",
  "highest_education",
  "education_start",
];
const EMPLOYMENT = ["employer", "job_title", "employment_start", "employment_end"];
const NAMES = [
  "full_name",
  "legal_name",
  "first_name",
  "last_name",
  "middle_name",
  "preferred_name",
  "chinese_name",
];
const ADDRESS = ["address", "address_line2", "city", "region", "postal_code", "country"];
const STATUS = ["residency", "nationality", "work_pass", "needs_sponsorship", "work_authorized"];
// What a person is doing now: a current company or title is a job, or studying when no job
// is current; so the employment records and the education status both count.
const NOW_DOING = [...EMPLOYMENT, "school", "degree", "major", "expected_graduation", "graduation"];
const RELATED = {
  employer: NOW_DOING,
  job_title: NOW_DOING,
  employment_start: EMPLOYMENT,
  employment_end: EMPLOYMENT,
  experience_years: [...EMPLOYMENT, "experience_years"],
  school: ["school", "degree", "major", "expected_graduation", "graduation", "education_start"],
  major: ["major", "degree", "school"],
  degree: ["degree", "highest_education", "major", "school", "expected_graduation", "graduation"],
  highest_education: ["highest_education", "degree", "major", "school", "graduation"],
  // An expected date belongs to studies still going on; a finished degree's date is not one.
  expected_graduation: ["expected_graduation", "graduation", "school", "degree"],
  graduation: ["graduation", "expected_graduation", "school", "degree"],
  education_start: ["education_start", "school", "degree"],
  gpa: ["gpa", "school", "degree"],
  phone_country_code: ["phone_country_code", "phone", "country", "nationality"],
  phone: ["phone", "phone_country_code"],
  country: ["country", "city", "nationality", "residency"],
  city: ["city", "country", "region"],
  ...Object.fromEntries(NAMES.map((id) => [id, NAMES])),
  ...Object.fromEntries(
    ["address", "address_line2", "region", "postal_code"].map((id) => [id, ADDRESS]),
  ),
  ...Object.fromEntries(STATUS.map((id) => [id, [...STATUS, "country"]])),
  // A skill is not a certificate and a language is not a skill: each answers only itself.
  skills: ["skills"],
  certifications: ["certifications", "professional_license"],
  professional_license: ["professional_license", "certifications"],
  languages: ["languages", "english_level"],
  english_level: ["english_level", "languages"],
};
export const relatedIds = (typeId) => RELATED[typeId] ?? [typeId];

// The facts a yes/no for a type may stand on. Whether one may work somewhere, or needs a
// sponsor there, rests on a work pass, residency or work-rights fact for that market, never on
// a nationality or a city alone.
const WORK_RIGHTS = ["work_pass", "needs_sponsorship", "work_authorized", "residency"];
export const yesNoEvidenceIds = (typeId) =>
  ["needs_sponsorship", "work_authorized"].includes(typeId) ? WORK_RIGHTS : relatedIds(typeId);

// Types whose right answer changes with time or with the person's records (a current job,
// studies going on): a template for one stands only while those records stay as they were.
export const TIME_TYPES = new Set([...EDUCATION, ...EMPLOYMENT, "experience_years"]);

// Work-rights facts belong to one market. A question naming another place ("authorized to work
// in the United States") is not answered by them either.
const PLACES = [
  ["SG", /\bsingapor\w*|新加坡/iu],
  ["HK", /\bhong kong\b|\bhksar\b|香港/iu],
  ["CN", /\b(?:china|prc|mainland)\b|中国|中國|内地|內地|大陆|大陸/iu],
  [
    "other",
    /\b(?:united states|usa|u\.s\.|america|united kingdom|uk|britain|england|australia|new zealand|canada|malaysia|india|japan|korea|taiwan|macau|europe|eu|germany|france|netherlands|ireland|indonesia|philippines|thailand|vietnam|uae|dubai)\b|美国|美國|英国|英國|澳大利亚|澳洲|加拿大|马来西亚|馬來西亞|日本|韩国|韓國|台湾|台灣|澳门|澳門|欧洲|歐洲/iu,
  ],
];
export const namedPlaces = (text) =>
  new Set(PLACES.filter(([, pattern]) => pattern.test(String(text ?? ""))).map(([code]) => code));
export function marketFactAllowed(fact, { market, question } = {}) {
  if (!WORK_RIGHTS.includes(fact.commonId)) return true;
  if (!market || fact.market !== market) return false;
  const named = namedPlaces(question);
  return !named.size || named.has(market);
}

// --- Words for lexical scoring -----------------------------------------------------------

const STOP = new Set(
  "a an the of and or in at for to with on by from is are do does you your yours what which who how when where please current currently this that have has will would can could any if as be".split(
    " ",
  ),
);
// Words cut to five letters: "graduating" meets "graduation", "universities" meets "university".
export const lexicalWords = (value) => wordSet(value, { stop: STOP, stem: 5 });
const overlap = (a, b) => {
  let n = 0;
  for (const word of a) if (b.has(word)) n += 1;
  return n;
};

// --- The type catalog --------------------------------------------------------------------

// Every type the model may name: the curated catalog and the person's own confirmed types.
// `meaning` is what the model reads for it: a catalog type's first English wordings, or the
// person's type's description and answer form.
const english = (text) => !/\p{Script=Han}/u.test(text);
export function catalogEntries(customTypes = []) {
  return [
    ...COMMON_QUESTIONS.map((c) => ({
      id: c.id,
      custom: false,
      meaning: c.phrasings
        .filter((p) => p.polarity === "same" && english(p.text))
        .slice(0, 2)
        .map((p) => p.text)
        .join(" / "),
      text: `${c.id.replace(/_/gu, " ")} ${c.phrasings.map((p) => p.text).join(" ")}`,
    })),
    ...customTypes
      .filter((t) => t?.id && t.confirmedAt)
      .map((t) => ({
        id: t.id,
        custom: true,
        meaning: `${t.about} (${t.form})`,
        text: `${t.about} ${t.aboutZh ?? ""} ${(t.phrasings ?? []).map((p) => p.text ?? p).join(" ")}`,
      })),
  ];
}

export const catalogLine = (entry) => `${entry.id}: ${String(entry.meaning).slice(0, 100)}`;
export const catalogTokens = (entries) => estimateTokens(entries.map(catalogLine).join("\n"));

// --- Facts as the model sees them --------------------------------------------------------

const MONTHS =
  "January February March April May June July August September October November December".split(
    " ",
  );
function valueText(fact) {
  const value = fact.value;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.join(", ");
  if (value && typeof value === "object" && "monthlyAmount" in value)
    return `${value.currency} ${Math.round(value.monthlyAmount)} per month`;
  if (fact.valueType === "date" && /^\d{4}-\d{2}/u.test(String(value))) {
    const [year, month] = String(value).split("-");
    return `${value} (${MONTHS[Number(month) - 1]} ${year})`;
  }
  return String(value ?? "");
}
// The same value as a person reads it in Chinese on the card.
export function valueTextZh(fact) {
  const value = fact.value;
  if (typeof value === "boolean") return value ? "是" : "否";
  if (fact.valueType === "date" && /^\d{4}-\d{2}/u.test(String(value))) {
    const [year, month, day] = String(value).split("-");
    return `${year} 年 ${Number(month)} 月${day ? ` ${Number(day)} 日` : ""}`;
  }
  return valueText(fact);
}

export const labelOf = (fact) =>
  commonById.get(fact.commonId)?.phrasings[0]?.text ??
  fact.phrasings?.[0]?.text ??
  String(fact.commonId ?? fact.id);
export const labelZhOf = (fact) =>
  commonById.get(fact.commonId)?.labelZh ?? fact.phrasings?.[0]?.text ?? labelOf(fact);
export const sourceOf = (fact) =>
  String(fact.source ?? "").startsWith("resume") ? "resume" : "saved answer";

// A record's status today (studying, current job and so on) is worked out from its dates
// each time, never stored: see memory/time.js.
export { recordStatus };

// The facts the person confirmed that may be shown: confirmed, of kind fact or preference,
// either global or kept for this company, and a work-rights fact only for its own market.
// `market` undefined (not given at all) leaves work-rights facts out too.
export function confirmedFacts(bank, { org, market, question, jobType } = {}) {
  const company = org ? normalizeOrg(org) : null;
  return (bank?.facts ?? []).filter(
    (fact) =>
      fact.confirmedAt &&
      ["fact", "preference"].includes(fact.kind) &&
      (fact.scope === "global" || (company && fact.scope?.org === company)) &&
      fact.value !== "" &&
      fact.value != null &&
      marketFactAllowed(fact, { market, question }) &&
      (!fact.applicationType || !jobType || fact.applicationType === jobType),
  );
}

// What a template for a type stood on when the person confirmed it: for a type that changes
// with time, every related fact with its record's status today; else the facts it was drafted
// from. A template is used only while this stays the same (question-types.js templateFor).
export function templateStanding(
  typeId,
  bank,
  { basis = [], now = new Date().toISOString() } = {},
) {
  const today = String(now).slice(0, 10);
  const all = (bank?.facts ?? []).filter(
    (fact) =>
      fact.confirmedAt &&
      ["fact", "preference"].includes(fact.kind) &&
      fact.scope === "global" &&
      fact.value !== "" &&
      fact.value != null,
  );
  const records = recordStatus(all, today);
  const ids = TIME_TYPES.has(typeId) ? new Set(relatedIds(typeId)) : null;
  const facts = ids
    ? all.filter((fact) => ids.has(fact.commonId))
    : basis.map((id) => all.find((fact) => fact.id === id) ?? { id: String(id), missing: true });
  const rows = facts
    .map((fact) =>
      JSON.stringify([
        fact.id,
        fact.missing ? null : fact.value,
        records.get(fact.id)?.status ?? null,
      ]),
    )
    .sort();
  return createHash("sha256")
    .update(JSON.stringify([typeId, rows]))
    .digest("hex");
}

export function factLines(facts, today, all = facts) {
  const records = recordStatus(all, today);
  return facts.map((fact, i) => {
    const ref = `f${i + 1}`;
    const where = records.get(fact.id);
    const note = where?.note;
    return {
      ref,
      id: fact.id,
      commonId: fact.commonId ?? null,
      record: where?.record ?? null,
      status: where?.status ?? null,
      fact,
      line: `${ref}. ${labelOf(fact)}: ${valueText(fact).slice(0, 160)}${note ? ` (${note})` : ""} [${sourceOf(fact)}]`,
    };
  });
}

// --- Resume chunks and the job's sections ------------------------------------------------

// What a draft may also cite when the person's saved answers do not cover a question: the
// chunks of their confirmed resume (memory chunk records or plain chunks) that share words with
// it, and this job's own sections (job-context.js), numbered r1.. and j1.. the way facts are
// f1... Contact chunks are never sent. Each text is cut to `maxChars`; a draft is checked
// against the text as shown.
// Words nearly every chunk shares (as lexicalWords keeps them), which would match anything.
const SOURCE_STOP = new Set(["exper", "work", "job", "role", "skill", "year", "years"]);
export function sourceLines({
  field,
  type,
  chunks = [],
  job = null,
  limit = 2,
  jobLimit = 2,
  maxChars = 600,
} = {}) {
  const asked = new Set(
    [
      ...lexicalWords(
        `${field?.question ?? ""} ${field?.hint ?? ""} ${type?.about ?? ""} ${type?.id ? type.id.replace(/_/gu, " ") : ""}`,
      ),
    ].filter((w) => !SOURCE_STOP.has(w)),
  );
  const flat = (text) =>
    String(text ?? "")
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, maxChars);
  const rank = (items) =>
    items
      .map((item, order) => ({
        item,
        order,
        score: overlap(asked, lexicalWords(`${item.heading} ${item.text}`)),
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.order - b.order)
      .map((x) => x.item);
  const resume = rank(
    chunks
      .map((c) => ({ id: c.id ?? null, ...(c.content ?? c) }))
      .filter((c) => c.kind !== "contact" && String(c.text ?? "").trim()),
  )
    .slice(0, limit)
    .map((c, i) => {
      const text = flat(c.text);
      const heading = c.heading || c.kind || "resume";
      return {
        ref: `r${i + 1}`,
        id: c.id ?? `chunk:${c.index}`,
        kind: c.kind,
        heading,
        entryTitle: c.entryTitle ?? null,
        dates: c.dates ?? null,
        text,
        line: `r${i + 1}. [resume · ${heading}] ${text}`,
      };
    });
  const sections = rank((job?.sections ?? []).map((s) => ({ ...s })))
    .slice(0, jobLimit)
    .map((s, i) => {
      const text = flat(s.text);
      return {
        ref: `j${i + 1}`,
        id: s.id,
        kind: s.kind,
        heading: s.heading || s.kind,
        text,
        line: `j${i + 1}. [this job · ${s.kind}] ${text}`,
      };
    });
  return { resume, job: sections };
}

// --- The retriever -----------------------------------------------------------------------

const NOW_STATUS = new Set(["studying", "current", "no_end"]);
const latestDate = (members) =>
  members
    .map((l) => String(l.fact.value ?? ""))
    .filter((v) => /^\d{4}-\d{2}/u.test(v))
    .sort()
    .at(-1) ?? "";
// Related facts cut to the budget, whole records at a time: facts outside any record first,
// then the records going on now, then the rest from the latest down.
function withinBudget(lines, tokens, limit) {
  const loose = lines.filter((l) => !l.record);
  const records = new Map();
  for (const line of lines)
    if (line.record) records.set(line.record, [...(records.get(line.record) ?? []), line]);
  const ordered = [...records.values()].sort(
    (a, b) =>
      Number(NOW_STATUS.has(b[0].status)) - Number(NOW_STATUS.has(a[0].status)) ||
      latestDate(b).localeCompare(latestDate(a)),
  );
  const out = [];
  let used = 0;
  for (const group of [...loose.map((l) => [l]), ...ordered]) {
    const cost = estimateTokens(group.map((l) => l.line).join("\n")) + group.length;
    if (used + cost > tokens || out.length + group.length > limit) continue;
    used += cost;
    out.push(...group.map((l) => l.fact));
  }
  return out;
}

export function createRetriever(options = {}) {
  const config = { ...RETRIEVE_DEFAULTS, ...options };
  const budget = Math.min(config.promptBudget, config.windowTokens - config.reserveTokens);
  const fieldText = (field = {}) =>
    `${field.question ?? ""} ${field.hint ?? ""} ${(field.options ?? []).slice(0, 10).join(" ")}`;

  return {
    config,
    budget,
    // The types the model chooses from for one field. `overhead` is the rest of the prompt.
    catalog({ field, customTypes = [], overhead = 0 }) {
      const entries = catalogEntries(customTypes);
      const tokens = catalogTokens(entries);
      if (entries.length <= config.catalogLimit && tokens + overhead <= budget)
        return { entries, mode: "all", tokens };
      const asked = lexicalWords(fieldText(field));
      const ranked = entries
        .map((entry, order) => ({ entry, order, score: overlap(asked, lexicalWords(entry.text)) }))
        .sort((a, b) => b.score - a.score || a.order - b.order)
        .slice(0, config.catalogTopK)
        .map((x) => x.entry);
      return { entries: ranked, mode: "top_k", tokens: catalogTokens(ranked) };
    },
    // The facts that bear on one type. A catalog type gets the facts its relations name
    // (none means there is nothing to draft from); a type the catalog does not have gets every
    // confirmed fact while they fit, else the best lexical matches.
    facts({
      type,
      field,
      bank,
      now = new Date().toISOString(),
      org,
      market,
      jobType,
      overhead = 0,
    }) {
      const today = String(now).slice(0, 10);
      const question = `${field?.question ?? ""} ${field?.hint ?? ""}`;
      const all = confirmedFacts(bank, { org, market, question, jobType });
      const catalogType = type?.id && commonById.has(type.id);
      let chosen;
      let mode;
      if (catalogType) {
        const ids = new Set(relatedIds(type.id));
        chosen = all.filter((fact) => ids.has(fact.commonId));
        mode = "related";
        const lines = factLines(chosen, today, all);
        const tokens = estimateTokens(lines.map((l) => l.line).join("\n"));
        if (tokens + overhead > budget || chosen.length > config.factLimit) {
          chosen = withinBudget(lines, budget - overhead, config.factLimit);
          mode = "related_top";
        }
      } else {
        chosen = all;
        mode = "all";
        const tokens = estimateTokens(
          factLines(chosen, today)
            .map((l) => l.line)
            .join("\n"),
        );
        if (tokens + overhead > budget || chosen.length > config.factLimit) {
          const asked = lexicalWords(`${fieldText(field)} ${type?.about ?? ""}`);
          chosen = all
            .map((fact, order) => ({
              fact,
              order,
              score: overlap(asked, lexicalWords(`${labelOf(fact)} ${valueText(fact)}`)),
            }))
            .sort((a, b) => b.score - a.score || a.order - b.order)
            .slice(0, config.factTopK)
            .map((x) => x.fact);
          mode = "top_k";
        }
      }
      const lines = factLines(chosen, today, all);
      return {
        facts: lines,
        mode,
        tokens: estimateTokens(lines.map((l) => l.line).join("\n")),
      };
    },
  };
}
