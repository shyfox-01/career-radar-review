// The review list (src/apply/review-list.js): which rows are red, yellow or plain and why,
// "上次答 X，这次 Y", how the person's edits move the yellow line, the digest, the checked
// decisions, and the runner's confirm, which answers questions and never approves or sends.
import test from "node:test";
import assert from "node:assert/strict";
import {
  applyStats,
  buildReviewList,
  checkDecisions,
  nextStats,
  reviewNeeded,
  sensitiveQuestion,
} from "../src/apply/review-list.js";
import { createMemoryStore } from "../src/apply/memory/store.js";
import { resolutionSignature } from "../src/apply/field.js";
import {
  agentRunner,
  bankOf,
  fieldNo,
  libraryId,
  scriptedAgent,
  select,
  text,
} from "./apply-agent-harness.js";

const APP = {
  id: "a1",
  org: "Harbour Clinic",
  title: "Staff Nurse",
  state: "waiting_answers",
  answers: [
    {
      fieldKey: "name",
      signature: "s-name",
      question: "Full name",
      type: "text",
      answer: "Ada Example",
      source: "answer_bank",
      page: "p1",
    },
    {
      fieldKey: "start",
      signature: "s-start",
      question: "Earliest start date",
      type: "text",
      answer: "January 2027",
      source: "answer_bank",
      page: "p1",
    },
    { fieldKey: "cv", signature: "s-cv", question: "Resume", type: "file", answer: "cv.pdf" },
  ],
};
const field = (key, question, extra = {}) => ({
  key,
  question,
  type: "text",
  options: [],
  required: true,
  pageIdentity: "p2",
  ...extra,
});
const member = (f, applicationId = "a1", org = "Harbour Clinic") => ({
  applicationId,
  org,
  field: f,
});
const question = (id, f, extra = {}) => ({
  id,
  type: "question",
  field: f,
  members: [member(f)],
  ...extra,
});
const ITEMS = [
  // Nothing to stand on: red.
  question("q-ward", field("ward", "Which ward rotation interests you most?")),
  // A first-seen sensitive wording, with a suggestion: still red.
  question("q-crime", field("crime", "Have you ever been convicted of a criminal offence?"), {
    draft: { status: "suggested", value: "No", byRules: false },
  }),
  // A declaration: red, the person's own.
  {
    id: "d-true",
    type: "declaration",
    field: field("true", "I certify the information is true", { type: "checkbox" }),
    members: [member(field("true", "I certify the information is true", { type: "checkbox" }))],
    result: { reason: "declaration" },
  },
  // A model-drafted long answer from the agent at the ceiling, waiting on two applications.
  {
    id: "q-why",
    type: "question",
    field: field("why", "Why do you want to join our clinic?", { type: "textarea" }),
    members: [
      member(field("why", "Why do you want to join our clinic?", { type: "textarea" })),
      member(
        field("why", "Why do you want to join our clinic?", { type: "textarea" }),
        "a2",
        "Bay Hospital",
      ),
    ],
    agentSuggestions: {
      a1: { text: "I trained in community care…", tier: "ceiling", escalation: "page:abc" },
    },
  },
  // The person's saved answer, for a question that looks like the same thing.
  {
    id: "c-shift",
    type: "confirm",
    field: field("shift", "Are you able to work night shifts?", {
      type: "radio",
      options: ["Yes", "No"],
    }),
    members: [
      member(
        field("shift", "Are you able to work night shifts?", {
          type: "radio",
          options: ["Yes", "No"],
        }),
      ),
    ],
    candidateAnswer: "Yes",
    result: { reason: "similar_question" },
    reference: { value: "No", company: "Bay Hospital", at: "2026-11-20T00:00:00.000Z" },
  },
];
const byQuestion = (review, q) => review.rows.find((r) => r.question === q);

test("red rows: no basis, a first-seen sensitive wording, a declaration; red sorts first", () => {
  const review = buildReviewList(APP, ITEMS);
  const ward = byQuestion(review, "Which ward rotation interests you most?");
  assert.equal(ward.mark, "red");
  assert.deepEqual(ward.reasons, ["no_basis"]);
  assert.equal(ward.state, "needs_answer");
  const crime = byQuestion(review, "Have you ever been convicted of a criminal offence?");
  assert.equal(crime.mark, "red");
  assert.ok(crime.reasons.includes("sensitive_first"));
  assert.equal(crime.state, "pending");
  const declaration = byQuestion(review, "I certify the information is true");
  assert.deepEqual([declaration.mark, declaration.reasons], ["red", ["declaration"]]);
  // Red first, then yellow, then plain; the file upload is not a row.
  const marks = review.rows.map((r) => r.mark ?? "plain");
  assert.deepEqual(
    marks,
    [...marks].sort(
      (a, b) => ["red", "yellow", "plain"].indexOf(a) - ["red", "yellow", "plain"].indexOf(b),
    ),
  );
  assert.ok(!review.rows.some((r) => r.question === "Resume"));
  assert.deepEqual(review.counts, {
    red: 3,
    yellow: 2,
    plain: 2,
    pending: 3,
    needsAnswer: 2,
    window: 0,
    open: 5,
    done: 2,
  });
  assert.equal(review.canConfirm, false);
  assert.equal(review.canApprove, false);
  assert.equal(review.stage, "waiting");
  assert.equal(reviewNeeded(review), true);
});

test("yellow rows say why: model-drafted, escalated, written for this job, changed from last time", () => {
  const review = buildReviewList(APP, ITEMS);
  const why = byQuestion(review, "Why do you want to join our clinic?");
  assert.equal(why.mark, "yellow");
  assert.deepEqual([...why.reasons].sort(), [
    "escalated",
    "first_wording",
    "jd_written",
    "model_identified",
  ]);
  assert.equal(why.by, "agent");
  assert.deepEqual(why.also, [{ applicationId: "a2", org: "Bay Hospital" }]);
  const shift = byQuestion(review, "Are you able to work night shifts?");
  assert.equal(shift.mark, "yellow");
  assert.ok(shift.reasons.includes("changed_from_last"));
  assert.deepEqual(shift.previous, {
    value: "No",
    org: "Bay Hospital",
    at: "2026-11-20T00:00:00.000Z",
  });
  // A written answer the person gave differently elsewhere is yellow too.
  const written = buildReviewList(APP, [], {
    previousFor: (a) =>
      a.question === "Earliest start date"
        ? { value: "March 2027", company: "Bay Hospital" }
        : null,
  });
  const start = byQuestion(written, "Earliest start date");
  assert.deepEqual(
    [start.mark, start.reasons, start.previous.value],
    ["yellow", ["changed_from_last"], "March 2027"],
  );
  // The same words with other spacing and case are not a change.
  const same = buildReviewList(APP, [], {
    previousFor: () => ({ value: "  january   2027 " }),
  });
  assert.equal(byQuestion(same, "Earliest start date").mark, null);
});

test("sensitive wordings are recognised in English and Chinese, other questions are not", () => {
  for (const q of [
    "Do you have any relatives employed by the company?",
    "Please declare any conflict of interest",
    "Have you ever been declared bankrupt?",
    "Have you been dismissed from a previous job?",
    "Are you a politically exposed person?",
    "您是否有亲属在本公司任职？",
    "是否受过纪律处分",
  ])
    assert.ok(sensitiveQuestion(q), q);
  for (const q of ["Which ward rotation interests you most?", "期望薪资", "Relevant coursework"])
    assert.ok(!sensitiveQuestion(q), q);
});

test("the person's edits move the yellow line; red never moves", () => {
  // Often edited: three shown, one edited (33%) turns a plain row yellow.
  assert.deepEqual(applyStats([], { shown: 3, edited: 1 }), ["often_edited"]);
  assert.deepEqual(applyStats([], { shown: 2, edited: 2 }), []);
  assert.deepEqual(applyStats([], { shown: 10, edited: 1 }), []);
  // Never edited in ten: "first wording" and "model identified" drop, other yellows stay.
  assert.deepEqual(
    applyStats(["first_wording", "model_identified", "changed_from_last"], {
      shown: 10,
      edited: 0,
    }),
    ["changed_from_last"],
  );
  const review = buildReviewList(APP, ITEMS);
  const category = byQuestion(review, "Which ward rotation interests you most?").category;
  const quiet = buildReviewList(APP, ITEMS, { stats: { [category]: { shown: 50, edited: 0 } } });
  assert.equal(byQuestion(quiet, "Which ward rotation interests you most?").mark, "red");
  const name = byQuestion(review, "Full name");
  const loud = buildReviewList(APP, ITEMS, { stats: { [name.category]: { shown: 4, edited: 2 } } });
  assert.deepEqual(byQuestion(loud, "Full name").reasons, ["often_edited"]);
});

test("nextStats counts every row shown once and an edit only when the value changed", () => {
  const review = buildReviewList(APP, ITEMS);
  const shift = byQuestion(review, "Are you able to work night shifts?");
  const name = byQuestion(review, "Full name");
  const decisions = new Map([
    [shift.key, { action: "edit", value: "No" }],
    [name.key, { action: "edit", value: " ada example " }],
  ]);
  const stats = nextStats({}, review, decisions, "2026-11-22T00:00:00.000Z");
  assert.equal(stats[shift.category].edited, 1);
  assert.equal(stats[shift.category].lastEditedAt, "2026-11-22T00:00:00.000Z");
  // The same words in other case and spacing are not an edit.
  assert.equal(stats[name.category].edited, 0);
  const shown = Object.values(stats).reduce((n, s) => n + s.shown, 0);
  assert.equal(shown, review.rows.length);
});

test("the digest changes with what the list shows; decisions are checked before anything moves", () => {
  const review = buildReviewList(APP, ITEMS);
  assert.equal(buildReviewList(APP, ITEMS).digest, review.digest);
  const changed = buildReviewList(
    { ...APP, answers: [{ ...APP.answers[0], answer: "Ada E." }, ...APP.answers.slice(1)] },
    ITEMS,
  );
  assert.notEqual(changed.digest, review.digest);
  const key = (q) => byQuestion(review, q).key;
  const reds = [
    { key: key("Which ward rotation interests you most?"), action: "edit", value: "Surgical" },
    { key: key("Have you ever been convicted of a criminal offence?"), action: "use" },
    { key: key("I certify the information is true"), action: "edit", value: true },
  ];
  // Nothing decided is refused; a partial list is fine (the rest stays open).
  assert.throws(() => checkDecisions(review, []), /尚未处理任何一项/u);
  assert.equal(checkDecisions(review, reds.slice(0, 2)).size, 2);
  assert.throws(() => checkDecisions(review, [{ key: "nope", action: "use" }]), /待办中无此项/u);
  assert.throws(
    () => checkDecisions(review, [{ key: reds[0].key, action: "use" }]),
    /此项需你填写/u,
  );
  assert.throws(
    () =>
      checkDecisions(review, [
        ...reds,
        { key: key("Are you able to work night shifts?"), action: "edit", value: "Sometimes" },
      ]),
    /页面上的选项/u,
  );
  // Decision 6: a draft the person did not accept is never accepted for them, even when the
  // old confirm-all flag is sent; each is accepted on its own. "Same for the other
  // applications" is on unless the person took it off, except for an agent's suggestion,
  // written for this application only.
  const without = checkDecisions(review, reds, { confirmAll: true });
  assert.equal(without.has(key("Why do you want to join our clinic?")), false);
  assert.equal(without.has(key("Are you able to work night shifts?")), false);
  const checked = checkDecisions(review, [
    ...reds,
    { key: key("Why do you want to join our clinic?"), action: "use" },
    { key: key("Are you able to work night shifts?"), action: "use" },
  ]);
  assert.equal(checked.get(key("Why do you want to join our clinic?")).others, false);
  assert.equal(checked.get(key("Are you able to work night shifts?")).others, true);
  assert.equal(checked.has(key("Full name")), false);
});

// ---- Through the runner, with the agent on (a scripted model; no site, no network) ----
const BANK = bankOf([
  ["full_name", "Ada Example", "Full name"],
  ["degree", "Bachelor of Nursing", "Degree"],
]);
const PAGE = () => [
  {
    step: "Details",
    nav: "submit",
    fields: [
      text("name", "Full name"),
      text("study", "Qualification you studied for"),
      select("crime", "Have you ever been convicted of a criminal offence?", ["Yes", "No"]),
    ],
  },
];
const nurseModel = () =>
  scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    const ref = libraryId(
      await call("query_memory", { query: "degree studied" }),
      "saved fact degree",
    );
    await call("propose_answer", {
      field: fieldNo(page, "Qualification you studied for"),
      refs: [ref],
      text: "Bachelor of Nursing",
    });
    await call("finish", { summary: "proposed the degree" });
  });

test("the runner lists one review per application and its confirm answers, never approves", async (t) => {
  const memory = createMemoryStore({ now: () => "2026-01-01T00:00:00.000Z" });
  const h = await agentRunner({ pages: PAGE(), bank: BANK, model: nurseModel(), memory });
  t.after(() => h.runner.shutdown?.());
  let app = await h.start("a1", "Harbour Clinic");
  assert.equal(app.state, "waiting_answers");
  const review = (await h.runner.state()).todo.find((item) => item.type === "review");
  assert.ok(review, "a review list for the application");
  assert.equal(review.applicationId, "a1");
  const row = (q) => review.rows.find((r) => r.question === q);
  assert.equal(row("Full name").mark, null);
  assert.equal(row("Full name").state, "filled");
  assert.equal(row("Qualification you studied for").mark, "yellow");
  assert.equal(row("Qualification you studied for").value, "Bachelor of Nursing");
  const crime = row("Have you ever been convicted of a criminal offence?");
  assert.equal(crime.mark, "red");
  // The rules know this wording as a declaration: the person's own answer.
  assert.deepEqual([crime.state, crime.reasons], ["needs_answer", ["declaration"]]);
  assert.equal(review.canConfirm, false);
  // A stale list and a list with a red row unanswered are refused, and nothing is written.
  await assert.rejects(
    h.runner.confirmReview("a1", { digest: "stale", decisions: [], confirmAll: true }),
    /待办已更新/u,
  );
  await assert.rejects(
    h.runner.confirmReview("a1", { digest: review.digest, decisions: [], confirmAll: true }),
    /尚未处理任何一项/u,
  );
  assert.ok(!h.driver.events.some(([kind, keys]) => kind === "fill" && keys.includes("study")));
  const study = row("Qualification you studied for");
  const result = await h.runner.confirmReview("a1", {
    digest: review.digest,
    decisions: [
      { key: crime.key, action: "edit", value: "No" },
      { key: study.key, action: "use" },
    ],
  });
  assert.equal(result.answered, 2);
  for (let i = 0; i < 4; i++) await h.runner.waitIdle();
  app = (await h.runner.state()).applications.find((a) => a.id === "a1");
  // Written and read back, then it waits at the approval page: never approved or submitted.
  assert.equal(app.state, "ready_for_approval");
  const values = Object.fromEntries(app.answers.map((a) => [a.fieldKey, a.answer]));
  assert.equal(values.study, "Bachelor of Nursing");
  assert.equal(values.crime, "No");
  assert.ok(
    !h.driver.events.some(
      ([kind, label]) => kind === "click" && label !== undefined && /submit/iu.test(String(label)),
    ),
  );
  assert.ok(!h.driver.events.some(([kind, what]) => kind === "click" && what === "submit"));
  // How often each kind of question was changed is kept for the yellow line, with no values.
  const stats = memory.all().filter((r) => r.subtype === "review_stats");
  assert.equal(
    stats.reduce((n, r) => n + r.content.shown, 0),
    3,
  );
  assert.equal(
    stats.reduce((n, r) => n + r.content.edited, 0),
    0,
  );
  assert.doesNotMatch(JSON.stringify(stats), /Nursing|Ada Example|"No"/u);
  // No review is listed once nothing waits.
  assert.ok(!(await h.runner.state()).todo.some((item) => item.type === "review"));
});

test("with the agent off, the to-do list has no review lists (batch-1 cards as before)", async (t) => {
  const h = await agentRunner({
    pages: PAGE(),
    bank: BANK,
    model: nurseModel(),
    enabledAgent: false,
  });
  t.after(() => h.runner.shutdown?.());
  await h.start("a1", "Harbour Clinic");
  const todo = (await h.runner.state()).todo;
  assert.ok(!todo.some((item) => item.type === "review"));
  assert.ok(todo.some((item) => item.type === "question"));
});

test("a field the agent left to the person is red only when nothing is suggested for it", () => {
  const ward = ITEMS[0].field;
  const study = field("study", "Qualification you studied for");
  const proposed = question("q-study", study, {
    agentSuggestions: { a1: { text: "Bachelor of Nursing", tier: "floor" } },
  });
  const left = new Set([ward, study].map((f) => `${f.key}\u0000${resolutionSignature(f)}`));
  const review = buildReviewList(APP, [ITEMS[0], proposed], { left });
  const wardRow = byQuestion(review, "Which ward rotation interests you most?");
  assert.deepEqual([wardRow.mark, wardRow.reasons], ["red", ["no_basis", "left_to_person"]]);
  const studyRow = byQuestion(review, "Qualification you studied for");
  assert.equal(studyRow.mark, "yellow");
  assert.ok(!studyRow.reasons.includes("left_to_person"));
});
