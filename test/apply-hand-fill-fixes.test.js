// The hand-fill checklist on what the first walkthrough found: a window row on page 2 ticks
// off, a value the site rewrites is shown as 写的 → 网站的 with 用网站的, start-date and pay
// wordings stay the person's, an answer given once comes back yellow, an optional field can be
// left empty (留空), a search box is answered in the list, site errors propose only the same
// number, and a sensitive answer is kept once. Synthetic pages and a scripted agent; no site,
// no model, nothing sent.
import test from "node:test";
import assert from "node:assert/strict";
import {
  agentRunner,
  bankOf,
  fakeSite,
  fieldNo,
  libraryId,
  scriptedAgent,
  select,
  text,
} from "./apply-agent-harness.js";
import { buildReviewList, checkDecisions } from "../src/apply/review-list.js";
import { emptyAnswerBank, putFact, putReference } from "../src/apply/answer-bank.js";
import { explainSiteError } from "../src/apply/site-errors.js";
import { factGroup, factUsedAt, reasonText } from "../public/apply-view.js";

const idle = async (h, n = 6) => {
  for (let i = 0; i < n; i++) await h.runner.waitIdle();
};
const reviewOf = async (h, id = "a1") =>
  (await h.runner.state()).todo.find((t) => t.type === "review" && t.applicationId === id);
const appOf = async (h, id = "a1") =>
  (await h.runner.state()).applications.find((a) => a.id === id);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await wait(20);
  }
  return false;
}
const finishing = () =>
  scriptedAgent(async ({ call }) => {
    await call("read_page");
    await call("finish", { summary: "nothing to do" });
  });

test("a window row on page 2 is read back and ticked off, like one on page 1", async (t) => {
  const pages = [
    { step: "Personal", nav: "next", fields: [text("name", "Full name")] },
    {
      step: "Documents",
      nav: "submit",
      fields: [text("tr", "Academic transcript (PDF)", { type: "file", value: [] })],
    },
  ];
  const site = fakeSite(pages);
  site.mark = async () => {};
  const h = await agentRunner({
    pages,
    site,
    model: finishing(),
    handPollMs: 10,
    handStableMs: 30,
    undoMs: 80,
  });
  t.after(() => h.runner.shutdown?.());
  await h.start("a1", "Harbour Clinic");
  assert.equal(site.index, 1);
  const row = (await reviewOf(h)).rows.find((r) => r.kind === "upload");
  assert.equal(row.state, "needs_window");
  await h.runner.handFill("a1", row.key);
  site.fields().find((f) => f.key === "tr").value = ["transcript.pdf"];
  assert.ok(
    await until(
      async () => (await reviewOf(h))?.rows.find((r) => r.key === row.key)?.state === "ticked",
    ),
    "the upload on page 2 is ticked off",
  );
  // After the undo time the application goes on by itself.
  assert.ok(await until(async () => (await appOf(h)).state === "ready_for_approval"));
});

test("a value the site rewrites is shown as written → site's, with 用网站的, not as a window row", async (t) => {
  const pages = [
    {
      step: "A",
      nav: "submit",
      fields: [text("name", "Full name"), text("mobile", "Mobile number", { digitsOnly: true })],
    },
  ];
  const said = [];
  const model = scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    const ref = libraryId(await call("query_memory", { query: "mobile phone" }), /phone/u);
    said.push(await call("fill", { field: fieldNo(page, "Mobile number"), ref }));
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({
    pages,
    model,
    bank: bankOf([
      ["full_name", "Ada Example", "Full name"],
      ["phone", "+65 9000 0001", "Mobile number"],
    ]),
  });
  t.after(() => h.runner.shutdown?.());
  const app = await h.start("a1", "Harbour Clinic");
  assert.equal(app.state, "waiting_answers");
  // The agent is told the site kept its own form, not that the field is left to the person.
  assert.doesNotMatch(said.join("\n"), /left for the person/u);
  const review = await reviewOf(h);
  const rows = review.rows.filter((r) => r.question === "Mobile number");
  assert.equal(rows.length, 1, "one row for the field, no window row and no 已填 row");
  const [row] = rows;
  assert.deepEqual(
    [row.kind, row.state, row.mark, row.written, row.value],
    ["readback", "pending", "yellow", "+65 9000 0001", "90000001"],
  );
  assert.equal(h.driver.fields().find((f) => f.key === "mobile").value, "90000001");
  await h.runner.confirmReview("a1", {
    digest: review.digest,
    decisions: [{ key: row.key, action: "site" }],
  });
  await idle(h);
  assert.equal((await appOf(h)).state, "ready_for_approval");
  // The saved number was used here, in the site's form: the library says so.
  assert.ok(factUsedAt(h.saved().bank.facts.find((f) => f.id === "phone")));
  // In the application list it is a 待办 like any other, not "see the window".
  assert.equal(reasonText("readback_mismatch"), "有待办");
});

test("start-date and pay wordings are the person's: an invented value is refused", async (t) => {
  const qs = [
    "How soon can you join?",
    "Date you could commence",
    "Commencement date",
    "When could you start?",
    "What is your availability to start?",
    "Expected hourly rate",
    "Expected stipend",
    "Expected monthly salary (SGD)",
    "最快到岗时间",
  ];
  const pages = [
    {
      step: "A",
      nav: "submit",
      fields: [text("name", "Full name"), ...qs.map((q, i) => text(`q${i}`, q))],
    },
  ];
  const said = {};
  const model = scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    const basis = libraryId(await call("query_memory", { query: "full name" }), /full_name/u);
    for (const q of qs)
      said[q] = await call("write_text", { field: fieldNo(page, q), text: "3000", basis });
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({ pages, model });
  t.after(() => h.runner.shutdown?.());
  await h.start("a1", "Harbour Clinic");
  for (const [i, q] of qs.entries()) {
    assert.match(said[q], /salary, a start date or a notice period/u, q);
    assert.equal(h.driver.fields().find((f) => f.key === `q${i}`).value, "", q);
  }
  // Still the agent's to answer: graduation dates and ordinary rates are not these.
  const review = await reviewOf(h);
  for (const q of qs)
    assert.equal(review.rows.find((r) => r.question === q)?.state, "needs_answer", q);
});

test("an answer given once is offered yellow next time, whoever puts it on the page", async (t) => {
  const qs = [
    "Notice period",
    "When can you start?",
    "Expected monthly salary (SGD)",
    "Highest qualification",
    "Country of residence",
  ];
  const values = ["1 month", "2027-01-05", "4500", "Bachelor", "Singapore"];
  const pages = [
    {
      step: "A",
      nav: "submit",
      fields: [text("name", "Full name"), ...qs.map((q, i) => text(`q${i}`, q))],
    },
  ];
  // The second application's agent fills every saved answer it finds.
  const model = scriptedAgent(async ({ call, n }) => {
    const page = await call("read_page");
    if (n > 1)
      for (const q of qs) {
        const ref = /^(f_[a-p]{10}) · saved/mu.exec(await call("query_memory", { query: q }))?.[1];
        if (ref) await call("fill", { field: fieldNo(page, q), ref });
      }
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({ pages, model });
  t.after(() => h.runner.shutdown?.());
  await h.start("a1", "Harbour Clinic");
  let review = await reviewOf(h);
  await h.runner.confirmReview("a1", {
    digest: review.digest,
    decisions: qs.map((q, i) => ({
      key: review.rows.find((r) => r.question === q).key,
      action: "edit",
      value: values[i],
    })),
  });
  await idle(h);
  const kept = h.saved().bank.facts.filter((f) => f.source === "user" && f.id !== "full_name");
  assert.equal(kept.length, qs.length);
  // Kept to be offered, never to fill by itself; and its use is shown in the library.
  for (const fact of kept) {
    assert.equal(fact.reuse, "never", fact.commonId ?? fact.id);
    assert.ok(factUsedAt(fact), fact.commonId ?? fact.id);
  }
  for (const f of h.driver.fields()) if (f.key !== "name") f.value = "";
  await h.runner.queue([
    { id: "a2", org: "Kestrel Bank", entryUrl: "https://jobs.example.test/apply" },
  ]);
  await h.runner.run();
  await idle(h);
  review = await reviewOf(h, "a2");
  for (const [i, q] of qs.entries()) {
    const row = review.rows.find((r) => r.question === q);
    assert.deepEqual([row.mark, row.state, row.value], ["yellow", "pending", values[i]], q);
    assert.ok(row.reasons.includes("from_library"), q);
  }
  assert.equal(review.canApprove, false);
  // 用这个 on each: then it is the person's answer here.
  await h.runner.confirmReview("a2", {
    digest: review.digest,
    decisions: qs.map((q) => ({
      key: review.rows.find((r) => r.question === q).key,
      action: "use",
    })),
  });
  await idle(h);
  review = await reviewOf(h, "a2");
  assert.ok(!review || review.rows.every((r) => r.state === "filled"));
});

test("a saved answer comes back yellow, not red, when nothing puts it on the page", async (t) => {
  const pages = [
    {
      step: "A",
      nav: "submit",
      fields: [text("name", "Full name"), text("notice", "Notice period")],
    },
  ];
  const h = await agentRunner({ pages, model: finishing() });
  t.after(() => h.runner.shutdown?.());
  await h.start("a1", "Harbour Clinic");
  let review = await reviewOf(h);
  const row = review.rows.find((r) => r.question === "Notice period");
  await h.runner.confirmReview("a1", {
    digest: review.digest,
    decisions: [{ key: row.key, action: "edit", value: "1 month" }],
  });
  await idle(h);
  h.driver.fields().find((f) => f.key === "notice").value = "";
  await h.runner.queue([
    { id: "a2", org: "Kestrel Bank", entryUrl: "https://jobs.example.test/apply" },
  ]);
  await h.runner.run();
  await idle(h);
  review = await reviewOf(h, "a2");
  const next = review.rows.find((r) => r.question === "Notice period");
  assert.deepEqual([next.mark, next.state, next.value], ["yellow", "pending", "1 month"]);
});

test("an optional field can be left empty (留空); a required one cannot", async (t) => {
  const pages = [
    {
      step: "A",
      nav: "submit",
      fields: [
        text("name", "Full name"),
        text("nick", "Preferred nickname", { required: false }),
        text("why", "Why this clinic?"),
      ],
    },
  ];
  const h = await agentRunner({ pages, model: finishing() });
  t.after(() => h.runner.shutdown?.());
  await h.start("a1", "Harbour Clinic");
  let review = await reviewOf(h);
  const nick = review.rows.find((r) => r.question === "Preferred nickname");
  const why = review.rows.find((r) => r.question === "Why this clinic?");
  assert.throws(
    () => checkDecisions(review, [{ key: why.key, action: "skip" }]),
    /必填项不能留空/u,
  );
  assert.equal(checkDecisions(review, [{ key: nick.key, action: "skip" }]).size, 1);
  await h.runner.confirmReview("a1", {
    digest: review.digest,
    decisions: [
      { key: nick.key, action: "skip" },
      { key: why.key, action: "edit", value: "Near home" },
    ],
  });
  await idle(h);
  assert.equal((await appOf(h)).state, "ready_for_approval");
  assert.equal(h.driver.fields().find((f) => f.key === "nick").value, "");
  // Nothing is kept for a field left empty.
  assert.ok(!h.saved().bank.facts.some((f) => /nickname/iu.test(f.phrasings?.[0]?.text ?? "")));
});

test("a search box is answered in the list: the exact suggestion is picked, else it says so", async (t) => {
  const pages = [
    {
      step: "A",
      nav: "submit",
      fields: [
        text("name", "Full name"),
        text("uni", "University", {
          type: "combobox",
          searchable: true,
          offers: ["National University of Singapore", "Nanyang Technological University"],
        }),
      ],
    },
  ];
  const h = await agentRunner({ pages, model: finishing() });
  t.after(() => h.runner.shutdown?.());
  await h.start("a1", "Harbour Clinic");
  let review = await reviewOf(h);
  let row = review.rows.find((r) => r.question === "University");
  assert.deepEqual(
    [row.kind, row.state, row.searchable, row.editable],
    ["window", "needs_window", true, true],
  );
  // Words no suggestion says exactly: nothing is picked, and the row says why.
  await h.runner.confirmReview("a1", {
    digest: review.digest,
    decisions: [{ key: row.key, action: "edit", value: "NUS" }],
  });
  await idle(h);
  assert.equal(h.driver.fields().find((f) => f.key === "uni").value, "");
  review = await reviewOf(h);
  row = review.rows.find((r) => r.question === "University");
  assert.equal(row.state, "needs_window");
  assert.equal(row.note, "没有与“NUS”一致的选项");
  // The exact words: typed, that suggestion clicked, and the application goes on.
  await h.runner.confirmReview("a1", {
    digest: review.digest,
    decisions: [{ key: row.key, action: "edit", value: "National University of Singapore" }],
  });
  await idle(h);
  assert.equal(
    h.driver.fields().find((f) => f.key === "uni").value,
    "National University of Singapore",
  );
  assert.equal((await appOf(h)).state, "ready_for_approval");
});

test("site errors propose only the same number, and know more ways to say digits only", () => {
  assert.deepEqual(explainSiteError("Mobile number must be 8 digits", null, "+44 7911 123456"), {
    zh: "要写 8 位数字",
    fix: null,
  });
  assert.deepEqual(explainSiteError("Mobile number must be 8 digits", null, "+65 9000 0001"), {
    zh: "要写 8 位数字",
    fix: "90000001",
  });
  assert.deepEqual(explainSiteError("Please enter at least 10 digits", null, "+1 415 555 0101"), {
    zh: "至少写 10 位数字",
    fix: "14155550101",
  });
  assert.equal(explainSiteError("At most 8 digits", null, "+65 9000 0001").zh, "最多写 8 位数字");
  for (const message of ["Only numbers are allowed", "Must be a number", "Numbers only"])
    assert.deepEqual(explainSiteError(message, null, "9000 0001"), {
      zh: "只能写数字",
      fix: "90000001",
    });
});

test("a sensitive answer is kept once per company and question", async (t) => {
  const pages = [
    {
      step: "A",
      nav: "submit",
      fields: [
        text("name", "Full name"),
        select("crime", "Have you ever been convicted of a criminal offence?", ["Yes", "No"]),
      ],
    },
  ];
  const h = await agentRunner({ pages, model: finishing() });
  t.after(() => h.runner.shutdown?.());
  await h.start("a1", "Harbour Clinic");
  const review = await reviewOf(h);
  const row = review.rows.find((r) => /convicted/u.test(r.question));
  await h.runner.confirmReview("a1", {
    digest: review.digest,
    decisions: [{ key: row.key, action: "edit", value: "No" }],
  });
  await idle(h);
  assert.equal(h.saved().bank.references.length, 1);
  // The same rule on its own: one kept without the field, then one with it.
  let bank = emptyAnswerBank();
  const at = "2026-01-01T00:00:00.000Z";
  const q = "Have you ever been convicted of a criminal offence?";
  bank = putReference(bank, {
    org: "Harbour Clinic",
    text: q,
    kind: "declaration",
    value: "No",
    at,
  });
  bank = putReference(bank, {
    org: "Harbour Clinic",
    text: q,
    kind: "declaration",
    value: "No",
    at,
    field: { question: q, type: "select", options: ["Yes", "No"] },
  });
  assert.equal(bank.references.length, 1);
});

test("the library files a school under 学历 and shows when a checklist answer was used", () => {
  for (const commonId of ["school", "major", "degree", "gpa", "highest_education"])
    assert.equal(factGroup({ commonId }), "学历", commonId);
  const bank = putFact(
    emptyAnswerBank(),
    {
      id: "answer:salary",
      kind: "fact",
      valueType: "text",
      value: "4500",
      scope: "global",
      phrasings: [{ text: "Expected monthly salary (SGD)", confirmed: true }],
    },
    { at: "2026-01-01T00:00:00.000Z", lastUsed: { org: "Harbour Clinic" } },
  );
  assert.equal(factUsedAt(bank.facts[0]), "2026-01-01T00:00:00.000Z");
  // Set up in the library by hand, not for an application: not a use.
  const set = putFact(
    emptyAnswerBank(),
    {
      id: "answer:city",
      kind: "fact",
      valueType: "text",
      value: "Singapore",
      scope: "global",
      phrasings: [{ text: "City", confirmed: true }],
    },
    { at: "2026-01-01T00:00:00.000Z" },
  );
  assert.equal(factUsedAt(set.facts[0]), null);
});

test("a site error or a rewritten value is one row, without a second 已填 row for the field", () => {
  const app = {
    id: "a1",
    org: "Example",
    state: "waiting_answers",
    answers: [
      {
        fieldKey: "dob",
        signature: "s",
        question: "Date of birth",
        type: "text",
        answer: "2003-02-17",
        source: "answer_bank",
        page: "p1",
      },
    ],
    handItems: [
      {
        key: "k1",
        kind: "validation",
        question: "Date of birth",
        fieldKey: "dob",
        signature: "s",
        note: "日期要写成 日/月/年",
        error: "Use DD/MM/YYYY",
        fix: "17/02/2003",
        written: "2003-02-17",
      },
    ],
  };
  const review = buildReviewList(app, []);
  assert.deepEqual(
    review.rows.map((r) => [r.kind, r.question]),
    [["validation", "Date of birth"]],
  );
});

test("the last yellow row taken after the window rows were ticked lets the application go on", async (t) => {
  const pages = [
    {
      step: "A",
      nav: "submit",
      fields: [
        text("name", "Full name"),
        text("notice", "Notice period"),
        text("tr", "Academic transcript (PDF)", { type: "file", value: [] }),
      ],
    },
  ];
  // A notice period the person gave before: kept only to offer.
  const bank = putFact(
    bankOf([["full_name", "Ada Example", "Full name"]]),
    {
      id: "notice",
      commonId: "notice_period",
      kind: "fact",
      valueType: "text",
      value: "1 month",
      scope: "global",
      reuse: "never",
      phrasings: [{ text: "Notice period", confirmed: true }],
      source: "user",
    },
    { at: "2026-01-01T00:00:00.000Z" },
  );
  const model = scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    const ref = libraryId(await call("query_memory", { query: "Notice period" }), /notice/u);
    await call("fill", { field: fieldNo(page, "Notice period"), ref });
    await call("finish", { summary: "done" });
  });
  const site = fakeSite(pages);
  site.mark = async () => {};
  const h = await agentRunner({
    pages,
    site,
    model,
    bank,
    handPollMs: 10,
    handStableMs: 30,
    undoMs: 80,
  });
  t.after(() => h.runner.shutdown?.());
  await h.start("a1", "Harbour Clinic");
  let review = await reviewOf(h);
  const upload = review.rows.find((r) => r.kind === "upload");
  const notice = review.rows.find((r) => r.question === "Notice period");
  assert.deepEqual([notice.mark, notice.state], ["yellow", "pending"]);
  await h.runner.handFill("a1", upload.key);
  site.fields().find((f) => f.key === "tr").value = ["transcript.pdf"];
  assert.ok(
    await until(
      async () => (await reviewOf(h))?.rows.find((r) => r.key === upload.key)?.state === "ticked",
    ),
  );
  await wait(200);
  // Still waiting: the yellow row is open.
  assert.equal((await appOf(h)).state, "waiting_answers");
  review = await reviewOf(h);
  await h.runner.confirmReview("a1", {
    digest: review.digest,
    decisions: [{ key: notice.key, action: "use" }],
  });
  await idle(h);
  assert.ok(await until(async () => (await appOf(h)).state === "ready_for_approval"));
});
