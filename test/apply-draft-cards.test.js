// Draft answers on the to-do cards, end to end through the runner (spec A-18, D-1..D-10): a
// Lever-shaped form, a synthetic confirmed resume and a stand-in for the local model.
import test from "node:test";
import assert from "node:assert/strict";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { createModelChooser } from "../src/apply/choices.js";
import { STUDENT_COMPANY, createDraftModel } from "../src/apply/drafts.js";
import { createMemoryQuestionTypes, emptyQuestionTypes } from "../src/apply/question-types.js";
import { DRAFT_TODAY, RESUMES } from "./fixtures/apply/drafts.js";

const HASH = "e".repeat(64);
const at = (key, question, extra = {}) => ({
  key,
  locator: { key },
  question,
  type: "text",
  options: [],
  value: "",
  required: true,
  ...extra,
});
const GRAD_OPTIONS = ["Summer 2027", "Summer 2028", "Other"];
const FORMS = {
  raine: [
    at("company", "Current company"),
    at("grad", "What is your expected graduation year?", {
      type: "radio",
      options: GRAD_OPTIONS,
    }),
    at("college", "What College or University do you currently attend?"),
    at("declare", "I declare that the information I have provided is true and complete.", {
      type: "checkbox",
      value: false,
    }),
  ],
  // The same three types, worded otherwise, one of them a menu.
  orbit: [
    at("employer", "Which company do you work for now?"),
    at("graduation", "When do you expect to graduate?", {
      type: "select",
      options: ["Select...", "Summer 2026", "Summer 2027", "Summer 2028", "Other"],
    }),
    at("uni", "Name of the university you are studying at"),
  ],
  mandarin: [at("mandarin", "Do you speak Mandarin?", { type: "radio", options: ["Yes", "No"] })],
  mandarin2: [
    at("putonghua", "Can you hold a conversation in Mandarin Chinese?", {
      type: "radio",
      options: ["Yes", "No"],
    }),
  ],
};
const entry = (tenant) => `https://jobs.lever.co/${tenant}/1/apply`;

// What the stand-in model says, by the field it is asked about.
const IDENTIFY = {
  "Current company": ["employer", "Current employer", "现在的公司", "short_text"],
  "What is your expected graduation year?": [
    "expected_graduation",
    "Expected graduation",
    "预计毕业时间",
    "date",
  ],
  "What College or University do you currently attend?": [
    "school",
    "School",
    "在读学校",
    "short_text",
  ],
  "Which company do you work for now?": [
    "employer",
    "Current employer",
    "现在的公司",
    "short_text",
  ],
  "When do you expect to graduate?": ["expected_graduation", "Expected graduation", "毕业", "date"],
  "Name of the university you are studying at": ["school", "School", "学校", "short_text"],
  "Do you speak Mandarin?": ["new", "Speaks Mandarin", "会不会说普通话", "yes_no"],
};
function localModel({ off = false } = {}) {
  const calls = [];
  const custom = { id: null };
  const ask = async (input) => {
    calls.push(input);
    if (off) throw Object.assign(new Error("off"), { code: "local_model_unavailable" });
    const { kind, prompt } = input;
    if (kind === "field") return '{"item":"none"}';
    if (kind === "identify") {
      const question = prompt.match(/^Field question: (.*)$/mu)[1];
      if (/Mandarin Chinese/u.test(question)) {
        // The person's own type is in the list now; the model names it.
        const id = prompt.match(/^(custom:[a-z_]+):/mu)?.[1] ?? "new";
        return JSON.stringify({ about: "Speaks Mandarin", about_zh: "", form: "yes_no", item: id });
      }
      const [item, about, aboutZh, form] = IDENTIFY[question] ?? [
        "new",
        "Unknown",
        "",
        "short_text",
      ];
      return JSON.stringify({ about, about_zh: aboutZh, form, item });
    }
    if (kind === "draft") {
      const ref = prompt.match(/^(f\d+)\. Languages spoken/mu)?.[1];
      return JSON.stringify(ref ? { answer: "Yes", basis: [ref] } : { answer: "", basis: [] });
    }
    if (kind === "option") {
      const options = [...prompt.matchAll(/^(\d+)\. (.*)$/gmu)];
      const pick = options.find(([, , text]) => text === "Summer 2027");
      return JSON.stringify({ choice: pick ? Number(pick[1]) : 0 });
    }
    return "{}";
  };
  return { ask, calls, custom };
}

function harness({ model = localModel(), types = createMemoryQuestionTypes() } = {}) {
  let saved = initialApplyState();
  saved.bank = RESUMES.student.bank();
  const pages = new Map();
  const submits = [];
  const runner = createApplyRunner({
    repository: {
      load: async () => structuredClone(saved),
      update: async (fn) => {
        saved = await fn(saved);
      },
    },
    driverFactory: async (app) => {
      const tenant = new URL(app.entryUrl).pathname.split("/")[1];
      const fields = structuredClone(FORMS[tenant]);
      pages.set(app.id, fields);
      let closed = false;
      return {
        isClosed: () => closed,
        load: async () => {},
        read: async () => ({
          url: app.entryUrl,
          title: "Analyst",
          platform: "lever",
          supported: true,
          step: "Application",
          blockers: {},
          errors: [],
          entries: [],
          fields: structuredClone(fields),
          navigation: { submit: { buttons: [{ text: "Submit application" }], ambiguous: false } },
        }),
        fill: async (plan) =>
          plan.map((p) => {
            const target = fields.find((f) => f.key === p.locator.key);
            target.value = p.checked ?? p.option ?? p.value;
            return { ok: true };
          }),
        click: async (kind) => {
          if (kind === "submit") submits.push(app.id);
          return { ok: true };
        },
        show: async () => {},
        hide: async () => {},
        close: async () => {
          closed = true;
        },
        currentUrl: async () => app.entryUrl,
      };
    },
    hashResume: async () => HASH,
    getWorkspace: async () => ({ resume: { sha256: HASH }, preferences: {} }),
    now: () => DRAFT_TODAY,
    chooser: createModelChooser({ ask: model.ask, identity: async () => "ollama:test" }),
    drafter: createDraftModel({ ask: model.ask, timeoutMs: 5000 }),
    questionTypes: types,
  });
  return {
    runner,
    model,
    pages,
    submits,
    types,
    saved: () => saved,
    app: (id) => saved.applications.find((a) => a.id === id),
    async queue(id, tenant, org) {
      await runner.queue([{ id, org, entryUrl: entry(tenant) }]);
      await runner.run();
      await runner.waitIdle();
    },
    async start() {
      await runner.setResume({ path: "C:/resumes/synthetic.pdf", filename: "synthetic.pdf" });
    },
    // The cards once their drafts are worked out.
    async cards() {
      await runner.state();
      await runner.waitDrafts();
      return (await runner.state()).todo;
    },
  };
}
const byQuestion = (todo, question) => todo.find((t) => t.field?.question === question);

test("cards show drafts with their evidence; '用这个' fills them, and later forms reuse the templates (D-3, D-5, D-9)", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  await h.start();
  await h.queue("a1", "raine", "Raine");
  assert.equal(h.app("a1").state, "waiting_answers");
  let todo = await h.cards();
  const company = byQuestion(todo, "Current company");
  const grad = byQuestion(todo, "What is your expected graduation year?");
  const college = byQuestion(todo, "What College or University do you currently attend?");
  const declaration = todo.find((t) => t.type === "declaration");
  assert.deepEqual(
    [company.draft.status, company.draft.value, company.draft.template],
    ["suggested", STUDENT_COMPANY, true],
  );
  assert.match(company.draft.evidence, /^简历：/u);
  assert.deepEqual([grad.draft.value, grad.draft.answer], ["Summer 2027", "June 2027"]);
  assert.ok(GRAD_OPTIONS.includes(grad.draft.value));
  assert.equal(grad.draft.evidence, "简历：预计毕业日期 2027 年 6 月");
  assert.equal(college.draft.value, "Singapore Management University");
  // D-6: the declaration gets no suggestion of any kind.
  assert.equal(declaration.draft, undefined);
  // Nothing was written to the page before the person accepted (spec 3).
  for (const f of h.pages.get("a1")) assert.ok(f.value === "" || f.value === false, f.key);
  // D-10: no draft, evidence or value in the saved state, the step log or a parked record.
  const runtime = JSON.stringify({ ...h.saved(), bank: null });
  for (const text of [STUDENT_COMPANY, "June 2027", "简历：", "依据"])
    assert.ok(!runtime.includes(text), text);
  // The two-second poll asks nothing more of the model.
  const calls = h.model.calls.length;
  for (let i = 0; i < 3; i++) await h.cards();
  assert.equal(h.model.calls.length, calls);

  for (const card of [company, grad, college]) {
    todo = (await h.runner.state()).todo;
    const item = todo.find((t) => t.id === card.id);
    const result = await h.runner.answer(item.id, {
      value: item.draft.value,
      applicationIds: ["a1"],
      template: true,
    });
    assert.equal(result.ok, true);
    await h.runner.waitIdle();
  }
  todo = (await h.runner.state()).todo;
  await h.runner.answer(todo.find((t) => t.type === "declaration").id, { value: true });
  await h.runner.waitIdle();
  assert.equal(h.app("a1").state, "ready_for_approval");
  const answers = Object.fromEntries(h.app("a1").answers.map((a) => [a.fieldKey, a.answer]));
  assert.deepEqual(answers, {
    company: STUDENT_COMPANY,
    grad: "Summer 2027",
    college: "Singapore Management University",
    declare: true,
  });
  assert.deepEqual(h.submits, []);
  const kept = await h.types.load();
  assert.deepEqual(kept.templates.map((x) => [x.typeId, x.answer]).sort(), [
    ["employer", STUDENT_COMPANY],
    ["expected_graduation", "June 2027"],
    ["school", "Singapore Management University"],
  ]);

  // Another company asks the same three things in other words, one as a menu. Only the
  // model can tell these wordings are the same types, so the templates come as drafts on the
  // cards (with what each is kept as), never written to the page by themselves.
  await h.queue("a2", "orbit", "Orbit");
  assert.equal(h.app("a2").state, "waiting_answers");
  for (const f of h.pages.get("a2")) assert.equal(f.value, "", f.key);
  const drafting = h.model.calls.filter((c) => c.kind === "draft").length;
  todo = await h.cards();
  const orbit = [
    "Which company do you work for now?",
    "When do you expect to graduate?",
    "Name of the university you are studying at",
  ].map((q) => byQuestion(todo, q));
  assert.deepEqual(
    orbit.map((c) => [c.draft.status, c.draft.value, c.draft.byRules, c.draft.template]),
    [
      ["template", STUDENT_COMPANY, false, true],
      ["template", "Summer 2027", false, true],
      ["template", "Singapore Management University", false, true],
    ],
  );
  assert.deepEqual(
    orbit.map((c) => c.draft.aboutZh),
    ["雇主", "预计毕业日期", "学校"],
  );
  // A template needs no new draft from the model.
  assert.equal(h.model.calls.filter((c) => c.kind === "draft").length, drafting);
  for (const card of orbit) {
    await h.runner.answer(card.id, {
      value: card.draft.value,
      applicationIds: ["a2"],
      template: true,
    });
    await h.runner.waitIdle();
  }
  assert.equal(h.app("a2").state, "ready_for_approval");
  // The person confirmed those wordings: a third company asking the same way is filled from
  // the templates with no card at all.
  await h.queue("a3", "orbit", "Orbit Labs");
  assert.equal(h.app("a3").state, "ready_for_approval");
  todo = (await h.runner.state()).todo;
  assert.ok(
    !todo.some((t) => t.members?.some((m) => m.applicationId === "a3" && t.type !== "approval")),
  );
  const third = Object.fromEntries(h.app("a3").answers.map((a) => [a.fieldKey, a]));
  assert.equal(third.employer.answer, STUDENT_COMPANY);
  assert.equal(third.graduation.answer, "Summer 2027");
  assert.equal(third.uni.answer, "Singapore Management University");
  assert.ok(Object.values(third).every((a) => a.source === "template"));
  assert.deepEqual(h.submits, []);
  const steps = h.app("a3").steps.map((s) => `${s.name}:${s.layer ?? ""}:${s.outcome ?? ""}`);
  assert.ok(steps.includes("apply_template:rules:template"));
  // "Summer 2027" among classes that differ only by year is chosen by the rules, not the model.
  assert.ok(!steps.includes("apply_template:model:template"));
  assert.ok(!JSON.stringify(h.app("a3").steps).includes("2027"));
});

test("a type the model proposes is confirmed with its template, then known in other words (D-2)", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  await h.start();
  await h.queue("m1", "mandarin", "Lotus");
  let todo = await h.cards();
  const card = byQuestion(todo, "Do you speak Mandarin?");
  assert.equal(card.draft.status, "suggested");
  assert.equal(card.draft.typeId, "new");
  assert.equal(card.draft.proposal.aboutZh, "会不会说普通话");
  assert.equal(card.draft.value, "Yes");
  assert.equal(card.draft.evidence, "简历：语言 English, Mandarin");
  // The person says in their own words what it asks.
  const result = await h.runner.answer(card.id, {
    value: "Yes",
    applicationIds: ["m1"],
    template: true,
    about: "会说普通话",
  });
  assert.match(result.template, /^custom:/u);
  await h.runner.waitIdle();
  assert.equal(h.app("m1").state, "ready_for_approval");
  const kept = await h.types.load();
  assert.equal(kept.types.length, 1);
  assert.equal(kept.types[0].aboutZh, "会说普通话");
  assert.deepEqual(
    kept.templates.map((x) => x.answer),
    ["Yes"],
  );
  // Another wording: the model names the person's type, and the card offers the template.
  await h.queue("m2", "mandarin2", "Peony");
  assert.equal(h.app("m2").state, "waiting_answers");
  todo = await h.cards();
  const other = byQuestion(todo, "Can you hold a conversation in Mandarin Chinese?");
  assert.deepEqual(
    [other.draft.status, other.draft.typeId, other.draft.value, other.draft.aboutZh],
    ["template", kept.types[0].id, "Yes", "会说普通话"],
  );
  await h.runner.answer(other.id, { value: "Yes", applicationIds: ["m2"], template: true });
  await h.runner.waitIdle();
  assert.equal(h.app("m2").state, "ready_for_approval");
  // That wording is now the person's own: filled from the template without a card.
  await h.queue("m3", "mandarin2", "Orchid");
  assert.equal(h.app("m3").state, "ready_for_approval");
  assert.equal(h.app("m3").answers[0].answer, "Yes");
  assert.equal(h.app("m3").answers[0].source, "template");
});

test("without '以后同类题都用这个' the answer is used once and no template is kept", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  await h.start();
  await h.queue("a1", "raine", "Raine");
  const todo = await h.cards();
  const company = byQuestion(todo, "Current company");
  await h.runner.answer(company.id, { value: company.draft.value, applicationIds: ["a1"] });
  await h.runner.waitIdle();
  assert.deepEqual((await h.types.load()).templates, []);
  assert.equal(h.app("a1").answers.find((a) => a.fieldKey === "company")?.answer, STUDENT_COMPANY);
});

test("with the local model off the cards still show, saying why there is no draft (D-7)", async (t) => {
  const h = harness({ model: localModel({ off: true }) });
  t.after(() => h.runner.shutdown());
  await h.start();
  await h.queue("a1", "raine", "Raine");
  const todo = await h.cards();
  const company = byQuestion(todo, "Current company");
  assert.equal(company.draft.status, "model_unavailable");
  assert.equal(company.draft.note, "本机模型未运行，暂无建议");
  assert.equal(company.draft.value, undefined);
  assert.equal(todo.filter((t) => t.type === "question").length, 3);
});

test("a question with nothing in the resume says so instead of a draft", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  const bank = h.saved().bank;
  bank.facts = bank.facts.filter((f) => f.sectionCategory !== "education");
  await h.start();
  await h.queue("a1", "raine", "Raine");
  const todo = await h.cards();
  const college = byQuestion(todo, "What College or University do you currently attend?");
  assert.equal(college.draft.status, "no_evidence");
  assert.equal(college.draft.note, "无依据");
});

test("question types saved before templates kept their facts load beside 0.11.0 data; such a template for a current job is not used by itself", async (t) => {
  const types = createMemoryQuestionTypes({
    ...emptyQuestionTypes(),
    templates: [
      { typeId: "employer", answer: STUDENT_COMPANY, evidence: "", basis: [], confirmedAt: "x" },
    ],
  });
  const h = harness({ types });
  t.after(() => h.runner.shutdown());
  // As 0.11.0 left the state: no choices, step log or decision memory.
  delete h.saved().choiceMemory;
  await h.start();
  await h.queue("a2", "orbit", "Orbit");
  const answers = Object.fromEntries(h.app("a2").answers.map((a) => [a.fieldKey, a.answer]));
  assert.equal(answers.employer, undefined);
  const todo = await h.cards();
  // Drafted afresh from today's facts instead.
  const employer = byQuestion(todo, "Which company do you work for now?");
  assert.deepEqual([employer.draft.status, employer.draft.value], ["suggested", STUDENT_COMPANY]);
  assert.ok(byQuestion(todo, "When do you expect to graduate?").draft);
});
