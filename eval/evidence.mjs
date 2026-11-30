// Statistics over saved screening runs: label agreement, a baseline without a model,
// confidence intervals and paired tests. Nothing here calls a model; it reads the
// results.jsonl that eval/run.mjs (or eval/agent-run.mjs) wrote.
//
//   node eval/evidence.mjs --results <folder>[,<folder>...] --labels draft|confirmed
//        [--compare base:baseline.list,base:agent,card:cardNone]
//
// "draft" scores against a confirmed label where there is one and the two readers' agreed
// suggestion otherwise; "confirmed" only against labels a person confirmed.
import { mkdir, readFile, writeFile } from "node:fs/promises";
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
import { scoreRun } from "./score.js";
import { baselineSettings, loadRuns } from "./settings.js";
import { bootstrap, cohenKappa, mcnemar, wilson } from "./stats.js";

const { values: options } = parseArgs({
  args: process.argv.slice(2),
  options: {
    results: { type: "string", default: "" },
    labels: { type: "string", default: "draft" },
    compare: { type: "string", default: "" },
    out: { type: "string" },
    iterations: { type: "string", default: "10000" },
  },
});
if (!["draft", "confirmed"].includes(options.labels))
  throw new Error("--labels must be draft or confirmed");
const iterations = Number(options.iterations);

const { resumes } = await loadResumes();
const { listings } = await loadListings();
const store = await loadLabels();
const labels = mergeDrafts(store.labels ?? {}, await loadDrafts());
const allCases = buildCases({
  resumes,
  listings,
  labels,
  confirmedOnly: options.labels === "confirmed",
});
const cases = allCases.filter((item) => item.label);
const byId = new Map(cases.map((item) => [item.id, item]));

// ---- Labels: who agreed with whom --------------------------------------------------------

function labelAgreement() {
  const ids = allCases.map((item) => item.id);
  const readerPairs = [];
  const readerPairsByResume = {};
  const binaryPairs = [];
  const humanVsDraft = [];
  const blindVsDraft = [];
  const humanVsA = [];
  const humanVsB = [];
  let confirmed = 0;
  let changed = 0;
  const stamps = new Map();
  for (const id of ids) {
    const record = labels[id] ?? {};
    const views = record.draft?.readers ?? [];
    const a = views.find((view) => view.reader === "A")?.label ?? null;
    const b = views.find((view) => view.reader === "B")?.label ?? null;
    readerPairs.push([a, b]);
    const resume = id.split(":")[0];
    (readerPairsByResume[resume] ??= []).push([a, b]);
    binaryPairs.push([a && (a === "keep" ? "keep" : "not"), b && (b === "keep" ? "keep" : "not")]);
    if (record.confirmed) {
      confirmed += 1;
      stamps.set(record.confirmedAt, (stamps.get(record.confirmedAt) ?? 0) + 1);
      if (record.draft?.agree) {
        humanVsDraft.push([record.label, record.draft.label]);
        if (record.blind) blindVsDraft.push([record.label, record.draft.label]);
        if (record.label !== record.draft.label) changed += 1;
      }
      humanVsA.push([record.label, a]);
      humanVsB.push([record.label, b]);
    }
  }
  // Several answers saved in the same millisecond came from the page's "accept all sure
  // suggestions" button, not from a person reading each case.
  const bulk = [...stamps.values()].filter((count) => count >= 3).reduce((s, c) => s + c, 0);
  const draftAgreed = ids.filter((id) => labels[id]?.draft?.agree).length;
  return {
    cases: ids.length,
    readersAB: cohenKappa(readerPairs),
    readersABBinary: cohenKappa(binaryPairs),
    readersByResume: Object.fromEntries(
      Object.entries(readerPairsByResume).map(([key, pairs]) => [key, cohenKappa(pairs)]),
    ),
    draftAgreed,
    draftDisagreed: ids.length - draftAgreed,
    confirmed,
    confirmedBulk: bulk,
    confirmedBlind: ids.filter((id) => labels[id]?.confirmed && labels[id]?.blind).length,
    unconfirmed: ids.length - confirmed,
    humanVsAgreedDraft: { ...cohenKappa(humanVsDraft), changed },
    // Only answers given without seeing the suggestions measure how good the drafts were.
    blindVsAgreedDraft: {
      ...cohenKappa(blindVsDraft),
      changed: blindVsDraft.filter(([a, b]) => a !== b).length,
    },
    humanVsA: cohenKappa(humanVsA),
    humanVsB: cohenKappa(humanVsB),
  };
}

// ---- Scores with intervals -----------------------------------------------------------------

const subsets = { own: (item) => item.own, all: () => true };

// Pooled over runs: every run's verdict on a case counts once.
function pooled(runs, sample, metric) {
  let right = 0;
  let total = 0;
  for (const verdicts of runs)
    for (const item of sample) {
      const verdict = verdicts.get(item.id);
      if (!verdict) continue;
      if (metric === "recall" && item.label === "keep") {
        total += 1;
        if (verdict.keep) right += 1;
      } else if (metric === "specificity" && item.label === "drop") {
        total += 1;
        if (!verdict.keep) right += 1;
      } else if (metric === "precision" && verdict.keep && item.label !== "either") {
        total += 1;
        if (item.label === "keep") right += 1;
      }
    }
  return total ? right / total : null;
}

function settingScores(setting) {
  const result = {};
  for (const [subset, filter] of Object.entries(subsets)) {
    const sample = cases.filter(filter);
    const perRun = setting.runs.map((verdicts) => scoreRun(cases, verdicts, { filter }));
    result[subset] = {
      keepCases: sample.filter((item) => item.label === "keep").length,
      dropCases: sample.filter((item) => item.label === "drop").length,
      runs: setting.runs.length,
      errors: perRun.reduce((sum, score) => sum + score.errors, 0),
      perRun: perRun.map(({ recall, specificity, precision }) => ({
        recall,
        specificity,
        precision,
      })),
      ...Object.fromEntries(
        ["recall", "specificity", "precision"].map((metric) => [
          metric,
          bootstrap(sample, (drawn) => pooled(setting.runs, drawn, metric), {
            iterations,
            seed: 1,
          }),
        ]),
      ),
    };
    // A closed-form check on run 1 alone.
    const first = perRun[0];
    result[subset].wilsonRun1 = {
      recall: wilson(first.keptRight, first.keptRight + first.missed),
      specificity: wilson(first.droppedRight, first.droppedRight + first.keptWrong),
    };
  }
  return result;
}

// Paired by case, run i of one setting against run i of the other (the same seed gives
// both the same order); a setting with one run is paired with every run of the other.
function compare(first, second) {
  const out = {};
  const count = Math.max(first.runs.length, second.runs.length);
  for (const [subset, filter] of Object.entries(subsets))
    for (const [metric, label] of [
      ["recall", "keep"],
      ["specificity", "drop"],
    ]) {
      const rows = [];
      for (let index = 0; index < count; index += 1) {
        const a = first.runs[Math.min(index, first.runs.length - 1)];
        const b = second.runs[Math.min(index, second.runs.length - 1)];
        const pairs = [];
        for (const item of cases) {
          if (!filter(item) || item.label !== label) continue;
          const va = a.get(item.id);
          const vb = b.get(item.id);
          if (!va || !vb) continue;
          const right = (verdict) => (label === "keep" ? verdict.keep : !verdict.keep);
          pairs.push([right(va), right(vb)]);
        }
        rows.push({ run: index + 1, ...mcnemar(pairs) });
      }
      // One number over all runs: the pooled difference, with cases resampled together so
      // each case keeps its pairing.
      const sample = cases.filter((item) => filter(item) && item.label === label);
      const difference = bootstrap(
        sample,
        (drawn) => pooled(first.runs, drawn, metric) - pooled(second.runs, drawn, metric),
        { iterations, seed: 2 },
      );
      out[`${subset}.${metric}`] = { runs: rows, difference };
    }
  return out;
}

const settings = baselineSettings(resumes, allCases);
for (const folder of options.results.split(",").filter(Boolean)) {
  const loaded = await loadRuns(path.resolve(folder));
  for (const [name, setting] of Object.entries(loaded)) {
    const key = settings[name] ? `${name}@${path.basename(folder)}` : name;
    settings[key] = setting;
  }
}

const summary = {
  createdAt: new Date().toISOString(),
  labels: options.labels,
  labelledCases: cases.length,
  labelCounts: Object.fromEntries(
    ["keep", "drop", "either"].map((label) => [
      label,
      {
        own: cases.filter((item) => item.own && item.label === label).length,
        all: cases.filter((item) => item.label === label).length,
      },
    ]),
  ),
  bootstrapIterations: iterations,
  agreement: labelAgreement(),
  settings: Object.fromEntries(
    Object.entries(settings).map(([name, setting]) => [
      name,
      {
        label: setting.label,
        source: setting.source,
        secondsPerListing: setting.seconds ?? null,
        scores: settingScores(setting),
      },
    ]),
  ),
  comparisons: {},
};
for (const pair of options.compare.split(",").filter(Boolean)) {
  const [a, b] = pair.split(":");
  if (!settings[a] || !settings[b]) throw new Error(`Unknown setting in --compare ${pair}`);
  summary.comparisons[pair] = compare(settings[a], settings[b]);
}

const folder =
  options.out ??
  path.join(RESULTS_DIR, `evidence-${summary.createdAt.replace(/[:.]/gu, "-")}-${options.labels}`);
await mkdir(folder, { recursive: true });
await writeFile(path.join(folder, "summary.json"), JSON.stringify(summary, null, 2));
await writeFile(path.join(folder, "report.md"), report(summary));
console.log(`EVIDENCE_OK ${path.join(folder, "report.md")}`);

function pct(value) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : "—";
}
function interval(entry) {
  return `${pct(entry.estimate)} [${pct(entry.lower)}, ${pct(entry.upper)}]`;
}
function kappaText(entry) {
  return Number.isFinite(entry.kappa)
    ? `κ = ${entry.kappa.toFixed(3)}（n = ${entry.n}，一致 ${pct(entry.observed)}，随机期望 ${pct(entry.expected)}）`
    : "—";
}
function pValue(p) {
  return p < 0.001 ? "< 0.001" : p.toFixed(3);
}

function report(value) {
  const agreement = value.agreement;
  const lines = [
    "# 筛选评测：统计证据",
    "",
    `生成时间：${value.createdAt} · 标签口径：${value.labels === "draft" ? "已确认的用人工标签，其余用两路一致的草稿" : "只用人工确认的标签"} · 有标签用例 ${value.labelledCases} 个 · bootstrap ${value.bootstrapIterations} 次（按用例重抽，95% 百分位区间）`,
    "",
    "| 标签 | 真实场景 | 全部 |",
    "|---|---|---|",
    ...Object.entries(value.labelCounts).map(([label, c]) => `| ${label} | ${c.own} | ${c.all} |`),
    "",
    "## 标签一致性",
    "",
    `- 草稿 A 与 B（keep / drop / either 三类）：${kappaText(agreement.readersAB)}`,
    `- 草稿 A 与 B（keep 对 非 keep 两类）：${kappaText(agreement.readersABBinary)}`,
    ...Object.entries(agreement.readersByResume).map(
      ([resume, entry]) => `- 草稿 A 与 B，简历 ${resume}：${kappaText(entry)}`,
    ),
    `- 两路一致 ${agreement.draftAgreed} 个、不一致 ${agreement.draftDisagreed} 个；人工确认 ${agreement.confirmed} 个（其中批量一键确认 ${agreement.confirmedBulk} 个），未确认 ${agreement.unconfirmed} 个`,
    `- 人工 与 两路一致的草稿：${kappaText(agreement.humanVsAgreedDraft)}，人改了 ${agreement.humanVsAgreedDraft.changed} 个`,
    `- 其中盲标（看不到草稿时确认的 ${agreement.confirmedBlind} 个）与两路一致的草稿：${kappaText(agreement.blindVsAgreedDraft)}，不同 ${agreement.blindVsAgreedDraft.changed} 个`,
    `- 人工 与 草稿 A：${kappaText(agreement.humanVsA)}；人工 与 草稿 B：${kappaText(agreement.humanVsB)}`,
    "",
    "## 各设置的分数（多次运行合并，95% 区间）",
    "",
    "| 设置 | 来源 | 运行次数 | 该留的留下（真实场景） | 该排除的排除（真实场景） | 留下里该留的（真实场景） | 该留的留下（全部） | 该排除的排除（全部） | 错误 |",
    "|---|---|---|---|---|---|---|---|---|",
  ];
  for (const [name, setting] of Object.entries(value.settings)) {
    const own = setting.scores.own;
    const all = setting.scores.all;
    lines.push(
      `| ${name}：${setting.label} | ${setting.source} | ${own.runs} | ${interval(own.recall)} | ${interval(own.specificity)} | ${interval(own.precision)} | ${interval(all.recall)} | ${interval(all.specificity)} | ${own.errors} / ${all.errors} |`,
    );
  }
  lines.push("", "## 配对检验（精确 McNemar，按用例配对）", "");
  lines.push(
    "“只有前者对 / 只有后者对”是两种设置判得不同的用例数；p 是两者其实一样好时，出现这么大差别的概率。",
    "",
    "| 比较 | 指标 | 第几次运行 | 两个都对 | 只有前者对 | 只有后者对 | 都错 | p |",
    "|---|---|---|---|---|---|---|---|",
  );
  for (const [pair, metrics] of Object.entries(value.comparisons))
    for (const [metric, { runs }] of Object.entries(metrics))
      for (const row of runs)
        lines.push(
          `| ${pair.replace(":", " vs ")} | ${metric} | ${row.run} | ${row.both} | ${row.onlyFirst} | ${row.onlySecond} | ${row.neither} | ${pValue(row.p)} |`,
        );
  lines.push(
    "",
    "## 合并所有运行的差值（前者减后者；按用例配对 bootstrap 的 95% 区间，跨过 0 就是没有可靠差别）",
    "",
    "| 比较 | 指标 | 差值（百分点）[95% 区间] |",
    "|---|---|---|",
  );
  const points = (entry) =>
    `${(entry.estimate * 100).toFixed(1)} [${(entry.lower * 100).toFixed(1)}, ${(entry.upper * 100).toFixed(1)}]`;
  for (const [pair, metrics] of Object.entries(value.comparisons))
    for (const [metric, { difference }] of Object.entries(metrics))
      lines.push(`| ${pair.replace(":", " vs ")} | ${metric} | ${points(difference)} |`);
  return lines.join("\n") + "\n";
}
