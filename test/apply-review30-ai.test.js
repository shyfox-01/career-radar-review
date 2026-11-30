import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { writeFile } from "node:fs/promises";
import {
  createQuestionExplanationCache,
  explainQuestionsWithModel,
} from "../src/ai/explain-question.js";
import { createPendingExplanations } from "../src/apply/pending-explanations.js";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { createAiBudget } from "../src/ai/budget.js";
import { createDesktopApplyController } from "../src/desktop/apply-controller.js";
import { createApplyStore } from "../src/apply/storage.js";
import { createApplication } from "../src/apply/application.js";
import { hashResumeFile } from "../src/desktop/apply-sessions.js";
import { field, temporaryRoot } from "./apply-fixtures.js";

const flush = () => new Promise((resolve) => setImmediate(resolve));
const makeState = (questions = ["School"]) => ({
  todo: questions.map((q) => ({ type: "question", field: field(q) })),
});
const budgetFake = () => ({
  startSearch: () => ({}),
  reserve: async () => ({}),
  settle: async () => {},
  recordFailure: async () => {},
});
// The model calls in these tests never return; the actions must finish anyway. The bound only
// tells "finished" from "waits for the model forever": alone they take about 200 ms, and a full
// parallel test run can make that several times longer.
async function promptly(action) {
  let timer;
  try {
    return await Promise.race([
      action,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Blocked by unfinished model")), 3000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test("R30 unfinished explanation does not lock shared cache or runner state/answer/approval/withdrawal", async (t) => {
  const root = await temporaryRoot(t);
  const cache = createQuestionExplanationCache(root);
  let entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  void explainQuestionsWithModel({
    questions: [field("School")],
    cache,
    budget: budgetFake(),
    providerId: "fake",
    client: {
      complete: () => {
        entered();
        return new Promise(() => {});
      },
    },
  });
  await started;
  const reader = createQuestionExplanationCache(root);
  await promptly(reader.load());
  let saved = initialApplyState();
  const runner = createApplyRunner({
    repository: { load: async () => saved, update: async (fn) => (saved = await fn(saved)) },
    getExplanations: async () => Object.values((await reader.load()).entries),
    hashResume: async () => "a".repeat(64),
  });
  await promptly(runner.state());
  await promptly(assert.rejects(runner.answer("missing", {}), /Stale pending item/u));
  await promptly(assert.rejects(runner.approve(["missing"]), /Unknown application/u));
  await promptly(assert.rejects(runner.withdraw("missing"), /Unknown application/u));
  await promptly(runner.shutdown());
});

test("R30 scheduler stops the same failed batch after three attempts and manual retry reopens it", async () => {
  let time = 0;
  let calls = 0;
  const scheduler = createPendingExplanations({
    now: () => time,
    explain: async () => {
      calls++;
      throw new Error("offline");
    },
  });
  scheduler.decorate(makeState());
  await flush();
  time = 59_999;
  scheduler.decorate(makeState());
  await flush();
  assert.equal(calls, 1);
  time = 60_000;
  scheduler.decorate(makeState());
  await flush();
  time = 359_999;
  scheduler.decorate(makeState());
  await flush();
  assert.equal(calls, 2);
  time = 360_000;
  scheduler.decorate(makeState());
  await flush();
  time = 4_000_000;
  const paused = scheduler.decorate(makeState());
  await flush();
  assert.equal(calls, 3);
  assert.equal(paused.explanations.status, "paused");
  scheduler.retry();
  scheduler.decorate(makeState());
  await flush();
  assert.equal(calls, 4);
});

test("R30 new questions restart a stopped explanation batch without poll-driven infinite retries", async () => {
  let time = 0;
  const batches = [];
  const scheduler = createPendingExplanations({
    now: () => time,
    explain: async ({ questions }) => {
      batches.push(questions);
      throw new Error("offline");
    },
  });
  for (time of [0, 60_000, 360_000]) {
    scheduler.decorate(makeState());
    await flush();
  }
  scheduler.decorate(makeState(["School", "Other question"]));
  await flush();
  assert.equal(batches.length, 4);
  assert.equal(batches[3].length, 2);
});

test("R30 low daily quota pauses explanations before obtaining a client; quarter remaining is permitted", async () => {
  let saved = {};
  const budget = createAiBudget({
    repository: {
      load: async () => saved,
      save: async (s) => {
        saved = s;
      },
    },
    limits: { perDayCalls: 4, perDayTokens: 100_000 },
  });
  const allowance = budget.startSearch();
  for (let i = 0; i < 3; i++)
    await budget.reserve(allowance, { providerId: "fake", estimatedTokens: 1 });
  let clients = 0;
  const invoke = () =>
    explainQuestionsWithModel({
      questions: [field("School")],
      budget,
      providerId: "fake",
      getClient: async () => {
        clients++;
        return {
          complete: async () => {
            throw new Error("called");
          },
        };
      },
    });
  await assert.rejects(invoke(), /called/u);
  assert.equal(clients, 1);
  await assert.rejects(invoke(), { code: "ai_explanations_budget_low" });
  assert.equal(clients, 1);
});

test("R30 budget pause survives polls and exposes a Chinese reason for manual retry", async () => {
  let time = 0;
  let calls = 0;
  const scheduler = createPendingExplanations({
    now: () => time,
    explain: async () => {
      calls++;
      throw Object.assign(new Error("low"), { code: "ai_explanations_budget_low" });
    },
  });
  scheduler.decorate(makeState());
  await flush();
  time = 10_000_000;
  const state = scheduler.decorate(makeState());
  await flush();
  assert.equal(calls, 1);
  assert.equal(state.explanations.status, "budget_paused");
  assert.match(state.explanations.message, /额度/u);
});

test("R30 budget pause resets on the local next day and manual retry still checks quota", async () => {
  let time = new Date(2026, 10, 9, 23, 0).getTime();
  let saved = {};
  const budget = createAiBudget({
    clock: () => new Date(time),
    repository: {
      load: async () => saved,
      save: async (value) => {
        saved = value;
      },
    },
    limits: { perDayCalls: 4, perDayTokens: 100_000 },
  });
  for (let i = 0; i < 4; i++)
    await budget.reserve(budget.startSearch(), { providerId: "fake", estimatedTokens: 1 });
  let modelCalls = 0;
  const scheduler = createPendingExplanations({
    now: () => time,
    explain: ({ questions }) =>
      explainQuestionsWithModel({
        questions,
        budget,
        providerId: "fake",
        client: {
          complete: async ({ prompt }) => {
            modelCalls++;
            return {
              text: JSON.stringify({
                questions: JSON.parse(prompt).questions.map((q) => ({
                  id: q.id,
                  explanation_zh: "合成题目说明",
                  options_guidance: [],
                  polarity_note_zh: "",
                  kind_guess: "fact",
                  suggested_common_id: null,
                  confidence: 0,
                })),
              }),
              usage: { inputTokens: 10, outputTokens: 20 },
            };
          },
        },
      }),
  });
  scheduler.decorate(makeState());
  await flush();
  assert.equal(scheduler.decorate(makeState()).explanations.status, "budget_paused");
  scheduler.retry();
  scheduler.decorate(makeState());
  await flush();
  assert.equal(scheduler.decorate(makeState()).explanations.status, "budget_paused");
  assert.equal(modelCalls, 0);
  time = new Date(2026, 10, 10, 0, 1).getTime();
  scheduler.decorate(makeState());
  await flush();
  assert.equal(modelCalls, 1);
  assert.equal(scheduler.decorate(makeState()).todo[0].explanation.explanation_zh, "合成题目说明");
});

test("R30 failed first fifty questions cannot starve unseen questions beyond the batch limit", async () => {
  let time = 0;
  const batches = [];
  const scheduler = createPendingExplanations({
    now: () => time,
    explain: async ({ questions }) => {
      batches.push(questions);
      throw new Error("offline");
    },
  });
  const questions = Array.from({ length: 60 }, (_, i) => `Synthetic question ${i}`);
  for (time of [0, 60_000, 360_000]) {
    scheduler.decorate(makeState(questions));
    await flush();
  }
  assert.equal(batches.length, 3);
  scheduler.decorate(makeState(questions));
  await flush();
  assert.equal(batches.length, 4);
  assert.ok(batches[3].some((q) => q.question === "Synthetic question 59"));
  time += 60_000;
  scheduler.decorate(makeState(questions));
  await flush();
  assert.deepEqual(batches[4], batches[3]);
});

test("R30 stopped AI refuses uncached explanations without starting a local client", async () => {
  const budget = createAiBudget({ repository: { load: async () => ({}), save: async () => {} } });
  await budget.stop();
  let clients = 0;
  await assert.rejects(
    explainQuestionsWithModel({
      questions: [field("School")],
      budget,
      providerId: "fake",
      metered: false,
      getClient: async () => {
        clients++;
        return { complete: async () => ({}) };
      },
    }),
    { code: "ai_stopped" },
  );
  assert.equal(clients, 0);
});

test("R30 desktop queue rejects a URL-less job before changing any application", async (t) => {
  const controller = createDesktopApplyController({ dataRoot: await temporaryRoot(t) });
  controller.bind({
    store: {
      loadWorkspace: async () => ({
        jobs: [
          { id: "one", title: "Analyst", company: "A", url: "https://example.test/job" },
          { id: "two", title: "Analyst", company: "B", url: "  " },
        ],
      }),
    },
  });
  await assert.rejects(controller.queue({ ids: ["one", "two"] }), /Job URL required/u);
  assert.equal((await controller.state()).applications.length, 0);
});

test("R30 desktop queue validates company and HTTP URL before any runner mutation", async (t) => {
  const controller = createDesktopApplyController({ dataRoot: await temporaryRoot(t) });
  for (const job of [
    { id: "bad", company: " ", url: "https://example.test/apply" },
    { id: "bad", company: "B", url: "javascript:alert(1)" },
    { id: "bad", company: "B", url: "not a url" },
  ]) {
    controller.bind({ store: { loadWorkspace: async () => ({ jobs: [job] }) } });
    await assert.rejects(controller.queue({ ids: ["bad"] }), /Job (company|URL)/u);
    assert.equal((await controller.state()).applications.length, 0);
  }
});

test("R30 resume selection returns while seed model never returns", async (t) => {
  const root = await temporaryRoot(t);
  const filename = path.join(root, "resume.pdf");
  await writeFile(filename, "Synthetic resume");
  const controller = createDesktopApplyController({
    dataRoot: root,
    dialog: { showOpenDialog: async () => ({ filePaths: [filename] }) },
  });
  controller.bind({
    store: { loadWorkspace: async () => ({ resume: { redactedPreview: "Synthetic resume" } }) },
    localModel: { seedResume: () => new Promise(() => {}) },
  });
  const result = await promptly(controller.resumeFile());
  assert.equal(result.reviewPending, true);
  assert.equal((await promptly(controller.state())).resumePreparation.status, "pending");
  await promptly(controller.shutdown());
});

test("R30 desktop answers approves and withdraws real records while explanation never returns", async (t) => {
  const root = await temporaryRoot(t);
  const filename = path.join(root, "resume.pdf");
  await writeFile(filename, "Synthetic resume");
  const resume = {
    path: filename,
    filename: "resume.pdf",
    sha256: await hashResumeFile({ path: filename }),
  };
  const state = initialApplyState();
  state.resume = resume;
  state.applications = ["question", "approve", "withdraw"].map((id) => ({
    ...createApplication({
      id,
      org: "Synthetic employer",
      entryUrl: "https://example.test/apply",
      resumeSha256: resume.sha256,
    }),
    state:
      id === "question" ? "waiting_answers" : id === "approve" ? "ready_for_approval" : "queued",
    fields: id === "question" ? [field("Favourite constellation?")] : [],
  }));
  await createApplyStore(path.join(root, "apply"), "runtime.json", initialApplyState()).update(
    () => state,
  );
  let entered;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const cache = createQuestionExplanationCache(root);
  const controller = createDesktopApplyController({ dataRoot: root });
  controller.bind({
    store: { loadWorkspace: async () => ({}) },
    localModel: {
      explainQuestions: ({ questions }) =>
        explainQuestionsWithModel({
          questions,
          cache,
          budget: budgetFake(),
          providerId: "fake",
          client: {
            complete: () => {
              entered();
              return new Promise(() => {});
            },
          },
        }),
    },
  });
  const todo = (await controller.state()).todo.find((item) => item.type === "question");
  assert.ok(todo);
  await started;
  await promptly(controller.answer(todo.id, { value: "Orion" }));
  await promptly(controller.approve(["approve"]));
  await promptly(controller.withdraw("withdraw"));
  const apps = (await promptly(controller.state())).applications;
  assert.equal(apps.find((app) => app.id === "question").state, "filling");
  assert.equal(apps.find((app) => app.id === "approve").state, "approved");
  assert.equal(apps.find((app) => app.id === "withdraw").state, "withdrawn");
  await promptly(controller.shutdown());
});
