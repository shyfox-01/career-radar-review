import test from "node:test";
import assert from "node:assert/strict";
import {
  explainQuestionsWithModel,
  explanationInput,
  parseExplanations,
  createQuestionExplanationCache,
} from "../src/ai/explain-question.js";
import { createAiBudget } from "../src/ai/budget.js";
import { createAiManager } from "../src/ai/manager.js";
import { createScreeningProvider } from "../src/ai/screening-provider.js";
import { field, temporaryRoot } from "./apply-fixtures.js";

function budgetFake() {
  const log = [];
  return {
    log,
    startSearch: () => ({}),
    reserve: async (_, input) => {
      log.push(["reserve", input]);
      return {};
    },
    settle: async (_, usage) => {
      log.push(["settle", usage]);
    },
    recordFailure: async (...args) => {
      log.push(["failure", ...args]);
    },
  };
}
function response(q) {
  return {
    id: q.id,
    explanation_zh: "它在问你是否需要雇主办理工作准证。请按自己的实际情况选择。",
    options_guidance: q.options.map((option) => ({
      option,
      guidance_zh: `${option}：符合这个选项描述时选择。`,
    })),
    polarity_note_zh: "注意：无需担保的问法与需要担保相反。",
    kind_guess: "fact",
    suggested_common_id: "needs_sponsorship",
    confidence: 0.8,
  };
}
const clientFake = (capture = []) => ({
  model: "synthetic-model",
  async complete(input) {
    capture.push(input);
    const batch = JSON.parse(input.prompt.split("\nPrevious response")[0]).questions;
    return {
      text: JSON.stringify({ questions: batch.map(response) }),
      usage: { inputTokens: 100, outputTokens: 200 },
    };
  },
});

test("explanations batch unique questions, whitelist input, reserve settle and never send answers or resumes", async () => {
  const calls = [],
    budget = budgetFake();
  const q = field("Can you work without sponsorship?", {
    type: "radio",
    options: ["Yes", "No"],
    value: "PRIVATE_SENTINEL",
    resume: "RESUME_SENTINEL",
    context: "Work permission",
  });
  const result = await explainQuestionsWithModel({
    questions: [q, q, field("School")],
    client: clientFake(calls),
    budget,
    providerId: "fake",
  });
  assert.equal(calls.length, 1);
  assert.equal(result.explanations.length, 2);
  assert.deepEqual(
    budget.log.map(([kind]) => kind),
    ["reserve", "settle"],
  );
  assert.ok(budget.log[0][1].estimatedTokens > 0);
  assert.ok(calls[0].schema);
  assert.doesNotMatch(JSON.stringify(calls), /PRIVATE_SENTINEL|RESUME_SENTINEL/u);
  assert.ok(result.explanations.every((e) => e.advisoryOnly && e.value === undefined));
  assert.equal(result.usage.calls, 1);
});

test("explanation parser accepts prose fences arrays and option maps but requires complete ids and options", () => {
  const q = explanationInput(field("Sponsorship", { type: "select", options: ["Yes", "No"] }));
  const row = response(q);
  row.options_guidance = { Yes: "需要时选它", No: "不需要时选它" };
  row.confidence = "0.7";
  const parsed = parseExplanations(
    `Here is JSON:\n\x60\x60\x60json\n${JSON.stringify({ questions: [row] })}\n\x60\x60\x60`,
    [q],
  );
  assert.equal(parsed[0].confidence, 0.7);
  assert.equal(parseExplanations(JSON.stringify([row]), [q]).length, 1);
  assert.throws(() =>
    parseExplanations(JSON.stringify({ questions: [{ ...row, id: "wrong" }] }), [q]),
  );
  assert.throws(() =>
    parseExplanations(JSON.stringify({ questions: [{ ...row, options_guidance: [] }] }), [q]),
  );
  assert.throws(() => parseExplanations(JSON.stringify({ questions: [row, row] }), [q]));
  const unknown = parseExplanations(
    JSON.stringify([{ ...row, suggested_common_id: "invented", confidence: 100 }]),
    [q],
  )[0];
  assert.equal(unknown.suggested_common_id, null);
  assert.equal(unknown.confidence, 0);
});

test("AI retries bad or truncated output once and settles every response; transport errors are not retried", async () => {
  const calls = [],
    good = clientFake(calls),
    budget = budgetFake();
  let attempts = 0;
  const client = {
    async complete(input) {
      attempts += 1;
      if (attempts === 1)
        return { text: "bad", truncated: true, usage: { inputTokens: 2, outputTokens: 1 } };
      return good.complete(input);
    },
  };
  const result = await explainQuestionsWithModel({
    questions: [field("School")],
    client,
    budget,
    providerId: "fake",
  });
  assert.equal(attempts, 2);
  assert.equal(result.usage.calls, 2);
  assert.equal(budget.log.filter(([kind]) => kind === "settle").length, 2);
  assert.match(calls[0].prompt, /Previous response/u);
  let badCalls = 0;
  await assert.rejects(
    explainQuestionsWithModel({
      questions: [field("School")],
      client: {
        complete: async () => {
          badCalls += 1;
          return { text: "bad" };
        },
      },
      budget,
      providerId: "fake",
    }),
  );
  assert.equal(badCalls, 2);
  let failedCalls = 0;
  await assert.rejects(
    explainQuestionsWithModel({
      questions: [field("School")],
      client: {
        complete: async () => {
          failedCalls += 1;
          throw new Error("synthetic transport error");
        },
      },
      budget,
      providerId: "fake",
    }),
  );
  assert.equal(failedCalls, 1);
});

test("question explanation cache persists, coalesces concurrent duplicates, and separates context and options", async (t) => {
  const root = await temporaryRoot(t),
    calls = [],
    budget = budgetFake(),
    client = clientFake(calls);
  const questions = [field("School")];
  const invoke = (cache, batch = questions) =>
    explainQuestionsWithModel({ questions: batch, client, budget, providerId: "fake", cache });
  await Promise.all([
    invoke(createQuestionExplanationCache(root)),
    invoke(createQuestionExplanationCache(root)),
  ]);
  assert.equal(calls.length, 1);
  assert.equal((await invoke(createQuestionExplanationCache(root))).usage.calls, 0);
  await invoke(createQuestionExplanationCache(root), [
    field("School", { context: "Postgraduate education" }),
  ]);
  await invoke(createQuestionExplanationCache(root), [field("School", { options: ["Example"] })]);
  assert.equal(calls.length, 3);
  assert.equal((await invoke(createQuestionExplanationCache(root), [])).explanations.length, 0);
});

test("real budget stop and reservation limits prevent explanation client calls", async () => {
  let saved = {};
  const budget = createAiBudget({
    repository: {
      load: async () => saved,
      save: async (value) => {
        saved = structuredClone(value);
      },
    },
  });
  const calls = [];
  await budget.stop();
  await assert.rejects(
    explainQuestionsWithModel({
      questions: [field("School")],
      client: clientFake(calls),
      budget,
      providerId: "fake",
    }),
    { code: "ai_stopped" },
  );
  assert.equal(calls.length, 0);
  await budget.resume();
  budget.setLimits({ perSearchCalls: 0 });
  await assert.rejects(
    explainQuestionsWithModel({
      questions: [field("School")],
      client: clientFake(calls),
      budget,
      providerId: "fake",
    }),
    { code: "ai_limit_reached" },
  );
  assert.equal(calls.length, 0);
});

test("screening provider and manager expose explanations capability and manager uses local cache", async (t) => {
  const calls = [],
    provider = createScreeningProvider({
      id: "fake",
      name: "Fake",
      mode: "local",
      budget: budgetFake(),
      getClient: () => clientFake(calls),
      checkStatus: async () => ({ installed: true, authenticated: true }),
      searchTools: [],
    });
  assert.equal(provider.capabilities().explainsQuestions, true);
  await provider.explainQuestions({ questions: [field("School")] });
  assert.equal(calls.length, 1);
  const root = await temporaryRoot(t),
    managerCalls = [];
  const manager = createAiManager({
    dataRoot: root,
    ollama: {
      name: "Fake",
      completionClient: () => clientFake(managerCalls),
      status: async () => ({ installed: true, authenticated: true, compatible: true }),
    },
    searchTools: [],
  });
  assert.equal((await manager.provider.status()).capabilities.explainsQuestions, true);
  await manager.provider.explainQuestions({ questions: [field("School")] });
  await manager.provider.explainQuestions({ questions: [field("School")] });
  assert.equal(managerCalls.length, 1);
  await manager.stop();
  await assert.rejects(manager.provider.explainQuestions({ questions: [field("Name")] }), {
    code: "ai_stopped",
  });
});
