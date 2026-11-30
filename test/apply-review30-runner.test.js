import test from "node:test";
import assert from "node:assert/strict";
import { createApplyRunner, initialApplyState, missingPathAnswers } from "../src/apply/runner.js";
import { bankWith, field, AT } from "./apply-fixtures.js";
import { resumeFingerprint } from "../src/apply/resume-seed.js";

const HASH = "a".repeat(64);
const name = () => field("Full name", { key: "name", value: "", locator: { key: "name" } });
const question = () =>
  field("Your favourite constellation?", { key: "q", value: "", locator: { key: "q" } });
const file = (label = "Resume", required = true) =>
  field(label, { key: label, type: "file", required, value: [], locator: { key: label } });
const nav = (kind, text = kind) => ({ [kind]: { buttons: [{ text }], ambiguous: false } });
function harness(pages, options = {}) {
  let saved = options.saved ?? initialApplyState();
  if (!options.saved) saved.bank = bankWith({ commonId: "full_name", value: "Ada Example" });
  let hash = HASH;
  const drivers = [],
    calls = [],
    applied = [];
  const workspace = {
    resume: { sha256: HASH, redactedPreview: "Synthetic resume" },
    preferences: {},
  };
  const runner = createApplyRunner({
    repository: {
      load: async () => structuredClone(saved),
      update: async (fn) => {
        saved = await fn(saved);
      },
    },
    driverFactory: async (app) => {
      let index = 0,
        closed = false;
      const forms = structuredClone(pages);
      const driver = {
        forms,
        index: () => index,
        isClosed: () => closed,
        load: async () => {
          calls.push([app.id, "load"]);
          index = 0;
        },
        read: async () => {
          if (options.read) await options.read(app);
          return structuredClone({
            url: "https://jobs.example.test/apply",
            title: "Application",
            supported: true,
            fields: [],
            blockers: {},
            ...forms[index],
          });
        },
        fill: async (plan) => {
          for (const p of plan)
            forms[index].fields.find((f) => f.key === p.locator.key).value = p.checked ?? p.value;
          return plan.map(() => ({ ok: true }));
        },
        upload: async (locator) => {
          calls.push([app.id, "upload", hash]);
          forms[index].fields.find((f) => f.key === locator.key).value = [hash + ".pdf"];
          return { ok: true, readback: [hash + ".pdf"] };
        },
        click: async (kind) => {
          calls.push([app.id, kind]);
          if (options.click)
            return options.click({ driver, forms, index, kind, advance: () => index++ });
          index++;
          return { ok: true };
        },
        show: async () => calls.push([app.id, "show"]),
        hide: async () => {},
        close: async () => {
          closed = true;
          calls.push([app.id, "close"]);
        },
        currentUrl: async () => "https://jobs.example.test/result",
      };
      drivers.push(driver);
      return driver;
    },
    hashResume: async () => hash,
    getWorkspace: async () => workspace,
    markApplied: async (app) => {
      applied.push(app.id);
      await options.markApplied?.(app);
    },
    now: () => AT,
  });
  return {
    runner,
    drivers,
    calls,
    applied,
    workspace,
    saved: () => saved,
    changeHash: () => {
      hash = "b".repeat(64);
    },
    async start(ids = ["a"]) {
      await runner.setResume({ path: "synthetic.pdf", filename: "synthetic.pdf" });
      await runner.queue(
        ids.map((id) => ({ id, org: "Example", entryUrl: "https://jobs.example.test/apply" })),
      );
      await runner.run();
      await runner.waitIdle();
    },
    async app(id = "a") {
      return (await runner.state()).applications.find((a) => a.id === id);
    },
  };
}
const twoPages = () => [
  { step: "details", fields: [name()], navigation: nav("next") },
  { step: "questions", fields: [question()], navigation: nav("submit") },
  { confirmation: { text: "Thank you for applying" } },
];
async function answerQuestion(h) {
  const item = (await h.runner.state()).todo.find((t) => t.field?.key === "q");
  if (item) await h.runner.answer(item.id, { value: "Orion" });
  await h.runner.waitIdle();
}

test("R30 #4 bank edits replay departed pages and approvals retain the new name", async (t) => {
  const h = harness(twoPages());
  t.after(() => h.runner.shutdown());
  await h.start();
  await h.runner.putAnswerBank([{ ...h.saved().bank.facts[0], value: "Ada Lovelace" }]);
  await h.runner.waitIdle();
  await answerQuestion(h);
  assert.equal((await h.app()).state, "ready_for_approval");
  assert.equal((await h.app()).answers.find((a) => a.fieldKey === "name")?.answer, "Ada Lovelace");
  assert.ok(h.calls.filter((c) => c[1] === "load").length >= 2);
  assert.equal(
    h.calls.some((c) => c[1] === "submit"),
    false,
  );
});

test("R30 #4 resume confirmation replays a departed resume fact", async (t) => {
  const saved = initialApplyState();
  saved.bank = bankWith({
    id: "resume:applicant:self:email",
    commonId: "email",
    phrasings: ["Email"],
    value: "old@example.test",
    source: "resume-confirmed",
  });
  const pages = twoPages();
  pages[0].fields = [
    field("Email", { key: "email", type: "email", value: "", locator: { key: "email" } }),
  ];
  const h = harness(pages, { saved });
  t.after(() => h.runner.shutdown());
  await h.start();
  const row = {
    key: "applicant:self:email",
    commonId: "email",
    sectionCategory: "applicant",
    repeatIndex: null,
    action: "upsert",
    value: "new@example.test",
  };
  await h.runner.prepareResume(async (bank) => {
    const review = {
      id: "resume_review:synthetic",
      type: "resume_review",
      fingerprint: resumeFingerprint(h.workspace),
      rows: [row],
      extractedRows: [row],
      rawRows: [row],
    };
    return { bank: { ...bank, resumeReview: review }, review };
  });
  await h.runner.answer("resume_review:synthetic", { rows: [row] });
  await h.runner.waitIdle();
  await answerQuestion(h);
  assert.equal(
    (await h.app()).answers.find((a) => a.fieldKey === "email")?.answer,
    "new@example.test",
  );
  assert.ok(h.calls.filter((c) => c[1] === "load").length >= 2);
});

test("R30 #4 a reduced approved answer set cannot erase observed path evidence", async (t) => {
  const h = harness(twoPages());
  t.after(() => h.runner.shutdown());
  await h.start();
  await answerQuestion(h);
  await h.runner.pause();
  const saved = structuredClone(h.saved());
  const app = saved.applications[0];
  app.state = "approved";
  app.approval = { at: AT, resumeSha256: HASH };
  app.answers = app.answers.filter((a) => a.fieldKey !== "name");
  app.approvedAnswers = structuredClone(app.answers);
  // A persisted approval must replay after window loss, and recover the missing path field.
  const r = harness(twoPages(), { saved });
  t.after(() => r.runner.shutdown());
  await r.runner.run();
  await r.runner.waitIdle();
  assert.equal(
    r.calls.some((c) => c[1] === "submit"),
    false,
  );
  assert.ok((await r.app()).answers.some((a) => a.fieldKey === "name"));
});

for (const label of [
  "Review",
  "Step 3: Summary",
  "Confirm application",
  "Preview",
  "Verify",
  "确认",
  "核对",
  "预览",
  "检查",
])
  test(`R30 #6 ${label} Continue requires approval`, async (t) => {
    const h = harness([
      { step: "", title: label, fields: [name()], navigation: nav("next", "Continue") },
      { confirmation: { text: "Thank you for applying" } },
    ]);
    t.after(() => h.runner.shutdown());
    await h.start();
    assert.equal((await h.app()).state, "ready_for_approval");
    assert.equal(
      h.calls.some((c) => c[1] === "next"),
      false,
    );
    await h.runner.approve(["a"]);
    await h.runner.waitIdle();
    assert.equal((await h.app()).state, "submitted");
  });

test("R30 #6 an empty page with one forward button waits for approval", async (t) => {
  const h = harness([{ fields: [], navigation: nav("next", "Continue") }]);
  t.after(() => h.runner.shutdown());
  await h.start();
  assert.equal((await h.app()).state, "ready_for_approval");
  assert.equal(
    h.calls.some((c) => c[1] === "next"),
    false,
  );
});

for (const kind of ["next", "entry"])
  test(`R30 #7 unexpected confirmation after ${kind} freezes without retry`, async (t) => {
    const h = harness([
      {
        step: "details",
        fields: kind === "next" ? [name()] : [],
        ...(kind === "next"
          ? { navigation: nav("next") }
          : { entries: [{ kind: "apply", text: "Apply" }] }),
      },
      { confirmation: { text: "Thank you for applying" } },
    ]);
    t.after(() => h.runner.shutdown());
    await h.start();
    assert.equal((await h.app()).state, "submit_unknown");
    await h.runner.run();
    await h.runner.waitIdle();
    assert.equal(h.calls.filter((c) => c[1] === kind).length, 1);
    assert.deepEqual(h.applied, []);
  });

for (const kind of ["next", "entry"])
  test(`R30 #8 #14 unchanged ${kind} is clicked once, then the application stops at that page`, async (t) => {
    const h = harness(
      [
        {
          step: "details",
          fields: kind === "next" ? [name()] : [],
          ...(kind === "next"
            ? { navigation: nav("next") }
            : { entries: [{ kind: "apply", text: "Apply" }] }),
        },
      ],
      { click: async () => ({ ok: true }) },
    );
    t.after(() => h.runner.shutdown());
    await h.start();
    await h.runner.run();
    await h.runner.waitIdle();
    assert.equal(h.calls.filter((c) => c[1] === kind).length, 1);
    const app = await h.app();
    assert.equal(app.state, "waiting_answers");
    assert.equal(app.reason, "needs_stronger_model");
    assert.equal(app.parked.kind, "no_progress");
  });

test("R30 #19 rejected Next retains field identity and surfaces validation without duplicate answers", async (t) => {
  const h = harness([{ step: "details", fields: [name()], navigation: nav("next") }], {
    click: async ({ forms }) => {
      forms[0].errors = ["Please select a valid location"];
      return { ok: true };
    },
  });
  t.after(() => h.runner.shutdown());
  await h.start();
  const app = await h.app();
  assert.deepEqual(app.errors, ["Please select a valid location"]);
  assert.equal(app.answers.length, 1);
  assert.equal(app.fields[0].selfOccurrence, 0);
  assert.ok(
    (await h.runner.state()).todo.some((t) => t.errors?.includes("Please select a valid location")),
  );
  await h.runner.run();
  await h.runner.waitIdle();
  assert.equal(h.calls.filter((c) => c[1] === "next").length, 1);
});

test("R30 #17 optional attachments skip and required attachments verify manual upload", async (t) => {
  const h = harness([
    {
      step: "details",
      fields: [name(), file("Cover Letter", false), file("Transcript")],
      navigation: nav("submit"),
    },
    { confirmation: { text: "Thank you for applying" } },
  ]);
  t.after(() => h.runner.shutdown());
  await h.start();
  let state = await h.runner.state();
  const item = state.todo.find((t) => t.type === "manual_upload");
  assert.equal(item?.field.question, "Transcript");
  assert.equal(
    state.todo.some((t) => t.field?.question === "Cover Letter"),
    false,
  );
  await assert.rejects(h.runner.answer(item.id, { action: "done" }), /upload|上传/iu);
  h.drivers[0].forms[0].fields.find((f) => f.key === "Transcript").value = ["transcript.pdf"];
  await h.runner.answer(item.id, { action: "done" });
  await h.runner.waitIdle();
  assert.equal((await h.app()).state, "ready_for_approval");
  assert.deepEqual((await h.app()).answers.find((a) => a.question === "Cover Letter").answer, []);
});

test("R30 #10 #16 challenge gets its own verification card and rereads before continuing", async (t) => {
  const h = harness([{ fields: [name()], blockers: { captcha: true }, navigation: nav("submit") }]);
  t.after(() => h.runner.shutdown());
  await h.start();
  const state = await h.runner.state();
  assert.deepEqual(state.loginQueue, []);
  const item = state.todo.find((t) => t.type === "verification");
  assert.ok(item);
  await assert.rejects(h.runner.answer(item.id, { action: "done" }), /验证|verification/iu);
  h.drivers[0].forms[0].blockers = {};
  await h.runner.answer(item.id, { action: "done" });
  await h.runner.waitIdle();
  assert.equal((await h.app()).state, "ready_for_approval");
});

test("R30 #18 #24 changed resume before approval reloads and reports filling per application", async (t) => {
  const h = harness([
    { step: "details", fields: [file()], navigation: nav("next") },
    { step: "Review", fields: [], navigation: nav("submit") },
  ]);
  t.after(() => h.runner.shutdown());
  await h.start();
  h.changeHash();
  const result = await h.runner.approve(["a"]);
  assert.deepEqual(
    result.results.map((r) => [r.id, r.approved, r.state, r.reason]),
    [["a", false, "filling", "resume_changed"]],
  );
  await h.runner.waitIdle();
  assert.equal((await h.app()).state, "ready_for_approval");
  assert.equal((await h.app()).runtimeIssue, undefined);
  assert.equal(h.calls.filter((c) => c[1] === "upload").length, 2);
  assert.equal((await h.app()).resumeSha256, "b".repeat(64));
});

test("R30 #23 a recovered driver clears its runtime issue", async (t) => {
  let fail = true;
  const h = harness([{ fields: [name()], navigation: nav("submit") }], {
    read: async () => {
      if (fail) throw Error("synthetic timeout");
    },
  });
  t.after(() => h.runner.shutdown());
  await h.start();
  assert.equal((await h.app()).runtimeIssue, "runtime_unavailable");
  fail = false;
  await h.runner.run();
  await h.runner.waitIdle();
  assert.equal((await h.app()).state, "ready_for_approval");
  assert.equal((await h.app()).runtimeIssue, undefined);
});

test("R30 #28 manual submitted outcome syncs job and failed sync retries on next run", async (t) => {
  let fail = true;
  const saved = initialApplyState();
  saved.applications.push({
    id: "a",
    org: "Example",
    state: "submit_unknown",
    events: [],
    answers: [],
  });
  const h = harness([], {
    saved,
    markApplied: async () => {
      if (fail) throw Error("synthetic ledger failure");
    },
  });
  t.after(() => h.runner.shutdown());
  await h.runner.recordOutcome("a", { submitted: true });
  assert.deepEqual(h.applied, ["a"]);
  assert.equal((await h.app()).jobStatusSynced, false);
  fail = false;
  await h.runner.run();
  await h.runner.waitIdle();
  assert.deepEqual(h.applied, ["a", "a"]);
  assert.equal((await h.app()).jobStatusSynced, true);
  assert.deepEqual(h.calls, []);
});

test("R30 #3 queue validates the whole batch before changing memory or disk", async (t) => {
  const h = harness([]);
  t.after(() => h.runner.shutdown());
  await h.runner.setResume({ path: "synthetic.pdf" });
  await assert.rejects(
    h.runner.queue([
      { id: "a", org: "Example", entryUrl: "https://jobs.example.test/a" },
      { id: "b", org: "Example", entryUrl: "" },
    ]),
    /URL|网址|地址/iu,
  );
  assert.deepEqual((await h.runner.state()).applications, []);
  assert.deepEqual(h.saved().applications, []);
});

test("R30 #2 prepareResume never-returning AI does not hold runner serial", async (t) => {
  const h = harness([{ fields: [name()], navigation: nav("submit") }]);
  await h.start();
  let began;
  const started = new Promise((r) => (began = r));
  void h.runner.prepareResume(async () => {
    began();
    return new Promise(() => {});
  });
  await started;
  const completed = await Promise.race([
    h.runner.withdraw("a").then(() => true),
    new Promise((r) => setTimeout(() => r(false), 150)),
  ]);
  assert.equal(completed, true);
  await h.runner.shutdown();
});

test("R30 #5 #21 replacement membership is local and expires on withdrawal or approval", async (t) => {
  const f = name();
  f.value = "Website prefill";
  f.prefilled = true;
  const h = harness([{ fields: [f], navigation: nav("submit") }]);
  t.after(() => h.runner.shutdown());
  await h.start(["a", "b"]);
  let state = await h.runner.state();
  const card = state.todo.find((t) => t.type === "confirm");
  assert.ok(card);
  await h.runner.answer(card.id, { same: false, applicationIds: ["a"] });
  state = await h.runner.state();
  assert.deepEqual(state.todo.find((t) => t.type === "confirm")?.waiting, ["b"]);
  await h.runner.withdraw("a");
  state = await h.runner.state();
  assert.equal(
    state.todo.some((t) => t.waiting?.includes("a")),
    false,
  );
  assert.deepEqual(state.todo.find((t) => t.type === "confirm")?.waiting, ["b"]);
});

test("R30 #5 editing a bank answer invalidates an approved application and refills", async (t) => {
  const h = harness([
    { fields: [name()], navigation: nav("submit") },
    { confirmation: { text: "Thank you for applying" } },
  ]);
  t.after(() => h.runner.shutdown());
  await h.start();
  await h.runner.pause();
  await h.runner.approve(["a"]);
  await h.runner.putAnswerBank([{ ...h.saved().bank.facts[0], value: "Ada Lovelace" }]);
  assert.equal((await h.app()).state, "filling");
  assert.equal((await h.app()).approval, null);
  await h.runner.run();
  await h.runner.waitIdle();
  assert.equal((await h.app()).state, "ready_for_approval");
  assert.equal((await h.app()).answers[0].answer, "Ada Lovelace");
  assert.equal(
    h.calls.some((c) => c[1] === "submit"),
    false,
  );
});

test("R30 #4 path coverage rejects a reduced answer set even when current fields match", async (t) => {
  const h = harness(twoPages());
  t.after(() => h.runner.shutdown());
  await h.start();
  await answerQuestion(h);
  const app = await h.app();
  assert.deepEqual(missingPathAnswers(app.pathFields, app.answers), []);
  const reduced = app.answers.filter((a) => a.fieldKey !== "name");
  assert.deepEqual(missingPathAnswers(app.fields, reduced), []);
  assert.deepEqual(missingPathAnswers(app.pathFields, reduced), ["Full name"]);
});

test("R30 #5 a replacement expires after replay reaches approval and cannot change its answers", async (t) => {
  const initialName = name();
  initialName.value = "Website prefill";
  initialName.prefilled = true;
  const pages = [{ fields: [initialName], navigation: nav("submit") }];
  const h = harness(pages);
  t.after(() => h.runner.shutdown());
  await h.start();
  const card = (await h.runner.state()).todo.find((t) => t.type === "confirm");
  const replacement = (await h.runner.answer(card.id, { same: false })).item;
  pages[0].fields = [name()];
  await h.drivers[0].close();
  await h.runner.putAnswerBank([]);
  await h.runner.waitIdle();
  assert.equal((await h.app()).state, "ready_for_approval");
  assert.equal(
    (await h.runner.state()).todo.some((t) => t.id === replacement.id),
    false,
  );
  await assert.rejects(h.runner.answer(replacement.id, { value: "Ada Lovelace" }), /Stale/u);
  assert.equal((await h.app()).answers[0].answer, "Ada Example");
});

test("R30 #5 an old approval card cannot approve a newly refilled summary", async (t) => {
  const h = harness([{ fields: [name()], navigation: nav("submit") }]);
  t.after(() => h.runner.shutdown());
  await h.start();
  const digest = (await h.runner.state()).todo.find((t) => t.type === "approval").approvalDigest;
  assert.equal(typeof digest, "string");
  await h.runner.putAnswerBank([{ ...h.saved().bank.facts[0], value: "Ada Lovelace" }]);
  await h.runner.waitIdle();
  await assert.rejects(h.runner.approve(["a"], { a: digest }), /summary changed/u);
  assert.equal((await h.app()).state, "ready_for_approval");
  assert.equal(
    h.calls.some((c) => c[1] === "submit"),
    false,
  );
});

test("R30 #6 review instructions in main text gate Continue with an ordinary title", async (t) => {
  const h = harness([
    {
      title: "Application",
      mainText: "Please review and verify your application",
      fields: [name()],
      navigation: nav("next", "Continue"),
    },
  ]);
  t.after(() => h.runner.shutdown());
  await h.start();
  assert.equal((await h.app()).state, "ready_for_approval");
  assert.equal(
    h.calls.some((c) => c[1] === "next"),
    false,
  );
});

test("R30 #18 changed resume after approval replays with a fresh driver before another approval", async (t) => {
  const h = harness([
    { step: "details", fields: [file()], navigation: nav("next") },
    { step: "Review", fields: [], navigation: nav("submit") },
  ]);
  t.after(() => h.runner.shutdown());
  await h.start();
  await h.runner.pause();
  await h.runner.approve(["a"]);
  h.changeHash();
  const oldRead = h.drivers[0].read;
  h.drivers[0].read = async () => {
    if (h.drivers[0].isClosed()) throw Error("closed driver read");
    return oldRead();
  };
  await h.runner.run();
  await h.runner.waitIdle();
  assert.equal((await h.app()).state, "ready_for_approval");
  assert.equal((await h.app()).runtimeIssue, undefined);
  assert.equal(h.calls.filter((c) => c[1] === "upload").length, 2);
  assert.equal(
    h.calls.some((c) => c[1] === "submit"),
    false,
  );
});

test("R30 #2 late resume preparation cannot overwrite an answer saved while its model ran", async (t) => {
  const h = harness([{ fields: [name()], navigation: nav("submit") }]);
  t.after(() => h.runner.shutdown());
  await h.start();
  let finish, started;
  const ready = new Promise((resolve) => (started = resolve));
  const prepared = h.runner.prepareResume(async (bank) => {
    started();
    await new Promise((resolve) => (finish = resolve));
    return { bank, review: null };
  });
  await ready;
  await h.runner.putAnswerBank([{ ...h.saved().bank.facts[0], value: "Ada Lovelace" }]);
  finish();
  await assert.rejects(prepared, /stale/u);
  assert.equal((await h.runner.getAnswerBank()).facts[0].value, "Ada Lovelace");
});
