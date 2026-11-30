import test from "node:test";
import assert from "node:assert/strict";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { emptyAnswerBank, putFact } from "../src/apply/answer-bank.js";
import {
  createModelChooser,
  entryAllowed,
  fieldAllowed,
  optionAllowed,
  parseChoice,
  entryPrompt,
} from "../src/apply/choices.js";
import { OPTIONS } from "./fixtures/apply/real/labels.js";
import { field, AT } from "./apply-fixtures.js";

const HASH = "d".repeat(64);
const URL_JOB = "https://job-boards.greenhouse.io/acme/jobs/1";
const PHONE = "+65 9123 4567";
const ERROR_TEXT = "Synthetic site error: the value 4567 is not accepted";

// --- Program checks on model answers (spec 2.2) ------------------------------------------

test("an entry choice must be an application's way in, never sign-in, share, search or cookie", () => {
  for (const text of ["Apply", "APPLY FOR THIS JOB", "Apply Now", "申请", "I'm interested"])
    assert.equal(entryAllowed(text), true, text);
  for (const text of [
    "Sign in",
    "登录",
    "Share on LinkedIn",
    "Search jobs",
    "Accept All",
    "Accept Necessary Cookies Only",
    "Apply with LinkedIn",
    "Easy Apply",
    "Submit application",
    "Refer a friend",
    "Use my last application",
    "My Job Page",
    "接受 Cookie",
  ])
    assert.equal(entryAllowed(text), false, text);
});

test("a model's item whose kind of answer does not fit the field is refused, in any field of work", () => {
  const menu = (options) => ({ type: "select", options });
  for (const [item, question, extra] of [
    // A status from a fixed list into a free-text box that does not ask for it.
    ["residency", "Current location", {}],
    ["work_pass", "Nursing registration body", {}],
    ["nationality", "Hospital or clinic name", {}],
    ["residency", "目前所在城市", {}],
    // A yes/no into a free-text box whose question is not a yes/no question.
    ["previous_employment", "Current company", {}],
    ["previous_employment", "Hospital you currently work at", {}],
    ["driving_license", "Vehicle class held", {}],
    // A date into a free-text box that asks for no date.
    ["start_date", "Preferred shift pattern", {}],
    // Clearly the wrong kind of field.
    ["employer", "Current company", { type: "checkbox" }],
    ["driving_license", "Licence expiry", { type: "date" }],
    ["gpa", "Date of birth", { type: "date" }],
    ["travel", "Contact number", { type: "tel" }],
    ["employer", "Have you worked here before?", menu(["Yes", "No"])],
    ["needs_sponsorship", "Residency", menu(["Citizen", "Permanent resident", "Foreigner"])],
  ])
    assert.equal(fieldAllowed(item, field(question, extra)), null, `${item} <- ${question}`);
  for (const [item, question, extra] of [
    ["residency", "Residency status", {}],
    ["residency", "Are you a citizen or permanent resident?", {}],
    ["country", "Country", {}],
    ["degree", "Degree", {}],
    ["previous_employment", "Have you worked for this company before?", {}],
    ["driving_license", "Do you hold a valid driving licence?", {}],
    ["travel", "是否愿意出差", {}],
    ["start_date", "When could you join us?", {}],
    ["graduation", "毕业时间", {}],
    ["employer", "Current employer", {}],
    ["city", "Current location", {}],
    ["gpa", "What is your GPA?", {}],
    ["phone", "Contact number", { type: "tel" }],
    ["travel", "Can you travel for work?", menu(["Yes", "No"])],
    ["travel", "Willingness to travel", { type: "checkbox" }],
    ["previous_employment", "Have you worked at Acme before?", { type: "combobox" }],
    ["residency", "Residency", menu(["Citizen", "Permanent resident", "Foreigner"])],
  ])
    assert.equal(fieldAllowed(item, field(question, extra)), item, `${item} <- ${question}`);
});

test("a numbered, bulleted, labelled or short yes/no question and a dated record field take their items", () => {
  const employment = { sectionType: "employment" };
  const education = { sectionType: "education" };
  for (const [item, question, extra] of [
    ["relocation", "Willing to relocate?", {}],
    ["travel", "Open to travel?", {}],
    ["needs_sponsorship", "Visa sponsorship required?", {}],
    ["work_authorized", "1. Are you legally authorized to work in the US?", {}],
    ["needs_sponsorship", "Q3. Will you require sponsorship?", {}],
    ["driving_license", "* Do you hold a driving licence?", {}],
    ["driving_license", "• Do you have a driving license?", {}],
    ["work_authorized", "Work authorization: are you legally authorized to work in the UK?", {}],
    ["relocation", "2) 是否愿意搬迁？", {}],
    ["work_authorized", "Please confirm whether you are legally entitled to work in Ireland", {}],
    ["employment_start", "From (MM/YYYY)", employment],
    ["employment_end", "To (MM/YYYY)", employment],
    ["employment_start", "From", employment],
    ["graduation", "Completion (MM/YYYY)", education],
    ["graduation", "Completion (MM/YYYY)", {}],
    ["education_start", "Period of study", education],
    ["birth_date", "DOB (DD/MM/YYYY)", {}],
    [
      "needs_sponsorship",
      "Q3. Will you require sponsorship?",
      { type: "select", options: ["Required", "Not required"] },
    ],
  ])
    assert.equal(fieldAllowed(item, field(question, extra)), item, `${item} <- ${question}`);
  for (const [item, question, extra] of [
    ["residency", "Current location", {}],
    ["previous_employment", "Current company", {}],
    ["previous_employment", "Current company?", {}],
    ["previous_employment", "Which company do you work for?", {}],
    ["previous_employment", "Your company?", {}],
    ["relocation", "Where would you like to relocate?", {}],
    ["travel", "Travel percentage", {}],
    ["driving_license", "1. Vehicle class held", {}],
    ["employment_start", "To whom did you report?", employment],
    ["employment_start", "Responsibilities", employment],
    ["start_date", "Preferred shift pattern", {}],
  ])
    assert.equal(fieldAllowed(item, field(question, extra)), null, `${item} <- ${question}`);
});

test("a refused kind of answer is the model's cannot-decide, never a fill", async () => {
  const chooser = createModelChooser({ ask: async () => JSON.stringify({ item: "residency" }) });
  assert.deepEqual(await chooser.field(field("Current location")), {
    ok: false,
    code: "rejected",
  });
});

test("a one-click, instant or 投递 control is never a way in, whatever the model says", () => {
  for (const text of [
    "1-Click Apply",
    "One click apply",
    "Instant Apply",
    "Apply instantly",
    "Express apply",
    "Quick Apply",
    "一键投递",
    "一键申请",
    "立即投递",
    "投递简历",
    "直接投递",
    "直接申请",
    "快速投递",
    "快速申请",
    "投遞",
    "我要应聘",
  ])
    assert.equal(entryAllowed(text), false, text);
  // Ordinary ways in stay allowed.
  for (const text of ["Apply now", "立即申请", "申请职位", "我要申请"])
    assert.equal(entryAllowed(text, { board: false }), true, text);
});

test("a declaration, consent or voluntary disclosure is the person's whatever the model says", () => {
  assert.equal(
    fieldAllowed("email", field("I consent to my interview being recorded")),
    "user_only",
  );
  assert.equal(fieldAllowed("gender", field("Gender")), "user_only");
  assert.equal(
    fieldAllowed("full_name", field("Signature", { sectionType: "declaration" })),
    "user_only",
  );
  assert.equal(fieldAllowed("phone", field("Mobile contact")), "phone");
  // A negated yes/no question would need the opposite answer: the program cannot tell.
  assert.equal(fieldAllowed("needs_sponsorship", field("Can you work without sponsorship?")), null);
  assert.equal(fieldAllowed("not_an_item", field("Mobile contact")), null);
  assert.equal(fieldAllowed(null, field("Mobile contact")), null);
});

test("an option choice is never Other and must share a meaningful word with the answer", () => {
  assert.equal(optionAllowed("+65", "Singapore (+65)"), true);
  assert.equal(optionAllowed("+65", "Sint Maarten (+1)"), false);
  assert.equal(optionAllowed("Business Analytics", "Other"), false);
  assert.equal(optionAllowed("Business Analytics", "Business"), false);
  assert.equal(optionAllowed("Germany", "Slovakia"), false);
  assert.equal(
    optionAllowed("University of Melbourne", "National University of Singapore (NUS)"),
    false,
  );
  assert.equal(optionAllowed("Singapore", "Select One"), false);
  assert.equal(optionAllowed("Ålesund", "alesund"), true);
  assert.equal(optionAllowed("新加坡", "新加坡共和国"), true);
  assert.equal(optionAllowed("新加坡", "其他"), false);
  // The hand-labelled options from saved real pages: every correct answer passes the check,
  // and every option that would be wrong where no option fits is refused.
  for (const q of OPTIONS) {
    if (q.answer) assert.equal(optionAllowed(q.value, q.options[q.answer - 1]), true, q.id);
    else
      for (const option of q.options)
        assert.equal(optionAllowed(q.value, option), false, `${q.id} ${option}`);
  }
});

test("a reply is read as a number in range or a known item, anything else is no answer", () => {
  assert.equal(parseChoice("entry", '{"choice": 2}', 3), 2);
  assert.equal(parseChoice("entry", '{"choice": 4}', 3), null);
  assert.equal(parseChoice("entry", "two", 3), null);
  assert.equal(parseChoice("entry", '{"choice": True}', 3), null);
  assert.equal(parseChoice("entry", '{"choice": "2"}', 3), 2);
  assert.equal(parseChoice("field", '{"item": "phone"}'), "phone");
  assert.equal(parseChoice("field", '{"item": "telephone"}'), null);
  assert.match(
    entryPrompt({ host: "x.test", controls: [{ text: "Apply", inDialog: true }] }),
    /1\. Apply \(inside a pop-up\)/u,
  );
});

test("a rejected, missing or late answer counts as cannot decide, one attempt only", async () => {
  let calls = 0;
  const reply = (text) =>
    createModelChooser({
      ask: async () => {
        calls++;
        return text;
      },
    });
  const controls = [{ text: "Sign in" }, { text: "Apply" }];
  assert.deepEqual(await reply('{"choice": 1}').entry({ host: "x", controls }), {
    ok: false,
    code: "rejected",
  });
  assert.equal((await reply('{"choice": 2}').entry({ host: "x", controls })).text, "Apply");
  assert.equal((await reply('{"choice": 0}').entry({ host: "x", controls })).code, "none");
  assert.equal((await reply("nonsense").entry({ host: "x", controls })).code, "no_answer");
  const slow = createModelChooser({ ask: () => new Promise(() => {}), timeoutMs: 20 });
  // No answer in time is "not answering now" (asked again later), not "cannot decide".
  assert.deepEqual(await slow.field(field("Mobile contact")), {
    ok: false,
    code: "model_unavailable",
    late: true,
  });
  const missing = createModelChooser({
    ask: async () => {
      const error = new Error("none");
      error.code = "ai_not_local";
      throw error;
    },
  });
  assert.equal((await missing.option({ value: "x", options: ["x y"] })).code, "model_unavailable");
  const other = await reply('{"choice": 3}').option({
    value: "Business Analytics",
    options: ["Computer Science", "Business", "Other"],
  });
  assert.equal(other.code, "rejected");
  assert.equal(calls, 5);
});

// --- The runner's layers, parking, resume and step log -----------------------------------

function bank() {
  let value = emptyAnswerBank();
  for (const [id, commonId, answer, phrasing] of [
    ["name", "full_name", "Ada Example", "Full name"],
    ["phone", "phone", PHONE, "Phone number"],
    ["country", "country", "Singapore", "Country of residence"],
  ])
    value = putFact(
      value,
      {
        id,
        commonId,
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
const at = (key, question, extra = {}) =>
  field(question, { key, locator: { key }, value: "", ...extra });
function pages({ controls = ["Sign in", "Share", "Apply to this role"] } = {}) {
  return [
    {
      url: URL_JOB,
      title: "Analyst",
      platform: "greenhouse",
      supported: true,
      step: "",
      blockers: {},
      errors: [],
      entries: [],
      fields: [],
      controls: controls.map((text) => ({ text, inDialog: false })),
    },
    {
      url: `${URL_JOB}/apply`,
      title: "Analyst",
      platform: "greenhouse",
      supported: true,
      step: "Application",
      blockers: {},
      errors: [],
      entries: [],
      fields: [
        at("name", "Full name", { required: true }),
        at("mobile", "Mobile contact (incl. country code)", { type: "tel", required: true }),
        at("country", "Country of residence", {
          type: "select",
          required: true,
          options: ["Select One", "Malaysia - MY", "Singapore - SG"],
        }),
      ],
      navigation: { submit: { buttons: [{ text: "Submit application" }], ambiguous: false } },
    },
  ];
}
// A model stand-in: answers by the question kind, records every question asked.
function fakeModel(answers, identity = "ollama:test-a") {
  const asked = [];
  let current = identity;
  let table = answers;
  const chooser = createModelChooser({
    ask: async ({ kind, prompt }) => {
      asked.push({ kind, prompt });
      const answer = table(kind, prompt);
      if (answer instanceof Error) throw answer;
      return JSON.stringify(answer ?? {});
    },
    identity: async () => current,
  });
  return {
    chooser,
    asked,
    setIdentity: (value) => (current = value),
    setAnswers: (value) => (table = value),
  };
}
const bySelect = (prompt) => (/Mobile contact/u.test(prompt) ? "phone" : "none");
function harness({ forms = pages(), chooser = null, applications = 1, onClick } = {}) {
  let saved = initialApplyState();
  saved.bank = bank();
  const calls = [];
  const runner = createApplyRunner({
    repository: {
      load: async () => structuredClone(saved),
      update: async (fn) => {
        saved = await fn(saved);
      },
    },
    driverFactory: async () => {
      const own = structuredClone(forms);
      let index = 0;
      let closed = false;
      return {
        isClosed: () => closed,
        load: async () => {
          calls.push("load");
          index = 0;
        },
        read: async () => {
          const page = structuredClone(own[index]);
          delete page.controls;
          return page;
        },
        controls: async () => structuredClone(own[index].controls ?? []),
        fill: async (plan) =>
          plan.map((p) => {
            const target = own[index].fields.find((f) => f.key === p.locator.key);
            target.value = p.checked ?? p.option ?? p.value;
            return { ok: true };
          }),
        click: async (kind, text) => {
          calls.push(`${kind}:${text}`);
          if (onClick) return onClick({ kind, text, own, index, next: () => index++ });
          index++;
          return { ok: true };
        },
        show: async () => calls.push("show"),
        hide: async () => {},
        close: async () => {
          closed = true;
        },
        currentUrl: async () => URL_JOB,
      };
    },
    hashResume: async () => HASH,
    getWorkspace: async () => ({ resume: { sha256: HASH }, preferences: {} }),
    now: () => AT,
    chooser,
  });
  return {
    runner,
    calls,
    saved: () => saved,
    app: (id = "a1") => saved.applications.find((a) => a.id === id),
    async start() {
      await runner.setResume({ path: "C:/resumes/synthetic.pdf", filename: "synthetic.pdf" });
      await runner.queue(
        Array.from({ length: applications }, (_, i) => ({
          id: `a${i + 1}`,
          org: `Acme ${i + 1}`,
          entryUrl: URL_JOB,
        })),
      );
      await runner.run();
      await runner.waitIdle();
    },
  };
}

test("rules first, then the model: entry, unknown field and option are settled and checked", async (t) => {
  const model = fakeModel((kind, prompt) =>
    kind === "entry"
      ? { choice: 3 }
      : kind === "field"
        ? { item: bySelect(prompt) }
        : { choice: 3 },
  );
  const h = harness({ chooser: model.chooser });
  t.after(() => h.runner.shutdown());
  await h.start();
  const app = h.app();
  assert.equal(app.state, "ready_for_approval");
  assert.ok(h.calls.includes("control:Apply to this role"));
  const answers = Object.fromEntries(app.answers.map((a) => [a.fieldKey, a.answer]));
  assert.equal(answers.mobile, PHONE);
  assert.equal(answers.country, "Singapore - SG");
  assert.deepEqual(
    model.asked.map((q) => q.kind),
    ["entry", "field", "option"],
  );
  const layers = app.steps.filter((s) => s.layer).map((s) => `${s.name}:${s.layer}:${s.outcome}`);
  assert.ok(layers.includes("choose_entry:model:chosen"));
  assert.ok(layers.includes("entry:model:opened"));
  assert.ok(layers.includes("fill_field:model:filled"));
});

test("a confirmed model decision is remembered and used before asking the model again", async (t) => {
  const model = fakeModel((kind, prompt) =>
    kind === "entry"
      ? { choice: 3 }
      : kind === "field"
        ? { item: bySelect(prompt) }
        : { choice: 3 },
  );
  const h = harness({ chooser: model.chooser, applications: 2 });
  t.after(() => h.runner.shutdown());
  await h.start();
  assert.equal(h.app("a1").state, "ready_for_approval");
  assert.equal(h.app("a2").state, "ready_for_approval");
  // The second application reused the entry and the field mapping; only its option was asked.
  assert.deepEqual(
    model.asked.map((q) => q.kind),
    ["entry", "field", "option", "option"],
  );
  assert.ok(h.app("a2").steps.some((s) => s.name === "choose_entry" && s.outcome === "remembered"));
  // Memory keeps answer-bank ids and control words, never a value.
  const memory = JSON.stringify(h.saved().choiceMemory);
  assert.match(memory, /"phone"/u);
  assert.doesNotMatch(memory, /9123|Ada|Singapore/u);
});

test("a model's risky entry pick is not clicked; the application stops at its page, not processing", async (t) => {
  const model = fakeModel((kind) => (kind === "entry" ? { choice: 1 } : {}));
  const h = harness({ chooser: model.chooser });
  t.after(() => h.runner.shutdown());
  await h.start();
  const app = h.app();
  assert.ok(!h.calls.some((c) => c.startsWith("control:")));
  assert.equal(app.state, "waiting_answers");
  assert.equal(app.reason, "needs_stronger_model");
  assert.equal(app.parked.kind, "entry");
  assert.equal(app.parked.modelState, "undecided");
  const card = (await h.runner.state()).todo.find((item) => item.type === "parked");
  assert.equal(card.count, 1);
  assert.equal(card.members[0].applicationId, "a1");
  // Pressing start again does not ask the same model the same question again.
  await h.runner.run();
  await h.runner.waitIdle();
  assert.equal(model.asked.length, 1);
  assert.equal((await h.runner.state()).runtime.running, false);
});

test("on a form under way the model never picks a control: its own button could send it", async (t) => {
  // A filled form whose last button the rules do not know ("Send my application", a bare
  // "Apply"): no submit, review or next button was recognised.
  const forms = pages();
  forms[1].navigation = {};
  forms[1].controls = [{ text: "Apply", inDialog: false }];
  const model = fakeModel((kind, prompt) =>
    kind === "entry"
      ? { choice: /Apply to this role/u.test(prompt) ? 3 : 1 }
      : kind === "field"
        ? { item: bySelect(prompt) }
        : { choice: 3 },
  );
  const h = harness({ forms, chooser: model.chooser });
  t.after(() => h.runner.shutdown());
  await h.start();
  const app = h.app();
  assert.deepEqual(
    h.calls.filter((c) => c.startsWith("control:")),
    ["control:Apply to this role"],
  );
  assert.equal(model.asked.filter((q) => q.kind === "entry").length, 1);
  assert.equal(app.state, "waiting_answers");
  assert.equal(app.reason, "needs_stronger_model");
  assert.equal(app.parked.kind, "no_forward");
  assert.ok(app.steps.some((s) => s.name === "park" && s.outcome === "forward_not_found"));
  // A sending word is never a way in, whatever the model says.
  for (const text of [
    "Send my application",
    "Complete application",
    "Finish application",
    "Confirm application",
    "发送申请",
    "完成申请",
  ])
    assert.equal(entryAllowed(text), false, text);
});

test("an Ollama server error parks the application as model unavailable, and 开始处理 tries again", async (t) => {
  const failed = Object.assign(new Error("Ollama HTTP 500: out of memory"), {
    code: "local_model_failed",
    status: 500,
  });
  const model = fakeModel((kind) => (kind === "entry" ? { choice: 3 } : failed));
  const h = harness({ chooser: model.chooser });
  t.after(() => h.runner.shutdown());
  await h.start();
  const app = h.app();
  assert.equal(app.reason, "needs_stronger_model");
  assert.equal(app.parked.modelState, "unavailable");
  // Nothing was stored as the model's own decision for these fields.
  assert.ok(!(app.choices ?? []).some((c) => c.kind === "field" && c.code === "no_answer"));
  model.setAnswers((kind, prompt) =>
    kind === "field" ? { item: bySelect(prompt) } : { choice: 3 },
  );
  await h.runner.run();
  await h.runner.waitIdle();
  assert.equal(h.app().state, "ready_for_approval");
});

test("without a reachable model, an unknown required field stops the application and says so", async (t) => {
  const down = Object.assign(new Error("down"), { code: "local_model_unreachable" });
  const model = fakeModel((kind) => (kind === "entry" ? { choice: 3 } : down));
  const h = harness({ chooser: model.chooser });
  t.after(() => h.runner.shutdown());
  await h.start();
  const app = h.app();
  assert.equal(app.reason, "needs_stronger_model");
  assert.equal(app.parked.kind, "fields");
  assert.equal(app.parked.modelState, "unavailable");
  assert.deepEqual(app.parked.questions, [
    "Mobile contact (incl. country code)",
    "Country of residence",
  ]);
  // Once unreachable, the model is not asked again in the same run.
  assert.deepEqual(
    model.asked.map((q) => q.kind),
    ["entry", "field"],
  );
  assert.ok(!JSON.stringify(app.parked).includes(PHONE));
  // The questions are still on the to-do list for the person.
  const todo = (await h.runner.state()).todo;
  assert.ok(todo.some((item) => item.type === "parked"));
  assert.ok(
    todo.some((item) => item.members?.some((m) => m.field?.question?.startsWith("Mobile contact"))),
  );
  // Start again: an unreachable model is tried once more.
  model.setAnswers((kind, prompt) =>
    kind === "field" ? { item: bySelect(prompt) } : { choice: 3 },
  );
  await h.runner.run();
  await h.runner.waitIdle();
  assert.equal(h.app().state, "ready_for_approval");
});

test("a change of model resumes stopped applications from their page; the same model does not", async (t) => {
  const model = fakeModel((kind) =>
    kind === "entry" ? { choice: 3 } : kind === "field" ? { item: "none" } : { choice: 1 },
  );
  const h = harness({ chooser: model.chooser });
  t.after(() => h.runner.shutdown());
  await h.start();
  assert.equal(h.app().reason, "needs_stronger_model");
  assert.equal(h.app().parked.modelState, "undecided");
  const loads = h.calls.filter((c) => c === "load").length;
  // Nothing changed: nothing goes again, and starting again does not either.
  assert.equal((await h.runner.aiChanged()).resumed, 0);
  await h.runner.run();
  await h.runner.waitIdle();
  assert.equal(h.app().reason, "needs_stronger_model");
  model.setIdentity("ollama:test-b");
  model.setAnswers((kind, prompt) =>
    kind === "field" ? { item: bySelect(prompt) } : { choice: 3 },
  );
  assert.equal((await h.runner.aiChanged()).resumed, 1);
  await h.runner.waitIdle();
  const app = h.app();
  assert.equal(app.state, "ready_for_approval");
  assert.ok(app.steps.some((s) => s.name === "resume" && s.outcome === "model_changed"));
  // Went on from the same page: the job page was not loaded again.
  assert.equal(h.calls.filter((c) => c === "load").length, loads);
  assert.equal(h.calls.filter((c) => c.startsWith("control:")).length, 1);
});

test("a change of model made while 自己去投 is open counts once the person closes it", async (t) => {
  const model = fakeModel((kind) =>
    kind === "entry" ? { choice: 3 } : kind === "field" ? { item: "none" } : { choice: 1 },
  );
  const h = harness({ chooser: model.chooser });
  t.after(() => h.runner.shutdown());
  await h.start();
  assert.equal(h.app().reason, "needs_stronger_model");
  // The person applies from the page the program stopped on.
  assert.equal((await h.runner.selfApply("a1", { action: "open" })).reused, true);
  model.setIdentity("ollama:test-b");
  model.setAnswers((kind, prompt) =>
    kind === "field" ? { item: bySelect(prompt) } : { choice: 3 },
  );
  // Left alone while it is open.
  assert.equal((await h.runner.aiChanged()).resumed, 0);
  assert.equal(h.app().state, "waiting_answers");
  // "未投递，关闭": the new model gets its try.
  await h.runner.selfApply("a1", { action: "close" });
  await h.runner.waitIdle();
  const app = h.app();
  assert.ok(app.steps.some((s) => s.name === "resume" && s.outcome === "model_changed"));
  assert.equal(app.state, "ready_for_approval");
});

test("the step log holds no answer-bank value, page error text or option text", async (t) => {
  const model = fakeModel((kind, prompt) =>
    kind === "entry"
      ? { choice: 3 }
      : kind === "field"
        ? { item: bySelect(prompt) }
        : { choice: 3 },
  );
  const forms = pages();
  // The site rejects the first Submit-less step with an error naming a value.
  forms[1].navigation = { next: { buttons: [{ text: "Next" }], ambiguous: false } };
  const h = harness({
    forms,
    chooser: model.chooser,
    onClick: ({ kind, own, index, next }) => {
      if (kind === "next") {
        own[index].errors = [ERROR_TEXT];
        return { ok: true };
      }
      next();
      return { ok: true };
    },
  });
  t.after(() => h.runner.shutdown());
  await h.start();
  const app = h.app();
  assert.ok(app.steps.length > 3);
  assert.deepEqual(app.errors, [ERROR_TEXT]);
  const log = JSON.stringify(h.saved().applications.map((a) => a.steps));
  for (const fact of h.saved().bank.facts)
    for (const part of String(fact.value).split(/\s+/u))
      assert.ok(!log.includes(part), `step log holds part of a saved value: ${part}`);
  for (const text of [ERROR_TEXT, "4567", "Singapore - SG", "Mobile contact", "Apply to this role"])
    assert.ok(!log.includes(text), text);
  for (const entry of app.steps) {
    assert.deepEqual(
      Object.keys(entry).filter(
        (key) =>
          !["at", "name", "page", "layer", "outcome", "kind", "change", "covered"].includes(key),
      ),
      [],
    );
    if (entry.layer) assert.ok(["rules", "model", "person"].includes(entry.layer));
  }
});

test("a stopped application can be applied for by the person in its own window", async (t) => {
  const model = fakeModel((kind) => (kind === "entry" ? { choice: 1 } : {}));
  const h = harness({ chooser: model.chooser });
  t.after(() => h.runner.shutdown());
  await h.start();
  assert.equal(h.app().reason, "needs_stronger_model");
  const loads = h.calls.filter((c) => c === "load").length;
  const opened = await h.runner.selfApply("a1", { action: "open" });
  assert.equal(opened.status, "open");
  assert.equal(opened.reused, true);
  assert.equal(h.calls.filter((c) => c === "load").length, loads);
  const todo = (await h.runner.state()).todo;
  assert.ok(todo.some((item) => item.type === "self_apply"));
  assert.ok(!todo.some((item) => item.type === "parked"));
});

test("a model changed while the program was closed resumes stopped applications on load", async (t) => {
  const first = fakeModel((kind) => (kind === "entry" ? { choice: 1 } : {}), "ollama:old");
  const h = harness({ chooser: first.chooser });
  t.after(() => h.runner.shutdown());
  await h.start();
  assert.equal(h.app().reason, "needs_stronger_model");
  await h.runner.shutdown();
  let saved = structuredClone(h.saved());
  const second = fakeModel((kind) => (kind === "entry" ? { choice: 3 } : {}), "ollama:new");
  const again = createApplyRunner({
    repository: {
      load: async () => structuredClone(saved),
      update: async (fn) => {
        saved = await fn(saved);
      },
    },
    driverFactory: async () => ({ isClosed: () => true }),
    hashResume: async () => HASH,
    now: () => AT,
    chooser: second.chooser,
  });
  t.after(() => again.shutdown());
  await again.state();
  const app = saved.applications.find((a) => a.id === "a1");
  assert.equal(app.state, "filling");
  assert.equal(app.reason, "model_changed");
  assert.equal(app.parked, undefined);
});

test("a field the model takes for a declaration goes to the person as one, not to the answer bank", async (t) => {
  const forms = pages();
  forms[1].fields.push(at("pledge", "Everything above is accurate", { type: "checkbox" }));
  const model = fakeModel((kind, prompt) =>
    kind === "entry"
      ? { choice: 3 }
      : kind === "field"
        ? { item: /accurate/u.test(prompt) ? "user_only" : bySelect(prompt) }
        : { choice: 3 },
  );
  const h = harness({ forms, chooser: model.chooser });
  t.after(() => h.runner.shutdown());
  await h.start();
  const todo = (await h.runner.state()).todo;
  const card = todo.find((item) => item.members?.some((m) => m.field?.key === "pledge"));
  assert.equal(card.type, "declaration");
  assert.equal(h.app().reason, "questions");
});

test("a new model gets its own try on a page where the last model's pick led nowhere", async (t) => {
  const forms = pages({ controls: ["Sign in", "Share", "Apply to this role", "Apply now"] });
  const model = fakeModel((kind) => (kind === "entry" ? { choice: 3 } : {}));
  const h = harness({
    forms,
    chooser: model.chooser,
    // "Apply to this role" does nothing on this page; "Apply now" opens the form.
    onClick: ({ text, next }) => {
      if (text !== "Apply to this role") next();
      return { ok: true };
    },
  });
  t.after(() => h.runner.shutdown());
  await h.start();
  assert.equal(h.app().reason, "needs_stronger_model");
  assert.equal(h.app().parked.kind, "no_progress");
  model.setIdentity("ollama:test-b");
  model.setAnswers((kind, prompt) =>
    kind === "entry"
      ? { choice: 4 }
      : kind === "field"
        ? { item: bySelect(prompt) }
        : { choice: 3 },
  );
  assert.equal((await h.runner.aiChanged()).resumed, 1);
  await h.runner.waitIdle();
  assert.ok(h.calls.includes("control:Apply now"));
  assert.equal(h.app().state, "ready_for_approval");
});

test("a model choice that cannot be read is not a change of model", async (t) => {
  const model = fakeModel((kind) => (kind === "entry" ? { choice: 1 } : {}));
  const h = harness({ chooser: model.chooser });
  t.after(() => h.runner.shutdown());
  await h.start();
  assert.equal(h.app().reason, "needs_stronger_model");
  model.setIdentity(null);
  assert.equal((await h.runner.aiChanged()).resumed, 0);
  assert.equal(h.app().state, "waiting_answers");
  assert.equal(h.app().reason, "needs_stronger_model");
});

test("a model that stops answering in time is not asked the rest of the page, and is asked again on start", async (t) => {
  const forms = pages();
  forms[1].fields.push(at("hp", "Handphone (8 digits)", { type: "tel", required: true }));
  let hung = true;
  const asked = [];
  const chooser = createModelChooser({
    ask: ({ kind, prompt }) => {
      asked.push(kind);
      if (kind === "entry") return JSON.stringify({ choice: 3 });
      if (hung) return new Promise(() => {});
      return JSON.stringify(
        kind === "field"
          ? { item: /Mobile|Handphone/u.test(prompt) ? "phone" : "none" }
          : { choice: 3 },
      );
    },
    identity: async () => "ollama:slow",
    timeoutMs: 30,
  });
  const h = harness({ forms, chooser });
  t.after(() => h.runner.shutdown());
  await h.start();
  const app = h.app();
  // Two late answers, then the third question is not sent.
  assert.deepEqual(asked, ["entry", "field", "option"]);
  assert.equal(app.reason, "needs_stronger_model");
  assert.equal(app.parked.modelState, "unavailable");
  assert.ok(app.steps.some((s) => s.name === "choose_field" && s.outcome === "model_unavailable"));
  // Start again with the model answering: the questions it did not answer are asked again.
  hung = false;
  await h.runner.run();
  await h.runner.waitIdle();
  assert.equal(h.app().state, "ready_for_approval");
  assert.deepEqual(asked.slice(3), ["field", "option", "field"]);
});

test("0.11.0 data loads with the model layer on: nothing it left waiting is resumed or changed", async (t) => {
  const first = harness();
  t.after(() => first.runner.shutdown());
  await first.start();
  await first.runner.shutdown();
  let saved = structuredClone(first.saved());
  // As 0.11.0 left it: no step log, choices, stopped-for-the-model record or decision memory.
  delete saved.choiceMemory;
  const app = saved.applications[0];
  for (const key of ["steps", "choices", "parked", "clickedPages", "entryWaits"]) delete app[key];
  Object.assign(app, { state: "waiting_answers", reason: "questions" });
  const before = structuredClone(app);
  const model = fakeModel(() => ({ choice: 0 }), "ollama:new");
  const again = createApplyRunner({
    repository: {
      load: async () => structuredClone(saved),
      update: async (fn) => {
        saved = await fn(saved);
      },
    },
    driverFactory: async () => ({ isClosed: () => true }),
    hashResume: async () => HASH,
    now: () => AT,
    chooser: model.chooser,
  });
  t.after(() => again.shutdown());
  const state = await again.state();
  assert.ok(Array.isArray(state.todo));
  assert.deepEqual(saved.choiceMemory, []);
  assert.deepEqual(saved.applications[0], before);
  assert.equal((await again.aiChanged()).resumed, 0);
  assert.equal(model.asked.length, 0);
});

test("a short question asking for something else than yes or no never takes a yes/no item", () => {
  for (const [item, question] of [
    ["relocation", "您愿意接受的最低月薪是多少？"],
    ["needs_sponsorship", "您需要多长时间才能到岗？"],
    ["needs_sponsorship", "需要的签证类型？"],
    ["travel", "您可以接受哪些城市？"],
    ["overtime", "您愿意从事哪个岗位？"],
    ["needs_sponsorship", "If you require sponsorship, which visa type?"],
    ["relocation", "If willing to relocate, preferred city?"],
    ["travel", "Willing to travel how often?"],
    ["driving_license", "Driving licence class required?"],
    ["relocation", "Willing to work overtime?"],
    ["relocation", "Willing to relocate to our Penang office within three months?"],
  ])
    assert.equal(fieldAllowed(item, field(question)), null, `${item} <- ${question}`);
  const employment = { sectionType: "employment" };
  const education = { sectionType: "education" };
  for (const [item, question, extra] of [
    ["relocation", "Willing to relocate?", {}],
    ["needs_sponsorship", "Visa sponsorship required?", {}],
    ["relocation", "是否愿意搬迁？", {}],
    ["relocation", "愿意搬迁？", {}],
    ["needs_sponsorship", "需要签证担保？", {}],
    ["employment_start", "From", employment],
    ["employment_end", "To:", employment],
    ["employment_end", "End date (MM/YYYY)", employment],
    ["graduation", "Completion date", education],
  ])
    assert.equal(fieldAllowed(item, field(question, extra)), item, `${item} <- ${question}`);
});

test("a closing 'if required' or 'when needed', or 任何, leaves a yes/no question yes/no", () => {
  for (const [item, question] of [
    ["relocation", "Willing to relocate if required?"],
    ["travel", "Willing to travel if needed?"],
    ["overtime", "Willing to work overtime when required?"],
    ["relocation", "Open to relocation, if necessary?"],
    ["needs_sponsorship", "需要任何签证担保？"],
  ])
    assert.equal(fieldAllowed(item, field(question)), item, `${item} <- ${question}`);
  for (const [item, question] of [
    ["relocation", "If willing to relocate, preferred city?"],
    ["needs_sponsorship", "If needed, what visa type?"],
    ["relocation", "If required, willing to relocate to which city?"],
    ["relocation", "Willing to relocate, if so where?"],
    ["relocation", "Willing to relocate when?"],
    ["needs_sponsorship", "签证担保何时需要？"],
    ["relocation", "您愿意接受的最低月薪是多少？"],
  ])
    assert.equal(fieldAllowed(item, field(question)), null, `${item} <- ${question}`);
});

test("a model's entry that is not a link to open stops for 自己去投, not for a stronger model", async (t) => {
  for (const [reason, expected] of [
    ["entry_needs_person", "entry_needs_person"],
    ["unsafe_entry", "entry_needs_person"],
    ["ambiguous", "entry_needs_person"],
    ["direct", "direct_submit_entry"],
  ]) {
    const model = fakeModel((kind) => (kind === "entry" ? { choice: 3 } : {}));
    const h = harness({
      chooser: model.chooser,
      onClick: ({ kind }) => (kind === "control" ? { ok: false, reason } : { ok: true }),
    });
    t.after(() => h.runner.shutdown());
    await h.start();
    const app = h.app();
    assert.ok(h.calls.includes("control:Apply to this role"), reason);
    assert.equal(app.state, "blocked", reason);
    assert.equal(app.reason, expected, reason);
    assert.equal(app.parked, undefined, reason);
    assert.ok(
      app.steps.some(
        (s) =>
          s.name === "entry" &&
          s.layer === "model" &&
          s.outcome === (expected === "entry_needs_person" ? "entry_needs_person" : "direct"),
      ),
      reason,
    );
    // Nothing is remembered for an entry that was not opened.
    assert.equal(h.saved().choiceMemory.length, 0, reason);
    const state = await h.runner.state();
    assert.ok(!state.todo.some((item) => item.type === "parked"), reason);
  }
});

test("a rules way in refused as unsafe or direct stops for 自己去投, not for a stronger model", async (t) => {
  for (const [reason, expected] of [
    ["unsafe_entry", "entry_needs_person"],
    ["direct", "direct_submit_entry"],
  ]) {
    const forms = pages({ controls: ["Apply Manually"] });
    forms[0].entries = [
      { kind: "manual", text: "Apply Manually", disabled: false, directSubmit: false },
    ];
    const model = fakeModel((kind) => (kind === "entry" ? { choice: 1 } : {}));
    const h = harness({
      forms,
      chooser: model.chooser,
      onClick: ({ kind }) => (kind === "entry" ? { ok: false, reason } : { ok: true }),
    });
    t.after(() => h.runner.shutdown());
    await h.start();
    const app = h.app();
    assert.ok(h.calls.includes("entry:Apply Manually"), reason);
    assert.ok(!h.calls.some((c) => c.startsWith("control:")), reason);
    assert.equal(app.state, "blocked", reason);
    assert.equal(app.reason, expected, reason);
    assert.equal(app.parked, undefined, reason);
    assert.ok(
      app.steps.some((s) => s.name === "entry" && s.layer === "rules"),
      reason,
    );
    assert.ok(!(await h.runner.state()).todo.some((item) => item.type === "parked"), reason);
  }
});

test("a model's link that does not load is a retryable issue, and the retry starts afresh", async (t) => {
  for (const code of ["page_timeout", "site_outage"]) {
    const model = fakeModel((kind, prompt) =>
      kind === "field" ? { item: bySelect(prompt) } : { choice: 3 },
    );
    let failures = 1;
    const h = harness({
      chooser: model.chooser,
      onClick: ({ kind, next }) => {
        if (kind === "control" && failures-- > 0) throw new TypeError(code);
        next();
        return { ok: true, change: "navigated" };
      },
    });
    t.after(() => h.runner.shutdown());
    await h.start();
    let app = h.app();
    assert.equal(app.state, "filling", code);
    assert.equal(app.runtimeIssue, "runtime_unavailable", code);
    assert.equal(app.runtimeStep.code, code);
    assert.deepEqual(app.clickedPages ?? [], [], code);
    assert.equal(app.parked, undefined, code);
    await h.runner.run();
    await h.runner.waitIdle();
    app = h.app();
    assert.notEqual(app.reason, "needs_stronger_model", code);
    assert.equal(app.state, "ready_for_approval", code);
    // The failed window was closed; the retry loaded the entry page again.
    assert.deepEqual(
      h.calls.filter((c) => c === "load" || c.startsWith("control:")),
      ["load", "control:Apply to this role", "load", "control:Apply to this role"],
      code,
    );
  }
});

test("a model's pick that sends a stored profile at once is never opened: 自己去投", async (t) => {
  const model = fakeModel((kind) => (kind === "entry" ? { choice: 3 } : {}));
  const h = harness({
    forms: pages({ controls: ["Sign in", "Share", "Easy Apply with your profile"] }),
    chooser: model.chooser,
  });
  t.after(() => h.runner.shutdown());
  await h.start();
  const app = h.app();
  assert.ok(!h.calls.some((c) => c.startsWith("control:")));
  assert.equal(app.state, "blocked");
  assert.equal(app.reason, "direct_submit_entry");
});

test("a model's entry opened as a link goes on to the form", async (t) => {
  const model = fakeModel((kind, prompt) =>
    kind === "entry"
      ? { choice: 3 }
      : kind === "field"
        ? { item: bySelect(prompt) }
        : { choice: 3 },
  );
  const h = harness({
    chooser: model.chooser,
    onClick: ({ kind, next }) => {
      next();
      return kind === "control" ? { ok: true, change: "navigated" } : { ok: true };
    },
  });
  t.after(() => h.runner.shutdown());
  await h.start();
  assert.equal(h.app().state, "ready_for_approval");
  assert.ok(h.app().steps.some((s) => s.name === "entry" && s.outcome === "opened"));
});
