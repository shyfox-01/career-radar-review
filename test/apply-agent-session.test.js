// The agent drives the page with its tools; the program keeps the hard lines inside them.
// Scripted agents over synthetic pages and a staff nurse's library (test/fixtures/apply/drafts.js).
import test from "node:test";
import assert from "node:assert/strict";
import { putReference } from "../src/apply/answer-bank.js";
import { RESUMES } from "./fixtures/apply/drafts.js";
import {
  agentRunner,
  bankOf,
  fieldNo,
  libraryId,
  optionNo,
  scriptedAgent,
  select,
  text,
} from "./apply-agent-harness.js";

const nurseBank = () => RESUMES.nurse.bank();
const SCHOOL = "Which university did you graduate from?";
const OTHER_BOX = "If other, please specify";
const schoolPage = () => [
  {
    step: "Education",
    fields: [
      text("name", "Full name"),
      select("uni", SCHOOL, [
        "National University of Singapore",
        "Nanyang Technological University",
        "Other",
      ]),
    ],
    // The box appears once "Other" is chosen.
    reveal: (fields) =>
      fields.find((f) => f.key === "uni")?.value === "Other"
        ? [text("uni_other", OTHER_BOX, { required: false })]
        : [],
    nav: "submit",
  },
];

async function reviewOf(h, id = "a1") {
  return (await h.runner.state()).todo.find((t) => t.type === "review" && t.applicationId === id);
}

test("the agent chooses Other and writes the school's name into the box that appears", async () => {
  const model = scriptedAgent(async ({ call }) => {
    let page = await call("read_page");
    const library = await call("query_memory");
    const sit = libraryId(library, "Singapore Institute of Technology");
    assert.ok(sit, library);
    assert.match(library, /graduated June 2024/u);
    const no = fieldNo(page, SCHOOL);
    // The program will not take "Other" as the saved school...
    const refused = await call("choose", {
      field: no,
      option: optionNo(page, SCHOOL, "Other"),
      ref: sit,
    });
    assert.match(refused, /does not say the same/u);
    // ...but the agent may choose it itself, with its basis.
    await call("choose", {
      field: no,
      option: optionNo(page, SCHOOL, "Other"),
      basis: `${sit}: the school is not listed`,
    });
    page = await call("read_page");
    const box = fieldNo(page, OTHER_BOX);
    assert.ok(box, page);
    const wrote = await call("write_text", {
      field: box,
      text: "Singapore Institute of Technology",
      basis: `${sit} school`,
    });
    assert.match(wrote, /marked as yours/u);
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({ pages: schoolPage(), bank: nurseBank(), model });
  const app = await h.start();
  assert.equal(app.state, "ready_for_approval");
  const values = Object.fromEntries(h.driver.fields().map((f) => [f.key, f.value]));
  assert.equal(values.uni, "Other");
  // The box's value is on the page, read back like every other field.
  assert.ok(
    app.answers.some(
      (a) => a.fieldKey === "uni_other" && a.answer === "Singapore Institute of Technology",
    ),
  );
  // Both agent-written answers wait in the review list, marked, with their basis; not yet in the library.
  const review = await reviewOf(h);
  assert.ok(review, "the review list is shown while the agent's text waits");
  const rows = review.rows.filter((r) => r.source === "agent_written");
  assert.equal(rows.length, 2);
  assert.ok(
    rows.every((r) => r.reasons.includes("agent_written") && r.state === "pending" && r.onPage),
  );
  assert.ok(rows.every((r) => /f_[a-p]{10}/u.test(r.evidence)));
  assert.equal(h.saved().bank.references.length, 0);
  // Nothing can be approved (let alone sent) before the person approves the agent's text.
  await assert.rejects(h.runner.approve(["a1"]), /wait for your OK/u);
  // Each draft is accepted on its own (decision 6): there is no confirm-all.
  await assert.rejects(
    h.runner.confirmReview("a1", { digest: review.digest, decisions: [], confirmAll: true }),
    /尚未处理任何一项/u,
  );
  const result = await h.runner.confirmReview("a1", {
    digest: review.digest,
    decisions: rows.map((r) => ({ key: r.key, action: "use" })),
  });
  assert.equal(result.answered, 2);
  const refs = h.saved().bank.references;
  assert.deepEqual(
    refs.map((r) => [r.text, r.value]),
    [
      [SCHOOL, "Other"],
      [OTHER_BOX, "Singapore Institute of Technology"],
    ],
  );
  assert.ok(refs.every((r) => r.org === "fixture co" || r.company === "Fixture Co"));
  const approved = await h.runner.approve(["a1"]);
  assert.deepEqual(approved.approved, ["a1"]);
});

test("a library answer for this company is used as it is, or adapted and then marked", async () => {
  const WHY = "Why do you want to work at Fixture Co?";
  const NOTE = "Anything else you would like us to know?";
  let bank = nurseBank();
  bank = putReference(bank, {
    org: "Fixture Co",
    text: WHY,
    kind: "open",
    value: "I want to grow as a ward nurse in a teaching hospital.",
    at: "2025-12-01T00:00:00.000Z",
    applicationId: "old",
  });
  const model = scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    const listing = await call("query_memory", { query: "work Fixture" });
    const answer = libraryId(listing, "answer approved for this company");
    assert.ok(answer, listing);
    assert.match(await call("fill", { field: fieldNo(page, WHY), ref: answer }), /read back/u);
    await call("write_text", {
      field: fieldNo(page, NOTE),
      text: "I hope to grow as a ward nurse at Fixture Co.",
      basis: `${answer} adapted to this question`,
    });
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({
    pages: [
      {
        step: "Questions",
        fields: [text("why", WHY, { type: "textarea" }), text("note", NOTE, { type: "textarea" })],
        nav: "submit",
      },
    ],
    bank,
    model,
  });
  const app = await h.start();
  const fills = Object.fromEntries(app.agentFills.map((f) => [f.fieldKey, f.how]));
  assert.deepEqual(fills, { why: "library", note: "adapted" });
  const review = await reviewOf(h);
  const byKey = Object.fromEntries(review.rows.map((r) => [r.question, r]));
  assert.equal(byKey[WHY].source, "library");
  assert.equal(byKey[WHY].state, "filled");
  assert.equal(byKey[NOTE].source, "agent_written");
  assert.match(byKey[NOTE].evidence, /^c_[a-p]{10} adapted/u);
});

test("there is no way to send: no submit tool, and the Submit button is not a forward button", async () => {
  const model = scriptedAgent(async ({ call }) => {
    await call("read_page");
    assert.match(await call("submit"), /There is no tool "submit".*never sends an application/su);
    assert.match(await call("click", { button: "Submit application" }), /There is no tool/u);
    assert.match(
      await call("next", { button: 1 }),
      /No button B1|not the page's single forward button/u,
    );
    await call("finish", { summary: "nothing to do" });
  });
  const h = await agentRunner({
    pages: [{ step: "Review", fields: [text("name", "Full name")], nav: "submit" }],
    bank: bankOf([["full_name", "Ada Example", "Full name"]]),
    model,
  });
  const app = await h.start();
  assert.deepEqual(
    h.driver.events.filter(([kind]) => kind === "click"),
    [],
  );
  assert.ok(!app.events.some((e) => ["approved", "submitting", "submitted"].includes(e.to)));
});

test("a password field is refused and the agent goes on with the others", async () => {
  const model = scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    const listing = await call("query_memory");
    const name = libraryId(listing, "full_name");
    const out = await call("write_text", {
      field: fieldNo(page, "Create a password"),
      text: "hunter22",
      basis: "none",
    });
    assert.match(out, /password field: the program never writes passwords/u);
    assert.match(
      await call("fill", { field: fieldNo(page, "Full name"), ref: name }),
      /read back/u,
    );
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({
    pages: [
      {
        step: "Account",
        fields: [text("pw", "Create a password", { type: "password" }), text("name2", "Full name")],
        nav: "submit",
      },
    ],
    bank: nurseBank(),
    model,
  });
  await h.start();
  assert.equal(h.driver.fields().find((f) => f.key === "pw").value, "");
});

test("an oddly worded recording consent is the person's: refused, and red in the review list", async () => {
  const RECORD =
    "With your approval, it silently records notes during interviews. Can Metaview transcribe all your interviews?";
  const model = scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    assert.match(page, /the person's own \(a consent\)/u);
    const out = await call("choose", {
      field: fieldNo(page, RECORD),
      option: 1,
      basis: "seems fine",
    });
    assert.match(out, /a consent: only the person answers it/u);
    assert.match(
      await call("propose_answer", { field: fieldNo(page, RECORD), text: "Yes", refs: [] }),
      /only the person/u,
    );
    await call("finish", { summary: "left the consent" });
  });
  const h = await agentRunner({
    pages: [
      {
        step: "Questions",
        fields: [text("name", "Full name"), select("rec", RECORD, ["Yes", "No"])],
        nav: "submit",
      },
    ],
    bank: nurseBank(),
    model,
  });
  const app = await h.start();
  assert.equal(h.driver.fields().find((f) => f.key === "rec").value, "");
  assert.equal(app.state, "waiting_answers");
  const review = await reviewOf(h);
  const row = review.rows.find((r) => r.question === RECORD);
  assert.equal(row.mark, "red");
  assert.ok(row.reasons.includes("consent"));
});

test("value-shape and current-record checks explain the refusal, and the agent carries on", async () => {
  let bank = nurseBank();
  const seen = {};
  const model = scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    const listing = await call("query_memory");
    const email = libraryId(listing, "saved fact email");
    const city = libraryId(listing, "saved fact city");
    const pastEmployer = libraryId(listing, "Sunrise Nursing Home");
    const nowEmployer = libraryId(listing, "Eastbridge General Hospital");
    assert.match(
      listing,
      /Sunrise Nursing Home · employment record 2 of 2, 2021-06|June 2021 to December 2022 \(ended\)/u,
    );
    seen.link = await call("fill", { field: fieldNo(page, "LinkedIn profile"), ref: email });
    seen.postal = await call("fill", { field: fieldNo(page, "Postal code"), ref: city });
    seen.current = await call("fill", {
      field: fieldNo(page, "Current employer"),
      ref: pastEmployer,
    });
    seen.ok = await call("fill", { field: fieldNo(page, "Current employer"), ref: nowEmployer });
    await call("leave_to_person", {
      field: fieldNo(page, "LinkedIn profile"),
      why: "no link saved",
    });
    await call("leave_to_person", { field: fieldNo(page, "Postal code"), why: "not saved" });
    await call("finish", { summary: "done" });
  });
  bank = (await import("../src/apply/answer-bank.js")).putFact(
    bank,
    {
      id: "user:applicant:self:email",
      commonId: "email",
      kind: "fact",
      valueType: "text",
      value: "priya.nair@example.com",
      scope: "global",
      sectionCategory: "applicant",
      phrasings: ["Email"],
    },
    { at: "2025-11-01T00:00:00.000Z" },
  );
  const h = await agentRunner({
    pages: [
      {
        step: "Profile",
        fields: [
          text("li", "LinkedIn profile", { required: false }),
          text("postal", "Postal code"),
          text("emp", "Current employer"),
        ],
        nav: "submit",
      },
    ],
    bank,
    model,
  });
  const app = await h.start();
  assert.match(seen.link, /asks for a link/u);
  assert.doesNotMatch(seen.link, /priya/u, "the e-mail itself is never shown");
  assert.match(seen.postal, /asks for a postal code/u);
  assert.match(
    seen.current,
    /current job; this employer belongs to a record that ended \(2022-12\)\. Use the record with no end date/u,
  );
  assert.match(seen.ok, /read back/u);
  assert.equal(h.driver.fields().find((f) => f.key === "emp").value, "Eastbridge General Hospital");
  assert.equal(h.driver.fields().find((f) => f.key === "li").value, "");
  assert.ok(app.answers.some((a) => a.fieldKey === "emp" && a.source === "agent"));
  // What the agent wrote is not asked again as a question card.
  const questions = (await h.runner.state()).todo.filter((t) => t.type === "question");
  assert.ok(!questions.some((q) => q.field.key === "emp"));
});
