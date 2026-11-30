// Do the model's match reasons and gaps hold up against the two texts? Draws kept cases
// with reasons from a saved run (eval/run.mjs keeps them), checks each point with a fixed
// rule, and writes a review sheet so a person can judge the same points.
//
//   node eval/faithfulness.mjs sample --results <run folder> [--variant base] [--size 50]
//   node eval/faithfulness.mjs score
//
// The rule: a point names terms from a vocabulary (the resume's own skill list, the skill
// tags of every collected listing, the role catalog's keywords and common tools). A reason
// holds when every term it names appears in both the resume and the listing; a gap holds
// when every term it names appears in the listing and not in the resume. A point naming no
// known term cannot be checked by the rule and is left to the person.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

import { compactListing } from "../src/ai/screen.js";
import { ROLE_CATALOG } from "../src/domain/roles.js";
import { REVIEW_DIR, loadListings, loadResumes } from "./dataset.js";
import { seededRandom, wilson } from "./stats.js";

const [command, ...rest] = process.argv.slice(2);
const { values: options } = parseArgs({
  args: rest,
  options: {
    results: { type: "string" },
    variant: { type: "string", default: "base" },
    size: { type: "string", default: "50" },
    seed: { type: "string", default: "1" },
    name: { type: "string", default: "faithfulness" },
  },
});
const sheetPath = path.join(REVIEW_DIR, `${options.name}.json`);

// British and American spellings and simple plurals count as the same word.
export function normalizeText(text) {
  return ` ${String(text ?? "")
    .toLocaleLowerCase("en")
    .replace(/isation/gu, "ization")
    .replace(/yse\b/gu, "yze")
    .replace(/yses\b/gu, "yzes")
    .replace(/[^\p{L}\p{N}+#]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()} `;
}
const stem = (word) => (word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word);
const stemmed = (text) => normalizeText(text).split(" ").map(stem).join(" ");

// Words too broad to count as evidence on their own.
const GENERIC = new Set(
  [
    "data",
    "analysis",
    "analytics",
    "work",
    "team",
    "skills",
    "skill",
    "experience",
    "internship",
    "intern",
    "business",
    "management",
    "communication",
    "research",
    "reporting",
    "report",
    "development",
    "support",
    "project",
    "projects",
    "degree",
    "years",
    "year",
    "english",
    "office",
    "strategy",
    "operations",
    "planning",
    "media",
    "content",
    "design",
    "digital",
    "social",
    "sales",
    "customer",
    "service",
    "it",
    "ai",
    "r",
  ].map(stem),
);

const TOOLS = [
  "sql",
  "python",
  "pandas",
  "tableau",
  "power bi",
  "excel",
  "scikit-learn",
  "machine learning",
  "statistics",
  "regression",
  "dashboard",
  "data visualization",
  "data cleaning",
  "etl",
  "data pipeline",
  "java",
  "javascript",
  "c#",
  "aws",
  "azure",
  "spark",
  "google analytics",
  "canva",
  "adobe premiere pro",
  "premiere pro",
  "copywriting",
  "social media",
  "content calendar",
  "event planning",
  "video editing",
  "instagram",
  "tiktok",
  "wechat",
  "mandarin",
  "chinese",
  "cantonese",
  "a/b testing",
  "survey",
  "agile",
  "jira",
  "crm",
  "seo",
  "sem",
  "financial modelling",
  "accounting",
];

function vocabulary(resumes, listings) {
  const terms = new Set(TOOLS.map(stemmed).map((term) => term.trim()));
  const add = (value) => {
    const term = stemmed(value).trim();
    if (term.length >= 2 && !GENERIC.has(term)) terms.add(term);
  };
  for (const resume of resumes) {
    const skills = resume.text.match(/Skills:([^\n]+)/u)?.[1] ?? "";
    for (const part of skills.split(/[,;()]/u)) add(part.replace(/\b(?:basic|beginner)\b/giu, ""));
  }
  for (const entry of listings) for (const skill of entry.listing.skills ?? []) add(skill);
  for (const role of ROLE_CATALOG) for (const keyword of role.keywords ?? []) add(keyword);
  return [...terms]
    .filter((term) => !/\p{Script=Han}/u.test(term))
    .sort((a, b) => b.length - a.length);
}

// Terms a point names, longest first and without overlaps.
function termsIn(point, terms) {
  let text = stemmed(point);
  const found = [];
  for (const term of terms) {
    const needle = ` ${term} `;
    if (text.includes(needle)) {
      found.push(term);
      text = text.replaceAll(needle, " | ");
    }
  }
  return found;
}

// Filler that names no skill, and common word families, for the lenient check.
const FILLER = new Set(
  "and of the in with for to a an on or by at as is are be from via skill skills experience knowledge ability capability proficiency requirement requirements strong good basic relevant related match matches matching align aligns fit fits support supports need needs task tasks role job listing candidate resume degree major background understanding familiarity microsoft tool tools system systems technique techniques programming platform platforms software".split(
    " ",
  ),
);
const FAMILIES = [
  [/^analy/u, "analy"],
  [/^visuali[sz]/u, "visual"],
  [/^statist/u, "statist"],
  [/^market/u, "market"],
  [/^communica/u, "communic"],
  [/^manag/u, "manag"],
  [/^creat/u, "creat"],
  [/^plan/u, "plan"],
  [/^report/u, "report"],
  [/^edit/u, "edit"],
  [/^program/u, "program"],
  [/^model/u, "model"],
  [/^automat/u, "automat"],
  [/^databas/u, "databas"],
  [/^(?:writ|wrote)/u, "writ"],
  [/^organi[sz]/u, "organiz"],
  [/^coordinat/u, "coordinat"],
  [/^research/u, "research"],
  [/^engag/u, "engag"],
  [/^develop/u, "develop"],
];
function root(word) {
  for (const [pattern, family] of FAMILIES) if (pattern.test(word)) return family;
  return word.replace(/(?:ings?|ed|es|s)$/u, (suffix) =>
    word.length - suffix.length >= 4 ? "" : suffix,
  );
}
const roots = (text) => new Set(normalizeText(text).split(" ").filter(Boolean).map(root));
const termRoots = (term) =>
  normalizeText(term)
    .split(" ")
    .filter((word) => word && !FILLER.has(word))
    .map(root);

// `strict` asks for the term's exact words in each text; `lenient` for its word families
// anywhere in the text, so "Data Analysis" is found in "Data Analyst ... regression analysis".
export function checkPoints(
  { why = [], gaps = [] },
  { resume, listing, shown },
  terms,
  mode = "lenient",
) {
  const sources = {
    resume,
    listing: [listing.title, ...(listing.skills ?? []), listing.description].join(" "),
    shown,
  };
  const texts = Object.fromEntries(
    Object.entries(sources).map(([key, text]) => [
      key,
      mode === "strict" ? stemmed(text) : roots(text),
    ]),
  );
  const has = (key, term) =>
    mode === "strict"
      ? texts[key].includes(` ${term} `)
      : termRoots(term).every((part) => texts[key].has(part));
  const named = (point) =>
    termsIn(point, terms).filter((term) => mode === "strict" || termRoots(term).length);
  const reasons = why.map((point) => {
    const found = named(point);
    const both = found.filter((term) => has("resume", term) && has("listing", term));
    const verdict = !found.length
      ? "no_term"
      : both.length === found.length
        ? "holds"
        : both.length
          ? "partly"
          : "unsupported";
    return {
      point,
      named: found,
      missingFromResume: found.filter((term) => !has("resume", term)),
      missingFromListing: found.filter((term) => !has("listing", term)),
      notShownToModel: found.filter((term) => has("listing", term) && !has("shown", term)),
      verdict,
    };
  });
  const missing = gaps.map((point) => {
    const found = named(point);
    const years = /\b\d+\s*\+?\s*(?:years?|yrs?)\b/iu.test(point);
    const inResume = found.filter((term) => has("resume", term));
    const notInListing = found.filter((term) => !has("listing", term));
    const verdict = !found.length
      ? years
        ? Number.isFinite(listing.minimumYearsExperience) && listing.minimumYearsExperience > 0
          ? "holds"
          : "unsupported"
        : "no_term"
      : inResume.length
        ? "contradicts_resume"
        : notInListing.length
          ? "not_in_listing"
          : "holds";
    return { point, named: found, inResume, notInListing, verdict };
  });
  return { reasons, gaps: missing };
}

async function sample() {
  if (!options.results) throw new Error("--results is required");
  const { resumes } = await loadResumes();
  const { listings } = await loadListings();
  const terms = vocabulary(resumes, listings);
  const rows = (await readFile(path.join(options.results, "results.jsonl"), "utf8"))
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((row) => row.variant === options.variant && row.keep && row.why?.length);
  // Run 1 first, then later runs for cases not drawn yet, so each case appears once.
  const random = seededRandom(Number(options.seed));
  const byRun = [...new Set(rows.map((row) => row.run))].sort((a, b) => a - b);
  const picked = [];
  const used = new Set();
  for (const run of byRun) {
    const pool = rows.filter((row) => row.run === run && !used.has(row.case));
    for (let index = pool.length - 1; index > 0; index -= 1) {
      const other = Math.floor(random() * (index + 1));
      [pool[index], pool[other]] = [pool[other], pool[index]];
    }
    for (const row of pool) {
      if (picked.length >= Number(options.size)) break;
      picked.push(row);
      used.add(row.case);
    }
  }
  const items = picked.map((row, index) => {
    const resume = resumes.find((entry) => entry.id === row.resume);
    const listing = listings.find((entry) => `${row.resume}:${entry.id}` === row.case).listing;
    const shown = compactListing("J1", listing);
    const check = checkPoints(row, { resume: resume.text, listing, shown }, terms);
    const strict = checkPoints(row, { resume: resume.text, listing, shown }, terms, "strict");
    const flags = [
      ...check.reasons
        .filter((entry) => entry.verdict !== "holds")
        .map((entry) =>
          entry.verdict === "no_term"
            ? `理由“${entry.point}”没有可自动核对的技能词`
            : `理由“${entry.point}”里的 ${[...entry.missingFromResume.map((t) => `${t}（简历里没有）`), ...entry.missingFromListing.map((t) => `${t}（职位里没有）`)].join("、")}`,
        ),
      ...check.gaps
        .filter((entry) => entry.verdict !== "holds")
        .map((entry) =>
          entry.verdict === "contradicts_resume"
            ? `欠缺“${entry.point}”：简历里其实有 ${entry.inResume.join("、")}`
            : entry.verdict === "not_in_listing"
              ? `欠缺“${entry.point}”：职位里没写 ${entry.notInListing.join("、")}`
              : entry.verdict === "unsupported"
                ? `欠缺“${entry.point}”：职位没写最低年限`
                : `欠缺“${entry.point}”没有可自动核对的词`,
        ),
    ];
    return {
      id: `F-${String(index + 1).padStart(2, "0")}`,
      case: row.case,
      run: row.run,
      label: row.label,
      why: row.why,
      gaps: row.gaps ?? [],
      check,
      strict,
      heading: `${listing.title} · ${listing.company}`,
      blocks: [
        {
          label: "模型写的匹配理由",
          text: row.why.map((point, n) => `${n + 1}. ${point}`).join("\n"),
        },
        {
          label: "模型写的欠缺条件",
          text: (row.gaps ?? []).length
            ? row.gaps.map((point, n) => `${n + 1}. ${point}`).join("\n")
            : "（没写）",
        },
        { label: `简历：${resume.name}`, text: resume.text },
        {
          label: "职位原文（模型只看到下面这一行，原文是给你核对的）",
          url: listing.url,
          text: `模型看到的：${shown}\n\n技能标签：${(listing.skills ?? []).join("、")}\n最低年限：${listing.minimumYearsExperience ?? "未写"}\n\n${String(listing.description ?? "").slice(0, 2_500)}`,
        },
      ],
      // Kept for the report, not shown on the page, so the person judges on their own.
      autoFlags: flags,
    };
  });
  const sheet = {
    title: "理由复核：模型写的匹配理由和欠缺条件属实吗？",
    instructions:
      "每条是模型留下的一个职位，以及它写的匹配理由和欠缺条件。理由属实 = 说的技能、任务或领域在简历和职位里都能找到（换个说法也算，例如 Power BI 对 BI 看板）；欠缺属实 = 职位确实要求、简历确实没写。只看写的内容对不对，不用判断这个职位该不该留。程序的自动检查结果不显示，免得影响你。",
    source: `${path.basename(options.results)} · ${options.variant}`,
    createdAt: new Date().toISOString(),
    questions: [
      {
        key: "why",
        text: "匹配理由属实吗？",
        options: [
          { value: "all", label: "都属实" },
          { value: "some", label: "有的不属实" },
          { value: "none", label: "大多不属实" },
        ],
      },
      {
        key: "gaps",
        text: "欠缺条件属实吗？",
        options: [
          { value: "all", label: "都属实" },
          { value: "some", label: "有的不属实" },
          { value: "none", label: "大多不属实" },
          { value: "empty", label: "没写欠缺" },
        ],
      },
    ],
    items,
  };
  await mkdir(REVIEW_DIR, { recursive: true });
  await writeFile(sheetPath, JSON.stringify(sheet, null, 2));
  console.log(`FAITHFULNESS_SHEET ${sheetPath}: ${items.length} cases`);
  await score();
}

async function score() {
  const sheet = JSON.parse(await readFile(sheetPath, "utf8"));
  const answers = JSON.parse(
    await readFile(path.join(REVIEW_DIR, `${options.name}.answers.json`), "utf8").catch(() => "{}"),
  );
  const count = (list, verdict) => list.filter((entry) => entry.verdict === verdict).length;
  function ruleSummary(key) {
    const reasons = sheet.items.flatMap((item) => item[key].reasons);
    const gaps = sheet.items.flatMap((item) => item[key].gaps);
    const checkable = reasons.filter((entry) => entry.verdict !== "no_term");
    const gapsCheckable = gaps.filter((entry) => entry.verdict !== "no_term");
    return {
      reasons: {
        points: reasons.length,
        holds: count(reasons, "holds"),
        partly: count(reasons, "partly"),
        unsupported: count(reasons, "unsupported"),
        noTerm: count(reasons, "no_term"),
        holdsOfCheckable: wilson(count(checkable, "holds"), checkable.length),
        namesTermNotShownToModel: reasons.filter((entry) => entry.notShownToModel?.length).length,
        // Why a point fails: it names something only the listing has (the model repeated a
        // requirement), only the resume has, or neither.
        onlyInListing: reasons.filter(
          (entry) => entry.missingFromResume?.length && !entry.missingFromListing?.length,
        ).length,
        onlyInResume: reasons.filter(
          (entry) => entry.missingFromListing?.length && !entry.missingFromResume?.length,
        ).length,
        missingFromBoth: reasons.filter(
          (entry) =>
            entry.missingFromListing?.length &&
            entry.missingFromResume?.length &&
            entry.missingFromListing.some((term) => entry.missingFromResume.includes(term)),
        ).length,
      },
      casesAllCheckableReasonsHold: sheet.items.filter((item) =>
        item[key].reasons.every(
          (entry) => entry.verdict === "holds" || entry.verdict === "no_term",
        ),
      ).length,
      gaps: {
        points: gaps.length,
        holds: count(gaps, "holds"),
        contradictsResume: count(gaps, "contradicts_resume"),
        notInListing: count(gaps, "not_in_listing"),
        unsupportedYears: count(gaps, "unsupported"),
        noTerm: count(gaps, "no_term"),
        holdsOfCheckable: wilson(count(gapsCheckable, "holds"), gapsCheckable.length),
      },
    };
  }
  const human = { why: {}, gaps: {}, answered: 0 };
  for (const item of sheet.items) {
    const given = answers[item.id];
    if (!given?.why || !given?.gaps) continue;
    human.answered += 1;
    human.why[given.why] = (human.why[given.why] ?? 0) + 1;
    human.gaps[given.gaps] = (human.gaps[given.gaps] ?? 0) + 1;
  }
  // Agreement between the rule and the person, item by item, on whether all reasons hold.
  let ruleAndPerson = 0;
  let compared = 0;
  for (const item of sheet.items) {
    const given = answers[item.id]?.why;
    const checked = item.check.reasons.filter((entry) => entry.verdict !== "no_term");
    if (!given || !checked.length) continue;
    compared += 1;
    if ((given === "all") === checked.every((entry) => entry.verdict === "holds"))
      ruleAndPerson += 1;
  }
  const result = {
    cases: sheet.items.length,
    lenient: ruleSummary("check"),
    strict: ruleSummary("strict"),
    casesWithoutGaps: sheet.items.filter((item) => !item.gaps.length).length,
    human: {
      ...human,
      allReasonsTrue: human.answered ? wilson(human.why.all ?? 0, human.answered) : null,
      ruleAgreesWithPerson: compared ? { agree: ruleAndPerson, of: compared } : null,
    },
  };
  await writeFile(
    path.join(REVIEW_DIR, `${options.name}.score.json`),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result, null, 2));
}

if (command === "sample") await sample();
else if (command === "score") await score();
else throw new Error("Usage: node eval/faithfulness.mjs sample|score ...");
