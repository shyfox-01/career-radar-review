// Runs the screening eval: each setting in VARIANTS screens every labelled case through the
// app's own screening code, a few times in different orders, and the scores go to
// eval/results/<time>/ (report.md, summary.json, and every call's prompt and answer).
//
//   node eval/run.mjs                                  # all settings, 2 runs each
//   node eval/run.mjs --variants base,excerpt600 --runs 3
//   node eval/run.mjs --labels draft                   # before the labels are confirmed
//
// Ollama is the default. --connection codex-cli|claude-cli uses the signed-in plan.
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { evalConnection, evalOptions, resultFolderName } from "./connection.js";
import { callTable, recordCalls } from "./calls.js";
import {
  RESULTS_DIR,
  buildCases,
  loadDrafts,
  loadLabels,
  loadListings,
  loadResumes,
  mergeDrafts,
} from "./dataset.js";
import { VARIANTS, runVariant } from "./harness.js";
import { scorePolicy, scoreRun, spread, steadyMistakes } from "./score.js";

const options = evalOptions(
  process.argv.slice(2),
  {
    variants: { type: "string", default: Object.keys(VARIANTS).join(",") },
    labels: { type: "string", default: "confirmed" },
  },
  2,
);
const variants = options.variants.split(",");
const { runs, labels: labelMode } = options;
if (!["draft", "confirmed"].includes(labelMode))
  throw new Error("--labels must be draft or confirmed");
for (const name of variants) if (!VARIANTS[name]) throw new Error(`Unknown variant ${name}`);

const { resumes } = await loadResumes();
const { listings } = await loadListings();
const labels = mergeDrafts((await loadLabels()).labels ?? {}, await loadDrafts());
const cases = buildCases({
  resumes,
  listings,
  labels,
  confirmedOnly: labelMode !== "draft",
}).filter((item) => item.label);
if (!cases.length)
  throw new Error(
    labelMode === "draft"
      ? "No draft labels yet; run the labelling step first"
      : "No confirmed labels yet; confirm them with `node eval/label.mjs`, or pass --labels draft",
  );

const connection = await evalConnection(options);
const { client } = connection;
const folder = path.join(RESULTS_DIR, resultFolderName(connection));
await mkdir(folder, { recursive: true });
const write = (file, row) => appendFile(path.join(folder, file), `${JSON.stringify(row)}\n`);
const warmup = recordCalls(client, {
  onCall: (record) => write("transcripts.jsonl", { phase: "warmup", ...record }),
});
// Only a local model needs loading; keep that time separate from the scored calls.
if (connection.connection === "ollama")
  await warmup.client.complete({
    system: "Answer with JSON.",
    prompt: '{"ok":true}',
    maxOutputTokens: 8,
  });
console.log(
  `${cases.length} labelled cases (${labelMode} labels), model ${client.model}, ${variants.length} settings × ${runs} runs -> ${folder}`,
);

const subsets = {
  own: (item) => item.own,
  all: () => true,
  ...Object.fromEntries(
    resumes.map((resume) => [resume.id, (item) => item.resumeId === resume.id]),
  ),
};
const summary = {
  connection: connection.connection,
  effort: connection.effort,
  model: client.model,
  overheadTokens: connection.overheadTokens,
  warmup: warmup.calls,
  labels: labelMode,
  cases: cases.length,
  runs,
  variants: {},
  floors: {
    keepAll: scorePolicy(cases, () => true, { filter: subsets.own }),
    keepNone: scorePolicy(cases, () => false, { filter: subsets.own }),
  },
};

for (const name of variants) {
  const runsDone = [];
  for (let run = 1; run <= runs; run += 1) {
    let call = 0;
    const result = await runVariant({
      client,
      connection: connection.connection,
      cases,
      resumes,
      variant: name,
      seed: run,
      onCall: (record) =>
        write("transcripts.jsonl", { variant: name, run, call: ++call, ...record }),
    });
    for (const item of cases) {
      const verdict = result.verdicts.get(item.id);
      if (verdict)
        await write("results.jsonl", {
          variant: name,
          run,
          case: item.id,
          resume: item.resumeId,
          own: item.own,
          label: item.label,
          keep: verdict.keep,
          // Kept for checking later whether the reasons hold up against the two texts.
          ...(verdict.rule ? { rule: verdict.rule } : {}),
          ...(verdict.matchReasons ? { why: verdict.matchReasons } : {}),
          ...(verdict.missingRequirements ? { gaps: verdict.missingRequirements } : {}),
        });
    }
    for (const error of result.errors)
      await write("errors.jsonl", { variant: name, run, ...error });
    runsDone.push(result);
    const score = scoreRun(cases, result.verdicts, { filter: subsets.own });
    console.log(
      `${name} run ${run}: recall ${percent(score.recall)}, specificity ${percent(score.specificity)}, ${result.usage.calls} calls, ${Math.round(result.seconds)}s, ${result.errors.length} errors`,
    );
  }
  const scores = Object.fromEntries(
    Object.entries(subsets).map(([subset, filter]) => [
      subset,
      runsDone.map((result) => scoreRun(cases, result.verdicts, { filter })),
    ]),
  );
  const judged = cases.length;
  summary.variants[name] = {
    label: name === "base" ? "当前连接的默认设置" : VARIANTS[name].label,
    batchSize: runsDone[0].settings.batchSize,
    callRecords: runsDone.flatMap((result, index) =>
      result.calls.map(({ prompt, system, text, ...call }) => ({ ...call, run: index + 1 })),
    ),
    failures: runsDone.reduce((sum, result) => sum + result.usage.failures, 0),
    unknownUsage: runsDone.reduce((sum, result) => sum + result.usage.unknownUsage, 0),
    metrics: Object.fromEntries(
      Object.entries(scores).map(([subset, list]) => [
        subset,
        Object.fromEntries(
          ["recall", "specificity", "precision", "eitherKeptRate"].map((metric) => [
            metric,
            spread(list.map((score) => score[metric])),
          ]),
        ),
      ]),
    ),
    perListing: {
      inputTokens: spread(runsDone.map((result) => result.usage.inputTokens / judged)),
      outputTokens: spread(runsDone.map((result) => result.usage.outputTokens / judged)),
      seconds: spread(runsDone.map((result) => result.seconds / judged)),
    },
    calls: spread(runsDone.map((result) => result.usage.calls)),
    truncated: runsDone.reduce((sum, result) => sum + result.usage.truncated, 0),
    errors: runsDone.reduce((sum, result) => sum + result.errors.length, 0),
    mistakes: steadyMistakes(
      cases,
      runsDone.map((result) => result.verdicts),
    ),
  };
}

await writeFile(path.join(folder, "summary.json"), JSON.stringify(summary, null, 2));
await writeFile(path.join(folder, "report.md"), report(summary));
console.log(`EVAL_OK ${path.join(folder, "report.md")}`);

function percent(value, digits = 0) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(digits)}%` : "—";
}

function range({ mean, min, max }, format) {
  if (!Number.isFinite(mean)) return "—";
  return min === max ? format(mean) : `${format(mean)}（${format(min)}–${format(max)}）`;
}

function report(value) {
  const byCase = new Map(cases.map((item) => [item.id, item]));
  const name = (id) => {
    const item = byCase.get(id);
    return `${item.listing.title} · ${item.listing.company}（${resumes.find((r) => r.id === item.resumeId)?.name}）`;
  };
  const lines = [
    "# 筛选评测结果",
    "",
    `连接：${value.connection} · 模型：${value.model} · 思考档位：${value.effort} · 每次预算额外 token：${value.overheadTokens}`,
    "普通设置采用连接预设的批次大小；batch25、batch40 是显式批次对照。CLI 每份简历使用内存预算（20 次 / 200,000 token）；预留额外 token，按返回 usage 结算。",
    "调用失败、截断次数与最终错误用例数分别统计；缺少 usage 标为未知，token 合计仅含已报告用量。",
    `模型：${value.model} · 标注：${value.labels === "draft" ? "建议稿（尚未确认）" : "已确认"} · ${value.cases} 个用例 · 每种设置跑 ${value.runs} 次（顺序不同）`,
    "",
    "“真实场景”只算简历自己的搜索找到的职位，和在 App 里用时一样；括号里是多次运行的范围，范围内的差别是随机波动。",
    "",
    "| 设置（批次大小） | 该留的留下（真实场景） | 该排除的排除（真实场景） | 该留的留下（全部） | 该排除的排除（全部） | “都行”留下 | 每条输入 token | 每条输出 token | 每条秒数 | 截断/调用失败/错误用例 |",
    "|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const [key, entry] of Object.entries(value.variants)) {
    const own = entry.metrics.own;
    const all = entry.metrics.all;
    lines.push(
      `| ${entry.label}（${key}，${entry.batchSize} 条） | ${range(own.recall, percent)} | ${range(own.specificity, percent)} | ${range(all.recall, percent)} | ${range(all.specificity, percent)} | ${range(all.eitherKeptRate, percent)} | ${range(entry.perListing.inputTokens, (n) => n.toFixed(0))} | ${range(entry.perListing.outputTokens, (n) => n.toFixed(0))} | ${range(entry.perListing.seconds, (n) => n.toFixed(2))} | ${entry.truncated} / ${entry.failures} / ${entry.errors} |`,
    );
  }
  lines.push(
    `| 参照：全部留下 | ${percent(value.floors.keepAll.recall)} | ${percent(value.floors.keepAll.specificity)} | | | | 0 | 0 | 0 | |`,
    `| 参照：全部排除 | ${percent(value.floors.keepNone.recall)} | ${percent(value.floors.keepNone.specificity)} | | | | 0 | 0 | 0 | |`,
    "",
  );
  for (const [key, entry] of Object.entries(value.variants)) {
    if (!entry.mistakes.length) continue;
    lines.push(`## ${entry.label}：多数运行都判错的`, "");
    for (const mistake of entry.mistakes)
      lines.push(
        `- ${mistake.label === "keep" ? "漏掉（该留却排除）" : "多留（该排除却留下）"}：${name(mistake.id)}，${mistake.wrong}/${mistake.runs} 次`,
      );
    lines.push("");
  }
  if (value.warmup.length)
    lines.push("## 本机预热（不计入评分）", "", ...callTable(value.warmup), "");
  for (const [key, entry] of Object.entries(value.variants))
    lines.push(
      `## ${key}：每次调用`,
      "",
      `缺少 usage：${entry.unknownUsage} 次。`,
      "",
      ...callTable(
        entry.callRecords.map((call) => ({ ...call, label: `第 ${call.run} 轮 / ${call.call}` })),
      ),
      "",
    );
  return lines.join("\n");
}
