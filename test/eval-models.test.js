import test from "node:test";
import assert from "node:assert/strict";
import { evalConnection, evalOptions, resultFolderName } from "../eval/connection.js";
import { callTotals, recordCalls } from "../eval/calls.js";
import { runVariant, variantSettings } from "../eval/harness.js";
import {
  roleReport,
  roleResumes,
  runRoleEval,
  scoreRoles,
  scoreRoleRuns,
} from "../eval/role-harness.js";
import { ROLE_RESUMES } from "./role-resumes.js";
import { AiCallError } from "../src/ai/errors.js";
import { estimateTokens, outputCapFor } from "../src/ai/screen.js";

const resume = {
  field: "nursing",
  text: "Registered nurse providing patient care",
  expect: /nurse/giu,
  avoid: /sales/iu,
};
const roles = [
  { title: "Registered Nurse", zh: "注册护士", why: "Patient care" },
  { title: "Software Developer", zh: "开发人员", why: "Unsupported" },
  { title: "Sales Assistant", zh: "销售助理", why: "Unsupported" },
];
const reply = { text: JSON.stringify({ roles }), usage: { inputTokens: 100, outputTokens: 30 } };

function budgetSpy() {
  const reservations = [];
  const settlements = [];
  return {
    reservations,
    settlements,
    startSearch: () => ({}),
    reserve: async (_, request) => {
      reservations.push(request);
      return request;
    },
    settle: async (_, usage) => {
      settlements.push(usage);
    },
    recordFailure: async () => {},
  };
}

test("eval options preserve local defaults and validate arguments before invoking a model", () => {
  assert.deepEqual(evalOptions([]), { connection: "ollama", effort: "off", runs: 1 });
  assert.equal(evalOptions(["--connection", "claude-cli"]).effort, "low");
  assert.equal(evalOptions(["--connection=codex-cli", "--effort=high", "--model=x"]).model, "x");
  for (const args of [
    ["--runs", "NaN"],
    ["--runs", "1.5"],
    ["--runs", "0"],
    ["--connection", "http"],
    ["--effort", "high"],
    ["--model"],
    ["--unknown"],
  ])
    assert.throws(() => evalOptions(args));
});

test("eval factory discovers the selected CLI and passes model, effort and preset limits", async () => {
  for (const [connection, cli, model, batchSize, overheadTokens] of [
    ["codex-cli", "codex", "gpt-6-luna", 60, 25_000],
    ["claude-cli", "claude", "claude-haiku-5-5", 40, 2_000],
  ]) {
    let settings;
    const factory = (value) => {
      settings = value;
      return { model: value.model };
    };
    const dependencies = {
      locate: async (name) => {
        assert.equal(name, cli);
        return `${cli}.exe`;
      },
      codex: factory,
      claude: factory,
    };
    const result = await evalConnection(evalOptions(["--connection", connection]), dependencies);
    assert.equal(result.model, model);
    assert.equal(result.batchSize, batchSize);
    assert.equal(result.overheadTokens, overheadTokens);
    assert.equal(result.metered, true);
    assert.equal(settings.effort ?? settings.reasoningEffort, "low");
    await evalConnection(
      evalOptions(["--connection", connection, "--model", "custom-model", "--effort", "high"]),
      dependencies,
    );
    assert.equal(settings.model, "custom-model");
    assert.equal(settings.effort ?? settings.reasoningEffort, "high");
    await assert.rejects(
      evalConnection(evalOptions(["--connection", connection]), { locate: async () => null }),
      /not found/u,
    );
  }
  let localSettings;
  const local = await evalConnection(evalOptions(["--model", "qwen:test"]), {
    ollama: (settings) => {
      localSettings = settings;
      return { completionClient: async () => ({ model: settings.model }) };
    },
  });
  assert.equal(localSettings.model, "qwen:test");
  assert.equal(local.metered, false);
  assert.match(
    resultFolderName(local, "roles-", new Date("2026-11-07T00:00:00Z")),
    /^roles-.*-ollama-qwen_test-off$/u,
  );
});

test("screening variants use connection batch sizes but retain explicit batch experiments", () => {
  for (const [connection, batchSize] of [
    ["ollama", 15],
    ["codex-cli", 60],
    ["claude-cli", 40],
  ]) {
    for (const variant of ["base", "cardNone", "excerpt600", "noRules"])
      assert.equal(variantSettings(variant, connection).batchSize, batchSize);
    assert.equal(variantSettings("batch25", connection).batchSize, 25);
    assert.equal(variantSettings("batch40", connection).batchSize, 40);
  }
});

test("screening cloud batches reserve overhead, and refusals remain errors with usage", async () => {
  const budget = budgetSpy();
  const calls = [];
  const cases = Array.from({ length: 61 }, (_, index) => ({
    id: `case${index}`,
    resumeId: "nurse",
    listing: { title: "Staff Nurse", company: "Hospital" },
    label: "keep",
  }));
  const client = {
    model: "fake",
    complete: async (request) => {
      calls.push(request);
      if (calls.length === 1)
        throw Object.assign(new AiCallError("ai_refused", "declined"), {
          usage: { inputTokens: 4, outputTokens: 2 },
        });
      return { text: '{"keep":[]}', usage: { inputTokens: 10, outputTokens: 5 } };
    },
  };
  const result = await runVariant({
    client,
    cases,
    resumes: [{ id: "nurse", text: resume.text }],
    variant: "base",
    connection: "codex-cli",
    budgetFactory: () => budget,
  });
  assert.equal(calls.length, 2);
  assert.equal([...calls[0].prompt.matchAll(/^J\d+ \|/gmu)].length, 60);
  assert.equal(result.errors.length, 60);
  assert.equal(result.verdicts.size, 1);
  assert.equal(calls[0].maxOutputTokens, outputCapFor(60));
  assert.equal(
    budget.reservations[0].estimatedTokens,
    estimateTokens(calls[0].system + calls[0].prompt) + outputCapFor(60) + 25_000,
  );
  assert.equal(budget.reservations[0].metered, true);
  assert.deepEqual(result.usage, {
    calls: 2,
    inputTokens: 14,
    outputTokens: 7,
    unknownUsage: 0,
    truncated: 0,
    failures: 1,
  });
});

test("call recording includes failure time, unknown usage and recovered truncations", async () => {
  let now = 0;
  let count = 0;
  const recorded = recordCalls(
    {
      complete: async () => {
        if (count++ === 0) throw new AiCallError("ai_timeout", "timeout");
        return { text: "partial", usage: { inputTokens: 7, outputTokens: 9 }, truncated: true };
      },
    },
    { clock: () => (now += 1000) },
  );
  await assert.rejects(recorded.client.complete({ prompt: "P" }), { code: "ai_timeout" });
  await recorded.client.complete({ prompt: "P" });
  assert.equal(recorded.calls[0].seconds, 1);
  assert.equal(recorded.calls[0].usage, null);
  assert.deepEqual(callTotals(recorded.calls), {
    calls: 2,
    inputTokens: 7,
    outputTokens: 9,
    unknownUsage: 1,
    truncated: 1,
    failures: 1,
  });
});

test("extra role resumes are additive, compile regexes and reject malformed files", () => {
  const all = roleResumes([{ field: "fixture", text: "Sample", expect: "sample", flags: "iu" }]);
  assert.equal(all.length, ROLE_RESUMES.length + 1);
  assert.equal(all[0], ROLE_RESUMES[0]);
  assert.ok(all.at(-1).expect.test("SAMPLE"));
  for (const invalid of [
    {},
    [null],
    [{ field: "x", text: "t", expect: "[" }],
    [{ field: "x", text: "t", expect: "x", flags: "bad" }],
  ])
    assert.throws(() => roleResumes(invalid));
  const extra = roleResumes(
    [{ field: "x", text: "t", expect: "x", avoid: "sales", technical: true }],
    [],
  );
  assert.equal(extra[0].technical, true);
  assert.ok(extra[0].avoid.test("Sales"));
});

test("role scores are pure and match catalog titles, Chinese names and aliases exactly", () => {
  const catalog = [{ title: "Registered Nurse", zh: "注册护士", aliases: ["Staff Nurse"] }];
  const suggestions = [
    ...roles,
    { title: "  STAFF  NURSE  " },
    { title: "注册护士" },
    { title: "Imagined Nurse" },
  ];
  resume.expect.lastIndex = 100;
  const score = scoreRoles(resume, suggestions, catalog);
  assert.deepEqual(score, {
    ownTop3: true,
    nonTechnical: true,
    technicalLeak: true,
    hasAvoid: true,
    avoidTop5: true,
    catalogMatches: 3,
    suggestions: 6,
    catalogRate: 0.5,
  });
  assert.deepEqual(scoreRoles(resume, suggestions, catalog), score);
  assert.equal(resume.expect.lastIndex, 100);
  const technical = scoreRoles({ ...resume, technical: true, avoid: undefined }, roles, catalog);
  assert.equal(technical.technicalLeak, false);
  assert.equal(technical.hasAvoid, false);
  const late = scoreRoles(
    resume,
    [
      { title: "A" },
      { title: "B" },
      { title: "C" },
      { title: "Nurse" },
      { title: "D" },
      { title: "Sales" },
    ],
    catalog,
  );
  assert.equal(late.ownTop3, false);
  assert.equal(late.avoidTop5, false);
  assert.equal(scoreRoles(resume, [], catalog).catalogRate, null);
});

test("role eval keeps full suggestions, errors and every retry with overhead and timings", async () => {
  const budget = budgetSpy();
  const scripted = [
    { ...reply, truncated: true },
    reply,
    Object.assign(new AiCallError("ai_refused", "declined"), {
      usage: { inputTokens: 5, outputTokens: 2 },
    }),
  ];
  const requests = [];
  const client = {
    model: "fake",
    complete: async (request) => {
      requests.push(request);
      const item = scripted.shift();
      if (item instanceof Error) throw item;
      return item;
    },
  };
  const output = await runRoleEval({
    client,
    resumes: [resume],
    runs: 2,
    connection: "claude-cli",
    overheadTokens: 2000,
    budgetFactory: () => budget,
  });
  assert.equal(requests.length, 3);
  assert.deepEqual(output.results[0].roles, roles);
  assert.deepEqual(output.results[1].roles, []);
  assert.equal(output.results[1].error.code, "ai_refused");
  assert.equal(output.summary.failures, 1);
  assert.equal(output.summary.callFailures, 1);
  assert.equal(output.summary.truncated, 1);
  assert.equal(output.summary.ownTop3Rate, 0.5);
  assert.equal(output.summary.meanSuggestions, 1.5);
  assert.equal(output.summary.inputTokens, 205);
  assert.equal(output.summary.outputTokens, 62);
  assert.equal(
    budget.reservations[0].estimatedTokens,
    estimateTokens(requests[0].system + requests[0].prompt) + requests[0].maxOutputTokens + 2000,
  );
  assert.equal(budget.reservations[0].metered, true);
  assert.ok(output.results.every((row) => row.calls.every((call) => call.seconds >= 0)));
  const report = roleReport({
    ...output,
    connection: "claude-cli",
    model: "fake",
    effort: "high",
    overheadTokens: 2000,
    runs: 2,
  });
  assert.match(report, /连接：claude-cli · 模型：fake · 思考档位：high/u);
  assert.match(report, /Registered Nurse \| 注册护士 \| Patient care/u);
  assert.match(report, /ai_refused/u);
  assert.equal(scoreRoleRuns([]).ownTop3Rate, null);
});

test("a busy role call and bad JSON are recorded separately from the final outcome", async () => {
  const sequence = [new AiCallError("ai_rate_limited", "busy"), { text: "bad" }, reply];
  const result = await runRoleEval({
    client: {
      complete: async () => {
        const item = sequence.shift();
        if (item instanceof Error) throw item;
        return item;
      },
    },
    resumes: [resume],
    sleep: async () => {},
  });
  assert.equal(result.summary.calls, 3);
  assert.equal(result.summary.callFailures, 1);
  assert.equal(result.summary.unknownUsage, 2);
  assert.equal(result.summary.failures, 0);
});
