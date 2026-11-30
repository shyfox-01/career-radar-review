import test from "node:test";
import assert from "node:assert/strict";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { emptyAnswerBank, putFact } from "../src/apply/answer-bank.js";
import { matchQuestion } from "../src/apply/match.js";
import { classifyButton, identifyPlatform, workdayStepKind } from "../src/apply/page/platforms.js";
import { field, AT } from "./apply-fixtures.js";

const HASH = "c".repeat(64);
const WD = "https://acme.wd3.myworkdayjobs.com/en-US/careers/job/Analyst_1";
// Every Workday page lists all step names, "Review" included, in its progress bar.
const PROGRESS =
  "Autofill with Resume / My Information / My Experience / Voluntary Disclosures / Review";
const nav = (kind, text) => ({ [kind]: { buttons: [{ text }], ambiguous: false } });
const page = (extra) => ({
  url: WD,
  title: "Careers",
  platform: "workday",
  supported: true,
  accountMarker: true,
  pageKind: "form",
  mainText: PROGRESS,
  blockers: {},
  errors: [],
  entries: [],
  fields: [],
  unreadable: [],
  ...extra,
});
const at = (key, question, extra = {}) =>
  field(question, { key, locator: { key }, value: "", ...extra });
const search = (key, question, extra = {}) =>
  at(key, question, { type: "combobox", searchable: true, optionsComplete: false, ...extra });
// Choices a search menu would offer once the person types.
const CHOICES = {
  code: ["Singapore (+65)", "China (+86)"],
  hear: ["Job Board", "Social Media", "Employee Referral"],
  nested: ["Job Board", "Social Media"],
};
function pages() {
  return [
    page({ step: "", entries: [{ kind: "apply", text: "Apply" }] }),
    page({
      step: "",
      entries: [
        { kind: "resume", text: "Autofill with Resume" },
        { kind: "manual", text: "Apply Manually" },
      ],
    }),
    page({
      step: "Autofill with Resume",
      fields: [at("resume", "Resume/CV", { type: "file", required: true, value: [] })],
      navigation: nav("next", "Continue"),
    }),
    page({
      step: "My Information",
      fields: [
        at("first", "First Name", { required: true }),
        search("code", "Country Phone Code", { dialCode: true }),
        at("phone", "Phone Number", { dialCodeSeparate: true }),
        search("hear", "Country of Residence"),
      ],
      unreadable: ["Signature"],
      navigation: nav("next", "Save and Continue"),
    }),
    page({
      step: "My Experience",
      fields: [
        at("cv", "Resume/CV", { type: "file", value: ["synthetic.pdf"] }),
        at("title1", "Job Title", {
          value: "Analyst",
          prefilled: true,
          context: "Work Experience 1",
          sectionType: "employment",
          repeatIndex: 0,
        }),
      ],
      navigation: nav("next", "Save and Continue"),
    }),
    page({
      step: "Voluntary Disclosures",
      pageKind: "voluntary",
      fields: [
        search("gender", "Gender", { sectionType: "voluntary", context: "Voluntary Disclosures" }),
        at("veteran", "Veteran Status", {
          type: "radio",
          options: ["I am a veteran", "I am not a veteran"],
          sectionType: "voluntary",
          context: "Voluntary Disclosures",
        }),
      ],
      navigation: nav("next", "Save and Continue"),
    }),
    page({
      step: "Review",
      pageKind: "review",
      fields: [],
      navigation: nav("submit", "Submit"),
    }),
  ];
}
function bank() {
  let value = emptyAnswerBank();
  for (const [id, commonId, answer, phrasing] of [
    ["first", "first_name", "Ada", "First Name"],
    ["code", "phone_country_code", "+65", "Country Phone Code"],
    ["phone", "phone", "+65 9123 4567", "Phone Number"],
    ["hear", "country", "Singapore", "Country of Residence"],
    // A fact the voluntary step must never use.
    ["gender", null, "Female", "Gender"],
  ])
    value = putFact(
      value,
      {
        id,
        ...(commonId ? { commonId } : {}),
        kind: "fact",
        valueType: "text",
        value: answer,
        scope: "global",
        phrasings: [phrasing],
        confirmedAt: AT,
      },
      { at: AT },
    );
  return value;
}
function harness(forms = pages(), { onDriver = () => {}, ...options } = {}) {
  let saved = initialApplyState();
  saved.bank = bank();
  const calls = [];
  const plans = [];
  let driver;
  const runner = createApplyRunner({
    repository: {
      load: async () => structuredClone(saved),
      update: async (fn) => {
        saved = await fn(saved);
      },
    },
    driverFactory: async (app) => {
      let index = 0;
      let closed = false;
      driver = {
        forms,
        index: () => index,
        isClosed: () => closed,
        load: async () => {
          calls.push("load");
          index = 0;
        },
        read: async () => structuredClone(forms[index]),
        fill: async (plan, options) => {
          plans.push({ plan: structuredClone(plan), options });
          return plan.map((p) => {
            const target = forms[index].fields.find((f) => f.key === p.locator.key);
            if (target.searchable) {
              const choices = CHOICES[target.key] ?? [];
              let chosen = choices.filter((c) => c === p.option);
              if (!chosen.length && p.dialCode)
                chosen = choices.filter((c) => c.endsWith(`(${p.option})`));
              if (target.key === "hear" && !chosen.length)
                return { ok: false, reason: "hierarchical_option" };
              if (chosen.length !== 1) return { ok: false, reason: "option_not_found" };
              target.value = chosen[0];
              return chosen[0] === p.option ? { ok: true } : { ok: true, chosen: chosen[0] };
            }
            target.value = p.checked ?? p.option ?? p.value;
            return { ok: true };
          });
        },
        upload: async (locator) => {
          calls.push("upload");
          forms[index].fields.find((f) => f.key === locator.key).value = ["synthetic.pdf"];
          return { ok: true, readback: ["synthetic.pdf"] };
        },
        click: async (kind, text) => {
          calls.push(`${kind}:${text}`);
          index++;
          return { ok: true };
        },
        show: async () => calls.push("show"),
        hide: async () => {},
        close: async () => {
          closed = true;
        },
        currentUrl: async () => WD,
      };
      void app;
      onDriver(
        driver,
        () => index,
        (value) => (index = value),
      );
      return driver;
    },
    hashResume: async () => HASH,
    getWorkspace: async () => ({ resume: { sha256: HASH }, preferences: {} }),
    now: () => AT,
    ...options,
  });
  return {
    runner,
    calls,
    plans,
    forms,
    saved: () => saved,
    driver: () => driver,
    async start() {
      await runner.setResume({ path: "C:/resumes/synthetic.pdf", filename: "synthetic.pdf" });
      await runner.queue([{ id: "a", org: "Acme", entryUrl: WD }]);
      await runner.run();
      await runner.waitIdle();
    },
    async state() {
      return runner.state();
    },
    async continue() {
      await runner.answer("manual_page:a", { action: "done" });
      await runner.waitIdle();
    },
  };
}
const filledKeys = (plans) => plans.flatMap(({ plan }) => plan.map((p) => p.locator.key));

test("Workday labels, steps and platform are recognised", () => {
  assert.deepEqual(identifyPlatform("ocbc.wd102.myworkdayjobs.com"), {
    platform: "workday",
    supported: true,
  });
  for (const [text, kind] of [
    ["Autofill with Resume", "resume"],
    ["使用简历自动填写", "resume"],
    ["Apply Manually", "manual"],
    ["Use My Last Application", "last_application"],
    ["Save and Continue", "next"],
    ["保存并继续", "next"],
    ["Review", "review"],
    ["Submit", "submit"],
  ])
    assert.equal(classifyButton(text), kind, text);
  assert.equal(workdayStepKind("Review"), "review");
  assert.equal(workdayStepKind("审核"), "review");
  assert.equal(workdayStepKind("Voluntary Disclosures"), "voluntary");
  assert.equal(workdayStepKind("Self Identify"), "voluntary");
  assert.equal(workdayStepKind("自我认定"), "voluntary");
  assert.equal(workdayStepKind("Voluntary Self-Identification"), "voluntary");
  assert.equal(workdayStepKind("Self-Identification of Disability"), "voluntary");
  assert.equal(workdayStepKind("Review and Submit"), "form");
  assert.equal(workdayStepKind("My Information"), "form");
  // The whole progress bar is not a step name.
  assert.equal(workdayStepKind(PROGRESS), "form");
});

test("a search menu is filled by typing only when the page cannot list its choices", () => {
  const facts = bank();
  const menu = search("hear", "Country of Residence");
  assert.deepEqual(
    [matchQuestion(menu, facts, { searchOptions: true, org: "Acme" })].map((r) => [
      r.status,
      r.value,
    ]),
    [["fill", "Singapore"]],
  );
  assert.equal(matchQuestion(menu, facts, { org: "Acme" }).status, "confirm");
  // Voluntary disclosures are the person's, even with a matching fact.
  assert.equal(
    matchQuestion(search("gender", "Gender", { sectionType: "voluntary" }), facts, {
      searchOptions: true,
    }).status,
    "user_only",
  );
});

test("AC-5..AC-8 Workday steps are filled, handed over and stopped at Review without submitting", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  await h.start();
  // Apply, then "Autofill with Resume" (preferred over Apply Manually), then the steps.
  assert.deepEqual(h.calls.slice(0, 4), [
    "load",
    "entry:Apply",
    "entry:Autofill with Resume",
    "upload",
  ]);
  let state = await h.state();
  let app = state.applications[0];
  assert.equal(app.state, "waiting_answers");
  assert.equal(app.reason, "manual_page");
  assert.equal(app.autofilled, true);
  // The step list's "Review" did not end the application on an early step.
  assert.ok(!h.calls.some((c) => c.startsWith("submit")));
  const task = state.todo.find((item) => item.type === "manual_page");
  assert.equal(task.step, "My Information");
  assert.deepEqual(
    task.fields.map((f) => f.question),
    ["Country of Residence", "Signature"],
  );
  // A field for the window never becomes a to-do question the person cannot answer here.
  assert.ok(!state.todo.some((item) => item.field?.key === "hear"));
  // The window stays hidden: the checklist opens it only when the person chooses 去填写.
  assert.ok(!h.calls.includes("show"));
  const info = h.forms[3].fields;
  assert.equal(info.find((f) => f.key === "first").value, "Ada");
  // "+65" chose exactly the "(+65)" entry; the number field took the rest.
  assert.equal(info.find((f) => f.key === "code").value, "Singapore (+65)");
  assert.equal(info.find((f) => f.key === "phone").value, "9123 4567");
  // The nested menu was not given a "close" choice.
  assert.equal(info.find((f) => f.key === "hear").value, "");
  assert.equal(
    h.plans.find(({ plan }) => plan[0].locator.key === "code").options.optionTimeoutMs,
    4000,
  );

  // The person chooses in the window and presses 继续.
  info.find((f) => f.key === "hear").value = "Employee Referral";
  await h.continue();
  state = await h.state();
  app = state.applications[0];
  assert.equal(app.reason, "manual_page");
  assert.equal(h.driver().index(), 5);
  // My Experience: the resume already on the page was not uploaded again, and the job
  // Workday read from the resume stands.
  assert.equal(h.calls.filter((c) => c === "upload").length, 1);
  assert.equal(app.answers.find((a) => a.fieldKey === "title1").source, "website");
  // Voluntary Disclosures: nothing filled, even with a "Gender" fact in the bank.
  assert.ok(!filledKeys(h.plans).some((key) => ["gender", "veteran"].includes(key)));
  assert.deepEqual(
    state.todo.find((item) => item.type === "manual_page").fields.map((f) => f.question),
    ["Gender", "Veteran Status"],
  );
  assert.ok(!state.todo.some((item) => item.type === "declaration"));

  const disclosure = h.forms[5].fields;
  disclosure.find((f) => f.key === "gender").value = "Prefer not to say";
  disclosure.find((f) => f.key === "veteran").value = "I am not a veteran";
  await h.continue();
  state = await h.state();
  app = state.applications[0];
  assert.equal(app.state, "ready_for_approval");
  assert.ok(!h.calls.some((c) => c.startsWith("submit")));
  const approval = state.todo.find((item) => item.type === "approval");
  const source = (key) => approval.answers.find((a) => a.fieldKey === key).source;
  assert.equal(source("hear"), "window");
  assert.equal(source("gender"), "window");
  assert.equal(source("first"), "answer_bank");
  assert.equal(approval.answers.find((a) => a.fieldKey === "code").answer, "Singapore (+65)");
});

test("a phone number whose country code cannot be split off is left for the window", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  h.saved().bank.facts.find((f) => f.id === "phone").value = "+6591234567";
  await h.start();
  const state = await h.state();
  const app = state.applications[0];
  // Not a to-do question the list cannot show: the person types it in the window.
  assert.equal(app.reason, "manual_page");
  const task = state.todo.find((item) => item.type === "manual_page");
  assert.ok(task.fields.some((f) => f.question === "Phone Number"));
  assert.equal(h.forms[3].fields.find((f) => f.key === "phone").value, "");
  assert.ok(!h.calls.some((c) => c.startsWith("submit")));
});

test("AC-8 继续 waits until a required window field is filled and the same page is shown", async (t) => {
  const forms = pages();
  forms[3].fields.find((f) => f.key === "hear").required = true;
  const h = harness(forms);
  t.after(() => h.runner.shutdown());
  await h.start();
  await assert.rejects(h.runner.answer("manual_page:a", { action: "done" }), /必填/u);
  forms[3].fields.find((f) => f.key === "hear").value = "Job Board";
  forms[3].step = "My Experience";
  await assert.rejects(h.runner.answer("manual_page:a", { action: "done" }), /切换页面/u);
  forms[3].step = "My Information";
  await h.continue();
  assert.equal(h.driver().index(), 5);
});

test("a Workday step with a Submit button but no Review step is not sent for approval", async (t) => {
  const forms = [
    page({
      step: "Application Questions",
      fields: [],
      navigation: { ...nav("next", "Save and Continue"), ...nav("submit", "Submit") },
    }),
  ];
  forms[0].navigation = {
    next: { buttons: [{ text: "Save and Continue" }], ambiguous: false },
    submit: { buttons: [{ text: "Submit" }], ambiguous: false },
  };
  forms.push(page({ step: "Review", pageKind: "review", navigation: nav("submit", "Submit") }));
  const h = harness(forms);
  t.after(() => h.runner.shutdown());
  await h.start();
  assert.deepEqual(h.calls, ["load", "next:Save and Continue"]);
  assert.equal((await h.state()).applications[0].state, "ready_for_approval");
});

test("a sign-in dialog over Apply sends the application to sign-in, with a step note only", async (t) => {
  const forms = pages();
  const h = harness(forms, {
    onDriver(driver) {
      driver.click = async (kind, text) => {
        h.calls.push(`${kind}:${text}`);
        return { ok: false, reason: "covered", covered: "sign_in", change: "none" };
      };
    },
  });
  t.after(() => h.runner.shutdown());
  await h.start();
  const state = await h.state();
  const app = state.applications[0];
  assert.equal(app.loginPending, true);
  assert.ok(state.loginQueue.some((item) => item.applicationIds.includes("a")));
  assert.deepEqual(
    app.steps.filter((s) => s.name === "click_covered").map(({ kind, covered }) => [kind, covered]),
    [["entry", "sign_in"]],
  );
  assert.ok(!h.calls.some((c) => c.startsWith("submit")));
});

test("after an approved Submit, a lingering Review is read again and Workday's completed address is the receipt", async (t) => {
  const forms = [page({ step: "Review", pageKind: "review", navigation: nav("submit", "Submit") })];
  const completed = page({
    url: "https://acme.wd3.myworkdayjobs.com/en-US/careers/jobTasks/completed/application",
    step: "",
    pageKind: "form",
    completedApplication: true,
  });
  let reads = 0;
  let sent = false;
  const h = harness(forms, {
    submitRereadMs: 1,
    onDriver(driver) {
      const read = driver.read;
      driver.read = async () => {
        if (!sent) return read();
        // Review stays on screen for two reads after the click.
        return ++reads <= 2 ? read() : structuredClone(completed);
      };
      driver.click = async (kind, text) => {
        h.calls.push(`${kind}:${text}`);
        if (kind === "submit") sent = true;
        return { ok: true, change: "changed" };
      };
    },
  });
  t.after(() => h.runner.shutdown());
  await h.start();
  assert.equal((await h.state()).applications[0].state, "ready_for_approval");
  await h.runner.approve(["a"]);
  await h.runner.waitIdle();
  const app = (await h.state()).applications[0];
  assert.equal(app.state, "submitted");
  assert.equal(reads, 3);
  assert.equal(app.receipt.text, "Workday 显示申请已完成");
  assert.deepEqual(
    h.calls.filter((c) => c.startsWith("submit")),
    ["submit:Submit"],
  );
});

test("a value the site ignores when set by script is typed with keys once", async (t) => {
  const forms = pages();
  const h = harness(forms, {
    onDriver(driver, index) {
      const fill = driver.fill;
      driver.fill = async (plan, options) => {
        if (plan[0].locator.key !== "first") return fill(plan, options);
        h.plans.push({ plan: structuredClone(plan), options });
        return [{ ok: false, reason: "readback_mismatch" }];
      };
      driver.type = async (locator, value) => {
        h.calls.push(`type:${locator.key}`);
        forms[index()].fields.find((f) => f.key === locator.key).value = value;
        return { ok: true };
      };
    },
  });
  t.after(() => h.runner.shutdown());
  await h.start();
  const app = (await h.state()).applications[0];
  assert.deepEqual(
    h.calls.filter((c) => c.startsWith("type:")),
    ["type:first"],
  );
  assert.equal(h.forms[3].fields.find((f) => f.key === "first").value, "Ada");
  assert.ok(app.steps.some((s) => s.name === "typed"));
  assert.equal(app.reason, "manual_page");
});

test("a box that still rewrites the typed value is left for the person, not a stopped application", async (t) => {
  const forms = pages();
  const h = harness(forms, {
    onDriver(driver, index) {
      const fill = driver.fill;
      driver.fill = async (plan, options) => {
        if (plan[0].locator.key !== "first") return fill(plan, options);
        return [{ ok: false, reason: "readback_mismatch" }];
      };
      // Like Lever's location search: the box keeps all but the last letter.
      driver.type = async (locator, value) => {
        h.calls.push(`type:${locator.key}`);
        forms[index()].fields.find((f) => f.key === locator.key).value = value.slice(0, -1);
        return { ok: true };
      };
    },
  });
  t.after(() => h.runner.shutdown());
  await h.start();
  const app = (await h.state()).applications[0];
  assert.deepEqual(
    h.calls.filter((c) => c.startsWith("type:")),
    ["type:first"],
  );
  assert.notEqual(app.reason, "fill_failed");
  assert.ok(app.windowFields.some((w) => w.fieldKey === "first"));
  assert.deepEqual(
    h.calls.filter((c) => c.startsWith("submit")),
    [],
  );
});
