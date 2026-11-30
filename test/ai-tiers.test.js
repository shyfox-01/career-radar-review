import test from "node:test";
import assert from "node:assert/strict";

import { createAiBudget } from "../src/ai/budget.js";
import {
  beginEscalation,
  canEscalate,
  checkTiers,
  createEscalationState,
  defaultTiers,
  escalationWhyForCheck,
  finishEscalation,
  normalizeTiers,
  recommendLocal,
  recordEscalationResult,
  takePageBatch,
  tierFor,
  tierLabel,
  tierProblem,
} from "../src/ai/tiers.js";
import { createWallets } from "../src/ai/wallets.js";
import { createAgentModels, redactContacts } from "../src/apply/agent/models.js";

function memoryRepository() {
  let saved = {};
  return {
    load: async () => structuredClone(saved),
    save: async (value) => {
      saved = structuredClone(value);
    },
  };
}

const BOTH_LOCAL = ["llama3.1:8b", "qwen3.5:9b"];

test("defaults follow the table: with a plan, its agent model and stronger model, local or not", () => {
  assert.deepEqual(defaultTiers({ localModels: BOTH_LOCAL, connection: "codex-cli" }), {
    allowPlanFacts: false,
    floor: { provider: "codex-cli", model: "gpt-6-luna", effort: "low" },
    ceiling: { provider: "codex-cli", model: "gpt-6.1-sol", effort: "low" },
  });
  assert.deepEqual(defaultTiers({ localModels: ["llama3.1:8b"], connection: "claude-cli" }), {
    allowPlanFacts: false,
    floor: { provider: "claude-cli", model: "claude-haiku-5-5", effort: "low" },
    ceiling: { provider: "claude-cli", model: "claude-sonnet-5-5", effort: "low" },
  });
});

test("defaults without a local model use the plan's light and strong models", () => {
  const codex = defaultTiers({ localModels: [], connection: "codex-cli" });
  assert.deepEqual(codex.floor, { provider: "codex-cli", model: "gpt-6-luna", effort: "low" });
  assert.deepEqual(codex.ceiling, {
    provider: "codex-cli",
    model: "gpt-6.1-sol",
    effort: "low",
  });
  const claude = defaultTiers({ localModels: [], connection: "claude-cli" });
  assert.deepEqual(claude.floor, {
    provider: "claude-cli",
    model: "claude-haiku-5-5",
    effort: "low",
  });
  assert.deepEqual(claude.ceiling, {
    provider: "claude-cli",
    model: "claude-sonnet-5-5",
    effort: "low",
  });
});

test("with only local models, qwen is floor and ceiling; llama when qwen is not installed", () => {
  const local = defaultTiers({ localModels: BOTH_LOCAL, connection: "ollama" });
  assert.deepEqual(local.floor, { provider: "ollama", model: "qwen3.5:9b" });
  assert.deepEqual(local.ceiling, { provider: "ollama", model: "qwen3.5:9b" });
  const llama = defaultTiers({ localModels: ["llama3.1:8b"], connection: "ollama" });
  assert.deepEqual([llama.floor.model, llama.ceiling.model], ["llama3.1:8b", "llama3.1:8b"]);
  // One model is both tiers; none means no tiers.
  const one = defaultTiers({ localModels: ["mistral:7b"], connection: "ollama" });
  assert.equal(one.floor.model, "mistral:7b");
  assert.equal(one.ceiling.model, "mistral:7b");
  assert.deepEqual(defaultTiers({ localModels: [], connection: "ollama" }), {
    allowPlanFacts: false,
    floor: null,
    ceiling: null,
  });
});

test("an API key's chosen model is the ceiling, with a local floor when there is one", () => {
  const api = defaultTiers({ localModels: BOTH_LOCAL, connection: "openai", model: "gpt-6-luna" });
  assert.deepEqual(api.floor, { provider: "ollama", model: "qwen3.5:9b" });
  assert.deepEqual(api.ceiling, { provider: "openai", model: "gpt-6-luna" });
  const only = defaultTiers({ localModels: [], connection: "deepseek" });
  assert.deepEqual(only.floor, only.ceiling);
});

test("a plan floor needs a ceiling from the same wallet; a local floor takes any", () => {
  const luna = { provider: "codex-cli", model: "gpt-6-luna", effort: "low" };
  const sonnet = { provider: "claude-cli", model: "claude-sonnet-5-5", effort: "medium" };
  const local = { provider: "ollama", model: "qwen3.5:9b" };
  assert.equal(tierProblem(luna, sonnet), "different_source");
  assert.equal(tierProblem(local, sonnet), null);
  assert.equal(tierProblem(luna, { ...luna, model: "gpt-6.2-sol" }), null);
  assert.throws(() => checkTiers({ floor: luna, ceiling: sonnet }), /同一会员/u);
  assert.throws(() => checkTiers({ floor: luna }), /基础模型和高级模型/u);
  assert.throws(
    () => checkTiers({ floor: luna, ceiling: { ...luna, effort: "max!" } }),
    /基础模型和高级模型/u,
  );
  assert.deepEqual(checkTiers({ floor: local, ceiling: sonnet, allowPlanFacts: true }), {
    floor: local,
    ceiling: sonnet,
    allowPlanFacts: true,
  });
});

test("a saved pair that no longer fits falls back to the defaults, keeping the privacy choice", () => {
  const defaults = defaultTiers({ localModels: BOTH_LOCAL, connection: "codex-cli" });
  const broken = normalizeTiers(
    {
      floor: { provider: "codex-cli", model: "gpt-6-luna" },
      ceiling: { provider: "claude-cli", model: "claude-sonnet-5-5" },
      allowPlanFacts: true,
    },
    defaults,
  );
  assert.equal(broken.custom, false);
  assert.deepEqual(broken.floor, defaults.floor);
  assert.equal(broken.allowPlanFacts, true);
  // A connection the deployment does not offer is not kept.
  const notOffered = normalizeTiers(
    {
      floor: { provider: "ollama", model: "qwen3.5:9b" },
      ceiling: { provider: "codex-cli", model: "gpt-6.2-sol" },
    },
    defaults,
    { offered: ["ollama", "openai"] },
  );
  assert.equal(notOffered.custom, false);
  assert.equal(tierLabel(defaults.floor), "Codex · gpt-6-luna · low");
  assert.equal(tierLabel(defaults.ceiling), "Codex · gpt-6.1-sol · low");
});

test("one escalation per question, four per application, and the next question is on the floor", () => {
  const state = createEscalationState();
  const limits = { perQuestion: 1, perApplication: 4 };
  assert.equal(tierFor(state, { questionKey: "q1" }), "floor");
  const first = beginEscalation(
    state,
    { questionKey: "q1", why: escalationWhyForCheck("propose_answer") },
    limits,
  );
  assert.equal(first.ok, true);
  assert.equal(tierFor(state, { questionKey: "q1" }), "ceiling");
  assert.equal(tierFor(state, { questionKey: "q2" }), "floor");
  finishEscalation(state, { questionKey: "q1" });
  assert.equal(tierFor(state, { questionKey: "q1" }), "floor");
  // The same question cannot go up twice.
  assert.equal(
    beginEscalation(state, { questionKey: "q1", why: "agent_asked" }, limits).reason,
    "question_used",
  );
  for (const key of ["q2", "q3", "q4"]) {
    assert.equal(beginEscalation(state, { questionKey: key, why: "agent_asked" }, limits).ok, true);
    finishEscalation(state, { questionKey: key });
  }
  assert.equal(canEscalate(state, "q5", limits).reason, "application_used");
  assert.equal(
    canEscalate(createEscalationState(), "q", { ceilingAvailable: false }).reason,
    "ceiling_unavailable",
  );
  // Each escalation is recorded with its reason, and later whether the answer was kept.
  recordEscalationResult(state, "q1", true);
  assert.deepEqual(state.log[0], {
    questionKey: "q1",
    why: "check_failed:propose_answer",
    tier: "ceiling",
    scope: "question",
    pageKey: null,
    passed: true,
  });
  assert.throws(() => beginEscalation(state, { questionKey: "x", why: "felt like it" }), /reason/u);
  // Only the program's own checks escalate.
  assert.equal(escalationWhyForCheck("identify_question"), "check_failed:identify_question");
  assert.equal(escalationWhyForCheck("fill"), null);
});

test("a page-scoped escalation holds for that page; Codex escalations wait for one page batch", () => {
  const state = createEscalationState();
  beginEscalation(state, { questionKey: "q1", why: "agent_asked", scope: "page", pageKey: "p1" });
  assert.equal(tierFor(state, { questionKey: "q9", pageKey: "p1" }), "ceiling");
  assert.equal(tierFor(state, { questionKey: "q9", pageKey: "p2" }), "floor");
  finishEscalation(state, { pageKey: "p1" });
  assert.equal(tierFor(state, { pageKey: "p1" }), "floor");
  const codex = createEscalationState();
  beginEscalation(codex, { questionKey: "a", why: "agent_asked", pageKey: "p1", batch: true });
  beginEscalation(codex, { questionKey: "b", why: "agent_asked", pageKey: "p1", batch: true });
  beginEscalation(codex, { questionKey: "c", why: "agent_asked", pageKey: "p2", batch: true });
  // Queued escalations do not switch the floor's current question.
  assert.equal(tierFor(codex, { questionKey: "a", pageKey: "p1" }), "floor");
  assert.deepEqual(takePageBatch(codex, "p1"), ["a", "b"]);
  assert.deepEqual(takePageBatch(codex, "p1"), []);
  assert.deepEqual(takePageBatch(codex, "p2"), ["c"]);
});

test("local model advice by graphics memory, and none when it cannot be read", () => {
  assert.deepEqual(recommendLocal({ vramGb: 8 }).models, ["qwen3.5:9b", "llama3.1:8b"]);
  assert.equal(recommendLocal({ vramGb: 4 }).size, "3b");
  assert.equal(recommendLocal({ vramGb: 2 }).size, "none");
  assert.equal(recommendLocal({}), null);
});

test("contact details are cut out; years and dates stay", () => {
  const text =
    "Mei Tan, mei.tan@example.com, +65 9123 4567, NRIC S1234567D. Staff nurse 2019-2024, started 2024-03-01, 3 wards.";
  const out = redactContacts(text, ["Mei Tan"]);
  assert.doesNotMatch(out, /example\.com|9123|S1234567D|Mei Tan/u);
  assert.match(out, /2019-2024/u);
  assert.match(out, /2024-03-01/u);
  assert.match(out, /3 wards/u);
});

function gateSetup(tiers) {
  const clock = () => new Date("2026-11-22T10:00:00+08:00");
  const wallets = createWallets({ repository: memoryRepository(), clock });
  const budget = createAiBudget({ repository: memoryRepository(), clock, wallets });
  const seen = [];
  const models = createAgentModels({
    budget,
    wallets,
    getTiers: async () => tiers,
    clientFor: async (tier) => ({
      complete: async ({ system, prompt }) => {
        seen.push({ provider: tier.provider, text: `${system}\n${prompt}` });
        return { text: "{}", usage: { inputTokens: 10, outputTokens: 2 }, costUsd: 0.001 };
      },
    }),
    clock: () => clock().getTime(),
  });
  return { models, seen, wallets };
}

const PROMPT =
  "Resume line r2: Staff nurse, Ward 5, 2019-2024. Contact: mei.tan@example.com, 9123 4567.";

test("plan models never see the person's facts unless allowed, and never contact details", async () => {
  const tiers = {
    floor: { provider: "ollama", model: "qwen3.5:9b" },
    ceiling: { provider: "claude-cli", model: "claude-sonnet-5-5", effort: "medium" },
    allowPlanFacts: false,
  };
  const closed = gateSetup(tiers);
  await assert.rejects(
    closed.models.ask({ tier: "ceiling", system: "s", prompt: PROMPT, personal: true }),
    (error) => error.code === "ai_private_facts",
  );
  assert.equal(closed.seen.length, 0);
  assert.deepEqual(await closed.models.available("ceiling", { personal: true }), {
    ok: false,
    reason: "private_facts",
  });
  // Work without personal facts goes up, with contact details cut out all the same.
  await closed.models.ask({ tier: "ceiling", system: "s", prompt: PROMPT });
  assert.doesNotMatch(closed.seen[0].text, /example\.com|9123 4567/u);
  // The local floor sees the text as it is.
  await closed.models.ask({ tier: "floor", system: "s", prompt: PROMPT, personal: true });
  assert.match(closed.seen[1].text, /mei\.tan@example\.com/u);
  // Allowed: the facts go, contact details still do not.
  const open = gateSetup({ ...tiers, allowPlanFacts: true });
  await open.models.ask({
    tier: "ceiling",
    system: "s",
    prompt: PROMPT,
    personal: true,
    privateValues: ["Ward 5"],
  });
  assert.match(open.seen[0].text, /Staff nurse/u);
  assert.doesNotMatch(open.seen[0].text, /example\.com|9123 4567|Ward 5/u);
});

test("after 'continue with the floor only' the ceiling is not called again this run", async () => {
  const tiers = {
    floor: { provider: "ollama", model: "qwen3.5:9b" },
    ceiling: { provider: "codex-cli", model: "gpt-6.2-sol", effort: "medium" },
    allowPlanFacts: false,
  };
  const { models, seen, wallets } = gateSetup(tiers);
  await wallets.quotaError("codex-plan");
  await wallets.resume("codex-plan", { floorOnly: true });
  await assert.rejects(
    models.ask({ tier: "ceiling", system: "s", prompt: "p" }),
    (error) => error.code === "wallet_paused" && error.pauseReason === "floor_only",
  );
  assert.deepEqual(await models.available("ceiling"), { ok: false, reason: "floor_only" });
  await models.ask({ tier: "floor", system: "s", prompt: "p" });
  assert.deepEqual(
    seen.map((entry) => entry.provider),
    ["ollama"],
  );
});

test("contact details written full-width, and the person's name with or without accents, are cut out", () => {
  const text =
    "电话：１３８００１３８０００，邮箱：ａｄａ＠ｅｘａｍｐｌｅ．ｃｏｍ。Referee: Jose Tan, then JOSÉ TAN again. Café latte stays.";
  const out = redactContacts(text, ["José Tan"]);
  assert.doesNotMatch(out, /1380013|１３８００/u, "full-width phone");
  assert.doesNotMatch(out, /ada@|ａｄａ/u, "full-width e-mail");
  assert.doesNotMatch(out, /jos[eé] tan/iu, "the name without and with its accent");
  assert.match(out, /\[电话\]/u);
  assert.match(out, /\[邮箱\]/u);
  assert.match(out, /Café latte stays/u, "other accented words are kept as they were");
});

test("only contact details are cut: option labels, dates and pay ranges reach the model as written", () => {
  const kept = [
    "options: 1) ３年以上 | 2) ＭＢＡ | 3) Ｃ＋＋",
    "Café staff",
    "月薪 ８０００－１２０００元",
    "薪资 8000-12000元/月",
    "2019.09-2023.06 某某大学",
    "入职日期 20240115",
    "2019-2023",
  ];
  for (const text of kept) assert.equal(redactContacts(text, []), text, text);
  for (const text of [
    "Phone 138–0013–8000",
    "Tel 138/0013/8000",
    "Tel 𝟏𝟑𝟖𝟎𝟎𝟏𝟑𝟖𝟎𝟎𝟎",
    "电话 ١٣٨٠٠١٣٨٠٠٠",
  ])
    assert.match(redactContacts(text, []), /\[电话\]$/u, text);
  assert.equal(
    redactContacts("我住在北京市朝阳区建国路88号附近", ["北京市朝阳区建国路88号"]),
    "我住在[已隐去]附近",
  );
  assert.equal(redactContacts("Singapore208787", ["208787"]), "Singapore[已隐去]");
  assert.equal(
    redactContacts("Annual leave", ["Ann"]),
    "Annual leave",
    "a name inside a word stays",
  );
});
