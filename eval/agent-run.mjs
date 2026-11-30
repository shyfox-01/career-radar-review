// Runs the local model's agent mode over the labelled listings, so it can be compared with
// batched screening on the same cases. The agent's search tool is answered from the
// collected listings instead of the live site: a query the collection ran returns what it
// found, in the same order and 20 to a page; any other query returns the collected
// listings whose title or skills contain all its words. A listing the agent never saw or
// never saved counts as left out, as it would be in the app, and the fixed rules apply to
// what it saved, as the job list applies them.
//
//   node eval/agent-run.mjs [--model qwen3.5:9b] [--runs 1]
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

import { SCREENING_RULES, ruleVerdict } from "../src/ai/rules.js";
import { createOllamaClient } from "../src/providers/local/ollama.js";
import { runLocalTask } from "../src/providers/local/agent.js";
import {
  RESULTS_DIR,
  buildCases,
  caseId,
  loadDrafts,
  loadLabels,
  loadListings,
  loadResumes,
  mergeDrafts,
  querySpec,
} from "./dataset.js";

const { values: options } = parseArgs({
  args: process.argv.slice(2),
  options: {
    model: { type: "string", default: "qwen3.5:9b" },
    runs: { type: "string", default: "1" },
  },
});
const PAGE = 20;

const { resumes } = await loadResumes();
const { listings } = await loadListings();
const labels = mergeDrafts((await loadLabels()).labels ?? {}, await loadDrafts());
const cases = buildCases({ resumes, listings, labels }).filter((item) => item.label);
const folder = path.join(
  RESULTS_DIR,
  `${new Date().toISOString().replace(/[:.]/gu, "-")}-agent-ollama-${options.model.replace(/[^A-Za-z0-9._-]/gu, "_")}`,
);
await mkdir(folder, { recursive: true });
const write = (file, row) => appendFile(path.join(folder, file), `${JSON.stringify(row)}\n`);

const pool = listings.map((entry) => ({ ...entry.listing, evalId: entry.id }));
const words = (text) =>
  String(text ?? "")
    .toLocaleLowerCase("en")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

function searchTool(log) {
  return {
    name: "MyCareersFuture",
    async search({ query, page = 0, employmentType = "internship" }) {
      const { key } = querySpec({
        query: String(query).toLocaleLowerCase("en").trim(),
        employmentType,
      });
      let found = listings.filter((entry) => entry.foundBy.includes(key)).map((entry) => entry.id);
      let how = "collected";
      if (!found.length) {
        how = "words";
        const wanted = words(query);
        found = pool
          .filter((listing) => {
            const have = new Set(words([listing.title, ...(listing.skills ?? [])].join(" ")));
            return wanted.length && wanted.every((word) => have.has(word));
          })
          .map((listing) => listing.evalId);
      }
      const shown = found.slice(page * PAGE, page * PAGE + PAGE);
      log.push({ query, page, employmentType, how, total: found.length, ids: shown });
      return {
        page,
        total: found.length,
        listings: shown.map((id) => pool.find((listing) => listing.evalId === id)),
      };
    },
  };
}

const base = createOllamaClient();
const summary = { model: options.model, runs: [], page: PAGE };
for (let run = 1; run <= Number(options.runs); run += 1) {
  const started = Date.now();
  const calls = [];
  const client = {
    async chat(request) {
      const callStarted = Date.now();
      const reply = await base.chat(request);
      calls.push({
        seconds: (Date.now() - callStarted) / 1_000,
        inputTokens: reply?.prompt_eval_count ?? null,
        outputTokens: reply?.eval_count ?? null,
      });
      return reply;
    },
  };
  const verdicts = new Map();
  const seen = new Set();
  const tasks = [];
  for (const resume of resumes) {
    for (const query of resume.queries) {
      const task = {
        id: `eval:${resume.id}:${query.key}`,
        sourceId: "sg-mcf",
        market: "SG",
        query: query.query,
        roleTitle: query.query,
        employmentType: query.employmentType,
      };
      const log = [];
      const taskStarted = Date.now();
      const before = calls.length;
      let result;
      let error = null;
      try {
        result = await runLocalTask({
          client,
          model: options.model,
          task,
          redactedResume: resume.text,
          search: searchTool(log),
        });
      } catch (failure) {
        error = { code: failure.code ?? "failed", message: failure.message };
      }
      for (const entry of log) for (const id of entry.ids) seen.add(caseId(resume.id, id));
      for (const job of result?.jobs ?? []) {
        const listing = pool.find((candidate) => candidate.url === job.url);
        if (!listing) continue;
        const id = caseId(resume.id, listing.evalId);
        verdicts.set(id, {
          keep: true,
          why: job.matchReasons,
          gaps: job.missingRequirements,
        });
      }
      tasks.push({
        resume: resume.id,
        query: query.key,
        seconds: (Date.now() - taskStarted) / 1_000,
        calls: calls.length - before,
        stopReason: result?.stopReason ?? null,
        searches: log.map(({ ids, ...entry }) => ({ ...entry, shown: ids.length })),
        listingsSeen: result?.listingsSeen ?? 0,
        saved: result?.jobs?.length ?? 0,
        error,
      });
      console.log(
        `run ${run} ${resume.id} "${query.key}": ${result?.stopReason ?? error?.code}, saw ${result?.listingsSeen ?? 0}, saved ${result?.jobs?.length ?? 0}, ${((Date.now() - taskStarted) / 1_000).toFixed(0)}s`,
      );
    }
  }
  for (const item of cases) {
    const saved = verdicts.get(item.id);
    const ruled = ruleVerdict(item.listing, SCREENING_RULES);
    const keep = Boolean(saved) && !ruled;
    await write("results.jsonl", {
      variant: "agent",
      run,
      case: item.id,
      resume: item.resumeId,
      own: item.own,
      label: item.label,
      keep,
      ...(ruled ? { rule: ruled.rule } : {}),
      seenByAgent: seen.has(item.id),
      ...(saved ? { savedByAgent: true, why: saved.why, gaps: saved.gaps } : {}),
    });
  }
  summary.runs.push({
    run,
    seconds: (Date.now() - started) / 1_000,
    calls: calls.length,
    inputTokens: calls.reduce((sum, call) => sum + (call.inputTokens ?? 0), 0),
    outputTokens: calls.reduce((sum, call) => sum + (call.outputTokens ?? 0), 0),
    tasks,
  });
}
summary.variants = {
  agent: {
    label: "Agent 模式（模型自己搜索、按编号保存，规则作用于保存结果）",
    perListing: {
      seconds: {
        mean:
          summary.runs.reduce((sum, run) => sum + run.seconds, 0) /
          summary.runs.length /
          cases.length,
      },
    },
  },
};
await writeFile(path.join(folder, "summary.json"), JSON.stringify(summary, null, 2));
console.log(`AGENT_OK ${folder}`);
