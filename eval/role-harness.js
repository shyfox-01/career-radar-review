import { createAiBudget } from "../src/ai/budget.js";
import { suggestRolesWithModel } from "../src/ai/suggest-roles.js";
import { ROLE_CATALOG, normalizeRoleTitle } from "../src/domain/roles.js";
import { ROLE_RESUMES, TECH_TITLE } from "../test/role-resumes.js";
import { callTable, callTotals, markdownCell, recordCalls } from "./calls.js";

// The extra file is additive. No private corpus is discovered or opened implicitly.
export function roleResumes(extra = [], defaults = ROLE_RESUMES) {
  if (!Array.isArray(extra)) throw new TypeError("--resumes must contain a JSON array");
  return [
    ...defaults,
    ...extra.map((entry, index) => {
      if (
        !entry ||
        !["field", "text", "expect"].every(
          (key) => typeof entry[key] === "string" && entry[key].trim(),
        )
      )
        throw new TypeError(
          `Invalid resume at index ${index}: field, text and expect are required strings`,
        );
      if (entry.technical !== undefined && typeof entry.technical !== "boolean")
        throw new TypeError(`Invalid technical flag at index ${index}`);
      const flags = entry.flags ?? "iu";
      if (
        typeof flags !== "string" ||
        (entry.avoid !== undefined && typeof entry.avoid !== "string")
      )
        throw new TypeError(`Invalid regex at index ${index}`);
      return {
        field: entry.field,
        text: entry.text,
        expect: new RegExp(entry.expect, flags),
        ...(entry.avoid !== undefined ? { avoid: new RegExp(entry.avoid, flags) } : {}),
        technical: entry.technical === true,
      };
    }),
  ];
}

function matches(pattern, title) {
  return new RegExp(pattern.source, pattern.flags).test(title);
}

// Titles are matched exactly after the app's normalization; a catalog match is a
// naming-coverage measure, not proof that the role fits or that a new title is invented.
export function scoreRoles(resume, roles, catalog = ROLE_CATALOG) {
  const names = new Set(
    catalog
      .flatMap((role) => [role.title, role.zh, ...(role.aliases ?? [])])
      .map(normalizeRoleTitle)
      .filter(Boolean),
  );
  const catalogMatches = roles.filter((role) => names.has(normalizeRoleTitle(role.title))).length;
  return {
    ownTop3: roles.slice(0, 3).some((role) => matches(resume.expect, role.title)),
    nonTechnical: !resume.technical,
    technicalLeak: !resume.technical && roles.some((role) => matches(TECH_TITLE, role.title)),
    hasAvoid: Boolean(resume.avoid),
    avoidTop5:
      Boolean(resume.avoid) && roles.slice(0, 5).some((role) => matches(resume.avoid, role.title)),
    catalogMatches,
    suggestions: roles.length,
    catalogRate: roles.length ? catalogMatches / roles.length : null,
  };
}

export function scoreRoleRuns(results) {
  const count = (key) => results.filter((row) => row.score[key]).length;
  const suggestions = results.reduce((sum, row) => sum + row.score.suggestions, 0);
  const catalogMatches = results.reduce((sum, row) => sum + row.score.catalogMatches, 0);
  return {
    resumes: results.length,
    ownTop3: count("ownTop3"),
    ownTop3Rate: results.length ? count("ownTop3") / results.length : null,
    nonTechnical: count("nonTechnical"),
    technicalLeak: count("technicalLeak"),
    withAvoid: count("hasAvoid"),
    avoidTop5: count("avoidTop5"),
    suggestions,
    catalogMatches,
    catalogRate: suggestions ? catalogMatches / suggestions : null,
    meanSuggestions: results.length ? suggestions / results.length : null,
    failures: results.filter((row) => row.error).length,
    ...Object.fromEntries(
      Object.entries(callTotals(results.flatMap((row) => row.calls))).map(([key, value]) => [
        key === "failures" ? "callFailures" : key,
        value,
      ]),
    ),
  };
}

export async function runRoleEval({
  client,
  resumes = ROLE_RESUMES,
  runs = 1,
  connection = "ollama",
  effort,
  overheadTokens = 0,
  onResult,
  budgetFactory = () =>
    createAiBudget({ repository: { load: async () => ({}), save: async () => {} } }),
  sleep,
}) {
  if (!Number.isSafeInteger(runs) || runs < 1) throw new Error("runs must be a positive integer");
  const results = [];
  for (let run = 1; run <= runs; run += 1) {
    for (const [index, resume] of resumes.entries()) {
      const recording = recordCalls(client);
      const started = Date.now();
      let roles = [];
      let error = null;
      try {
        ({ roles } = await suggestRolesWithModel({
          client: recording.client,
          budget: budgetFactory(),
          providerId: connection,
          metered: connection !== "ollama",
          overheadTokens,
          resumeText: resume.text,
          // Without this the app's own level would override the --effort being measured.
          ...(effort ? { effort } : {}),
          ...(sleep ? { sleep } : {}),
        }));
      } catch (failure) {
        error = { code: failure.code ?? "ai_failed", message: failure.message };
      }
      const row = {
        resumeId: index + 1,
        run,
        field: resume.field,
        text: resume.text,
        expect: resume.expect.source,
        flags: resume.expect.flags,
        avoid: resume.avoid ? { source: resume.avoid.source, flags: resume.avoid.flags } : null,
        technical: Boolean(resume.technical),
        roles,
        error,
        score: scoreRoles(resume, roles),
        seconds: (Date.now() - started) / 1_000,
        calls: recording.calls,
      };
      results.push(row);
      await onResult?.(row);
    }
  }
  return { results, summary: scoreRoleRuns(results) };
}

export function roleReport({ connection, model, effort, overheadTokens, runs, summary, results }) {
  const percent = (value) => (value === null ? "—" : `${(value * 100).toFixed(1)}%`);
  const lines = [
    "# 岗位建议评测",
    "",
    `连接：${markdownCell(connection)} · 模型：${markdownCell(model)} · 思考档位：${markdownCell(effort)} · 轮数：${runs} · 每次预算额外 token：${overheadTokens}`,
    "",
    "每份简历每轮调用一次岗位建议流程；无效答案、截断或繁忙可能产生额外客户端调用。CLI 每份简历使用内存预算（20 次 / 200,000 token），按返回 usage 结算；不修改应用账本。",
    "比例按简历×轮次统计，失败保留在分母中，建议数记 0；非技术与 avoid 的零命中不能代表失败样本通过。附加简历未指定 technical 时按非技术计，可显式给 technical: true；avoid 可选，使用同一 flags。",
    "清单覆盖率以建议的 title 对照清单 title、zh、aliases，使用 normalizeRoleTitle 精确比较；未命中不等于编造。token 只统计客户端报告的 usage，未知用量不当作零用量结论。",
    "",
    "| 指标 | 结果 |",
    "|---|---|",
    `| 本行岗位进入前 3 | ${summary.ownTop3}/${summary.resumes}（${percent(summary.ownTop3Rate)}） |`,
    `| 非技术简历建议技术岗 | ${summary.technicalLeak}/${summary.nonTechnical} |`,
    `| 前 5 命中 avoid | ${summary.avoidTop5}/${summary.withAvoid} |`,
    `| 建议名称在清单内 | ${summary.catalogMatches}/${summary.suggestions}（${percent(summary.catalogRate)}） |`,
    `| 每份平均建议数 | ${summary.meanSuggestions?.toFixed(2) ?? "—"} |`,
    `| 失败简历 / 调用失败 / 截断调用 | ${summary.failures} / ${summary.callFailures} / ${summary.truncated} |`,
    `| 调用 / 缺少 usage | ${summary.calls} / ${summary.unknownUsage} |`,
    `| 已报告输入 / 输出 token | ${summary.inputTokens} / ${summary.outputTokens} |`,
    "",
    "| 简历 / 轮次 | 本行前 3 | 技术岗误荐 | avoid 前 5 | 清单覆盖 | 建议数 | 秒 | 错误 |",
    "|---|---|---|---|---|---|---|---|",
    ...results.map(
      (row) =>
        `| ${row.resumeId}. ${markdownCell(row.field)} / ${row.run} | ${row.score.ownTop3 ? "是" : "否"} | ${row.score.nonTechnical ? (row.score.technicalLeak ? "是" : "否") : "不适用"} | ${row.score.hasAvoid ? (row.score.avoidTop5 ? "是" : "否") : "不适用"} | ${percent(row.score.catalogRate)} | ${row.roles.length} | ${row.seconds.toFixed(3)} | ${markdownCell(row.error?.message ?? "无")} |`,
    ),
  ];
  for (const row of results) {
    lines.push(
      "",
      `## ${row.resumeId}. ${markdownCell(row.field)} · 第 ${row.run} 轮`,
      "",
      "| 前 6 建议 | 中文 | 原因 |",
      "|---|---|---|",
      ...row.roles
        .slice(0, 6)
        .map(
          (role) =>
            `| ${markdownCell(role.title)} | ${markdownCell(role.zh)} | ${markdownCell(role.why)} |`,
        ),
      "",
      ...callTable(row.calls),
    );
  }
  return `${lines.join("\n")}\n`;
}
