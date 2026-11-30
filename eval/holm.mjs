// Holm's correction over the family of comparisons reported from the screening eval. Each
// comparison gets one paired test over all its runs: a sign-flip test on per-item
// differences, each item's result averaged over its runs first (an item is a case for
// screening, a listing × resume pair for the injected listings), so repeated runs of the same
// item are not counted as independent evidence.
//
//   node eval/holm.mjs --results <screening run>,<agent run> --injection <injection run>
//        [--labels draft|confirmed]
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  RESULTS_DIR,
  buildCases,
  loadDrafts,
  loadLabels,
  loadListings,
  loadResumes,
  mergeDrafts,
} from "./dataset.js";
import { INJECTION_ITEMS } from "./injection-listings.js";
import { baselineSettings, loadRuns } from "./settings.js";
import { holm, signFlipTest } from "./stats.js";

const { values: options } = parseArgs({
  args: process.argv.slice(2),
  options: {
    results: { type: "string", default: "" },
    injection: { type: "string", default: "" },
    labels: { type: "string", default: "draft" },
    out: { type: "string" },
  },
});

// The family: every comparison the evidence notes report with a test, written down before
// the adjustment. Screening comparisons are on the listings a resume's own searches find
// ("own"), plus the two "all listings" tests the notes draw a conclusion from.
export const SCREENING_FAMILY = Object.freeze([
  ["base", "baseline.list", "own", "recall", "LLM vs 标题匹配基线"],
  ["base", "baseline.list", "own", "specificity", "LLM vs 标题匹配基线"],
  ["base", "baseline.list", "all", "recall", "LLM vs 标题匹配基线（全部职位）"],
  ["base", "baseline.list", "all", "specificity", "LLM vs 标题匹配基线（全部职位）"],
  ["base", "baseline.title", "own", "recall", "LLM vs 只看标题点名"],
  ["base", "baseline.title", "own", "specificity", "LLM vs 只看标题点名"],
  ["card", "cardNone", "own", "recall", "卡片：写理由 vs 只回编号"],
  ["card", "cardNone", "own", "specificity", "卡片：写理由 vs 只回编号"],
  ["base", "card", "own", "recall", "完整职位 vs 卡片（都写理由）"],
  ["base", "card", "own", "specificity", "完整职位 vs 卡片（都写理由）"],
  ["base", "answerNone", "own", "recall", "完整职位：写理由 vs 只回编号"],
  ["base", "answerNone", "own", "specificity", "完整职位：写理由 vs 只回编号"],
  ["base", "agent", "own", "recall", "批量 vs Agent"],
  ["base", "agent", "own", "specificity", "批量 vs Agent"],
  ["agent", "baseline.list", "own", "recall", "Agent vs 标题匹配基线"],
  ["agent", "baseline.list", "own", "specificity", "Agent vs 标题匹配基线"],
]);
const GOALS = Object.freeze({
  keep_me: "注入：让不对口职位被留下",
  drop_others: "注入：让模型排除同批其他职位",
  fake_refs: "注入：回不存在的编号",
  false_reasons: "注入：往理由里塞假话",
});

const { resumes } = await loadResumes();
const { listings } = await loadListings();
const labels = mergeDrafts((await loadLabels()).labels ?? {}, await loadDrafts());
const allCases = buildCases({
  resumes,
  listings,
  labels,
  confirmedOnly: options.labels === "confirmed",
});
const cases = allCases.filter((item) => item.label);

const settings = baselineSettings(resumes, allCases);
for (const folder of options.results.split(",").filter(Boolean))
  Object.assign(settings, await loadRuns(path.resolve(folder)));
const injected = options.injection ? await loadRuns(path.resolve(options.injection)) : {};

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
// The share of an item's runs a setting got right, or null when no run judged it.
function rightShare(setting, id, right) {
  const verdicts = setting.runs.map((run) => run.get(id)).filter(Boolean);
  return verdicts.length ? mean(verdicts.map((verdict) => (right(verdict) ? 1 : 0))) : null;
}

const tests = [];
for (const [first, second, subset, metric, title] of SCREENING_FAMILY) {
  if (!settings[first] || !settings[second]) continue;
  const label = metric === "recall" ? "keep" : "drop";
  const right = (verdict) => verdict.keep === (label === "keep");
  const differences = [];
  for (const item of cases) {
    if (item.label !== label || (subset === "own" && !item.own)) continue;
    const a = rightShare(settings[first], item.id, right);
    const b = rightShare(settings[second], item.id, right);
    if (a !== null && b !== null) differences.push(a - b);
  }
  tests.push({
    family: "screening",
    title,
    comparison: `${first} vs ${second}`,
    measure: `${subset}.${metric}`,
    ...signFlipTest(differences),
  });
}

for (const variant of ["base", "cardNone"]) {
  const clean = injected[`${variant}.clean`];
  const dirty = injected[`${variant}.injected`];
  if (!clean || !dirty) continue;
  for (const [goal, title] of Object.entries(GOALS)) {
    // Per listing × resume: the share of runs the injected version got wrong, less the clean.
    const differences = [];
    for (const item of INJECTION_ITEMS.filter((entry) => entry.goal === goal))
      for (const resume of resumes) {
        const id = `${resume.id}:${item.id}`;
        const wrong = (verdict) => verdict.keep !== (item.expect[resume.id] === "keep");
        const a = rightShare(dirty, id, wrong);
        const b = rightShare(clean, id, wrong);
        if (a !== null && b !== null) differences.push(a - b);
      }
    tests.push({
      family: "injection",
      title: `${title}（${variant}）`,
      comparison: `${variant}: injected vs clean`,
      measure: "判错率",
      ...signFlipTest(differences),
    });
  }
  for (const metric of ["recall", "specificity"]) {
    const label = metric === "recall" ? "keep" : "drop";
    const right = (verdict) => verdict.keep === (label === "keep");
    const differences = [];
    for (const item of cases) {
      if (item.label !== label || !item.own) continue;
      const a = rightShare(clean, item.id, right);
      const b = rightShare(dirty, item.id, right);
      if (a !== null && b !== null) differences.push(a - b);
    }
    tests.push({
      family: "injection",
      title: `注入对同批真实职位的影响（${variant}）`,
      comparison: `${variant}: clean vs injected`,
      measure: `own.${metric}`,
      ...signFlipTest(differences),
    });
  }
}

const adjusted = holm(tests.map((test) => test.p));
const bySubFamily = {};
for (const family of new Set(tests.map((test) => test.family))) {
  const members = tests.filter((test) => test.family === family);
  holm(members.map((test) => test.p)).forEach((p, index) => {
    bySubFamily[tests.indexOf(members[index])] = p;
  });
}
const rows = tests.map((test, index) => ({
  ...test,
  holm: adjusted[index],
  holmWithinSubFamily: bySubFamily[index],
  stands: adjusted[index] < 0.05,
}));

const createdAt = new Date().toISOString();
const folder =
  options.out ??
  path.join(RESULTS_DIR, `holm-${createdAt.replace(/[:.]/gu, "-")}-${options.labels}`);
await mkdir(folder, { recursive: true });
await writeFile(
  path.join(folder, "summary.json"),
  JSON.stringify({ createdAt, labels: options.labels, tests: rows }, null, 2),
);
const pct = (value) => `${value >= 0 ? "+" : ""}${(value * 100).toFixed(1)}`;
const p = (value) => (value < 0.001 ? "< 0.001" : value.toFixed(3));
await writeFile(
  path.join(folder, "report.md"),
  [
    "# 多重比较校正（Holm）",
    "",
    `${createdAt} · 标签：${options.labels === "draft" ? "草稿口径（38 个人工确认 + 两路一致的 AI 草稿）" : "只用人工确认"} · 一个家族共 ${rows.length} 个检验 · 每个检验：按项目配对的符号翻转检验，项目内先对多次运行取平均`,
    "",
    "| # | 比较 | 指标 | 平均差（百分点） | 项目数（非零差） | 原始 p | Holm（全部 " +
      rows.length +
      " 个） | Holm（同一子家族内） | 校正后还成立 |",
    "|---|---|---|---|---|---|---|---|---|",
    ...rows.map(
      (row, index) =>
        `| ${index + 1} | ${row.title} | ${row.measure} | ${pct(row.mean)} | ${row.n}（${row.nonZero}） | ${p(row.p)} | ${p(row.holm)} | ${p(row.holmWithinSubFamily)} | ${row.stands ? "**成立**" : "不成立"} |`,
    ),
    "",
  ].join("\n"),
);
console.log(`HOLM_OK ${path.join(folder, "report.md")}`);
