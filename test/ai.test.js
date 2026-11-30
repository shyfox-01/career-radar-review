import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { PassThrough } from "node:stream";

import { AiBudgetError, createAiBudget } from "../src/ai/budget.js";
import { createScreeningCache } from "../src/ai/cache.js";
import {
  cliFailure,
  createClaudeCliClient,
  createCodexCliClient,
  findCli,
  parseClaudeResult,
  parseCodexEvents,
} from "../src/ai/clients/cli.js";
import { claudeRequestOptions, createAnthropicClient } from "../src/ai/clients/anthropic.js";
import { checkedBaseUrl } from "../src/ai/clients/http.js";
import { createOpenAiCompatibleClient } from "../src/ai/clients/openai-compatible.js";
import { redactSecrets } from "../src/ai/errors.js";
import { createAiManager } from "../src/ai/manager.js";
import { findPreset } from "../src/ai/presets.js";
import {
  compactListing,
  compactResume,
  estimateTokens,
  listingKey,
  outputCapFor,
  parseKeepList,
  requirementExcerpt,
  SCREEN_SCHEMA,
  screenListings,
} from "../src/ai/screen.js";
import { buildRolePrompt, ROLE_SYSTEM, suggestRolesWithModel } from "../src/ai/suggest-roles.js";
import { createScreeningProvider } from "../src/ai/screening-provider.js";
import { createSecretStore } from "../src/ai/secrets.js";
import { validateProviderContract } from "../src/providers/provider.js";

function memoryRepository(initial = {}) {
  let value = structuredClone(initial);
  return {
    saves: 0,
    async load() {
      return structuredClone(value);
    },
    async save(next) {
      this.saves += 1;
      value = structuredClone(next);
    },
    peek: () => value,
  };
}

function listing(n, overrides = {}) {
  return {
    title: `Data Analyst ${n}`,
    company: `Synthetic Company ${n}`,
    url: `https://example.test/job/${n}`,
    location: "Singapore",
    postedAt: "2026-11-01",
    expiresAt: null,
    employmentText: "Full Time",
    employmentTypes: ["Full Time"],
    positionLevels: ["Executive"],
    minimumYearsExperience: 1,
    salary: "",
    skills: ["SQL", "Python", "Tableau"],
    categories: ["Information Technology"],
    description: `About us: a company. Requirements: SQL and Python for listing ${n}.`,
    ...overrides,
  };
}

function task(id, query) {
  return {
    id,
    sourceId: "sg-mcf",
    query,
    roleTitle: query,
    employmentType: "full_time",
    market: "sg",
  };
}

// A source search that returns fixed listings per query and counts its calls.
function fakeSearch(byQuery) {
  const calls = [];
  return {
    calls,
    tool: {
      sourceId: "sg-mcf",
      name: "MyCareersFuture",
      async search(request) {
        calls.push(request);
        return { total: null, page: 0, listings: byQuery[request.query] ?? [] };
      },
    },
  };
}

// A model client that keeps every ref it is shown and records each prompt.
function keepAllClient({ fail = [] } = {}) {
  const prompts = [];
  return {
    prompts,
    client: {
      kind: "api",
      model: "fake-model",
      async complete({ prompt }) {
        prompts.push(prompt);
        const failure = fail.shift();
        if (failure) throw failure;
        const refs = [...prompt.matchAll(/^(J\d+) \|/gmu)].map((match) => match[1]);
        return {
          text: JSON.stringify({
            keep: refs.map((ref) => ({ ref, why: ["SQL in both"], gaps: [] })),
          }),
          usage: { inputTokens: 1_000, outputTokens: 200 },
        };
      },
    },
  };
}

function screeningProvider({ client, search, budget, cache = null, ...options }) {
  return validateProviderContract(
    createScreeningProvider({
      id: "openai",
      name: "OpenAI API",
      mode: "api",
      getClient: async () => client,
      checkStatus: async () => ({ installed: true, authenticated: true, model: "fake-model" }),
      budget,
      cache,
      searchTools: [search.tool],
      ...options,
    }),
  );
}

test("the budget reserves before a call, settles to real usage and stops at each limit", async () => {
  const repository = memoryRepository();
  const budget = createAiBudget({
    repository,
    clock: () => new Date("2026-11-05T10:00:00"),
    limits: { perSearchCalls: 2, perSearchTokens: 10_000, perDayCalls: 3, perDayTokens: 50_000 },
  });
  const search = budget.startSearch();
  const ticket = await budget.reserve(search, { providerId: "openai", estimatedTokens: 4_000 });
  assert.equal(search.tokens, 4_000);
  await budget.settle(ticket, { inputTokens: 900, outputTokens: 100 });
  assert.deepEqual([search.calls, search.tokens], [1, 1_000]);
  await assert.rejects(
    budget.reserve(search, { providerId: "openai", estimatedTokens: 9_500 }),
    (error) => error instanceof AiBudgetError && error.code === "ai_limit_reached",
  );
  await budget.reserve(search, { providerId: "openai", estimatedTokens: 10 });
  await assert.rejects(
    budget.reserve(search, { providerId: "openai", estimatedTokens: 10 }),
    /call limit/u,
  );
  // The day's limit holds across searches and survives a restart.
  const again = createAiBudget({
    repository,
    clock: () => new Date("2026-11-05T11:00:00"),
    limits: { perSearchCalls: 9, perSearchTokens: 99_999, perDayCalls: 3, perDayTokens: 50_000 },
  });
  const second = again.startSearch();
  await again.reserve(second, { providerId: "openai", estimatedTokens: 10 });
  await assert.rejects(
    again.reserve(second, { providerId: "openai", estimatedTokens: 10 }),
    /today's call limit/u,
  );
  // A local model is not counted against any limit, but its use is still shown.
  const free = await again.reserve(second, {
    providerId: "ollama",
    metered: false,
    estimatedTokens: 1e9,
  });
  await again.settle(free, { inputTokens: 1e9, outputTokens: 0 });
  assert.deepEqual((await again.status()).today, {
    calls: 3,
    tokens: 1_020,
    localCalls: 1,
    localTokens: 1e9,
  });
  // A call that reports no usage keeps its reservation instead of counting as free.
  const unreported = await again
    .reserve(again.startSearch(), {
      providerId: "anthropic",
      estimatedTokens: 0,
    })
    .catch((error) => error);
  assert.equal(unreported.code, "ai_limit_reached", "today's call limit still applies");
});

test("a call without a usage report keeps its estimated tokens", async () => {
  const budget = createAiBudget({ repository: memoryRepository() });
  const search = budget.startSearch();
  const ticket = await budget.reserve(search, { providerId: "openai", estimatedTokens: 700 });
  await budget.settle(ticket, null);
  assert.equal((await budget.status()).today.tokens, 700);
  assert.equal(search.tokens, 700);
});

test("a full quota stops every connection until resumed; repeated failures pause one", async () => {
  let now = new Date("2026-11-05T10:00:00");
  const budget = createAiBudget({ repository: memoryRepository(), clock: () => now });
  const search = budget.startSearch();
  for (let i = 0; i < 3; i += 1) await budget.recordFailure("deepseek", "ai_failed", "HTTP 500");
  await assert.rejects(budget.reserve(search, { providerId: "deepseek" }), /Paused/u);
  await budget.reserve(search, { providerId: "openai", estimatedTokens: 1 });
  now = new Date("2026-11-05T10:11:00");
  await budget.reserve(search, { providerId: "deepseek", estimatedTokens: 1 });

  await budget.recordFailure("openai", "ai_quota_exhausted", "out of credit");
  await assert.rejects(
    budget.reserve(search, { providerId: "ollama", metered: false }),
    (error) => error.code === "ai_stopped",
  );
  assert.match((await budget.status()).stopped.reason, /out of credit/u);
  await budget.resume();
  await budget.reserve(search, { providerId: "openai", estimatedTokens: 1 });
  await budget.stop();
  await assert.rejects(budget.reserve(search, { providerId: "openai" }), /Stopped by you/u);
});

test("screening prompts are compact: deduplicated resume lines and requirement excerpts", () => {
  const resume = compactResume(
    "Jane  Doe\n\n• SQL, Python\n• SQL, Python\n- Tableau dashboards\n",
    40,
  );
  assert.equal(resume, "Jane Doe\nSQL, Python\nTableau dashboards");
  assert.equal(
    requirementExcerpt("We are a great company with history. Requirements: SQL.", 30),
    "Requirements: SQL.",
  );
  const line = compactListing("J1", listing(1, { skills: ["A", "B", "C", "D", "E", "F", "G"] }));
  assert.match(line, /^J1 \| Data Analyst 1 \| Synthetic Company 1 \| Executive \| 1\+ yrs/u);
  assert.match(line, /skills: A, B, C, D, E, F \|/u);
  assert.doesNotMatch(line, /https?:/u, "links stay with the program, not the model");
  // The same vacancy under a new link is the same listing.
  assert.equal(listingKey(listing(1)), listingKey(listing(1, { url: "https://example.test/x" })));
  assert.notEqual(listingKey(listing(1)), listingKey(listing(2)));
});

test("a model's answer is accepted only for shown refs with a reason", () => {
  const kept = parseKeepList(
    '```json\n{"keep":[{"ref":"J1","why":["SQL"],"gaps":["3 years"]},{"ref":"2","why":["Python"]},{"ref":"J9","why":["x"]},{"ref":"J3","why":[]}]}\n```',
    ["J1", "J2", "J3"],
  );
  assert.deepEqual([...kept.keys()], ["J1", "J2"]);
  assert.deepEqual(kept.get("J1"), { matchReasons: ["SQL"], missingRequirements: ["3 years"] });
  assert.throws(() => parseKeepList("I think J1 fits", ["J1"]), { code: "ai_bad_output" });
  // Words in brackets or two answers are asked again, never read as keeping nothing.
  for (const reply of ['["J1", "looked at"]', '{"keep":[{"ref":"J1","why":["a"]}]}\n{"keep":[]}'])
    assert.throws(() => parseKeepList(reply, ["J1"]), { code: "ai_bad_output" }, reply);
  const tagged = '[Analysis]\n{"keep":[{"ref":"J1","why":["a"]}]}\n[/Analysis]';
  assert.deepEqual([...parseKeepList(tagged, ["J1"]).keys()], ["J1"]);
});

test("batched screening sends each vacancy once and remembers verdicts across searches", async () => {
  const shared = listing(2);
  const search = fakeSearch({
    "data analyst": [listing(1), shared, listing(3)],
    "business analyst": [shared, listing(4, { description: "" })],
  });
  const model = keepAllClient();
  const budget = createAiBudget({ repository: memoryRepository() });
  const cache = createScreeningCache({ repository: memoryRepository() });
  const provider = screeningProvider({ client: model.client, search, budget, cache });
  const plan = [task("t1", "data analyst"), task("t2", "business analyst")];
  const done = [];
  const first = await provider.discover(
    { redactedResume: "SQL and Python", plan },
    { onTaskDone: async (finished, progress) => done.push([finished.id, progress.jobs.length]) },
  );
  assert.equal(model.prompts.length, 1, "four distinct listings fit in one batch");
  assert.equal(
    model.prompts[0].match(/Data Analyst 2/gu).length,
    1,
    "the shared listing is sent once",
  );
  assert.deepEqual(first.completedTaskIds, ["t1", "t2"]);
  assert.deepEqual(done, [
    ["t1", 3],
    ["t2", 2],
  ]);
  const sharedJob = first.jobs.find((job) => job.url === shared.url);
  assert.deepEqual(sharedJob.sourceTaskIds, ["t1", "t2"]);
  assert.equal(sharedJob.selectedBy, "openai:fake-model");
  assert.equal(sharedJob.verification, "source_checked");
  assert.deepEqual(search.calls[0], {
    query: "data analyst",
    page: 0,
    employmentType: "full_time",
    limit: 25,
  });

  const second = await provider.discover({ redactedResume: "SQL and Python", plan });
  assert.equal(model.prompts.length, 1, "remembered verdicts cost no new call");
  assert.equal(second.jobs.length, 5);
  await provider.discover({ redactedResume: "A different resume", plan });
  assert.equal(model.prompts.length, 2, "a changed resume is screened again");
});

test("automatic follow-up batches share the search's allowance; a new click starts afresh", async () => {
  const search = fakeSearch({ one: [listing(1)], two: [listing(2)], three: [listing(3)] });
  const model = keepAllClient();
  const provider = screeningProvider({
    client: model.client,
    search,
    budget: createAiBudget({ repository: memoryRepository(), limits: { perSearchCalls: 1 } }),
  });
  const run = (query, continuation) =>
    provider.discover({ redactedResume: "SQL", plan: [task(query, query)], continuation });
  assert.deepEqual((await run("one", false)).completedTaskIds, ["one"]);
  const followUp = await run("two", true);
  assert.deepEqual(
    followUp.failedTasks.map((failure) => failure.code),
    ["ai_limit_reached"],
  );
  assert.deepEqual((await run("three", false)).completedTaskIds, ["three"]);
  assert.equal(model.prompts.length, 2);
  // A new click whose first batch had no AI work still gets a fresh allowance.
  provider.beginSearch();
  assert.deepEqual((await run("one", true)).completedTaskIds, ["one"]);
});

test("screening stops before a call at a limit, and keeps going after one bad answer", async () => {
  const search = fakeSearch({
    one: [listing(1), listing(2), listing(3)],
    two: [listing(4), listing(5), listing(6)],
  });
  const plan = [task("t1", "one"), task("t2", "two")];

  const limited = keepAllClient();
  const tight = createAiBudget({
    repository: memoryRepository(),
    limits: { perSearchCalls: 1 },
  });
  const capped = await screeningProvider({
    client: limited.client,
    search,
    budget: tight,
    batchSize: 3,
  }).discover({ redactedResume: "SQL", plan });
  assert.equal(limited.prompts.length, 1);
  assert.deepEqual(capped.completedTaskIds, ["t1"]);
  assert.deepEqual(
    capped.failedTasks.map((failure) => [failure.taskId, failure.code]),
    [["t2", "ai_limit_reached"]],
  );

  // An answer that is not usable JSON is asked again in two halves.
  const flaky = keepAllClient({
    fail: [Object.assign(new Error("not JSON"), { code: "ai_bad_output" })],
  });
  const repaired = await screeningProvider({
    client: flaky.client,
    search,
    budget: createAiBudget({ repository: memoryRepository() }),
    batchSize: 3,
  }).discover({ redactedResume: "SQL", plan });
  assert.equal(flaky.prompts.length, 4);
  assert.deepEqual(repaired.completedTaskIds, ["t1", "t2"]);
  assert.deepEqual(repaired.failedTasks, []);
  assert.equal(repaired.screening.reasked, 1);

  // A single listing cannot be split: its batch fails and the rest go on.
  const single = keepAllClient({
    fail: [Object.assign(new Error("not JSON"), { code: "ai_bad_output" })],
  });
  const result = await screeningProvider({
    client: single.client,
    search,
    budget: createAiBudget({ repository: memoryRepository() }),
    batchSize: 1,
  }).discover({ redactedResume: "SQL", plan });
  assert.equal(single.prompts.length, 6);
  assert.deepEqual(result.completedTaskIds, ["t2"]);
  assert.deepEqual(
    result.failedTasks.map((failure) => failure.code),
    ["ai_bad_output"],
  );

  const empty = keepAllClient({
    fail: [Object.assign(new Error("out of credit"), { code: "ai_quota_exhausted" })],
  });
  const budget = createAiBudget({ repository: memoryRepository() });
  const stopped = await screeningProvider({
    client: empty.client,
    search,
    budget,
    batchSize: 3,
  }).discover({ redactedResume: "SQL", plan });
  assert.equal(empty.prompts.length, 1, "a full quota is not retried");
  assert.deepEqual(
    stopped.failedTasks.map((failure) => failure.code),
    ["ai_quota_exhausted", "ai_quota_exhausted"],
  );
  assert.ok((await budget.status()).stopped);
});

function fakeFetch(handler) {
  const requests = [];
  const impl = async (url, init = {}) => {
    const request = {
      url,
      method: init.method,
      headers: init.headers ?? {},
      body: init.body ? JSON.parse(init.body) : null,
    };
    requests.push(request);
    const { status = 200, body } = await handler(request);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return { requests, impl };
}

test("API clients send each service's own request shape and read usage", async () => {
  const openai = fakeFetch(() => ({
    body: {
      choices: [{ message: { content: '{"keep":[]}' } }],
      usage: { prompt_tokens: 120, completion_tokens: 30 },
    },
  }));
  const client = createOpenAiCompatibleClient({
    baseUrl: "https://api.openai.com/v1/",
    apiKey: "sk-test-123456789",
    model: "gpt-5-mini",
    tokenParam: "max_completion_tokens",
    temperature: null,
    extraBody: { reasoning_effort: "low" },
    fetchImpl: openai.impl,
  });
  const reply = await client.complete({ system: "S", prompt: "P", maxOutputTokens: 500 });
  assert.deepEqual(reply.usage, { inputTokens: 120, outputTokens: 30 });
  const [sent] = openai.requests;
  assert.equal(sent.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(sent.headers.authorization, "Bearer sk-test-123456789");
  assert.equal(sent.body.max_completion_tokens, 500);
  assert.equal("temperature" in sent.body, false);
  assert.equal(sent.body.reasoning_effort, "low");
  assert.deepEqual(sent.body.response_format, { type: "json_object" });

  const anthropic = fakeFetch(() => ({
    body: {
      content: [{ type: "text", text: '{"keep":[]}' }],
      usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 5 },
    },
  }));
  const claude = createAnthropicClient({
    apiKey: "sk-ant-test-123456",
    model: "claude-haiku-5-5",
    fetchImpl: anthropic.impl,
  });
  assert.deepEqual(
    (await claude.complete({ system: "S", prompt: "P", maxOutputTokens: 9 })).usage,
    {
      inputTokens: 100,
      outputTokens: 5,
    },
  );
  assert.equal(anthropic.requests[0].headers["x-api-key"], "sk-ant-test-123456");
  assert.equal(anthropic.requests[0].body.system[0].cache_control.type, "ephemeral");
  // Haiku thinks unless told not to, and accepts the answer's JSON schema.
  assert.deepEqual(anthropic.requests[0].body.thinking, { type: "disabled" });
  await claude.complete({ system: "S", prompt: "P", maxOutputTokens: 9, schema: SCREEN_SCHEMA });
  assert.deepEqual(anthropic.requests[1].body.output_config, {
    format: { type: "json_schema", schema: SCREEN_SCHEMA },
  });
  // Models that always think are kept at the lowest effort instead.
  assert.deepEqual(claudeRequestOptions("claude-opus-5-5"), { output_config: { effort: "low" } });
  assert.deepEqual(claudeRequestOptions("claude-sonnet-5-5"), {
    thinking: { type: "between_tools" },
  });
  assert.deepEqual(claudeRequestOptions("claude-haiku-4-5"), {});

  // A service that enforces a schema gets it; an answer cut off at the limit says so; a
  // reply without usage leaves the count to the ledger's estimate.
  const strict = fakeFetch(() => ({
    body: { choices: [{ message: { content: '{"keep":[' }, finish_reason: "length" }] },
  }));
  const strictReply = await createOpenAiCompatibleClient({
    baseUrl: "https://api.openai.com/v1",
    apiKey: "sk-test-123456789",
    model: "gpt-test",
    schemaOutput: true,
    fetchImpl: strict.impl,
  }).complete({ system: "S", prompt: "P", maxOutputTokens: 9, schema: SCREEN_SCHEMA });
  assert.deepEqual(strict.requests[0].body.response_format, {
    type: "json_schema",
    json_schema: { name: "screening", strict: true, schema: SCREEN_SCHEMA },
  });
  assert.equal(strictReply.truncated, true);
  assert.equal(strictReply.usage, null);
});

test("an answer cut off at the limit is asked again in halves", async () => {
  const search = fakeSearch({ one: [listing(1), listing(2), listing(3), listing(4)] });
  const model = keepAllClient();
  let cut = 1;
  const complete = model.client.complete;
  model.client.complete = async (request) => {
    const reply = await complete(request);
    return cut-- > 0 ? { ...reply, text: '{"keep":[', truncated: true } : reply;
  };
  const result = await screeningProvider({
    client: model.client,
    search,
    budget: createAiBudget({ repository: memoryRepository() }),
    batchSize: 4,
  }).discover({ redactedResume: "SQL", plan: [task("t1", "one")] });
  assert.equal(model.prompts.length, 3, "one cut-off call, then two halves");
  assert.equal(result.jobs.length, 4);
  assert.deepEqual(result.failedTasks, []);
  assert.equal(result.screening.truncated, 1);
  assert.equal(result.screening.calls, 3);
  assert.equal(outputCapFor(25), 3_500);
});

test("a search reports what the model left out and skips jobs already saved", async () => {
  const search = fakeSearch({ one: [listing(1), listing(2), listing(3), listing(4)] });
  const prompts = [];
  const keepFirst = {
    kind: "api",
    model: "model-a",
    async complete({ prompt }) {
      prompts.push(prompt);
      return {
        text: JSON.stringify({ keep: [{ ref: "J1", why: ["SQL in both"], gaps: [] }] }),
        usage: { inputTokens: 300, outputTokens: 20 },
      };
    },
  };
  const cache = createScreeningCache({ repository: memoryRepository() });
  const budget = createAiBudget({ repository: memoryRepository() });
  const provider = screeningProvider({ client: keepFirst, search, budget, cache });
  const plan = [task("t1", "one")];
  const knownJobs = [
    {
      url: `${listing(1).url}/`,
      matchReasons: ["Saved earlier"],
      missingRequirements: [],
      selectedBy: "openai:model-old",
    },
  ];

  const first = await provider.discover({ redactedResume: "SQL", plan, knownJobs });
  assert.equal(prompts.length, 1);
  assert.doesNotMatch(prompts[0], /Data Analyst 1\b/u, "a saved job is not sent again");
  const saved = first.jobs.find((job) => job.url === listing(1).url);
  assert.deepEqual(saved.matchReasons, ["Saved earlier"]);
  assert.equal(saved.selectedBy, "openai:model-old");
  assert.deepEqual(
    {
      listings: first.screening.listings,
      known: first.screening.known,
      remembered: first.screening.remembered,
      screened: first.screening.screened,
      kept: first.screening.kept,
      droppedCount: first.screening.droppedCount,
    },
    { listings: 4, known: 1, remembered: 0, screened: 3, kept: 1, droppedCount: 2 },
  );
  assert.deepEqual(
    first.screening.dropped.map((job) => [job.title, job.remembered]),
    [
      ["Data Analyst 3", false],
      ["Data Analyst 4", false],
    ],
  );

  // Remembered drops are still listed, so a wrong one can be found.
  const again = await provider.discover({ redactedResume: "SQL", plan, knownJobs });
  assert.equal(prompts.length, 1);
  assert.equal(again.screening.remembered, 3);
  assert.deepEqual(
    again.screening.dropped.map((job) => job.remembered),
    [true, true],
  );

  // Another model's verdicts are not reused.
  keepFirst.model = "model-b";
  await provider.discover({ redactedResume: "SQL", plan, knownJobs });
  assert.equal(prompts.length, 2);
});

test("API errors say whether to stop, and never echo a key", async () => {
  const cases = [
    [401, { error: { message: "Incorrect API key sk-abcdefghijkl" } }, "ai_auth_failed"],
    [402, { error: { message: "Payment required" } }, "ai_quota_exhausted"],
    [429, { error: { message: "You exceeded your current quota" } }, "ai_quota_exhausted"],
    [429, { error: { message: "Slow down" } }, "ai_rate_limited"],
    [500, { error: { message: "boom" } }, "ai_server_error"],
  ];
  for (const [status, body, code] of cases) {
    const client = createOpenAiCompatibleClient({
      baseUrl: "https://api.deepseek.com",
      apiKey: "sk-abcdefghijkl",
      model: "deepseek-chat",
      fetchImpl: fakeFetch(() => ({ status, body })).impl,
    });
    await assert.rejects(
      client.complete({ system: "", prompt: "", maxOutputTokens: 1 }),
      (error) => {
        assert.equal(error.code, code);
        assert.doesNotMatch(error.message, /sk-abcdefghijkl/u);
        return true;
      },
    );
  }
  assert.equal(redactSecrets("key AIzaSyA1234567890abcdefghijk end"), "key [key] end");
  assert.throws(() => checkedBaseUrl("http://api.example.com/v1"), /https/u);
  assert.equal(checkedBaseUrl("http://127.0.0.1:1234/v1/"), "http://127.0.0.1:1234/v1");
  assert.throws(() => checkedBaseUrl("https://user:pass@example.com"), /key field/u);
});

// A child process double: records what it was started with and replies with fixed output.
function fakeSpawn(reply) {
  const runs = [];
  const spawnImpl = (file, args, options) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    const run = { file, args, options, input: "" };
    runs.push(run);
    child.stdin.on("data", (chunk) => (run.input += chunk));
    child.stdin.on("finish", () => {
      const { stdout = "", stderr = "", code = 0 } = reply(run);
      child.stdout.end(stdout);
      child.stderr.end(stderr);
      setImmediate(() => child.emit("close", code));
    });
    return child;
  };
  return { runs, spawnImpl };
}

const EFFORT_ROLES = '{"roles":[{"title":"Data Analyst","zh":"数据分析师","why":"SQL"}]}';

async function suggestThenScreen(client, providerId) {
  const budget = createAiBudget({ repository: memoryRepository() });
  await suggestRolesWithModel({ client, budget, providerId, resumeText: "SQL" });
  const result = await screenListings({
    client,
    budget,
    allowance: budget.startSearch(),
    providerId,
    resume: "SQL",
    items: [{ key: "one", listing: listing(1) }],
    maxOutputTokens: 500,
  });
  assert.deepEqual(result.failed, []);
  assert.equal(result.stopped, null);
}

test("Codex uses high for role suggestions and returns to low for screening", async () => {
  const cli = fakeSpawn((run) => ({
    stdout: JSON.stringify({
      type: "item.completed",
      item: {
        type: "agent_message",
        text: run.input.includes("<listings>") ? '{"keep":[]}' : EFFORT_ROLES,
      },
    }),
  }));
  await suggestThenScreen(
    createCodexCliClient({ file: "codex", spawnImpl: cli.spawnImpl }),
    "codex-cli",
  );
  assert.equal(cli.runs.length, 2);
  assert.ok(cli.runs[0].args.includes("model_reasoning_effort=high"));
  assert.ok(cli.runs[1].args.includes("model_reasoning_effort=low"));
});

for (const id of ["openai", "openrouter"]) {
  test(`${id} manager forwards the preset's role effort capability`, async () => {
    const root = await mkdtemp(path.resolve(".career-radar-data", "role-effort-"));
    try {
      const api = fakeFetch(() => ({
        body: { choices: [{ message: { content: EFFORT_ROLES } }] },
      }));
      const manager = createAiManager({ dataRoot: root, ollama: null, fetchImpl: api.impl });
      await manager.update({ provider: id, apiKey: "sk-test-effort-only" });
      await manager.provider.suggestRoles({ redactedResume: "SQL" });
      assert.equal(api.requests.length, 1);
      const body = api.requests[0].body;
      assert.equal(body.reasoning_effort ?? body.reasoning?.effort, "high");
      assert.equal(body.max_completion_tokens ?? body.max_tokens, 4_000);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test(`${id} gives role reasoning room without changing the next screening call`, async () => {
    const preset = findPreset(id);
    const original = structuredClone(preset.extraBody);
    const api = fakeFetch(({ body }) => ({
      body: {
        choices: [
          {
            message: {
              content: body.messages[1].content.includes("<listings>")
                ? '{"keep":[]}'
                : EFFORT_ROLES,
            },
          },
        ],
      },
    }));
    const client = createOpenAiCompatibleClient({ ...preset, fetchImpl: api.impl });
    await suggestThenScreen(client, id);
    assert.equal(api.requests.length, 2);
    const [roles, screening] = api.requests.map((request) => request.body);
    const tokenParam = id === "openai" ? "max_completion_tokens" : "max_tokens";
    assert.equal(roles[tokenParam], 4_000);
    assert.equal(screening[tokenParam], 500);
    assert.equal(roles.reasoning_effort ?? roles.reasoning?.effort, "high");
    assert.equal(screening.reasoning_effort ?? screening.reasoning?.effort, "none");
    for (const body of [roles, screening]) {
      assert.equal("temperature" in body, false);
      assert.equal("top_p" in body, false);
    }
    assert.deepEqual(preset.extraBody, original);

    const estimated = estimateTokens(ROLE_SYSTEM + buildRolePrompt("SQL")) + 4_000;
    const budget = createAiBudget({
      repository: memoryRepository(),
      limits: { perSearchTokens: estimated - 1 },
    });
    await assert.rejects(
      suggestRolesWithModel({ client, budget, providerId: id, resumeText: "SQL" }),
      { code: "ai_limit_reached" },
    );
    assert.equal(api.requests.length, 2, "the full reasoning allowance is reserved before sending");
    budget.setLimits({ perSearchTokens: estimated });
    await suggestRolesWithModel({ client, budget, providerId: id, resumeText: "SQL" });
    assert.equal(
      (await budget.status()).today.tokens,
      estimated,
      "missing usage keeps the reservation",
    );
  });

  test(`${id} removes sampling parameters only while reasoning is enabled`, async () => {
    const preset = findPreset(id);
    const api = fakeFetch(() => ({ body: { choices: [] } }));
    const extraBody = { ...preset.extraBody, temperature: 0.7, top_p: 0.8 };
    const original = structuredClone(extraBody);
    const client = createOpenAiCompatibleClient({
      ...preset,
      temperature: 0.3,
      extraBody,
      fetchImpl: api.impl,
    });
    const request = { system: "S", prompt: "P", maxOutputTokens: 4_000 };
    await client.complete({ ...request, effort: "high" });
    await client.complete(request);
    assert.equal("temperature" in api.requests[0].body, false);
    assert.equal("top_p" in api.requests[0].body, false);
    assert.equal(api.requests[1].body.temperature, 0.3);
    assert.equal(api.requests[1].body.top_p, 0.8);
    assert.deepEqual(extraBody, original);
  });
}

test("other compatible presets ignore per-call effort and retain the role output cap", async () => {
  for (const id of ["gemini", "deepseek", "qwen", "custom"]) {
    const preset = findPreset(id);
    const api = fakeFetch(() => ({ body: { choices: [{ message: { content: EFFORT_ROLES } }] } }));
    const client = createOpenAiCompatibleClient({
      ...preset,
      baseUrl: preset.baseUrl || "http://localhost:1234/v1",
      model: preset.model || "custom-model",
      fetchImpl: api.impl,
    });
    const request = { system: "S", prompt: "P", maxOutputTokens: 900 };
    await client.complete(request);
    await client.complete({ ...request, effort: "high" });
    assert.deepEqual(api.requests[1].body, api.requests[0].body, id);
    await suggestRolesWithModel({
      client,
      budget: createAiBudget({ repository: memoryRepository() }),
      providerId: id,
    });
    assert.equal(api.requests[2].body.max_tokens, 900, id);
  }
});

test("Claude API and CLI ignore per-call effort", async () => {
  const api = fakeFetch(() => ({ body: { content: [{ type: "text", text: EFFORT_ROLES }] } }));
  for (const model of ["claude-haiku-5-5", "claude-opus-5-5"]) {
    const client = createAnthropicClient({ model, fetchImpl: api.impl });
    const request = { system: "S", prompt: "P", maxOutputTokens: 900, schema: SCREEN_SCHEMA };
    await client.complete(request);
    await client.complete({ ...request, effort: "high" });
    assert.deepEqual(api.requests.at(-1).body, api.requests.at(-2).body);
  }
  const cli = fakeSpawn((run) => ({
    stdout: JSON.stringify({
      result: run.input.includes("<listings>") ? '{"keep":[]}' : EFFORT_ROLES,
    }),
  }));
  const client = createClaudeCliClient({ file: "claude", spawnImpl: cli.spawnImpl });
  const request = { system: "S", prompt: "P", maxOutputTokens: 900 };
  await client.complete(request);
  await client.complete({ ...request, effort: "high" });
  assert.deepEqual(cli.runs[1].args, cli.runs[0].args);
  assert.deepEqual(cli.runs[1].options.env, cli.runs[0].options.env);
  await suggestThenScreen(client, "claude-cli");
  assert.equal(cli.runs[2].options.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, "900");
  for (const run of cli.runs) assert.equal(run.options.env.CLAUDE_CODE_EFFORT_LEVEL, "low");
});

test("plan CLIs run with no tools or saved session, the prompt on stdin and keys removed", async () => {
  const env = { PATH: "", OPENAI_API_KEY: "sk-should-not-pass", ANTHROPIC_API_KEY: "x", HOME: "h" };
  const codex = fakeSpawn(() => ({
    stdout: [
      '{"type":"thread.started"}',
      '{"type":"item.completed","item":{"type":"reasoning","text":"..."}}',
      '{"type":"item.completed","item":{"type":"agent_message","text":"{\\"keep\\":[]}"}}',
      '{"type":"turn.completed","usage":{"input_tokens":9000,"cached_input_tokens":8000,"output_tokens":40}}',
    ].join("\n"),
  }));
  const reply = await createCodexCliClient({
    file: "codex",
    env,
    spawnImpl: codex.spawnImpl,
  }).complete({
    system: "SYSTEM",
    prompt: "PROMPT",
    maxOutputTokens: 100,
    schema: { type: "object" },
  });
  assert.deepEqual(reply, { text: '{"keep":[]}', usage: { inputTokens: 9000, outputTokens: 40 } });
  const [run] = codex.runs;
  for (const flag of [
    "exec",
    "--json",
    "--ephemeral",
    "--ignore-user-config",
    "--output-schema",
    "-",
  ])
    assert.ok(run.args.includes(flag), flag);
  assert.equal(run.args[run.args.indexOf("-s") + 1], "read-only");
  assert.equal(run.input, "SYSTEM\n\nPROMPT");
  assert.equal(run.options.env.OPENAI_API_KEY, undefined);
  assert.equal(run.options.env.HOME, "h");

  const claude = fakeSpawn(() => ({
    stdout: JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: '{"keep":[]}',
      usage: { input_tokens: 5, cache_read_input_tokens: 2000, output_tokens: 20 },
    }),
  }));
  const answer = await createClaudeCliClient({
    file: "claude",
    env,
    spawnImpl: claude.spawnImpl,
  }).complete({ system: "SYSTEM", prompt: "PROMPT", maxOutputTokens: 700 });
  assert.deepEqual(answer.usage, { inputTokens: 2005, outputTokens: 20 });
  const [call] = claude.runs;
  assert.equal(call.args[call.args.indexOf("--tools") + 1], "");
  assert.equal(call.args[call.args.indexOf("--model") + 1], "haiku");
  for (const flag of ["-p", "--safe-mode", "--no-session-persistence", "--strict-mcp-config"])
    assert.ok(call.args.includes(flag), flag);
  assert.equal(call.input, "PROMPT");
  assert.equal(call.options.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(call.options.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, "700");
  assert.equal(call.options.env.CLAUDE_CODE_EFFORT_LEVEL, "low");
});

test("Anthropic HTTP 200 refusal is a typed error with usage, not malformed JSON", async () => {
  const api = fakeFetch(() => ({
    body: {
      stop_reason: "refusal",
      content: [{ type: "text", text: "declined" }],
      usage: { input_tokens: 12, cache_read_input_tokens: 8, output_tokens: 3 },
    },
  }));
  await assert.rejects(
    createAnthropicClient({ model: "claude-haiku-5-5", fetchImpl: api.impl }).complete({
      system: "S",
      prompt: "P",
      maxOutputTokens: 100,
    }),
    (error) => {
      assert.equal(error.name, "AiCallError");
      assert.equal(error.code, "ai_refused");
      assert.equal(error.message, "The model declined this request / 模型拒绝了这次请求");
      assert.deepEqual(error.usage, { inputTokens: 20, outputTokens: 3 });
      return true;
    },
  );
  assert.equal(api.requests.length, 1);
});

test("Claude Code recognizes refusal and truncation in either result location", () => {
  for (const nested of [false, true]) {
    for (const stop_reason of ["refusal", "max_tokens"]) {
      const details = { stop_reason, usage: { input_tokens: 10, output_tokens: 5 } };
      const payload = nested
        ? { result: { ...details, text: "partial" } }
        : { ...details, result: "partial" };
      const parse = () =>
        parseClaudeResult({ code: 0, stdout: JSON.stringify(payload), stderr: "" });
      if (stop_reason === "refusal")
        assert.throws(parse, {
          name: "AiCallError",
          code: "ai_refused",
          message: "The model declined this request / 模型拒绝了这次请求",
        });
      else {
        assert.equal(parse().truncated, true);
        assert.deepEqual(parse().usage, { inputTokens: 10, outputTokens: 5 });
      }
    }
  }
  assert.throws(
    () =>
      parseClaudeResult({
        code: 0,
        stdout: JSON.stringify({ is_error: true, stop_reason: "refusal" }),
      }),
    { code: "ai_refused" },
  );
});

test("CLI effort overrides reach the process without changing the default", async () => {
  const claude = fakeSpawn(() => ({ stdout: JSON.stringify({ result: "{}" }) }));
  await createClaudeCliClient({
    file: "claude",
    effort: "high",
    spawnImpl: claude.spawnImpl,
  }).complete({ system: "S", prompt: "P", maxOutputTokens: 100 });
  assert.equal(claude.runs[0].options.env.CLAUDE_CODE_EFFORT_LEVEL, "high");
  const codex = fakeSpawn(() => ({
    stdout: JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "{}" } }),
  }));
  await createCodexCliClient({
    file: "codex",
    reasoningEffort: "medium",
    spawnImpl: codex.spawnImpl,
  }).complete({ system: "S", prompt: "P" });
  assert.ok(codex.runs[0].args.includes("model_reasoning_effort=medium"));
});

test("current Qwen and Gemini presets retain their thinking controls and migrate old defaults", async () => {
  assert.equal(findPreset("qwen").model, "qwen3.7-plus");
  assert.equal(findPreset("qwen").extraBody.enable_thinking, false);
  assert.equal(findPreset("gemini").model, "gemini-3.5-flash-lite");
  assert.equal(findPreset("gemini").extraBody.reasoning_effort, "minimal");
  const root = await mkdtemp(path.resolve(".career-radar-data", "ai-preset-migration-"));
  try {
    for (const gemini of ["gemini-3.1-flash-lite", "gemini-flash-latest"]) {
      await writeFile(
        path.join(root, "ai-settings.json"),
        JSON.stringify({ models: { gemini, qwen: "qwen-plus" } }),
      );
      const manager = createAiManager({
        dataRoot: root,
        ollama: null,
        locateCli: async () => null,
      });
      assert.deepEqual((await manager.view()).settings.models, {});
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("CLI failures are read as sign-in, plan limit or plain failure", () => {
  assert.equal(cliFailure("Not logged in · Please run /login").code, "ai_auth_failed");
  assert.equal(cliFailure("Claude AI usage limit reached|1762300800").code, "ai_quota_exhausted");
  assert.equal(
    cliFailure("You've hit your usage limit. Try again later").code,
    "ai_quota_exhausted",
  );
  assert.equal(cliFailure("context window exceeded").code, "ai_failed");
  assert.throws(
    () =>
      parseClaudeResult({
        code: 1,
        stdout: JSON.stringify({ is_error: true, subtype: "success", result: "Invalid API key" }),
        stderr: "",
      }),
    { code: "ai_auth_failed" },
  );
  assert.throws(
    () =>
      parseCodexEvents({
        code: 1,
        stdout: '{"type":"turn.failed","error":{"message":"usage limit reached"}}',
        stderr: "",
      }),
    { code: "ai_quota_exhausted" },
  );
});

test("an npm-installed CLI on Windows runs its real program, not the .cmd shim", async () => {
  const present = new Set([
    "C:\\npm\\claude.cmd",
    "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe",
    "C:\\Users\\u\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe",
  ]);
  const options = {
    env: { PATH: "C:\\Windows;C:\\npm", LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" },
    platform: "win32",
    home: "C:\\Users\\u",
    exists: async (candidate) => present.has(candidate),
  };
  assert.equal(
    await findCli("claude", options),
    "C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe",
  );
  assert.equal(
    await findCli("codex", options),
    "C:\\Users\\u\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe",
  );
  assert.equal(
    await findCli("claude", {
      ...options,
      env: { PATH: "" },
      platform: "darwin",
      home: "/Users/u",
      exists: async (candidate) => candidate === "/opt/homebrew/bin/claude",
    }),
    "/opt/homebrew/bin/claude",
  );
});

test("API keys are sealed on disk with a key store, and kept in memory without one", async () => {
  const repository = memoryRepository();
  const cipher = {
    available: async () => true,
    encrypt: async (text) => Buffer.from(`sealed:${text}`).toString("base64"),
    decrypt: async (data) =>
      Buffer.from(data, "base64")
        .toString()
        .replace(/^sealed:/u, ""),
  };
  const store = createSecretStore({ repository, cipher });
  await store.set("openai", "sk-live-secret-value");
  assert.doesNotMatch(JSON.stringify(repository.peek()), /sk-live-secret-value/u);
  const reopened = createSecretStore({ repository, cipher });
  assert.equal(await reopened.get("openai"), "sk-live-secret-value");
  await reopened.remove("openai");
  assert.equal(await createSecretStore({ repository, cipher }).has("openai"), false);

  const plain = memoryRepository();
  const memoryOnly = createSecretStore({ repository: plain });
  await memoryOnly.set("openai", "sk-live-secret-value");
  assert.equal(await memoryOnly.get("openai"), "sk-live-secret-value");
  assert.equal(plain.saves, 0);
  assert.equal(await memoryOnly.persistent(), false);
});

test("the AI manager switches connections, never shows a key, and tests without tokens", async () => {
  const root = await mkdtemp(path.resolve(".career-radar-data", "ai-manager-"));
  try {
    const api = fakeFetch((request) =>
      request.url.endsWith("/models")
        ? { body: { data: [{ id: "deepseek-flash" }, { id: "deepseek-v4-pro" }] } }
        : {
            body: {
              choices: [
                { message: { content: '{"keep":[{"ref":"J1","why":["SQL"],"gaps":[]}]}' } },
              ],
              usage: { prompt_tokens: 800, completion_tokens: 40 },
            },
          },
    );
    const search = fakeSearch({ analyst: [listing(1), listing(2)] });
    const manager = createAiManager({
      dataRoot: root,
      ollama: null,
      searchTools: [search.tool],
      fetchImpl: api.impl,
      locateCli: async () => null,
    });
    validateProviderContract(manager.provider);
    const initial = await manager.view();
    assert.equal(initial.settings.provider, "ollama");
    assert.equal(initial.settings.setupComplete, false);
    assert.equal(initial.status.state, "missing");
    assert.ok(initial.presets.some((preset) => preset.id === "codex-cli"));

    await assert.rejects(manager.update({ provider: "deepseek", apiKey: "short" }), /look right/u);
    await assert.rejects(manager.update({ provider: "nope" }), /Unknown/u);
    const tested = await manager.update({ provider: "ollama", completeSetup: false });
    assert.equal(tested.settings.setupComplete, false, "saving to test does not end the setup");
    const view = await manager.update({ provider: "deepseek", apiKey: "sk-deepseek-test-key" });
    assert.equal(view.keys.deepseek, true);
    assert.equal(view.settings.setupComplete, true, "a saved choice ends the first-run setup");
    assert.equal(view.status.state, "ready");
    assert.doesNotMatch(JSON.stringify(view), /sk-deepseek-test-key/u);
    const saved = await readFile(path.join(root, "ai-settings.json"), "utf8");
    assert.doesNotMatch(saved, /sk-deepseek-test-key/u);
    await assert.rejects(readFile(path.join(root, "ai-keys.json")), { code: "ENOENT" });

    const checked = await manager.test();
    assert.equal(checked.ok, true);
    assert.deepEqual(checked.models, ["deepseek-flash", "deepseek-v4-pro"]);
    assert.equal(api.requests.filter((request) => request.method === "POST").length, 0);

    const result = await manager.provider.discover({
      redactedResume: "SQL",
      plan: [task("t1", "analyst")],
    });
    assert.deepEqual(
      result.jobs.map((job) => [job.title, job.selectedBy]),
      [["Data Analyst 1", "deepseek:deepseek-flash"]],
    );
    // The preset turns the model's thinking off, and the reply cap fits the batch.
    const sent = api.requests.find((request) => request.method === "POST").body;
    assert.deepEqual(sent.thinking, { type: "disabled" });
    assert.equal(sent.max_tokens, 3_500);
    const usage = (await manager.view()).usage;
    assert.deepEqual(usage.today, { calls: 1, tokens: 840 });

    await manager.stop();
    await assert.rejects(
      manager.provider.discover({ redactedResume: "SQL", plan: [task("t1", "analyst")] }),
      (error) => error.code === "ai_stopped",
    );
    await manager.resume();

    const cliView = await manager.update({ provider: "codex-cli" });
    assert.equal(cliView.status.state, "missing");
    assert.match(cliView.status.detail, /not installed/u);
    const locked = createAiManager({ dataRoot: root, ollama: null, allowPlanCli: false });
    assert.equal((await locked.view()).settings.provider, "ollama");
    assert.ok((await locked.view()).presets.every((preset) => preset.group !== "plan"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("retired model suggestions follow the new ones, and a suggestion is not pinned", async () => {
  const root = await mkdtemp(path.resolve(".career-radar-data", "ai-models-"));
  try {
    await writeFile(
      path.join(root, "ai-settings.json"),
      JSON.stringify({
        provider: "openai",
        setupComplete: true,
        models: { openai: "gpt-5-mini", deepseek: "deepseek-chat", qwen: "qwen-max" },
      }),
    );
    const manager = createAiManager({ dataRoot: root, ollama: null, locateCli: async () => null });
    assert.deepEqual((await manager.view()).settings.models, { qwen: "qwen-max" });
    const saved = await manager.update({ provider: "openai", model: "gpt-6-luna" });
    assert.equal("openai" in saved.settings.models, false);
    const chosen = await manager.update({ provider: "openai", model: "gpt-6.1-terra" });
    assert.equal(chosen.settings.models.openai, "gpt-6.1-terra");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
