import test from "node:test";
import assert from "node:assert/strict";
import {
  APPLY_STATES,
  APPLY_REASONS,
  statusText,
  reasonText,
  sortedTodos,
  approvalIds,
  factGroup,
  scopeText,
  RUNTIME_STEPS,
  issueText,
  siteLabel,
  systemOf,
  canSelfApply,
  stateLabel,
  selfApplyText,
} from "../public/apply-view.js";
import { demoApplyState, demoAnswerBank } from "../src/apply/demo.js";
import { createPendingExplanations } from "../src/apply/pending-explanations.js";
import { explanationInput } from "../src/ai/explain-question.js";
import { createCareerRadarServer } from "../src/server.js";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { temporaryRoot } from "./apply-fixtures.js";
import { readdir } from "node:fs/promises";
import { COMMON_QUESTIONS } from "../src/apply/common-questions.js";

test("R30 every common question has a Chinese category label without replacing original phrasings", () => {
  for (const category of COMMON_QUESTIONS) {
    assert.match(category.labelZh, /[\u3400-\u9fff]/u, category.id);
    assert.ok(category.phrasings.length > 0);
  }
  const salary = COMMON_QUESTIONS.find((category) => category.id === "expected_salary");
  assert.equal(salary.labelZh, "期望薪资");
  assert.ok(salary.phrasings.some((p) => p.text === "Expected monthly salary"));
});

test("R28 Chinese states reasons sorting and approval selection never expose fallback codes", () => {
  for (const state of Object.keys(APPLY_STATES))
    assert.match(statusText({ state }), /[\u3400-\u9fff]/u);
  for (const reason of Object.keys(APPLY_REASONS))
    assert.match(reasonText(reason), /[\u3400-\u9fff]/u);
  assert.equal(statusText({ state: "future_code" }), "等待检查");
  assert.equal(reasonText("future_code"), "详情见申请窗口");
  const todos = demoApplyState().todo.reverse();
  // The login batch sits at the very top of the page, above the resume check.
  assert.equal(sortedTodos(todos)[0].type, "login_batch");
  assert.equal(sortedTodos(todos)[1].type, "resume_review");
  assert.equal(sortedTodos(todos).at(-1).type, "approval");
  const approved = todos.find((t) => t.type === "approval").members[0].applicationId;
  assert.deepEqual(approvalIds(todos, new Set([approved, "stale"])), [approved]);
  assert.deepEqual(
    new Set(demoAnswerBank().facts.map(factGroup)),
    new Set(["基本信息", "联系方式", "学历", "经历", "工作准证", "可开始日期", "薪资", "其他"]),
  );
  assert.equal(
    scopeText({ scope: "global", market: "SG", applicationType: "internship" }),
    "新加坡 · 实习",
  );
});

test("runtime steps, login reasons and site labels are plain Chinese without codes", () => {
  for (const label of Object.values(RUNTIME_STEPS)) assert.match(label, /^[㐀-鿿]+$/u);
  assert.match(reasonText("login_skipped"), /跳过/u);
  assert.equal(
    issueText({ runtimeIssue: "runtime_unavailable", runtimeStep: { name: "fill_field" } }),
    "申请窗口暂时不可用（填写表单时出错）",
  );
  // An unknown step is left out, never shown raw.
  assert.equal(
    issueText({ runtimeIssue: "runtime_unavailable", runtimeStep: { name: "future_step" } }),
    "申请窗口暂时不可用",
  );
  assert.equal(issueText({ reason: "later" }), "稍后登录");
  assert.equal(siteLabel(["积家", "朗格"], "workday"), "积家、朗格 Workday");
  assert.equal(siteLabel(["晨光公司"], null), "晨光公司");
  assert.equal(systemOf("ocbc.wd102.myworkdayjobs.com:ocbc"), "workday");
  assert.equal(systemOf("careers.example.com"), null);
});

test("A-13 自己去投 labels: who may use it, what was filled, and the person's own submission", () => {
  assert.equal(canSelfApply({ state: "blocked", reason: "needs_adapter" }), true);
  assert.equal(canSelfApply({ state: "failed" }), true);
  assert.equal(canSelfApply({ state: "waiting_answers", reason: "manual_page" }), true);
  assert.equal(canSelfApply({ state: "waiting_answers", reason: "questions" }), false);
  assert.equal(canSelfApply({ state: "filling" }), false);
  assert.equal(canSelfApply({ state: "blocked", selfApply: { status: "open" } }), false);
  assert.equal(selfApplyText({ status: "open", filled: 9 }), "已代填 9 项");
  assert.equal(selfApplyText({ status: "open", filled: 0 }), "没有可代填的项，请自行填写");
  assert.match(selfApplyText({ status: "open", linkedin: true }), /LinkedIn 职位页.*自行申请/u);
  assert.match(selfApplyText({ status: "login" }), /先登录/u);
  assert.equal(stateLabel({ state: "submitted", reason: "self_applied" }), "已投递（手动）");
  assert.equal(stateLabel({ state: "submitted" }), "已提交");
  assert.match(reasonText("self_applied"), /手动投递/u);
  assert.ok(sortedTodos([{ type: "approval" }, { type: "self_apply" }])[0].type === "self_apply");
});

const flush = () => new Promise((resolve) => setImmediate(resolve));
test("R28 explanation batches coalesce polls cache successes and back off failures", async () => {
  let calls = 0,
    clock = 0,
    finish;
  const scheduler = createPendingExplanations({
    now: () => clock,
    retryMs: 60000,
    explain: async ({ questions }) => {
      calls++;
      return new Promise((resolve) => {
        finish = () =>
          resolve({
            explanations: questions.map((f) => ({
              id: explanationInput(f).id,
              explanation_zh: "说明",
            })),
          });
      });
    },
  });
  const make = () => ({
    todo: demoApplyState()
      .todo.filter((t) => t.type === "question")
      .map((t) => ({ ...t, explanation: null })),
  });
  scheduler.decorate(make());
  scheduler.decorate(make());
  await flush();
  assert.equal(calls, 1);
  finish();
  await flush();
  const cached = scheduler.decorate(make());
  assert.ok(cached.todo.every((t) => t.explanation.explanation_zh === "说明"));
  assert.equal(calls, 1);
  let failures = 0;
  const failing = createPendingExplanations({
    now: () => clock,
    explain: async () => {
      failures++;
      throw new Error("offline");
    },
  });
  failing.decorate(make());
  await flush();
  assert.ok(failing.decorate(make()).todo.every((t) => t.explanationStatus === "unavailable"));
  await flush();
  assert.equal(failures, 1);
  clock = 60001;
  failing.decorate(make());
  await flush();
  assert.equal(failures, 2);
});

test("R28 demo HTTP never creates workspace data and all apply actions stay in memory", async (t) => {
  const root = await temporaryRoot(t);
  const server = createCareerRadarServer({
    dataRoot: root,
    applyDemo: true,
    localModelProvider: null,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  const call = async (path, body, method = "POST") =>
    (
      await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
        method: body === undefined ? "GET" : method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    ).json();
  const state = await call("/api/apply/state");
  assert.deepEqual(
    new Set(state.applications.map((a) => a.state)),
    new Set(Object.keys(APPLY_STATES)),
  );
  await call("/api/apply/queue", { ids: ["new"] });
  await call("/api/apply/run", {});
  await call("/api/apply/pause", {});
  await call("/api/apply/resume-file", {});
  await call("/api/apply/todo/question-0", {
    value: "例子",
    applicationIds: [state.todo.find((t) => t.id === "question-0").members[0].applicationId],
  });
  await call("/api/apply/approve", { ids: ["approval-second"] });
  const unknown = state.applications.find((a) => a.state === "submit_unknown");
  await call(`/api/apply/outcome/${encodeURIComponent(unknown.id)}`, { submitted: false });
  await call("/api/apply/answer-bank", { facts: [], deleteIds: ["demo-fact-0"] }, "PUT");
  const blocked = state.applications.find((a) => a.state === "blocked" && !a.selfApply);
  const opened = await call(`/api/apply/self/${encodeURIComponent(blocked.id)}`, {
    action: "open",
  });
  assert.deepEqual([opened.status, opened.filled], ["open", 9]);
  await call(`/api/apply/self/${encodeURIComponent(blocked.id)}`, { action: "submitted" });
  const marked = (await call("/api/apply/state")).applications.find((a) => a.id === blocked.id);
  assert.deepEqual([marked.state, marked.reason], ["submitted", "self_applied"]);
  await call("/api/workspaces/default");
  await call("/api/ai");
  await call("/api/workspaces/default/resume", { text: "must not persist" });
  assert.equal(
    (await call("/api/apply/state")).applications.find((a) => a.id === unknown.id).state,
    "failed",
  );
  assert.equal((await call("/api/apply/answer-bank")).facts.length, 7);
  assert.deepEqual(await readdir(root), []);
});

test("R28 manual outcome does not replay or retry and answer deletion preserves references", async () => {
  let saved = initialApplyState();
  saved.applications = [{ id: "unknown", state: "submit_unknown", events: [], answers: [] }];
  saved.bank = demoAnswerBank();
  let driverCalls = 0;
  const runner = createApplyRunner({
    repository: {
      load: async () => structuredClone(saved),
      update: async (fn) => {
        saved = fn(saved);
      },
    },
    driverFactory: async () => {
      driverCalls++;
      throw new Error("must not open");
    },
  });
  await assert.rejects(runner.showWindow("unknown"), /窗口已关闭/u);
  await runner.recordOutcome("unknown", { submitted: false });
  await runner.run();
  await runner.waitIdle();
  assert.equal(driverCalls, 0);
  assert.equal(saved.applications[0].state, "failed");
  assert.equal(saved.applications[0].userOutcome.submitted, false);
  await runner.putAnswerBank([], ["demo-fact-0"]);
  assert.equal(saved.bank.facts.length, 7);
  assert.equal(saved.bank.references.length, 1);
  await assert.rejects(runner.recordOutcome("unknown", { submitted: true }));
});
