// The settings a comparison is made between: the program's own checks without a model, and
// model runs saved by eval/run.mjs, eval/agent-run.mjs or eval/injection.mjs. Each setting is
// a list of runs; each run maps a case id to its verdict.
import { readFile } from "node:fs/promises";
import path from "node:path";

import { SCREENING_RULES, ruleVerdict } from "../src/ai/rules.js";
import { getTitleMatcher } from "../src/domain/title-match.js";

// ---- A screening without a model -----------------------------------------------------------

// The program's own checks, applied to the same cases: the fixed rules every setting runs
// first, then the application list's title match against the roles the resume searched.
// "list" is the primary baseline, chosen before any scores were seen: it is what the app
// shows without AI (a title that names a searched role or a same-family spelling).
export function baselineSettings(resumes, allCases) {
  const matchers = new Map(
    resumes.map((resume) => [
      resume.id,
      getTitleMatcher([...new Set(resume.queries.map((query) => query.query))]),
    ]),
  );
  const policies = {
    "baseline.rules": () => true,
    "baseline.title": (match) => match.named.length > 0,
    "baseline.list": (match) => match.named.length > 0 || Boolean(match.family),
    "baseline.keywords": (match, matcher, listing) =>
      match.named.length > 0 ||
      Boolean(match.family) ||
      match.keyword ||
      matcher.descriptionFits(listing.description),
  };
  const labelsFor = {
    "baseline.rules": "只用固定规则（高级标题、≥3 年），其余全留",
    "baseline.title": "规则 + 标题点名了搜索的岗位",
    "baseline.list": "规则 + 标题点名岗位或同族拼写（App 不用 AI 时的投递清单候选）",
    "baseline.keywords": "规则 + 标题/同族/标题关键词/描述里至少 2 个岗位关键词",
  };
  const settings = {};
  for (const [name, keep] of Object.entries(policies)) {
    const verdicts = new Map();
    for (const item of allCases) {
      const matcher = matchers.get(item.resumeId);
      const ruled = ruleVerdict(item.listing, SCREENING_RULES);
      verdicts.set(item.id, {
        keep: !ruled && Boolean(keep(matcher.match(item.listing.title), matcher, item.listing)),
      });
    }
    settings[name] = { label: labelsFor[name], source: "program", runs: [verdicts] };
  }
  return settings;
}

// ---- Saved model runs ----------------------------------------------------------------------

export async function loadRuns(folder) {
  const text = await readFile(path.join(folder, "results.jsonl"), "utf8");
  const summary = JSON.parse(
    await readFile(path.join(folder, "summary.json"), "utf8").catch(() => "{}"),
  );
  const found = {};
  for (const line of text.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    const setting = (found[row.variant] ??= { runs: new Map() });
    if (!setting.runs.has(row.run)) setting.runs.set(row.run, new Map());
    setting.runs.get(row.run).set(row.case, { keep: row.keep, rule: row.rule ?? null });
  }
  const settings = {};
  for (const [variant, { runs }] of Object.entries(found))
    settings[variant] = {
      label: summary.variants?.[variant]?.label ?? variant,
      source: `${path.basename(folder)} · ${summary.model ?? "?"}`,
      seconds: summary.variants?.[variant]?.perListing?.seconds ?? null,
      runs: [...runs.keys()].sort((a, b) => a - b).map((run) => runs.get(run)),
    };
  return settings;
}
