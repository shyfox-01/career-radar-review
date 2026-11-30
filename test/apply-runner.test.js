import test from "node:test";
import assert from "node:assert/strict";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { bankWith, field, AT } from "./apply-fixtures.js";
import { loginComplete } from "../src/desktop/apply-login.js";
import { createApplyNavigation, applyPartition } from "../src/desktop/apply-sessions.js";
import { createEntryResolver } from "../src/apply/entry.js";
import { explanationInput } from "../src/ai/explain-question.js";
import { applicationFields } from "../src/apply/reuse.js";

const HASH = "a".repeat(64);
const NAME = () => field("Full name", { key: "name", value: "", locator: { key: "name" } });
const UNKNOWN = () =>
  field("Your favourite constellation?", {
    key: "unknown",
    value: "",
    locator: { key: "unknown" },
  });
const DECLARE = () =>
  field("I certify that the information is true", {
    key: "declare",
    type: "checkbox",
    value: false,
    locator: { key: "declare" },
  });
const FILE = () =>
  field("Resume", { key: "resume", type: "file", value: [], locator: { key: "resume" } });

function harness({
  unknown = true,
  declaration = false,
  file = false,
  blockers = {},
  resolveEntry,
  onFill,
  onCreate,
  onSubmit,
  result = "success",
  getExplanations,
} = {}) {
  let saved = initialApplyState();
  saved.bank = bankWith({ value: "Ada Example", commonId: "full_name" });
  let hash = HASH;
  const calls = [];
  const created = [];
  const applied = [];
  let runner;
  const makeDriver = () => {
    let closed = false;
    let page = 0;
    let sent = false;
    const fields = [
      NAME(),
      ...(unknown ? [UNKNOWN()] : []),
      ...(declaration ? [DECLARE()] : []),
      ...(file ? [FILE()] : []),
    ];
    const driver = {
      fields,
      blockers: { ...blockers },
      isClosed: () => closed,
      load: async () => {
        calls.push("load");
        page = 0;
      },
      read: async () => {
        calls.push("read");
        return {
          url: "https://jobs.example.test/apply",
          title: sent ? "Application result" : "Application",
          supported: true,
          step: page === 0 ? "details" : "review",
          fields: sent && result === "success" ? [] : structuredClone(fields),
          blockers: { loginRequired: false, ...driver.blockers },
          entries: [],
          errors: sent && result === "error" ? ["Application not submitted"] : [],
          submissionRejected: sent && result === "error",
          confirmation:
            sent && result === "success"
              ? { text: "Thank you for applying. Application received." }
              : null,
          navigation:
            sent && result === "success"
              ? {}
              : {
                  [page === 0 ? "next" : "submit"]: {
                    buttons: [{ text: page === 0 ? "Next" : "Submit application" }],
                    ambiguous: false,
                  },
                },
        };
      },
      fill: async (plan) => {
        calls.push("fill");
        for (const item of plan)
          fields.find((f) => f.key === item.locator.key).value =
            item.checked ?? item.option ?? item.options ?? item.value;
        await onFill?.(runner, driver);
        return plan.map((item) => ({ ok: true, readback: item.value }));
      },
      click: async (kind) => {
        calls.push(kind);
        if (kind === "next") page++;
        if (kind === "submit") {
          sent = true;
          await onSubmit?.(runner);
        }
        return { ok: true };
      },
      upload: async (_locator, resume) => {
        calls.push("upload");
        assert.equal(resume.sha256, hash);
        fields.find((f) => f.type === "file").value = ["resume.pdf"];
        return { ok: true, readback: ["resume.pdf"] };
      },
      currentUrl: async () => "https://jobs.example.test/apply",
      show: async () => {
        calls.push("show");
      },
      hide: async () => {
        calls.push("hide");
      },
      close: async () => {
        closed = true;
        calls.push("close");
      },
    };
    created.push(driver);
    onCreate?.(driver);
    return driver;
  };
  const repository = {
    load: async () => structuredClone(saved),
    update: async (fn) => {
      saved = await fn(structuredClone(saved));
      return structuredClone(saved);
    },
  };
  const options = {
    repository,
    driverFactory: async () => makeDriver(),
    resolveEntry,
    hashResume: async () => hash,
    markApplied: async (app) => applied.push(app.id),
    now: () => AT,
    getExplanations,
  };
  runner = createApplyRunner(options);
  return {
    runner,
    calls,
    created,
    applied,
    repository,
    async restart() {
      await runner.shutdown();
      runner = createApplyRunner(options);
      this.runner = runner;
    },
    saved: () => saved,
    changeHash: () => {
      hash = "b".repeat(64);
    },
    async start(ids = ["a"]) {
      await runner.setResume({ path: "synthetic/resume.pdf", filename: "resume.pdf" });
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

// Mirrors runner-flow.html: no reader-recognized step label, hidden details on
// declaration, and all controls visible again on the final submit page.
function fixtureFlow({ result = "success" } = {}) {
  let reads = 0;
  return harness({
    declaration: true,
    file: true,
    result,
    onCreate(driver) {
      let stage = 0;
      const read = driver.read;
      const click = driver.click;
      driver.read = async () => {
        const page = await read();
        page.step = "";
        page.url += `?visit=${++reads}#render-${reads}`;
        page.runtimePage = reads;
        if (!page.confirmation) {
          page.fields = page.fields.filter((f) =>
            stage === 0 ? f.key !== "declare" : stage === 1 ? f.key === "declare" : true,
          );
          // The DOM reader marks every nonempty control as prefilled.
          for (const f of page.fields)
            f.prefilled = Array.isArray(f.value) ? f.value.length > 0 : !!f.value;
          page.navigation = {
            [stage < 2 ? "next" : "submit"]: {
              buttons: [{ text: stage < 2 ? "Next" : "Submit application" }],
            },
          };
        }
        return page;
      };
      driver.click = async (kind) => {
        if (kind === "next") stage++;
        return click(kind);
      };
    },
  });
}

for (const recovery of ["resume", "lost-window replay", "restart replay"]) {
  for (const result of ["success", "error"]) {
    test(`runner report27 reread and ${recovery} preserves answers through ${result}`, async (t) => {
      const h = fixtureFlow({ result });
      t.after(() => h.runner.shutdown());
      await h.start();
      let state = await h.runner.state();
      assert.deepEqual(
        state.todo.map((i) => i.field.question),
        ["Your favourite constellation?"],
      );
      const identity = state.applications[0].fields.find((f) => f.key === "name").pageIdentity;
      await h.runner.answer(state.todo[0].id, { value: "Orion" });
      await h.runner.waitIdle();
      state = await h.runner.state();
      assert.deepEqual(
        state.todo.map((i) => i.type),
        ["declaration"],
      );
      if (recovery === "lost-window replay") await h.created[0].close();
      if (recovery === "restart replay") await h.restart();
      await h.runner.answer(state.todo[0].id, { value: true });
      if (recovery === "restart replay") await h.runner.run();
      await h.runner.waitIdle();
      state = await h.runner.state();
      assert.equal(state.applications[0].state, "ready_for_approval");
      assert.deepEqual(
        state.todo.map((i) => i.type),
        ["approval"],
      );
      const name = state.applications[0].fields.find((f) => f.key === "name");
      assert.equal(name.pageIdentity, identity);
      assert.equal(name.selfOccurrence, 0);
      assert.equal(name.occurrence, 0);
      assert.equal(name.prefilled, false);
      assert.equal(state.applications[0].summary.length, 4);
      assert.equal(
        state.applications[0].summary.find((a) => a.fieldKey === "name").source,
        "answer_bank",
      );
      await h.runner.approve(["a"]);
      await h.runner.waitIdle();
      assert.equal(
        (await h.app()).state,
        result === "success" ? "submitted" : "ready_for_approval",
      );
      assert.equal(h.applied.length, result === "success" ? 1 : 0);
    });
  }
}

test("runner report27 Next distinguishes identical pages and keeps their one-off answers separate", async (t) => {
  const h = harness({
    unknown: false,
    onCreate(driver) {
      driver.fields.splice(0, 1, UNKNOWN());
      const read = driver.read;
      driver.read = async () => ({ ...(await read()), step: "Questions" });
      const click = driver.click;
      driver.click = async (kind) => {
        const result = await click(kind);
        if (kind === "next") driver.fields[0].value = "";
        return result;
      };
    },
  });
  t.after(() => h.runner.shutdown());
  await h.start();
  let item = (await h.runner.state()).todo[0];
  const firstIdentity = item.field.pageIdentity;
  await h.runner.answer(item.id, { value: "Orion" });
  await h.runner.waitIdle();
  item = (await h.runner.state()).todo[0];
  assert.equal(item.type, "question");
  assert.notEqual(item.field.pageIdentity, firstIdentity);
  assert.equal(item.field.occurrence, 1);
  assert.equal(h.created[0].fields[0].value, "");
  await h.runner.answer(item.id, { value: "Lyra" });
  await h.runner.waitIdle();
  assert.equal((await h.app()).state, "ready_for_approval");
  assert.deepEqual(
    (await h.app()).answers.map((a) => a.answer),
    ["Orion", "Lyra"],
  );
});

test("runner report27 pause before whole-page readback remembers its own writes", async (t) => {
  let paused = false;
  const h = harness({
    unknown: false,
    onFill(runner) {
      if (!paused) {
        paused = true;
        runner.pause();
      }
    },
    onCreate(driver) {
      const read = driver.read;
      driver.read = async () => {
        const page = await read();
        for (const f of page.fields) f.prefilled = !!f.value;
        return page;
      };
    },
  });
  t.after(() => h.runner.shutdown());
  await h.start();
  await h.runner.putAnswerBank([{ ...h.saved().bank.facts[0], value: "Ada Updated" }]);
  await h.runner.run();
  await h.runner.waitIdle();
  assert.equal((await h.app()).state, "ready_for_approval");
  assert.equal((await h.app()).answers[0].answer, "Ada Updated");
  assert.equal((await h.app()).answers[0].source, "answer_bank");
});

test("runner report27 a submit button does not reuse a false declaration on a new page", async (t) => {
  const h = harness({
    unknown: false,
    onCreate(driver) {
      driver.fields.splice(0, 1, DECLARE());
      const read = driver.read;
      driver.read = async () => ({ ...(await read()), step: "" });
    },
  });
  t.after(() => h.runner.shutdown());
  await h.start();
  const first = (await h.runner.state()).todo[0];
  await h.runner.answer(first.id, { value: false });
  await h.runner.waitIdle();
  const second = (await h.runner.state()).todo[0];
  assert.equal(second.type, "declaration");
  assert.notEqual(second.field.pageIdentity, first.field.pageIdentity);
  assert.equal(second.field.occurrence, 1);
});

test("runner report27 genuine website prefill still requires conflict confirmation", async (t) => {
  const h = harness({
    unknown: false,
    onCreate(driver) {
      Object.assign(driver.fields[0], { value: "Website Person", prefilled: true });
    },
  });
  t.after(() => h.runner.shutdown());
  await h.start();
  const item = (await h.runner.state()).todo[0];
  assert.equal(item.type, "confirm");
  assert.equal(item.result.reason, "prefilled_conflict");
  assert.equal(h.calls.includes("fill"), false);
});

test("report27 applicationFields counts unique page slots and survives reordered rereads", () => {
  const first = applicationFields([
    { ...NAME(), pageIdentity: "first" },
    { ...NAME(), key: "contact", pageIdentity: "first" },
  ]);
  const reread = applicationFields([...first].reverse(), [...first, ...first]);
  assert.deepEqual(
    reread.map((f) => [f.key, f.occurrence, f.selfOccurrence]),
    [
      ["contact", 1, 1],
      ["name", 0, 0],
    ],
  );
  const later = applicationFields([{ ...NAME(), pageIdentity: "second" }], [...first, ...reread]);
  assert.equal(later[0].occurrence, 2);
  assert.equal(later[0].selfOccurrence, 2);
  const replay = applicationFields([{ ...NAME(), pageIdentity: "first" }], [...first, ...later]);
  assert.equal(replay[0].occurrence, 0);
  assert.equal(replay[0].selfOccurrence, 0);
  const inserted = applicationFields(
    [
      { ...NAME(), key: "inserted", pageIdentity: "first" },
      { ...NAME(), pageIdentity: "first" },
    ],
    [first[0]],
  );
  assert.deepEqual(
    inserted.map((f) => [f.occurrence, f.selfOccurrence]),
    [
      [1, 1],
      [0, 0],
    ],
  );
});

test("runner report27 repeated Full name on one page still asks for the second person after reread", async (t) => {
  const h = harness({
    unknown: false,
    onCreate(driver) {
      driver.fields.push(
        field("Full name", { key: "contact", value: "", locator: { key: "contact" } }),
      );
    },
  });
  t.after(() => h.runner.shutdown());
  await h.start();
  const state = await h.runner.state();
  assert.equal(state.todo.length, 1);
  assert.equal(state.todo[0].field.key, "contact");
  assert.equal(state.todo[0].result.reason, "repeated_personal_field");
  assert.equal(state.todo[0].field.selfOccurrence, 1);
  await h.runner.answer(state.todo[0].id, { value: "Another Person" });
  await h.runner.waitIdle();
  assert.equal((await h.app()).state, "ready_for_approval");
  assert.equal(h.saved().bank.facts[0].value, "Ada Example");
});

test("runner report27 answering applicant Name leaves emergency contact Name pending", async (t) => {
  const h = harness({
    unknown: false,
    onCreate(driver) {
      driver.fields[0].question = "Name";
      driver.fields.push(
        field("Name", {
          key: "contact",
          context: "Emergency contact",
          value: "",
          locator: { key: "contact" },
        }),
      );
    },
  });
  t.after(() => h.runner.shutdown());
  await h.start();
  const first = (await h.runner.state()).todo.find((i) => i.field.key === "name");
  await h.runner.answer(first.id, { value: "Ada Example" });
  await h.runner.waitIdle();
  const pending = (await h.runner.state()).todo;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].field.key, "contact");
  assert.equal(pending[0].result.reason, "third_party_section");
  assert.equal(h.created[0].fields[1].value, "");
});

test("runner review26 cached kind_guess tightens both matching and pending cards", async () => {
  const h = harness({
    unknown: false,
    getExplanations: async () => [{ id: explanationInput(NAME()).id, kind_guess: "consent" }],
  });
  await h.start();
  assert.equal(h.calls.includes("fill"), false);
  const item = (await h.runner.state()).todo[0];
  assert.equal(item.type, "declaration");
  assert.equal(item.canReuse, false);
  await assert.rejects(h.runner.answer(item.id, { value: "Ada Example", reuse: true }));
  assert.equal(h.saved().bank.facts.length, 1);
  await h.runner.shutdown();
});

test("runner review26 a second contact on a later page asks without overwriting the applicant", async () => {
  const h = harness({
    unknown: false,
    onCreate: (driver) => {
      const click = driver.click;
      driver.click = async (kind) => {
        const result = await click(kind);
        if (kind === "next")
          driver.fields.push({
            ...NAME(),
            key: "second-name",
            value: "",
            locator: { key: "second-name" },
          });
        return result;
      };
    },
  });
  await h.start();
  const item = (await h.runner.state()).todo.find((i) => i.field?.key === "second-name");
  assert.equal(item.result.reason, "repeated_personal_field");
  assert.equal(h.created[0].fields[1].value, "");
  await h.runner.answer(item.id, { value: "Another Person" });
  await h.runner.waitIdle();
  assert.equal(h.saved().bank.facts[0].value, "Ada Example");
  assert.equal(h.created[0].fields[1].value, "Another Person");
  assert.equal((await h.app()).state, "ready_for_approval");
  await h.runner.shutdown();
});

test("runner complete flow pauses for unknown, resumes next page, approves, confirms and marks job applied", async () => {
  const h = harness();
  await h.start();
  assert.equal((await h.app()).state, "waiting_answers");
  const todo = (await h.runner.state()).todo.find((t) => t.type === "question");
  await h.runner.answer(todo.id, { value: "Orion" });
  await h.runner.waitIdle();
  const ready = await h.app();
  assert.equal(ready.state, "ready_for_approval");
  assert.equal(ready.summary.length, 2);
  assert.equal(h.calls.filter((v) => v === "submit").length, 0);
  await h.runner.approve(["a"]);
  await h.runner.waitIdle();
  assert.equal((await h.app()).state, "submitted");
  assert.deepEqual(h.applied, ["a"]);
  assert.match((await h.app()).receipt.text, /Application received/u);
  assert.equal(JSON.stringify(h.saved()).includes("locator"), false);
  await h.runner.shutdown();
});

test("runner rescans dependent questions and refuses mismatched whole-page readback", async () => {
  const h = harness({
    unknown: false,
    onFill: (_runner, driver) => {
      if (!driver.fields.some((f) => f.key === "unknown")) driver.fields.push(UNKNOWN());
    },
  });
  await h.start();
  assert.equal((await h.app()).state, "waiting_answers");
  assert.equal((await h.runner.state()).todo.filter((t) => t.type === "question").length, 1);
  await h.runner.shutdown();
  const conflict = harness({
    unknown: false,
    onFill: (_runner, driver) => {
      driver.fields[0].value = "Website reset";
    },
  });
  await conflict.start();
  assert.equal((await conflict.app()).reason, "readback_mismatch");
  assert.equal(conflict.calls.includes("next"), false);
  await conflict.runner.shutdown();
});

test("runner preserves replacement questions from confirm rejection until explicitly answered", async () => {
  const h = harness({
    unknown: false,
    onCreate: (driver) => {
      driver.fields[0].value = "Website prefill";
      driver.fields[0].prefilled = true;
    },
  });
  await h.start();
  const confirm = (await h.runner.state()).todo.find((t) => t.type === "confirm");
  assert.ok(confirm);
  const result = await h.runner.answer(confirm.id, { same: false });
  assert.equal(result.item.type, "question");
  const todo = (await h.runner.state()).todo;
  assert.equal(
    todo.some((t) => t.type === "confirm"),
    false,
  );
  await h.runner.answer(result.item.id, { value: "Person confirmed name" });
  await h.runner.waitIdle();
  assert.equal((await h.app()).state, "ready_for_approval");
  assert.equal(h.created[0].fields[0].value, "Person confirmed name");
  await h.runner.shutdown();
});

for (const blocker of ["loginRequired", "captcha"])
  test(`runner ${blocker} shows user window without filling credentials or challenging the site`, async () => {
    const h = harness({ blockers: { [blocker]: true } });
    await h.start();
    assert.equal((await h.runner.state()).loginQueue.length, blocker === "captcha" ? 0 : 1);
    if (blocker === "loginRequired") {
      assert.equal(h.calls.includes("show"), false);
      await h.runner.startLogins();
    }
    if (blocker === "captcha")
      assert.ok((await h.runner.state()).todo.some((item) => item.type === "verification"));
    assert.equal(h.calls.includes("show"), true);
    assert.equal(h.calls.includes("fill"), false);
    assert.equal(h.calls.includes("submit"), false);
    await h.runner.shutdown();
  });

test("runner maps per-application boolean answers to visible options", async () => {
  const h = harness({
    onCreate: (driver) => {
      Object.assign(driver.fields[1], {
        type: "radio",
        question: "Are you willing to travel?",
        options: ["Yes", "No"],
        optionsComplete: true,
      });
    },
  });
  await h.start();
  const question = (await h.runner.state()).todo.find((t) => t.type === "question");
  await h.runner.answer(question.id, { value: false });
  await h.runner.waitIdle();
  assert.equal(h.created[0].fields[1].value, "No");
  assert.equal((await h.app()).state, "ready_for_approval");
  await h.runner.shutdown();
});

test("runner resume hash mismatch invalidates approval and requires verified reupload", async () => {
  const h = harness({ unknown: false, file: true });
  await h.start();
  h.changeHash();
  await h.runner.approve(["a"]);
  await h.runner.waitIdle();
  assert.equal((await h.app()).state, "ready_for_approval");
  assert.equal((await h.app()).resumeSha256, "b".repeat(64));
  assert.equal(h.calls.includes("submit"), false);
  assert.ok(h.calls.filter((v) => v === "upload").length >= 2);
  await h.runner.shutdown();
});

test("runner changed website answer after approval returns to approval without submit", async () => {
  const h = harness({ unknown: false });
  await h.start();
  h.runner.pause();
  await h.runner.approve(["a"]);
  h.created[0].fields[0].value = "Changed by website";
  await h.runner.run();
  await h.runner.waitIdle();
  assert.equal((await h.app()).state, "ready_for_approval");
  assert.equal((await h.app()).reason, "answers_changed");
  assert.ok((await h.app()).errors.includes("Full name"));
  assert.equal(h.calls.includes("submit"), false);
  await h.runner.shutdown();
});

test("runner missing prior-page evidence blocks submission instead of trusting cached answers", async () => {
  const h = harness({ unknown: false });
  await h.start();
  h.runner.pause();
  await h.runner.approve(["a"]);
  h.created[0].fields.length = 0;
  await h.runner.run();
  await h.runner.waitIdle();
  assert.equal((await h.app()).reason, "answers_changed");
  assert.equal(h.calls.includes("submit"), false);
  await h.runner.shutdown();
});

test("runner unknown submission freezes across run and restart without retry", async () => {
  const h = harness({ unknown: false, result: "unknown" });
  await h.start();
  await h.runner.approve(["a"]);
  await h.runner.waitIdle();
  assert.equal((await h.app()).state, "submit_unknown");
  await h.runner.run();
  await h.runner.waitIdle();
  await assert.rejects(h.runner.approve(["a"]));
  assert.equal(h.calls.filter((v) => v === "submit").length, 1);
  const restarted = createApplyRunner({
    repository: h.repository,
    driverFactory: () => {
      throw Error("must not create window");
    },
  });
  await restarted.run();
  await restarted.waitIdle();
  assert.equal((await restarted.state()).applications[0].state, "submit_unknown");
  await h.runner.shutdown();
});

test("runner crash after durable submitting intent recovers as submit_unknown", async () => {
  const data = initialApplyState();
  data.applications.push({ id: "a", org: "Test", state: "submitting", events: [] });
  const runner = createApplyRunner({
    repository: { load: async () => data, update: async (fn) => fn(data) },
  });
  assert.equal((await runner.state()).applications[0].state, "submit_unknown");
});

for (const [blocker, reason] of [
  ["directSubmitEntry", "direct_submit_entry"],
  ["applicationLimit", "application_limit"],
])
  test(`runner blocks ${blocker} without clicking`, async () => {
    const h = harness({ blockers: { [blocker]: true } });
    await h.start();
    assert.equal((await h.app()).reason, reason);
    assert.equal(
      h.calls.some((c) => ["fill", "next", "submit"].includes(c)),
      false,
    );
    await h.runner.shutdown();
  });

test("runner session expiry preserves approval state and queues login once per site", async () => {
  const h = harness({ unknown: false });
  await h.start(["a", "b"]);
  h.runner.pause();
  await h.runner.approve(["a", "b"]);
  h.created.forEach((d) => {
    d.blockers.loginRequired = true;
  });
  await h.runner.run();
  await h.runner.waitIdle();
  const state = await h.runner.state();
  assert.equal(state.loginQueue.length, 1);
  assert.equal(state.loginQueue[0].applicationIds.length, 2);
  assert.equal((await h.app()).state, "approved");
  assert.equal(h.calls.includes("submit"), false);
  h.created[0].blockers.loginRequired = false;
  await h.runner.login(state.loginQueue[0].siteKey, { action: "done" });
  await h.runner.waitIdle();
  assert.equal((await h.app()).accountCreated, true);
  await h.runner.shutdown();
});

test("runner declarations require an answer for each application even with reference in bank", async () => {
  const h = harness({ unknown: false, declaration: true });
  await h.start(["a", "b"]);
  const todos = (await h.runner.state()).todo.filter((t) => t.type === "declaration");
  assert.equal(todos.length, 2);
  await h.runner.answer(todos.find((t) => t.waiting.includes("a")).id, { value: true });
  await h.runner.waitIdle();
  assert.equal((await h.app("a")).state, "ready_for_approval");
  assert.equal((await h.app("b")).state, "waiting_answers");
  assert.equal(h.created[1].fields.find((f) => f.key === "declare").value, false);
  await h.runner.shutdown();
});

test("runner pause stops at the next field boundary and defers pause during submission", async () => {
  const h = harness({ onFill: (runner) => runner.pause() });
  await h.start();
  assert.equal(h.calls.filter((c) => c === "fill").length, 1);
  assert.equal(h.calls.includes("next"), false);
  await h.runner.shutdown();
  const submit = harness({ unknown: false, onSubmit: (runner) => runner.pause() });
  await submit.start();
  await submit.runner.approve(["a"]);
  await submit.runner.waitIdle();
  assert.equal((await submit.app()).state, "submitted");
  assert.deepEqual(submit.applied, ["a"]);
  await submit.runner.shutdown();
});

test("runner Easy Apply is blocked and unsupported sources need adapters", async () => {
  const h = harness({ resolveEntry: async () => ({ blocked: "easy_apply" }) });
  await h.start();
  assert.equal((await h.app()).reason, "easy_apply");
  assert.equal(h.created.length, 0);
  const resolve = createEntryResolver();
  assert.equal(
    (await resolve({ entryUrl: "https://www.mycareersfuture.gov.sg/job/example" })).blocked,
    "needs_adapter",
  );
  assert.equal(
    (await resolve({ entryUrl: "https://sg.jobstreet.com/job/1" })).blocked,
    "needs_adapter",
  );
  // A LinkedIn job already moved on to the company's site is resolved there, not on LinkedIn.
  const workday = "https://acme.wd3.myworkdayjobs.com/en-US/careers/job/7";
  const viaLinkedIn = createEntryResolver({
    linkedin: async () => ({ blocked: "needs_adapter" }),
  });
  assert.deepEqual(await viaLinkedIn({ entryUrl: workday, sourceId: "sg-linkedin" }), {
    url: workday,
    kind: "direct",
  });
  assert.equal(
    (
      await viaLinkedIn({
        entryUrl: "https://www.linkedin.com/jobs/view/7",
        sourceId: "sg-linkedin",
      })
    ).blocked,
    "needs_adapter",
  );
  await h.runner.shutdown();
});

test("runner closed window replays persisted answers from the entry", async () => {
  const h = harness();
  await h.start();
  await h.created[0].close();
  const todo = (await h.runner.state()).todo.find((t) => t.type === "question");
  await h.runner.answer(todo.id, { value: "Orion" });
  await h.runner.waitIdle();
  assert.equal(h.created.length, 2);
  assert.equal(h.created[1].fields[0].value, "Ada Example");
  assert.equal((await h.app()).state, "ready_for_approval");
  await h.runner.shutdown();
});

test("runner explicit submission rejection returns to approval and does not retry", async () => {
  const h = harness({ unknown: false, result: "error" });
  await h.start();
  await h.runner.approve(["a"]);
  await h.runner.waitIdle();
  assert.equal((await h.app()).state, "ready_for_approval");
  assert.deepEqual((await h.app()).errors, ["Application not submitted"]);
  await h.runner.run();
  await h.runner.waitIdle();
  assert.equal(h.calls.filter((c) => c === "submit").length, 1);
  await h.runner.shutdown();
});

test("login requires two signals and never accepts password, challenge or email confirmation pages", () => {
  assert.equal(
    loginComplete(
      { blockers: { loginRequired: false }, fields: [{}] },
      "https://example.test/login",
    ),
    true,
  );
  assert.equal(
    loginComplete({ blockers: { loginRequired: false }, fields: [] }, "https://example.test/login"),
    false,
  );
  assert.equal(
    loginComplete(
      { blockers: { loginRequired: true }, fields: [{}] },
      "https://example.test/apply",
    ),
    false,
  );
  assert.equal(
    loginComplete(
      { blockers: { loginRequired: false }, fields: [{}], humanRequired: true },
      "https://example.test/apply",
    ),
    false,
  );
});

test("application partitions are stable tenant-specific and navigation checks redirects and observed SAML hosts", () => {
  assert.equal(applyPartition("lever.co:one"), applyPartition("lever.co:one"));
  assert.notEqual(applyPartition("lever.co:one"), applyPartition("lever.co:two"));
  const policy = createApplyNavigation("https://company.example/careers");
  assert.equal(policy.classify("https://jobs.lever.co/acme"), "internal");
  assert.equal(policy.classify("https://accounts.google.com/o/oauth2"), "internal");
  assert.equal(policy.classify("https://lever.co.evil.test/"), "external");
  assert.equal(policy.classify("javascript:alert(1)"), "blocked");
  assert.equal(policy.classify("https://sso.example/saml/login"), "external");
  assert.equal(
    policy.classify("https://sso.example/saml/login", { interactive: true }),
    "internal",
  );
  assert.equal(policy.classify("https://sso.example/complete"), "internal");
});

test("an uploaded resume is never a question for the person; the page waits only on real questions", async () => {
  const h = harness({ unknown: true, file: true });
  await h.start();
  const app = await h.app();
  assert.equal(app.state, "waiting_answers");
  assert.ok(h.calls.includes("upload"));
  const questions = (await h.runner.state()).todo.filter((t) => t.type === "question");
  assert.deepEqual(
    questions.map((t) => t.field.question),
    ["Your favourite constellation?"],
  );
  await h.runner.shutdown();
});
