import test from "node:test";
import assert from "node:assert/strict";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { transitionApplication, SELF_APPLIED } from "../src/apply/application.js";
import { putFact } from "../src/apply/answer-bank.js";
import { resumeFingerprint } from "../src/apply/resume-seed.js";
import { sitePlatform } from "../src/apply/todo.js";
import { bankWith, field, AT } from "./apply-fixtures.js";
import { applicationFields } from "../src/apply/reuse.js";
import { resolutionSignature } from "../src/apply/field.js";

// Synthetic sites only; no real page is opened.
const HASH = "a".repeat(64);
const COMPANY = "https://careers.example.test/apply/7";
const WORKDAY = "https://acme.wd3.myworkdayjobs.com/en-US/careers/job/7";
const LINKEDIN = "https://www.linkedin.com/jobs/view/7";
const app = (id, extra = {}) => ({
  id,
  org: "晨光公司",
  title: "数据分析实习生",
  workspaceId: "default",
  jobId: `job-${id}`,
  entryUrl: COMPANY,
  resumeSha256: HASH,
  state: "blocked",
  reason: "needs_adapter",
  events: [],
  answers: [],
  accountCreated: false,
  sessionValid: false,
  approval: null,
  ...extra,
});
// A Workday application stopped for a reason other than "not supported" (those are queued
// again on load since Workday is supported).
const workdayApp = () =>
  app("w1", {
    entryUrl: WORKDAY,
    siteKey: "acme.wd3.myworkdayjobs.com:acme",
    reason: "direct_submit_entry",
  });
// What a site page offers: a name the answer bank knows, a declaration, a self-identification
// question the bank also holds an answer for, and a name the person already typed.
const pageFields = () => [
  field("Full name", { key: "name", value: "", locator: { key: "name" } }),
  field("I certify that the information is true", {
    key: "declare",
    type: "checkbox",
    value: false,
    locator: { key: "declare" },
  }),
  field("Gender", {
    key: "gender",
    type: "radio",
    options: ["Female", "Male"],
    value: "",
    locator: { key: "gender" },
  }),
];

function harness({
  applications,
  cookies = new Set(),
  openSourcePage,
  fields = pageFields,
  prepare = () => {},
  cookieNotice = false,
} = {}) {
  let saved = initialApplyState();
  saved.bank = putFact(
    bankWith({ commonId: "full_name", value: "Ada Example" }),
    {
      id: "gender",
      kind: "fact",
      valueType: "text",
      value: "Female",
      scope: "global",
      commonId: "gender",
      phrasings: ["Gender"],
    },
    { at: AT },
  );
  saved.resume = { path: "synthetic.pdf", filename: "synthetic.pdf", sha256: HASH };
  saved.applications = applications;
  prepare(saved);
  const events = [];
  const drivers = [];
  const applied = [];
  // Each read's cookie handling, and the cookie notices the driver would have declined.
  const reads = [];
  const declined = [];
  const runner = createApplyRunner({
    repository: {
      load: async () => structuredClone(saved),
      update: async (fn) => {
        saved = await fn(structuredClone(saved));
        return structuredClone(saved);
      },
    },
    resolveEntry: async () => {
      throw new Error("No entry is resolved here");
    },
    hashResume: async () => HASH,
    markApplied: async (a) => applied.push([a.workspaceId, a.jobId]),
    openSourcePage,
    now: () => AT,
    driverFactory: async (a) => {
      const key = a.siteKey;
      const workday = sitePlatform(key) === "workday";
      const listeners = new Set();
      const values = fields();
      let closed = false;
      const driver = {
        id: a.id,
        values,
        notices: [],
        isClosed: () => closed,
        load: async (url) => events.push([a.id, "load", url]),
        read: async (options) => {
          const answersCookies = options?.cookies !== false;
          events.push([a.id, "read"]);
          reads.push(answersCookies);
          if (cookieNotice && answersCookies) declined.push(a.id);
          return {
            url: a.entryUrl,
            platform: workday ? "workday" : undefined,
            supported: true,
            step: "details",
            title: "Application",
            fields: structuredClone(values),
            blockers: { loginRequired: false },
            signedIn: workday && cookies.has(key),
            navigation: { submit: { buttons: [{ text: "Submit" }], ambiguous: false } },
            entries: [],
            errors: [],
          };
        },
        fill: async (plan) => {
          events.push([a.id, "fill", plan[0].locator.key]);
          for (const item of plan)
            values.find((f) => f.key === item.locator.key).value =
              item.checked ?? item.option ?? item.value;
          return plan.map(() => ({ ok: true }));
        },
        click: async (kind) => {
          events.push([a.id, "click", kind]);
          return { ok: true };
        },
        upload: async () => {
          throw new Error("No upload here");
        },
        show: async (options) => events.push([a.id, "show", Boolean(options?.login)]),
        hide: async () => events.push([a.id, "hide"]),
        close: async () => {
          closed = true;
          events.push([a.id, "close"]);
        },
        notice: (text) => driver.notices.push(text),
        currentUrl: async () => a.entryUrl,
        getLoginHosts: () => [],
        onPageChange(callback) {
          listeners.add(callback);
          return () => listeners.delete(callback);
        },
        signIn() {
          cookies.add(key);
          for (const callback of [...listeners]) callback();
        },
      };
      drivers.push(driver);
      return driver;
    },
  });
  return {
    runner,
    events,
    drivers,
    applied,
    reads,
    declined,
    saved: () => structuredClone(saved),
    settle: async () => {
      for (let i = 0; i < 6; i++) await runner.waitIdle();
    },
    async app(id) {
      return (await runner.state()).applications.find((a) => a.id === id);
    },
    async todo(id) {
      return (await runner.state()).todo.find((t) => t.id === `self_apply:${id}`);
    },
  };
}
const kinds = (h, kind) => h.events.filter(([, k]) => k === kind);

test("A-13 自己去投 opens the company page, fills only what the bank answers and never clicks", async (t) => {
  const h = harness({ applications: [app("b1")] });
  t.after(() => h.runner.shutdown());
  const result = await h.runner.selfApply("b1", { action: "open" });
  assert.equal(result.ok, true);
  assert.equal(result.filled, 1);
  assert.deepEqual(
    h.events.find(([, k]) => k === "load"),
    ["b1", "load", COMPANY],
  );
  // The name is filled; the declaration and the self-identification question are not.
  assert.deepEqual(kinds(h, "fill"), [["b1", "fill", "name"]]);
  assert.equal(h.drivers[0].values.find((f) => f.key === "gender").value, "");
  assert.equal(h.drivers[0].values.find((f) => f.key === "declare").value, false);
  // No navigation, no entry, no submit.
  assert.deepEqual(kinds(h, "click"), []);
  assert.deepEqual(kinds(h, "show").at(-1), ["b1", "show", false]);
  assert.match(h.drivers[0].notices.at(-1), /已代填 1 栏/u);
  const item = await h.todo("b1");
  assert.deepEqual(
    [item.type, item.status, item.filled, item.linkedin],
    ["self_apply", "open", 1, false],
  );
  assert.equal((await h.app("b1")).state, "blocked");
  // Nothing about it reaches the answer list or the program's own run.
  await h.runner.run();
  await h.settle();
  assert.deepEqual(kinds(h, "click"), []);
  // The program's state never records the page's text or values.
  assert.doesNotMatch(JSON.stringify(h.saved().applications), /Ada Example/u);
});

test("AC-10 我已投递 marks the job applied, apart from the program's own submissions", async (t) => {
  const h = harness({ applications: [app("b1"), app("f1", { state: "failed", reason: null })] });
  t.after(() => h.runner.shutdown());
  await h.runner.selfApply("f1", { action: "open" });
  await h.runner.selfApply("f1", { action: "submitted" });
  const done = await h.app("f1");
  assert.equal(done.state, "submitted");
  assert.equal(done.reason, "self_applied");
  assert.equal(done.evidence, SELF_APPLIED);
  assert.equal(done.receipt, undefined);
  assert.equal(done.selfApply.status, "submitted");
  assert.equal(done.jobStatusSynced, true);
  assert.deepEqual(h.applied, [["default", "job-f1"]]);
  assert.ok(h.drivers[0].isClosed());
  assert.equal(await h.todo("f1"), undefined);
  assert.deepEqual(kinds(h, "click"), []);
  // Only "手动投递" applications can be marked so, and only once opened.
  await assert.rejects(h.runner.selfApply("b1", { action: "submitted" }), /手动投递/u);
  await assert.rejects(h.runner.selfApply("f1", { action: "open" }), /仍在处理中/u);
});

test("AC-10 没投，先关掉 closes the window and leaves the application as it was", async (t) => {
  const h = harness({ applications: [app("b1")] });
  t.after(() => h.runner.shutdown());
  await h.runner.selfApply("b1", { action: "open" });
  await h.runner.selfApply("b1", { action: "close" });
  const left = await h.app("b1");
  assert.equal(left.state, "blocked");
  assert.equal(left.selfApply, undefined);
  assert.ok(h.drivers[0].isClosed());
  assert.equal(await h.todo("b1"), undefined);
  assert.deepEqual(h.applied, []);
  // It can be opened again.
  assert.equal((await h.runner.selfApply("b1", { action: "open" })).status, "open");
});

test("AC-10 LinkedIn Easy Apply opens only the LinkedIn job page and fills nothing", async (t) => {
  const opened = [];
  const h = harness({
    applications: [
      app("e1", { entryUrl: LINKEDIN, reason: "easy_apply", sourceId: "sg-linkedin" }),
    ],
    openSourcePage: async (a) => opened.push([a.id, a.entryUrl]),
  });
  t.after(() => h.runner.shutdown());
  const result = await h.runner.selfApply("e1", { action: "open" });
  assert.deepEqual([result.status, result.filled, result.linkedin], ["open", 0, true]);
  assert.deepEqual(opened, [["e1", LINKEDIN]]);
  assert.deepEqual(h.events, []);
  assert.equal((await h.todo("e1")).linkedin, true);
  await h.runner.selfApply("e1", { action: "submitted" });
  assert.equal((await h.app("e1")).state, "submitted");
});

test("A-13 without the LinkedIn window a LinkedIn page opens in the app's window, unread and unfilled", async (t) => {
  const h = harness({ applications: [app("e1", { entryUrl: LINKEDIN, reason: "easy_apply" })] });
  t.after(() => h.runner.shutdown());
  await h.runner.selfApply("e1", { action: "open" });
  assert.deepEqual(
    h.events.map(([, kind]) => kind),
    ["load", "show"],
  );
});

test("A-13 a site that needs an account goes through its login first, then the page is filled", async (t) => {
  const h = harness({
    applications: [workdayApp()],
  });
  t.after(() => h.runner.shutdown());
  const result = await h.runner.selfApply("w1", { action: "open" });
  assert.equal(result.status, "login");
  assert.deepEqual(kinds(h, "fill"), []);
  assert.deepEqual(kinds(h, "show"), [["w1", "show", true]]);
  const state = await h.runner.state();
  assert.deepEqual(
    state.loginQueue.map((l) => [l.siteKey, l.status, l.applicationIds]),
    [["acme.wd3.myworkdayjobs.com:acme", "open", ["w1"]]],
  );
  assert.equal((await h.todo("w1")).status, "login");
  // The person signs in; the login window closes and the application page opens and is filled.
  h.drivers[0].signIn();
  await h.settle();
  assert.ok(h.drivers[0].isClosed());
  const now = await h.app("w1");
  assert.equal(now.selfApply.status, "open");
  assert.equal(now.selfApply.filled, 1);
  assert.equal(now.state, "blocked");
  assert.deepEqual(kinds(h, "show").at(-1), ["w1", "show", false]);
  assert.deepEqual(kinds(h, "click"), []);
  assert.deepEqual((await h.runner.state()).loginQueue, []);
});

test("A-13 a page left for the person keeps its window and counts what the program filled", async (t) => {
  // A search menu without a known answer: the program stops and asks the person to fill it.
  const fields = () => [
    field("Full name", { key: "name", value: "", locator: { key: "name" } }),
    field("Your favourite constellation?", {
      key: "odd",
      type: "combobox",
      searchable: true,
      value: "",
      locator: { key: "odd" },
    }),
  ];
  const h = harness({
    fields,
    applications: [app("m1", { state: "filling", reason: null, siteKey: "careers.example.test" })],
  });
  t.after(() => h.runner.shutdown());
  await h.runner.run();
  await h.settle();
  const stopped = await h.app("m1");
  assert.equal(stopped.state, "waiting_answers");
  assert.equal(stopped.reason, "manual_page");
  const loads = kinds(h, "load").length;
  const fills = kinds(h, "fill").length;
  const result = await h.runner.selfApply("m1", { action: "open" });
  // Same window, same page: nothing reloaded, the program's own name counts, nothing refilled.
  assert.deepEqual([result.reused, result.filled], [true, 1]);
  assert.equal(kinds(h, "load").length, loads);
  assert.equal(kinds(h, "fill").length, fills);
  assert.equal(
    (await h.runner.state()).todo.some((item) => item.type === "manual_page"),
    false,
  );
  // "未投递，关闭" hides the window; the program's "继续" for this page comes back.
  await h.runner.selfApply("m1", { action: "close" });
  const back = await h.app("m1");
  assert.equal(back.state, "waiting_answers");
  assert.equal(h.drivers.at(-1).isClosed(), false);
  assert.deepEqual(kinds(h, "hide").at(-1), ["m1", "hide"]);
  assert.ok((await h.runner.state()).todo.some((item) => item.type === "manual_page"));
  assert.deepEqual(kinds(h, "click"), []);
});

test("A-13 an application the program is still working on has no 自己去投", async (t) => {
  const h = harness({ applications: [app("q1", { state: "ready_for_approval", reason: null })] });
  t.after(() => h.runner.shutdown());
  await assert.rejects(h.runner.selfApply("q1", { action: "open" }), /仍在处理中/u);
  await assert.rejects(h.runner.selfApply("q1", { action: "submit" }), /操作无效/u);
  assert.deepEqual(h.events, []);
});

test("only the person's 我已投递 turns a blocked or failed application into submitted", () => {
  const base = app("x");
  assert.throws(() => transitionApplication(base, "submitted", { at: AT }));
  assert.throws(() =>
    transitionApplication({ ...base, state: "failed" }, "submitted", {
      at: AT,
      evidence: "Thank you",
    }),
  );
  assert.equal(
    transitionApplication(base, "submitted", { at: AT, evidence: SELF_APPLIED }).state,
    "submitted",
  );
  // The program's own submissions can never claim the person's word.
  assert.throws(() =>
    transitionApplication({ ...base, state: "submitting" }, "submitted", {
      at: AT,
      evidence: SELF_APPLIED,
    }),
  );
  assert.throws(() =>
    transitionApplication({ ...base, state: "submit_unknown" }, "submitted", {
      at: AT,
      evidence: SELF_APPLIED,
    }),
  );
});

test("A-13 a waiting login batch does not start when 自己去投 asks for one site's login", async (t) => {
  const OTHER = "beta.wd3.myworkdayjobs.com:beta";
  const h = harness({
    applications: [
      workdayApp(),
      app("o1", {
        state: "needs_login",
        reason: null,
        loginPending: true,
        entryUrl: "https://beta.wd3.myworkdayjobs.com/en-US/careers/job/1",
        siteKey: OTHER,
      }),
    ],
    prepare: (saved) => {
      saved.loginPrep = { status: "awaiting_start", resolved: 1, total: 1 };
      saved.logins = [
        { siteKey: OTHER, applicationIds: ["o1"], reason: "prepared", status: "pending" },
      ];
    },
  });
  t.after(() => h.runner.shutdown());
  await h.runner.selfApply("w1", { action: "open" });
  assert.deepEqual(kinds(h, "show"), [["w1", "show", true]]);
  const batch = (await h.runner.state()).todo.find((item) => item.type === "login_batch");
  assert.deepEqual(
    batch.sites.map((site) => site.siteKey),
    [OTHER],
  );
  h.drivers[0].signIn();
  await h.settle();
  // Only this site's window opened; the batch still waits for its own start.
  assert.equal(
    h.events.some(([id, kind]) => id === "o1" && kind === "show"),
    false,
  );
  const state = await h.runner.state();
  assert.equal(state.loginPrep.status, "awaiting_start");
  assert.deepEqual(
    state.loginQueue.map((l) => [l.siteKey, l.status]),
    [[OTHER, "pending"]],
  );
  assert.equal((await h.app("w1")).selfApply.status, "open");
});

test("A-13 closing 自己去投 while its login is open lets a started batch go on to its next site", async (t) => {
  const OTHER = "beta.wd3.myworkdayjobs.com:beta";
  const h = harness({
    applications: [
      workdayApp(),
      app("o1", {
        state: "needs_login",
        reason: null,
        loginPending: true,
        entryUrl: "https://beta.wd3.myworkdayjobs.com/en-US/careers/job/1",
        siteKey: OTHER,
      }),
    ],
    prepare: (saved) => {
      saved.loginPrep = { status: "awaiting_start", resolved: 1, total: 1 };
      saved.logins = [
        { siteKey: OTHER, applicationIds: ["o1"], reason: "prepared", status: "pending" },
      ];
    },
  });
  t.after(() => h.runner.shutdown());
  await h.runner.selfApply("w1", { action: "open" });
  await h.runner.startLogins();
  assert.equal((await h.runner.state()).loginPrep.status, "logging_in");
  await h.runner.selfApply("w1", { action: "close" });
  const state = await h.runner.state();
  assert.deepEqual(
    state.loginQueue.map((l) => [l.siteKey, l.status]),
    [[OTHER, "open"]],
  );
  assert.deepEqual(kinds(h, "show").at(-1), ["o1", "show", true]);
  h.drivers.find((d) => d.id === "o1").signIn();
  await h.settle();
  assert.equal((await h.runner.state()).loginPrep.status, "idle");
});

test("A-13 a self-applied login that is closed leaves the login queue", async (t) => {
  const h = harness({
    applications: [workdayApp()],
  });
  t.after(() => h.runner.shutdown());
  await h.runner.selfApply("w1", { action: "open" });
  await h.runner.selfApply("w1", { action: "close" });
  const state = await h.runner.state();
  assert.deepEqual(state.loginQueue, []);
  assert.ok(h.drivers[0].isClosed());
  assert.equal(state.applications[0].selfApply, undefined);
  assert.equal(state.applications[0].state, "blocked");
});

test("A-13 自己去投 leaves a declaration and a disclosure empty even when this application has their answers", async (t) => {
  const h = harness({
    applications: [app("b2")],
    prepare(saved) {
      // Earlier per-application answers exist for every field on the page.
      const fields = applicationFields(
        pageFields().map((f) => ({ ...f, pageIdentity: "self_apply" })),
        [],
      );
      const answer = { declare: true, gender: "Female", name: "Ada Example" };
      saved.applications[0].resolved = fields.map((f) => ({
        applicationId: "b2",
        fieldKey: f.key,
        signature: resolutionSignature(f),
        value: answer[f.key],
      }));
    },
  });
  t.after(() => h.runner.shutdown());
  const result = await h.runner.selfApply("b2", { action: "open" });
  assert.equal(result.filled, 1);
  assert.deepEqual(kinds(h, "fill"), [["b2", "fill", "name"]]);
  assert.equal(h.drivers[0].values.find((f) => f.key === "declare").value, false);
  assert.equal(h.drivers[0].values.find((f) => f.key === "gender").value, "");
  assert.deepEqual(kinds(h, "click"), []);
});

// Stopped because no model could be reached: "开始处理" would normally try it again.
const unavailableApp = () =>
  app("p1", {
    state: "waiting_answers",
    reason: "needs_stronger_model",
    siteKey: "careers.example.test",
    parked: { kind: "fields", modelState: "unavailable", model: null, questions: [] },
  });

test("A-13 while 自己去投 is open nothing puts the application back to filling, and 我已投递 works", async (t) => {
  const h = harness({ applications: [unavailableApp()] });
  t.after(() => h.runner.shutdown());
  await h.runner.selfApply("p1", { action: "open" });
  // 开始处理 re-queues stopped applications, but not one the person is applying to.
  await h.runner.run();
  await h.settle();
  assert.equal((await h.app("p1")).state, "waiting_answers");
  // Saving the answer bank re-matches applications, but leaves this one alone.
  await h.runner.putAnswerBank([]);
  await h.settle();
  assert.equal((await h.app("p1")).state, "waiting_answers");
  // Confirming the resume re-matches every application, but not this one.
  const row = {
    key: "applicant:self:full_name",
    commonId: "full_name",
    sectionCategory: "applicant",
    repeatIndex: null,
    action: "upsert",
    value: "Ada Example",
  };
  await h.runner.prepareResume(async (bank) => {
    const review = {
      id: "resume_review:synthetic",
      type: "resume_review",
      fingerprint: resumeFingerprint({ resume: { sha256: HASH } }),
      rows: [row],
      extractedRows: [row],
      rawRows: [row],
    };
    return { bank: { ...bank, resumeReview: review }, review };
  });
  await h.runner.answer("resume_review:synthetic", { rows: [row] });
  await h.settle();
  assert.equal((await h.app("p1")).state, "waiting_answers");
  assert.equal((await h.app("p1")).selfApply.status, "open");
  await h.runner.selfApply("p1", { action: "submitted" });
  const done = await h.app("p1");
  assert.equal(done.state, "submitted");
  assert.equal(done.evidence, SELF_APPLIED);
  assert.deepEqual(kinds(h, "click"), []);
});

test("A-13 我已投递 that the application's state does not allow is refused before the window closes", async (t) => {
  const h = harness({
    applications: [
      app("s1", {
        state: "filling",
        reason: null,
        siteKey: "careers.example.test",
        selfApply: { status: "open", filled: 0, reused: false, at: AT },
      }),
    ],
  });
  t.after(() => h.runner.shutdown());
  await h.runner.pause();
  await assert.rejects(h.runner.selfApply("s1", { action: "submitted" }), /不能标记为已投递/u);
  const left = await h.app("s1");
  assert.equal(left.state, "filling");
  assert.equal(left.selfApply.status, "open");
  assert.deepEqual(h.applied, []);
});

test("A-13 自己去投 never declines a cookie notice in the person's own window", async (t) => {
  const h = harness({ applications: [app("c1")], cookieNotice: true });
  t.after(() => h.runner.shutdown());
  const result = await h.runner.selfApply("c1", { action: "open" });
  assert.equal(result.reused, false);
  assert.ok(h.reads.length > 0);
  assert.deepEqual(h.reads.filter(Boolean), []);
  assert.deepEqual(h.declined, []);
  assert.equal(
    (await h.app("c1")).steps?.some((s) => s.name === "cookie_declined") ?? false,
    false,
  );
});
