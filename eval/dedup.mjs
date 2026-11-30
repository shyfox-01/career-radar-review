// How well the job list recognises the same vacancy twice. Two steps:
//
//   node eval/dedup.mjs sample --workspace <workspace.json> [--name dedup-pairs] [--size 200]
//   node eval/dedup.mjs score [--name dedup-pairs]
//
// "sample" draws pairs of saved jobs from one search, stratified so the rare look-alikes are
// all included and the many obvious non-pairs are sampled, and writes a review sheet for a
// person (eval/review.mjs). "score" reads the answers and reports precision and recall of
// the application list's duplicate fold (same company and title), weighting each stratum
// back to its size.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

import { canonicalUrl } from "../src/domain/jobs.js";
import { normalizeRoleTitle as normalize } from "../src/domain/roles.js";
import { companyKey } from "../src/domain/shortlist.js";
import { REVIEW_DIR } from "./dataset.js";
import { seededRandom, wilson } from "./stats.js";

const [command, ...rest] = process.argv.slice(2);
const { values: options } = parseArgs({
  args: rest,
  options: {
    workspace: { type: "string" },
    name: { type: "string", default: "dedup-pairs" },
    size: { type: "string", default: "200" },
    seed: { type: "string", default: "1" },
  },
});
const sheetPath = path.join(REVIEW_DIR, `${options.name}.json`);

const tokens = (text) =>
  new Set(
    normalize(text)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((token) => token.length > 1),
  );
function jaccard(a, b) {
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return a.size + b.size ? shared / (a.size + b.size - shared) : 0;
}

// The application list folds a job with the same company and title as a fresher one.
export const listFold = (a, b) => {
  const key = (job) => companyKey(job.company) || `job:${canonicalUrl(job.url) ?? job.id}`;
  return key(a) === key(b) && normalize(a.title) === normalize(b.title);
};

function stratum(a, b) {
  const sameCompany = companyKey(a.company) && companyKey(a.company) === companyKey(b.company);
  const title = jaccard(tokens(a.title), tokens(b.title));
  const company = jaccard(tokens(a.company), tokens(b.company));
  if (listFold(a, b)) return "A_fold";
  if (sameCompany && title >= 0.5) return "B_same_company_similar_title";
  if (!sameCompany && title >= 0.5 && company >= 0.34) return "C_similar_company_similar_title";
  if (!sameCompany && normalize(a.title) === normalize(b.title))
    return "D_other_company_same_title";
  if (sameCompany) return "E_same_company_other_title";
  return "F_rest";
}

// Look-alike strata are taken whole; the rest are sampled to fill the sheet.
const QUOTA = {
  A_fold: Infinity,
  B_same_company_similar_title: Infinity,
  C_similar_company_similar_title: Infinity,
  D_other_company_same_title: 30,
  E_same_company_other_title: 0.6,
  F_rest: 0.4,
};

function describe(job) {
  return [
    `${job.title}`,
    `公司：${job.company}`,
    `网站：${job.source}${job.location ? ` · ${job.location}` : ""}`,
    job.postedText || job.postedAt ? `发布：${job.postedAt ?? job.postedText}` : "",
    job.description ? `\n${String(job.description).replace(/\s+/gu, " ").slice(0, 600)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

async function sample() {
  if (!options.workspace) throw new Error("--workspace is required");
  const workspace = JSON.parse(await readFile(options.workspace, "utf8"));
  const jobs = workspace.jobs;
  const random = seededRandom(Number(options.seed));
  const strata = {};
  for (let i = 0; i < jobs.length; i += 1)
    for (let k = i + 1; k < jobs.length; k += 1)
      (strata[stratum(jobs[i], jobs[k])] ??= []).push([i, k]);
  const size = Number(options.size);
  const whole = Object.keys(QUOTA).filter((key) => QUOTA[key] === Infinity);
  let left = size - whole.reduce((sum, key) => sum + (strata[key]?.length ?? 0), 0);
  const plan = {};
  for (const key of Object.keys(QUOTA)) {
    const pairs = strata[key] ?? [];
    let take = QUOTA[key] === Infinity ? pairs.length : QUOTA[key] >= 1 ? QUOTA[key] : null;
    plan[key] = { size: pairs.length, take };
  }
  const fixed = plan.D_other_company_same_title;
  fixed.take = Math.min(fixed.take, fixed.size);
  left -= fixed.take;
  for (const key of ["E_same_company_other_title", "F_rest"])
    plan[key].take = Math.min(plan[key].size, Math.max(0, Math.round(left * QUOTA[key])));
  const items = [];
  for (const [key, { take }] of Object.entries(plan)) {
    const pairs = [...(strata[key] ?? [])];
    for (let index = pairs.length - 1; index > 0; index -= 1) {
      const other = Math.floor(random() * (index + 1));
      [pairs[index], pairs[other]] = [pairs[other], pairs[index]];
    }
    for (const [i, k] of pairs.slice(0, take)) {
      const a = jobs[i];
      const b = jobs[k];
      items.push({
        id: null,
        stratum: key,
        jobs: [a.id, b.id],
        system: { listFold: listFold(a, b), sameRecord: false },
        blocks: [
          { label: "职位一", url: a.url, text: describe(a) },
          { label: "职位二", url: b.url, text: describe(b) },
        ],
      });
    }
  }
  // Shuffled so the strata, and the program's own answer, do not show in the order.
  for (let index = items.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [items[index], items[other]] = [items[other], items[index]];
  }
  // Neutral ids, given after shuffling, so neither the stratum nor the order shows.
  items.forEach((item, index) => (item.id = `P-${String(index + 1).padStart(3, "0")}`));
  const merged = jobs.filter((job) => (job.sourceTaskIds ?? []).length > 1).length;
  const sheet = {
    title: "去重复核：这两条是不是同一个职位？",
    instructions:
      "每次看两条已保存的职位。同一个职位 = 同一家雇主的同一个岗位空缺，投了一条就等于投了另一条（同一岗位在两个网站各发一次、或同一网站重发，都算同一个）。同一家公司的不同岗位、不同批次（例如 2027 年 1 月和 5 月各招一次）算不同。拿不准就选“看不出”，可以点开链接看原文。程序的判断不显示，免得影响你。",
    source: path.basename(path.dirname(options.workspace)) + "/" + path.basename(options.workspace),
    createdAt: new Date().toISOString(),
    jobs: jobs.length,
    mergedRecords: merged,
    strata: plan,
    questions: [
      {
        key: "same",
        text: "这两条是同一个职位吗？",
        options: [
          { value: "same", label: "同一个职位" },
          { value: "different", label: "不同职位" },
          { value: "unsure", label: "看不出" },
        ],
      },
    ],
    items,
  };
  await mkdir(REVIEW_DIR, { recursive: true });
  await writeFile(sheetPath, JSON.stringify(sheet, null, 2));
  console.log(
    `DEDUP_SHEET ${sheetPath}: ${items.length} pairs from ${jobs.length} jobs; strata ${JSON.stringify(plan)}`,
  );
}

async function score() {
  const sheet = JSON.parse(await readFile(sheetPath, "utf8"));
  const answers = JSON.parse(
    await readFile(path.join(REVIEW_DIR, `${options.name}.answers.json`), "utf8").catch(() => "{}"),
  );
  const weight = Object.fromEntries(
    Object.entries(sheet.strata).map(([key, { size, take }]) => [key, take ? size / take : 0]),
  );
  let answered = 0;
  let unsure = 0;
  const table = { tp: 0, fp: 0, fn: 0, tn: 0 };
  const weighted = { tp: 0, fp: 0, fn: 0, tn: 0 };
  const byStratum = {};
  for (const item of sheet.items) {
    const same = answers[item.id]?.same;
    const entry = (byStratum[item.stratum] ??= { sampled: 0, answered: 0, same: 0, unsure: 0 });
    entry.sampled += 1;
    if (!same) continue;
    answered += 1;
    entry.answered += 1;
    if (same === "unsure") {
      unsure += 1;
      entry.unsure += 1;
      continue;
    }
    if (same === "same") entry.same += 1;
    const cell =
      item.system.listFold && same === "same"
        ? "tp"
        : item.system.listFold
          ? "fp"
          : same === "same"
            ? "fn"
            : "tn";
    table[cell] += 1;
    weighted[cell] += weight[item.stratum];
  }
  const precision = wilson(table.tp, table.tp + table.fp);
  const result = {
    sheet: options.name,
    pairs: sheet.items.length,
    answered,
    unsure,
    byStratum,
    sampledTable: table,
    weightedTable: weighted,
    listFold: {
      precision,
      // Pairs outside the fold were sampled, so their count is weighted back to the stratum.
      recallWeighted: weighted.tp + weighted.fn ? weighted.tp / (weighted.tp + weighted.fn) : null,
      sameRecordMerges: sheet.mergedRecords,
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
else throw new Error("Usage: node eval/dedup.mjs sample|score ...");
