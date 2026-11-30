import test from "node:test";
import assert from "node:assert/strict";
import { buildTodo, answerTodo, siteKey } from "../src/apply/todo.js";
import { emptyAnswerBank } from "../src/apply/answer-bank.js";
import { matchQuestion } from "../src/apply/match.js";
import { explanationInput } from "../src/ai/explain-question.js";
import { AT, bankWith, field } from "./apply-fixtures.js";

const app = (id, fields, extra = {}) => ({
  id,
  org: "Example Ltd",
  type: "internship",
  market: "SG",
  state: "waiting_answers",
  fields,
  ...extra,
});

test("todo deduplicates normalized question type options and counts unique waiting applications", () => {
  const items = buildTodo(
    [
      app("a", [field("Favourite tool?"), field("Favourite tool?", { key: "copy" })]),
      app("b", [field("Please favourite tool*")]),
      app("c", [field("Favourite tool?", { type: "select", options: ["A"] })]),
    ],
    emptyAnswerBank(),
  );
  assert.equal(items.length, 3);
  assert.deepEqual(items[0].waiting, ["a", "b"]);
  assert.equal(items[0].waitingCount, 2);
  const result = answerTodo(items[0], { value: "Synthetic tool" }, emptyAnswerBank(), { at: AT });
  assert.deepEqual(result.affected, ["a", "b"]);
  assert.equal(matchQuestion(field("Favourite tool?"), result.bank).status, "ask");
  assert.equal(result.resolved.length, 2);
});

test("answer scope limits resumed applications; open prose defaults to company regardless of length", () => {
  const items = buildTodo(
    [app("a", [field("Favourite tool?")]), app("b", [field("Favourite tool?")], { org: "Other" })],
    emptyAnswerBank(),
  );
  const result = answerTodo(
    items[0],
    { value: "Tool", scope: "org", org: "Example" },
    emptyAnswerBank(),
    { at: AT },
  );
  assert.deepEqual(result.affected, ["a"]);
  assert.equal(
    matchQuestion(field("Favourite tool?"), result.bank, { org: "Other" }).status,
    "ask",
  );
  assert.equal(
    answerTodo(items[0], { value: "x".repeat(201) }, emptyAnswerBank(), { at: AT }).bank.facts
      .length,
    0,
  );
  const single = buildTodo([app("a", [field("Why this role?")])], emptyAnswerBank())[0];
  const long = answerTodo(single, { value: "x".repeat(201) }, emptyAnswerBank(), { at: AT });
  assert.equal(long.bank.facts.length, 0);
  assert.equal(long.resolved[0].applicationId, "a");
});

test("same-question confirmation learns phrasing; rejection becomes a question; boolean direction is explicit", () => {
  const bank = bankWith({ phrasings: ["Synthetic professional registration number"] });
  const f = field("Synthetic professional registration numbers");
  const item = buildTodo([app("a", [f]), app("b", [f])], bank)[0];
  assert.equal(item.type, "confirm");
  const yes = answerTodo(item, { same: true, reuse: true }, bank, { at: AT });
  assert.deepEqual(yes.affected, ["a", "b"]);
  assert.equal(matchQuestion(f, yes.bank).status, "fill");
  assert.equal(answerTodo(item, { same: false }, bank, { at: AT }).item.type, "question");
  const bool = bankWith({
    valueType: "boolean",
    value: false,
    phrasings: ["Have you operated a synthetic machine?"],
  });
  const boolField = field("Have you operated a synthetix machine?");
  const confirm = buildTodo([app("a", [boolField])], bool)[0];
  assert.throws(() => answerTodo(confirm, { same: true }, bool, { at: AT }));
  const learned = answerTodo(confirm, { same: true, polarity: "same", reuse: true }, bool, {
    at: AT,
  });
  assert.equal(matchQuestion(boolField, learned.bank).value, "No");
});

test("reverse question answers store canonical booleans and preferences use common kinds", () => {
  const item = buildTodo(
    [app("a", [field("Can you work without sponsorship?")])],
    emptyAnswerBank(),
  )[0];
  const result = answerTodo(item, { value: "Yes" }, emptyAnswerBank(), { at: AT });
  assert.equal(result.bank.facts[0].value, false);
  assert.equal(
    matchQuestion(field("Do you require sponsorship?"), result.bank, { market: "SG" }).value,
    "No",
  );
  const notice = buildTodo([app("a", [field("Notice period")])], emptyAnswerBank())[0];
  assert.equal(
    answerTodo(notice, { value: "1 month" }, emptyAnswerBank(), { at: AT }).bank.facts[0].kind,
    "preference",
  );
});

test("declarations stay per application; references never resolve another application", () => {
  const items = buildTodo(
    [app("a", [field("I certify")]), app("b", [field("I certify")])],
    emptyAnswerBank(),
  );
  assert.equal(items.length, 2);
  assert.ok(items.every((i) => i.type === "declaration" && i.waitingCount === 1));
  const result = answerTodo(items[0], { value: true }, emptyAnswerBank(), { at: AT });
  assert.deepEqual(result.affected, ["a"]);
  const next = buildTodo([app("b", [field("I certify")])], result.bank);
  // A declaration is decided in each application and never kept (decision 2).
  assert.equal(next[0].reference ?? null, null);
  assert.equal(next[0].type, "declaration");
});

test("login uses host and ATS tenant, approval includes all answers, frozen tasks have no runnable todo", () => {
  assert.equal(siteKey("https://careers.example.test/login?token=secret"), "careers.example.test");
  for (const [a, b] of [
    ["https://boards.greenhouse.io/acme/jobs/1", "https://boards.greenhouse.io/other/jobs/2"],
    ["https://jobs.lever.co/acme/1", "https://jobs.lever.co/other/2"],
    [
      "https://jobs.successfactors.com/career?company=acme",
      "https://jobs.successfactors.com/career?company=other",
    ],
    [
      "https://wd3.myworkdaysite.com/recruiting/acme/careers/1",
      "https://wd3.myworkdaysite.com/recruiting/other/careers/1",
    ],
  ])
    assert.notEqual(siteKey(a), siteKey(b));
  assert.equal(
    siteKey("https://acme.wd3.myworkdayjobs.com/en-US/External/job/1"),
    "acme.wd3.myworkdayjobs.com:acme",
  );
  const items = buildTodo(
    [
      app("a", [], { state: "needs_login", entryUrl: "https://jobs.lever.co/acme/1" }),
      app("b", [], { state: "needs_login", entryUrl: "https://jobs.lever.co/acme/2" }),
      app("c", [], {
        state: "ready_for_approval",
        answers: [{ question: "Name", value: "Synthetic" }],
      }),
      app("d", [field("Unknown")], { state: "submit_unknown" }),
    ],
    emptyAnswerBank(),
  );
  assert.equal(items.length, 2);
  assert.equal(items[0].waitingCount, 2);
  assert.equal(items[1].type, "approval");
  assert.equal(items[1].questionCount, 1);
  assert.equal(items[1].answers[0].value, "Synthetic");
});

test("repeated education slots do not share answers within one application", () => {
  const items = buildTodo(
    [
      app(
        "a",
        [0, 1].map((repeatIndex) =>
          field("School", { key: `school${repeatIndex}`, repeatIndex, sectionType: "education" }),
        ),
      ),
    ],
    emptyAnswerBank(),
  );
  assert.equal(items.length, 2);
  const result = answerTodo(items[0], { value: "Synthetic college" }, emptyAnswerBank(), {
    at: AT,
  });
  assert.equal(matchQuestion(items[1].field, result.bank).status, "ask");
});

test("AI common-id hints create confirmation only and never override user-only or open rules", () => {
  const bank = bankWith({ commonId: "full_name" });
  const unknown = field("What should our staff call you on correspondence?");
  const hint = (f) => ({
    id: explanationInput(f).id,
    advisoryOnly: true,
    suggested_common_id: "full_name",
    confidence: 0.95,
    kind_guess: "fact",
  });
  const item = buildTodo([app("a", [unknown])], bank, { explanations: [hint(unknown)] })[0];
  assert.equal(item.type, "confirm");
  assert.equal(item.result.reason, "ai_suggestion");
  assert.equal(matchQuestion(unknown, bank).status, "ask");
  for (const question of ["I certify", "Why join us?"]) {
    const f = field(question);
    assert.notEqual(
      buildTodo([app("a", [f])], bank, { explanations: [hint(f)] })[0].type,
      "confirm",
    );
  }
});

test("company-only confirmation does not teach a global synonym", () => {
  const bank = bankWith({ phrasings: ["Synthetic professional registration number"] });
  const f = field("Synthetic professional registration numbers");
  const item = buildTodo([app("a", [f]), app("b", [f], { org: "Other" })], bank)[0];
  const result = answerTodo(item, { same: true, reuse: true, scope: "org", org: "Example" }, bank, {
    at: AT,
  });
  assert.deepEqual(result.affected, ["a"]);
  assert.equal(matchQuestion(f, result.bank, { org: "Example" }).status, "fill");
  assert.equal(matchQuestion(f, result.bank, { org: "Other" }).status, "confirm");
});

test("a file upload is never a question card: the program uploads the resume and asks in the window for other files", () => {
  const items = buildTodo(
    [
      app("a", [
        field("Resume/CV", { key: "resume", type: "file", required: true, value: ["cv.pdf"] }),
        field("Portfolio", { key: "portfolio", type: "file", required: true, value: [] }),
        field("Favourite tool?"),
      ]),
    ],
    emptyAnswerBank(),
  );
  assert.deepEqual(
    items.filter((item) => item.type === "question").map((item) => item.field.question),
    ["Favourite tool?"],
  );
});
