// What keeps a draft or a template from answering the wrong question (spec A-18, D-3..D-5):
// a template serves only its own market and kind of job, only wordings the rules or the person
// tied to its type, never one-off fields, and only while the facts it stood on are unchanged;
// a yes or no stands on a fact about that very thing; a template is fitted only to an option
// that says the same. Runner flows use a stand-in for the local model.
import test from "node:test";
import assert from "node:assert/strict";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { createModelChooser } from "../src/apply/choices.js";
import {
  STUDENT_COMPANY,
  createDraftModel,
  draftAllowed,
  draftPrompt,
  fitOptionAllowed,
  typeAllowed,
  typeInfo,
} from "../src/apply/drafts.js";
import { createRetriever, factLines } from "../src/apply/retrieve.js";
import {
  confirmTemplate,
  confirmType,
  createMemoryQuestionTypes,
  emptyQuestionTypes,
  templateFor,
} from "../src/apply/question-types.js";
import { estimateTokens } from "../src/ai/screen.js";
import { DRAFT_TODAY, RESUMES, syntheticBank } from "./fixtures/apply/drafts.js";

const HASH = "e".repeat(64);
const AT = "2026-11-21T10:00:00.000Z";
const student = () => RESUMES.student.bank();
const nurse = () => RESUMES.nurse.bank();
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
const yesNo = (key, question, extra = {}) =>
  at(key, question, { type: "radio", options: ["Yes", "No"], ...extra });
const FORMS = {
  sgvisa: [yesNo("sp", "Do you require sponsorship?")],
  hkvisa: [yesNo("sp", "Will you need visa sponsorship?")],
  snb: [yesNo("reg", "Are you registered with the Singapore Nursing Board?")],
  law: [yesNo("reg", "Are you registered with the Law Society of Singapore?")],
  refs: [
    at("ref_company", "Company", { context: "Referee 1", sectionType: "referee" }),
    at("ref_title", "Job title", { context: "Referee 1", sectionType: "referee" }),
  ],
  emergency: [at("em_name", "Full name", { sectionType: "emergency_contact" })],
  records: [
    at("c0", "Company", { sectionType: "employment", repeatIndex: 0 }),
    at("c1", "Company", { sectionType: "employment", repeatIndex: 1 }),
  ],
  company: [at("employer", "Company name")],
  car: [yesNo("car", "Do you own a car?")],
  licence: [yesNo("licence", "Do you have a driving license?")],
};
const entry = (tenant) => `https://jobs.lever.co/${tenant}/1/apply`;

// The stand-in model: identify by the field question, draft by a handler.
function localModel({ identify = {}, draft = () => ({ answer: "", basis: [] }) } = {}) {
  const calls = [];
  const ask = async (input) => {
    calls.push(input);
    const { kind, prompt } = input;
    if (kind === "field") return '{"item":"none"}';
    if (kind === "identify") {
      const question = prompt.match(/^Field question: (.*)$/mu)[1];
      const [item, about, form] = identify[question] ?? ["new", question, "short_text"];
      return JSON.stringify({ about, about_zh: "", form, item });
    }
    if (kind === "draft") return JSON.stringify(draft(prompt));
    if (kind === "option") return JSON.stringify({ choice: 0 });
    return "{}";
  };
  return { ask, calls };
}

function harness({ model = localModel(), bank = student(), types = createMemoryQuestionTypes() }) {
  let saved = initialApplyState();
  saved.bank = bank;
  const pages = new Map();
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
        click: async () => ({ ok: true }),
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
  t_after.push(() => runner.shutdown());
  return {
    runner,
    model,
    pages,
    types,
    app: (id) => saved.applications.find((a) => a.id === id),
    async start() {
      await runner.setResume({ path: "C:/resumes/synthetic.pdf", filename: "synthetic.pdf" });
    },
    async queue(id, tenant, org, market = null) {
      await runner.queue([{ id, org, market, entryUrl: entry(tenant) }]);
      await runner.run();
      await runner.waitIdle();
    },
    async cards() {
      await runner.state();
      await runner.waitDrafts();
      return (await runner.state()).todo;
    },
    async answer(card, payload) {
      const result = await runner.answer(card.id, payload);
      await runner.waitIdle();
      return result;
    },
  };
}
let t_after = [];
test.afterEach(async () => {
  for (const stop of t_after.splice(0)) await stop();
});
const byKey = (todo, key) => todo.find((t) => t.type === "question" && t.field?.key === key);
const fromTemplate = (app) => (app.answers ?? []).filter((a) => a.source === "template");
// The line of a fact the stand-in model cites, by its value.
const ref = (prompt, value) => prompt.match(new RegExp(`^(f\\d+)\\. [^\\n]*: ${value}`, "mu"))?.[1];

test("a work-rights template kept for one market never answers another market's question", async () => {
  const sg = confirmTemplate(emptyQuestionTypes(), {
    typeId: "needs_sponsorship",
    answer: "No",
    market: "SG",
    bank: student(),
    now: DRAFT_TODAY,
    at: AT,
  });
  assert.equal(templateFor(sg, "needs_sponsorship", { market: "HK", bank: student() }), null);
  assert.equal(
    templateFor(sg, "needs_sponsorship", { market: "SG", bank: student(), now: DRAFT_TODAY })
      ?.answer,
    "No",
  );

  // Through the runner: a Singapore form's answer, kept with "以后同类题都用这个", and then a
  // Hong Kong form asking the same in the catalog's own words.
  const h = harness({
    model: localModel({
      draft: (prompt) => {
        const citizen = ref(prompt, "Citizen");
        return citizen ? { answer: "No", basis: [citizen] } : { answer: "", basis: [] };
      },
    }),
  });
  await h.start();
  await h.queue("s1", "sgvisa", "Acme", "SG");
  const card = byKey(await h.cards(), "sp");
  assert.deepEqual([card.draft.status, card.draft.value], ["suggested", "No"]);
  await h.answer(card, { value: "No", applicationIds: ["s1"], template: true });
  await h.queue("k1", "hkvisa", "Beta", "HK");
  assert.equal(h.app("k1").state, "waiting_answers");
  assert.deepEqual(fromTemplate(h.app("k1")), []);
  assert.equal(h.pages.get("k1")[0].value, "");
  // Nor is the Singapore residency drafted into the Hong Kong card.
  const hk = byKey(await h.cards(), "sp");
  assert.notEqual(hk.draft.status, "suggested");
});

test("a type the model proposed is confirmed only from a card that showed it with a draft", async () => {
  const h = harness({
    model: localModel({
      identify: {
        "Are you registered with the Singapore Nursing Board?": [
          "new",
          "Registration status",
          "yes_no",
        ],
      },
      // Whatever the model says, a "No" from missing facts is no draft.
      draft: () => ({ answer: "No", basis: ["f1"] }),
    }),
  });
  await h.start();
  await h.queue("n1", "snb", "Eastbridge", "SG");
  const card = byKey(await h.cards(), "reg");
  assert.equal(card.draft.status, "no_evidence");
  assert.equal(card.draft.template, false);
  // The person answers it themselves; a payload asking for a template anyway keeps none.
  await h.answer(card, { value: "Yes", applicationIds: ["n1"], template: true });
  assert.equal(h.app("n1").state, "ready_for_approval");
  const kept = await h.types.load();
  assert.deepEqual([kept.types, kept.templates], [[], []]);
  await h.queue("l1", "law", "Lex", "SG");
  assert.equal(h.app("l1").state, "waiting_answers");
  assert.deepEqual(fromTemplate(h.app("l1")), []);
});

test("one-off fields (a referee, an emergency contact, one past job of several) get no draft and keep no template", async () => {
  const h = harness({
    model: localModel({ identify: { Company: ["employer", "Employer", "short_text"] } }),
  });
  await h.start();
  await h.queue("r1", "refs", "Acme");
  await h.queue("e1", "emergency", "Acme");
  await h.queue("w1", "records", "Acme");
  const todo = await h.cards();
  for (const key of ["ref_company", "ref_title", "em_name", "c0", "c1"]) {
    const card = byKey(todo, key);
    assert.ok(card, key);
    assert.deepEqual(
      [card.draft.status, card.draft.template, card.draft.value],
      ["one_off", false, undefined],
      key,
    );
  }
  // The referee's employer, typed by the person, never becomes their own current company.
  await h.answer(byKey(todo, "ref_company"), {
    value: "DBS Bank",
    applicationIds: ["r1"],
    template: true,
  });
  assert.deepEqual((await h.types.load()).templates, []);
  await h.queue("a1", "company", "Orbit");
  assert.deepEqual(fromTemplate(h.app("a1")), []);
  assert.notEqual(h.pages.get("a1")[0].value, "DBS Bank");
});

test("a yes or no must stand on a fact about that very thing, and work rights on the market asked about", () => {
  const lines = factLines(
    student().facts.filter((f) => ["full_name", "nationality", "residency"].includes(f.commonId)),
    DRAFT_TODAY.slice(0, 10),
  );
  const cite = (id) => lines.find((l) => l.commonId === id).ref;
  const reply = (answer, id) => JSON.stringify({ answer, basis: [cite(id)] });
  // A name says nothing about a car or a licence, nor does a nationality about work rights.
  for (const type of [
    typeInfo("driving_license"),
    typeInfo(null, { proposal: { about: "Owns a car", form: "yes_no" } }),
  ])
    assert.equal(
      draftAllowed(reply("Yes", "full_name"), {
        facts: lines,
        form: "yes_no",
        question: "Do you own a car?",
        type,
      }).ok,
      false,
    );
  assert.equal(
    draftAllowed(reply("Yes", "nationality"), {
      facts: lines,
      form: "yes_no",
      question: "Are you authorized to work locally?",
      type: typeInfo("work_authorized"),
    }).ok,
    false,
  );
  assert.equal(
    draftAllowed(reply("Yes", "residency"), {
      facts: lines,
      form: "yes_no",
      question: "Are you authorized to work locally?",
      type: typeInfo("work_authorized"),
    }).ok,
    true,
  );

  // Retrieval: a Singapore residency is sent only for a Singapore application, and not for a
  // question about another place.
  const retriever = createRetriever();
  const sent = (question, market) =>
    retriever
      .facts({
        type: typeInfo("work_authorized"),
        field: { question, type: "radio", options: ["Yes", "No"] },
        bank: student(),
        now: DRAFT_TODAY,
        market,
      })
      .facts.map((l) => l.commonId);
  assert.ok(!sent("Do you have the right to work in Hong Kong?", "HK").includes("residency"));
  assert.ok(
    !sent("Are you legally authorized to work in the United States?", "SG").includes("residency"),
  );
  assert.ok(!sent("Are you authorized to work locally?", null).includes("residency"));
  assert.ok(sent("Are you authorized to work locally?", "SG").includes("residency"));
});

test("facts sent for a catalog type stay within the prompt budget, keeping the records of now", () => {
  const rows = [["full_name", "Tan Wei Ming", "applicant"]];
  for (let i = 0; i < 120; i++) {
    const year = 1990 + (i % 30);
    rows.push(
      ["employer", `Harbour Logistics Branch ${i} Holdings Pte Ltd`, "employment", i],
      ["job_title", `Operations Coordinator Grade ${i}`, "employment", i],
      ["employment_start", `${year}-01`, "employment", i],
    );
    // Two jobs go on now (no end date); the rest ended.
    if (i >= 2) rows.push(["employment_end", `${year}-12`, "employment", i]);
  }
  const bank = syntheticBank(rows);
  const retriever = createRetriever();
  const type = typeInfo("employer");
  const field = { question: "Current company", type: "text", options: [] };
  const overhead = estimateTokens(
    draftPrompt({ question: field.question, type, facts: [], today: DRAFT_TODAY.slice(0, 10) }),
  );
  const { facts, tokens } = retriever.facts({ type, field, bank, now: DRAFT_TODAY, overhead });
  assert.ok(tokens + overhead <= retriever.budget, `${tokens} + ${overhead}`);
  const current = facts.filter((l) => l.commonId === "employer" && l.status === "no_end");
  assert.deepEqual(current.map((l) => l.fact.value).sort(), [
    "Harbour Logistics Branch 0 Holdings Pte Ltd",
    "Harbour Logistics Branch 1 Holdings Pte Ltd",
  ]);
});

test("a template fits only an option that says the same: the same month, no swapped or added words", async () => {
  for (const [answer, option, ok] of [
    ["June 2027", "Summer 2027", true],
    ["June 2027", "2027", true],
    ["June 2027", "June 2027", true],
    ["June 2027", "December 2027", false],
    ["June 2027", "May 2027", false],
    ["June 2027", "Spring 2027", false],
    ["June 2027", "Fall 2027", false],
    ["Full-time student", "Part-time student", false],
    ["Singapore", "Singapore Management University", false],
    ["Finance", "Business / Finance", true],
    ["Bachelor of Science in Nursing", "Bachelor's degree", true],
  ])
    assert.equal(fitOptionAllowed(answer, option), ok, `${answer} -> ${option}`);
  // The model's pick goes through the same check.
  const drafts = createDraftModel({
    ask: async ({ kind }) => (kind === "option" ? '{"choice": 2}' : "{}"),
  });
  const fitted = await drafts.fit({
    field: {
      question: "When do you expect to graduate?",
      type: "select",
      options: ["December 2026", "December 2027", "June 2028"],
    },
    answer: "June 2027",
    form: "date",
  });
  assert.deepEqual([fitted.ok, fitted.code], [false, "no_option"]);
});

test("a template for a type the model guessed is offered on the card, and fills by itself only once the person confirms that wording", async () => {
  const types = createMemoryQuestionTypes(
    confirmTemplate(emptyQuestionTypes(), {
      typeId: "driving_license",
      answer: "Yes",
      bank: student(),
      now: DRAFT_TODAY,
      at: AT,
    }),
  );
  const h = harness({
    types,
    model: localModel({
      identify: { "Do you own a car?": ["driving_license", "Owns a car", "yes_no"] },
    }),
  });
  await h.start();
  await h.queue("c1", "car", "Acme");
  assert.equal(h.app("c1").state, "waiting_answers");
  assert.deepEqual(fromTemplate(h.app("c1")), []);
  assert.equal(h.pages.get("c1")[0].value, "");
  const card = byKey(await h.cards(), "car");
  assert.deepEqual(
    [card.draft.status, card.draft.value, card.draft.byRules, card.draft.aboutZh],
    ["template", "Yes", false, "是否持有驾照"],
  );
  await h.answer(card, { value: "Yes", applicationIds: ["c1"], template: true });
  assert.equal(h.app("c1").state, "ready_for_approval");
  await h.queue("c2", "car", "Beta");
  assert.equal(h.app("c2").state, "ready_for_approval");
  assert.deepEqual(
    fromTemplate(h.app("c2")).map((a) => a.answer),
    ["Yes"],
  );
});

test("a card without a draft keeps no template under a type the person never saw", async () => {
  const h = harness({
    model: localModel({
      identify: { "Do you own a car?": ["driving_license", "Owns a car", "yes_no"] },
    }),
  });
  await h.start();
  await h.queue("c1", "car", "Acme");
  const card = byKey(await h.cards(), "car");
  assert.deepEqual([card.draft.status, card.draft.template], ["no_evidence", false]);
  await h.answer(card, { value: "No", applicationIds: ["c1"], template: true });
  assert.deepEqual((await h.types.load()).templates, []);
  // A real driving-licence question later is the person's to answer, not "No" from the car.
  await h.queue("d1", "licence", "Beta");
  assert.equal(h.app("d1").state, "waiting_answers");
  assert.deepEqual(fromTemplate(h.app("d1")), []);
});

test("a template stops when the facts it stood on change: a student's current company after a new job", async () => {
  const kept = confirmTemplate(emptyQuestionTypes(), {
    typeId: "employer",
    answer: STUDENT_COMPANY,
    basis: ["resume:education:0:expected_graduation"],
    bank: student(),
    now: DRAFT_TODAY,
    at: AT,
  });
  const context = { bank: student(), now: DRAFT_TODAY };
  assert.equal(templateFor(kept, "employer", context)?.answer, STUDENT_COMPANY);
  assert.equal(templateFor(kept, "employer", { ...context, bank: nurse() }), null);
  // The studies end: graduation passes, and the student wording no longer stands.
  assert.equal(
    templateFor(kept, "employer", { ...context, now: "2027-07-15T00:00:00.000Z" }),
    null,
  );

  // Through the runner, with a template kept without that record (as an earlier build saved it):
  // the nurse's current company is drafted from her resume, never "Full-time student".
  const types = createMemoryQuestionTypes({
    ...emptyQuestionTypes(),
    templates: [
      {
        typeId: "employer",
        answer: STUDENT_COMPANY,
        evidence: "简历：预计毕业日期 2027 年 6 月",
        basis: ["resume:education:0:expected_graduation"],
        confirmedAt: AT,
      },
    ],
  });
  const h = harness({ types, bank: nurse() });
  await h.start();
  await h.queue("a1", "company", "Orbit");
  assert.equal(h.app("a1").state, "waiting_answers");
  assert.deepEqual(fromTemplate(h.app("a1")), []);
  const card = byKey(await h.cards(), "employer");
  assert.deepEqual(
    [card.draft.status, card.draft.value],
    ["suggested", "Eastbridge General Hospital"],
  );
});

test("a custom yes/no type is never taken for a text box, nor a text type for a checkbox", () => {
  let { data } = confirmType(
    emptyQuestionTypes(),
    { about: "Speaks Mandarin", aboutZh: "会说普通话", form: "yes_no" },
    { at: AT, question: "Do you speak Mandarin?" },
  );
  const mandarin = data.types[0].id;
  ({ data } = confirmType(
    data,
    { about: "Hospital ward preference", form: "short_text" },
    { at: AT, question: "Which ward would you prefer?" },
  ));
  const ward = data.types[1].id;
  const options = { types: data };
  assert.equal(
    typeAllowed(
      mandarin,
      { question: "What is your level of spoken Mandarin?", type: "text" },
      options,
    ),
    null,
  );
  assert.equal(
    typeAllowed(
      mandarin,
      { question: "Mandarin proficiency (basic, conversational, fluent)", type: "text" },
      options,
    ),
    null,
  );
  assert.equal(
    typeAllowed(
      mandarin,
      { question: "Do you speak Mandarin?", type: "radio", options: ["Yes", "No"] },
      options,
    ),
    mandarin,
  );
  assert.equal(
    typeAllowed(ward, { question: "Do you have a preferred ward?", type: "checkbox" }, options),
    null,
  );
});

test("a yes/no template answers a question worded the other way round flipped", async () => {
  const data = confirmTemplate(emptyQuestionTypes(), {
    typeId: "needs_sponsorship",
    answer: "No",
    market: "SG",
    bank: student(),
    now: DRAFT_TODAY,
    at: AT,
  });
  const drafts = createDraftModel({ ask: async () => "{}" });
  const result = await drafts.suggest(
    { question: "Can you work without sponsorship?", type: "radio", options: ["Yes", "No"] },
    { types: data, bank: student(), now: DRAFT_TODAY, market: "SG" },
  );
  assert.deepEqual([result.status, result.value], ["template", "Yes"]);
});
