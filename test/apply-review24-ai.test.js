import test from "node:test";
import assert from "node:assert/strict";
import { createAiBudget } from "../src/ai/budget.js";
import { createScreeningProvider } from "../src/ai/screening-provider.js";
import { createAiManager } from "../src/ai/manager.js";
import {
  explainQuestionsWithModel,
  explanationInput,
  parseExplanations,
  createQuestionExplanationCache,
} from "../src/ai/explain-question.js";
import { field, temporaryRoot } from "./apply-fixtures.js";

const response = (q) => ({
  id: q.id,
  explanation_zh: "请按实际情况回答。",
  options_guidance:
    q.options.length > 30
      ? []
      : q.options.map((option) => ({ option, guidance_zh: "符合时选择。" })),
  polarity_note_zh: null,
  kind_guess: "Fact",
  suggested_common_id: null,
  confidence: 0,
});
const fakeBudget = () => ({
  startSearch: () => ({}),
  reserve: async () => ({}),
  settle: async () => {},
  recordFailure: async () => {},
});

test("#10 output allowance grows with options and large lists require explanation only", async () => {
  const caps = [];
  const client = {
    complete: async (input) => {
      caps.push(input.maxOutputTokens);
      const qs = JSON.parse(input.prompt.split("\nPrevious")[0]).questions;
      return { text: JSON.stringify({ questions: qs.map(response) }) };
    },
  };
  for (const count of [2, 30, 195]) {
    const result = await explainQuestionsWithModel({
      questions: [
        field("Nationality", { options: Array.from({ length: count }, (_, i) => `Country ${i}`) }),
        field("Question", { options: ["Yes", "No"] }),
      ],
      client,
      budget: fakeBudget(),
      providerId: "fake",
    });
    assert.equal(result.explanations.length, 2);
    assert.equal(result.explanations[0].options_guidance.length, count > 30 ? 0 : count);
  }
  assert.ok(caps[1] > caps[0]);
  assert.ok(caps[2] < caps[1]);
  await explainQuestionsWithModel({
    questions: [field("Name")],
    client,
    budget: fakeBudget(),
    providerId: "fake",
    outputTokenFloor: 4000,
  });
  assert.equal(caps.at(-1), 4000);
});

test("#10 malformed rows are isolated and valid rows survive failed repair in cache", async () => {
  const cache = createQuestionExplanationCache();
  let calls = 0;
  const questions = [field("School"), field("Degree")];
  const result = await explainQuestionsWithModel({
    questions,
    cache,
    providerId: "fake",
    budget: fakeBudget(),
    client: {
      complete: async (input) => {
        calls++;
        const qs = JSON.parse(input.prompt.split("\nPrevious")[0]).questions;
        if (calls === 2) return { text: "malformed response" };
        return {
          text: JSON.stringify({
            questions: [response(qs[0]), { ...response(qs[1]), explanation_zh: "" }],
          }),
        };
      },
    },
  });
  assert.equal(result.explanations.length, 1);
  assert.equal(calls, 2);
  const cached = await explainQuestionsWithModel({
    questions: [questions[0]],
    cache,
    getClient: () => {
      throw Error("must not get client");
    },
    budget: fakeBudget(),
  });
  assert.equal(cached.usage.calls, 0);
});

test("#30 null polarity notes and case-insensitive kinds parse without repair", () => {
  const q = explanationInput(field("School"));
  const parsed = parseExplanations(
    `Here is JSON: \x60\x60\x60json\n${JSON.stringify([response(q)])}\n\x60\x60\x60`,
    [q],
  );
  assert.equal(parsed[0].kind_guess, "fact");
  assert.equal(parsed[0].polarity_note_zh, "");
});

test("#32 cached explanations bypass client creation and the stop switch at provider and manager", async (t) => {
  let saved = {},
    clients = 0,
    calls = 0;
  const budget = createAiBudget({
    repository: {
      load: async () => saved,
      save: async (x) => {
        saved = x;
      },
    },
  });
  const client = {
    complete: async (input) => {
      calls++;
      return {
        text: JSON.stringify({ questions: JSON.parse(input.prompt).questions.map(response) }),
      };
    },
  };
  const provider = createScreeningProvider({
    id: "fake",
    budget,
    searchTools: [],
    checkStatus: async () => ({}),
    getClient: () => {
      clients++;
      if (clients > 1) throw Error("signed out");
      return client;
    },
  });
  await provider.explainQuestions({ questions: [field("School")] });
  await budget.stop();
  assert.equal(
    (await provider.explainQuestions({ questions: [field("School")] })).explanations.length,
    1,
  );
  assert.equal(clients, 1);
  assert.equal(calls, 1);
  const manager = createAiManager({
    dataRoot: await temporaryRoot(t),
    searchTools: [],
    ollama: {
      name: "Fake",
      completionClient: () => client,
      status: async () => ({ installed: true, authenticated: true, compatible: true }),
    },
  });
  await manager.provider.explainQuestions({ questions: [field("School")] });
  await manager.stop();
  assert.equal(
    (await manager.provider.explainQuestions({ questions: [field("School")] })).usage.calls,
    0,
  );
  await assert.rejects(manager.provider.explainQuestions({ questions: [field("New question")] }), {
    code: "ai_stopped",
  });
});

test("#35 explanation payload redacts page contacts, IDs, declaration names and profile pickers", async () => {
  const captures = [];
  await explainQuestionsWithModel({
    questions: [
      field("Which email should the employer use to contact you?", {
        options: ["jane.tan.rn@example.com", "jtan@example.org"],
      }),
      field("Resume", { options: ["Jane_Tan_Staff_Nurse_CV_2026.pdf", "Upload a new resume"] }),
      field("Full name", { context: "Staff Nurse, Example General Hospital (2019-2024)" }),
      field("I, Jane Tan Wei Ling (S1234567D), declare this is correct"),
      field("Confirm private sentinel", { options: ["Private Applicant Name"] }),
    ],
    privateValues: ["Private Applicant Name"],
    budget: fakeBudget(),
    client: {
      complete: async (input) => {
        captures.push(input);
        return {
          text: JSON.stringify({ questions: JSON.parse(input.prompt).questions.map(response) }),
        };
      },
    },
  });
  assert.doesNotMatch(
    captures[0].prompt,
    /jane\.tan|jtan@|Jane_Tan|Example General Hospital|Jane Tan|S1234567D|Private Applicant Name/u,
  );
});
