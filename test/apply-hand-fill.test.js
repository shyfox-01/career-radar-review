// The hand-fill checklist (must-fix items and decisions 1–6 of the hand-fill design): one
// checklist per application holding every open item, the window rows the program reads back
// by itself, site errors after Next, menus the site draws, what is kept in the library, and no
// approval while anything is open. Synthetic pages and a scripted agent; no site, no model.
import test from "node:test";
import assert from "node:assert/strict";
import {
  agentRunner,
  bankOf,
  fakeSite,
  fieldNo,
  scriptedAgent,
  text,
} from "./apply-agent-harness.js";
import { buildReviewList, checkDecisions } from "../src/apply/review-list.js";
import { putFact } from "../src/apply/answer-bank.js";
import { explainSiteError, validationItems } from "../src/apply/site-errors.js";
import { classifyQuestion, saveKind } from "../src/apply/question-kinds.js";
import { finalSendCaption, classifyButton } from "../src/apply/page/platforms.js";
import { parkedText } from "../public/apply-view.js";
import { agentErrorText } from "../src/apply/runner.js";

const idle = async (h, n = 4) => {
  for (let i = 0; i < n; i++) await h.runner.waitIdle();
};
const reviewOf = async (h, id = "a1") =>
  (await h.runner.state()).todo.find((t) => t.type === "review" && t.applicationId === id);
const appOf = async (h, id = "a1") =>
  (await h.runner.state()).applications.find((a) => a.id === id);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Real time passes for the window's read-back: wait for what should come, up to a few seconds.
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

// ---- 1. The form's own last button is where the person approves -----------------------
test("a form's own Send / Apply / Submit my application is the approval point, never a way in", () => {
  for (const caption of ["Send", "Apply", "Apply now", "Submit my application", "提交申请", "发送"])
    assert.equal(finalSendCaption(caption), true, caption);
  for (const caption of ["Send me job alerts", "Apply for updates later", "Next", "Back"])
    assert.equal(finalSendCaption(caption), false, caption);
  // Alone, "Send" names nothing and "Apply" is a way in; only the form around it decides.
  assert.equal(classifyButton("Send"), null);
  assert.equal(classifyButton("Apply"), "apply");
});

// ---- 2 and decision 6: nothing open may be approved; no confirm-all -------------------------
test("ticks the agent set wait in the list, and the application cannot be approved until seen", async (t) => {
  const bank = bankOf([["full_name", "Ada Example", "Full name"]]);
  bank.facts.push({
    ...structuredClone(bank.facts[0]),
    id: "skills",
    commonId: "skills",
    valueType: "list",
    value: ["Excel", "SQL"],
    phrasings: [{ text: "Skills", normalized: "skills", confirmed: true }],
  });
  const pages = [
    {
      step: "Skills",
      nav: "submit",
      fields: [
        text("name", "Full name"),
        text("tools", "Which of these skills do you have?", {
          type: "checkboxgroup",
          options: ["Excel", "SQL", "Python"],
          value: [],
          required: false,
        }),
      ],
    },
  ];
  const model = scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    const listing = await call("query_memory", { query: "skills" });
    const ref = /^(f_[a-p]{10}) · saved fact skills/mu.exec(listing)?.[1];
    await call("fill", { field: fieldNo(page, "Which of these skills do you have?"), ref });
    await call("finish", { summary: "ticked" });
  });
  const h = await agentRunner({ pages, bank, model });
  t.after(() => h.runner.shutdown?.());
  let app = await h.start("a1", "Harbour Clinic");
  assert.deepEqual(h.driver.fields().find((f) => f.key === "tools").value, ["Excel", "SQL"]);
  assert.equal(app.state, "ready_for_approval");
  const review = await reviewOf(h);
  assert.ok(review, "the ticks are listed although the page is filled");
  const ticks = review.rows.filter((r) => r.reasons.includes("agent_ticked"));
  assert.equal(ticks.length, 1);
  assert.deepEqual([ticks[0].mark, ticks[0].state], ["yellow", "pending"]);
  assert.equal(review.canApprove, false);
  const state = await h.runner.state();
  assert.ok(!state.todo.some((i) => i.type === "approval"), "no approval while the list is open");
  await assert.rejects(h.runner.approve(["a1"]), /还有待办/u);
  // Nothing accepted for the person: the old confirm-all is refused.
  await assert.rejects(
    h.runner.confirmReview("a1", { digest: review.digest, decisions: [], confirmAll: true }),
    /尚未处理任何一项/u,
  );
  await h.runner.confirmReview("a1", {
    digest: review.digest,
    decisions: ticks.map((r) => ({ key: r.key, action: "use" })),
  });
  await idle(h);
  assert.equal(await reviewOf(h), undefined);
  assert.ok((await h.runner.state()).todo.some((i) => i.type === "approval"));
  app = await appOf(h);
  assert.equal(app.state, "ready_for_approval");
});

// ---- 4 and decision 1: the agent does not invent ------------------------------------------
test("the agent may not write a salary, a start date or a link of its own; they are the person's", async (t) => {
  const pages = [
    {
      step: "Details",
      nav: "submit",
      fields: [
        text("name", "Full name"),
        text("salary", "Expected monthly salary (SGD)"),
        text("start", "When can you start?"),
        text("li", "LinkedIn profile URL"),
      ],
    },
  ];
  const said = [];
  const model = scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    const basis = /^(f_[a-p]{10})/mu.exec(await call("query_memory", { query: "full name" }))?.[1];
    for (const [q, value] of [
      ["Expected monthly salary (SGD)", "5000"],
      ["When can you start?", "2027-06-01"],
      ["LinkedIn profile URL", "https://www.linkedin.com/in/ada-example"],
    ])
      said.push(await call("write_text", { field: fieldNo(page, q), text: value, basis }));
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({ pages, model });
  t.after(() => h.runner.shutdown?.());
  await h.start("a1", "Harbour Clinic");
  assert.equal(said.length, 3);
  assert.ok(
    said.every((s) => /refuse|only a saved|only a link saved/iu.test(s)),
    said.join("\n"),
  );
  for (const key of ["salary", "start", "li"])
    assert.equal(h.driver.fields().find((f) => f.key === key).value, "", key);
  const review = await reviewOf(h);
  for (const q of [
    "Expected monthly salary (SGD)",
    "When can you start?",
    "LinkedIn profile URL",
  ]) {
    const row = review.rows.find((r) => r.question === q);
    assert.equal(row.mark, "red", q);
    assert.equal(row.state, "needs_answer", q);
  }
});

test("an answer about one job is never offered from the library for another", async (t) => {
  const bank = bankOf([["full_name", "Ada Example", "Full name"]]);
  bank.references.push({
    org: "harbour clinic",
    text: "Position applied for",
    kind: "ask",
    value: "Staff Nurse",
    at: "2026-01-01T00:00:00.000Z",
  });
  let listing = "";
  const model = scriptedAgent(async ({ call }) => {
    await call("read_page");
    listing = await call("query_memory", { query: "position applied for" });
    await call("finish", { summary: "done" });
  });
  const h = await agentRunner({
    pages: [{ step: "A", nav: "submit", fields: [text("pos", "Position applied for")] }],
    bank,
    model,
  });
  t.after(() => h.runner.shutdown?.());
  await h.start("a1", "Harbour Clinic");
  assert.doesNotMatch(listing, /Staff Nurse/u);
});

// ---- 5: menus the site draws; never a dead end ---------------------------------------------
test("a menu the site draws is opened to read its choices; one with none is filled in the window", async (t) => {
  const pages = [
    {
      step: "A",
      nav: "submit",
      fields: [
        text("country", "Country of residence", { type: "combobox", optionsComplete: false }),
        text("dept", "Department", { type: "combobox", optionsComplete: false }),
      ],
    },
  ];
  const site = fakeSite(pages);
  const opened = [];
  site.menuOptions = async (locator) => {
    opened.push(locator.key);
    return locator.key === "country" ? ["Singapore", "Malaysia", "Indonesia", "Other"] : [];
  };
  const h = await agentRunner({ pages, site, model: finishing() });
  t.after(() => h.runner.shutdown?.());
  await h.start("a1", "Harbour Clinic");
  assert.deepEqual(opened.sort(), ["country", "dept"]);
  const review = await reviewOf(h);
  const country = review.rows.find((r) => r.question === "Country of residence");
  assert.deepEqual(country.options, ["Singapore", "Malaysia", "Indonesia", "Other"]);
  assert.equal(country.state, "needs_answer");
  const dept = review.rows.find((r) => r.question === "Department");
  assert.equal(dept.kind, "window");
  assert.equal(dept.state, "needs_window");
  // Opened once per application: the next read uses what was read.
  await h.runner.run();
  await idle(h);
  assert.equal(opened.length, 2);
  // Picking a choice in the list is written by the program, then read back.
  await h.runner.confirmReview("a1", {
    digest: review.digest,
    decisions: [{ key: country.key, action: "edit", value: "Singapore" }],
  });
  await idle(h);
  assert.equal(h.driver.fields().find((f) => f.key === "country").value, "Singapore");
});

// ---- 8: one checklist holds every open item, all at once ------------------------------------
test("questions, an upload and a window field of one page are listed together", async (t) => {
  const pages = [
    {
      step: "A",
      nav: "submit",
      fields: [
        text("why", "Your favourite constellation?"),
        text("transcript", "Academic transcript (PDF)", { type: "file", value: [] }),
        text("uni", "University", { type: "combobox", searchable: true }),
      ],
    },
  ];
  const h = await agentRunner({ pages, model: finishing() });
  t.after(() => h.runner.shutdown?.());
  const app = await h.start("a1", "Harbour Clinic");
  assert.equal(app.state, "waiting_answers");
  const review = await reviewOf(h);
  const kinds = Object.fromEntries(review.rows.map((r) => [r.question, r.kind]));
  assert.equal(kinds["Your favourite constellation?"], "question");
  assert.equal(kinds["Academic transcript (PDF)"], "upload");
  assert.equal(kinds.University, "window");
  // The window was not popped for any of it.
  assert.ok(!h.driver.events.some(([kind]) => kind === "show"));
});

// ---- Decision 3: 去填写, read back by the program, ticked with an undo -----------------------
test("去填写 shows the one window at the field, ticks it off by itself and can be undone", async (t) => {
  const pages = [
    {
      step: "A",
      nav: "submit",
      fields: [
        text("name", "Full name"),
        text("uni", "University", { type: "combobox", searchable: true }),
      ],
    },
  ];
  const site = fakeSite(pages);
  const marks = [];
  site.mark = async (locator, note) => marks.push([locator?.key ?? null, note ?? null]);
  const h = await agentRunner({
    pages,
    site,
    model: finishing(),
    handPollMs: 10,
    handStableMs: 30,
    undoMs: 1000,
  });
  t.after(() => h.runner.shutdown?.());
  await h.start("a1", "Harbour Clinic");
  let row = (await reviewOf(h)).rows.find((r) => r.question === "University");
  assert.equal(row.state, "needs_window");
  await h.runner.handFill("a1", row.key);
  assert.equal(site.events.filter(([kind]) => kind === "show").length, 1);
  assert.equal(marks.at(-1)[0], "uni");
  assert.match(marks.at(-1)[1], /待填：University/u);
  // The person picks a value in the window; a moment later the program ticks it off.
  site.fields().find((f) => f.key === "uni").value = "National University of Singapore";
  const uni = async () => (await reviewOf(h)).rows.find((r) => r.question === "University");
  assert.ok(await until(async () => (await uni()).state === "ticked"));
  row = await uni();
  assert.equal(row.state, "ticked");
  assert.equal(row.value, "National University of Singapore");
  assert.equal(row.undo, true);
  // Nothing left to fill there: the frame goes and the window is hidden again.
  assert.equal(marks.at(-1)[0], null);
  assert.ok(site.events.some(([kind]) => kind === "hide"));
  // 撤销 inside the undo time: open again, and the same value is not ticked a second time.
  await h.runner.undoHand("a1", row.key);
  await wait(80);
  row = (await reviewOf(h)).rows.find((r) => r.question === "University");
  assert.equal(row.state, "needs_window");
  await h.runner.handFill("a1", row.key);
  site.fields().find((f) => f.key === "uni").value = "Nanyang Technological University";
  assert.ok(await until(async () => (await appOf(h)).state === "ready_for_approval"));
  await idle(h);
  const app = await appOf(h);
  // Ticked, the undo time passed, nothing else open: the application went on by itself.
  assert.equal(app.state, "ready_for_approval");
  assert.equal(
    app.answers.find((a) => a.fieldKey === "uni")?.answer,
    "Nanyang Technological University",
  );
});

// ---- 6: a site error after Next, explained, fixed and retried; or fixed in the window --------
function dobSite({ format = /^\d{2}\/\d{2}\/\d{4}$/u } = {}) {
  const fields = [text("dob", "Date of birth"), text("name", "Full name")];
  let index = 0;
  const events = [];
  let tried = false;
  const site = {
    events,
    fields: () => fields,
    isClosed: () => false,
    load: async () => {
      index = 0;
    },
    read: async () => ({
      url: "https://jobs.example.test/apply",
      title: "Application",
      supported: true,
      step: index === 0 ? "Personal details" : "Done",
      fields: index === 0 ? structuredClone(fields) : [],
      blockers: {},
      entries: [],
      errors:
        index === 0 && tried && !format.test(fields[0].value)
          ? ["Date of birth: please enter it as DD/MM/YYYY."]
          : [],
      navigation:
        index === 0
          ? { next: { buttons: [{ text: "Next" }], ambiguous: false } }
          : { submit: { buttons: [{ text: "Submit application" }], ambiguous: false } },
    }),
    fill: async (plan) =>
      plan.map((item) => {
        fields.find((f) => f.key === item.locator.key).value = item.value;
        return { ok: true };
      }),
    click: async (kind, label) => {
      events.push(["click", kind, label]);
      if (kind === "next") {
        tried = true;
        if (format.test(fields[0].value)) index = 1;
      }
      return { ok: true };
    },
    upload: async () => ({ ok: true, readback: ["resume.pdf"] }),
    currentUrl: async () => "https://jobs.example.test/apply",
    show: async () => events.push(["show"]),
    hide: async () => events.push(["hide"]),
    close: async () => events.push(["close"]),
  };
  return site;
}
const dobBank = () =>
  putFact(
    bankOf([["full_name", "Ada Example", "Full name"]]),
    {
      id: "birth_date",
      commonId: "birth_date",
      kind: "fact",
      valueType: "date",
      value: "2003-02-17",
      scope: "global",
      phrasings: ["Date of birth"],
    },
    { at: "2026-01-01T00:00:00.000Z" },
  );
// The agent writes the saved date of birth as it is; the site wants another form.
const dobAgent = () =>
  scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    const no = fieldNo(page, "Date of birth");
    const listing = no ? await call("query_memory", { query: "date of birth" }) : "";
    const ref = /^(f_[a-p]{10}) · saved fact birth_date/mu.exec(listing)?.[1];
    if (ref) await call("fill", { field: no, ref });
    await call("finish", { summary: "done" });
  });

test("a site error after Next is one plain line with the fix; confirmed, it is written and Next pressed again", async (t) => {
  const site = dobSite();
  const h = await agentRunner({ pages: [], site, bank: dobBank(), model: dobAgent() });
  t.after(() => h.runner.shutdown?.());
  let app = await h.start("a1", "Harbour Clinic");
  assert.equal(app.state, "waiting_answers");
  const review = await reviewOf(h);
  const row = review.rows.find((r) => r.kind === "validation");
  assert.equal(row.question, "Date of birth");
  assert.equal(row.note, "日期要写成 日/月/年");
  assert.equal(row.written, "2003-02-17");
  assert.equal(row.value, "17/02/2003");
  assert.equal(row.state, "pending");
  await h.runner.confirmReview("a1", {
    digest: review.digest,
    decisions: [{ key: row.key, action: "use" }],
  });
  await idle(h);
  app = await appOf(h);
  assert.equal(app.state, "ready_for_approval");
  assert.equal(site.fields()[0].value, "17/02/2003");
  assert.equal(site.events.filter(([kind, k]) => kind === "click" && k === "next").length, 2);
  assert.ok(!site.events.some(([kind]) => kind === "show"));
});

test("a site error the person fixes in the window is seen gone and the application goes on", async (t) => {
  const site = dobSite();
  site.mark = async () => {};
  const h = await agentRunner({
    pages: [],
    site,
    bank: dobBank(),
    model: dobAgent(),
    handPollMs: 10,
    handStableMs: 20,
    undoMs: 60,
  });
  t.after(() => h.runner.shutdown?.());
  await h.start("a1", "Harbour Clinic");
  const row = (await reviewOf(h)).rows.find((r) => r.kind === "validation");
  await h.runner.handFill("a1", row.key);
  // The person types the site's form and presses Next in the window themselves.
  site.fields()[0].value = "17/02/2003";
  await site.click("next");
  assert.ok(await until(async () => (await appOf(h)).state === "ready_for_approval"));
  await idle(h);
  const app = await appOf(h);
  assert.equal(app.state, "ready_for_approval");
});

test("site errors read in plain words, with a fix only where the rules know one", () => {
  assert.deepEqual(explainSiteError("Please use MM/DD/YYYY", null, "2003-02-17"), {
    zh: "日期要写成 月/日/年",
    fix: "02/17/2003",
  });
  assert.deepEqual(explainSiteError("Mobile number must be 8 digits", null, "+65 9000 0001"), {
    zh: "要写 8 位数字",
    fix: "90000001",
  });
  assert.equal(explainSiteError("This field is required").zh, "这一栏必填");
  assert.equal(explainSiteError("Computer says no").zh, "网站提示：Computer says no");
  const items = validationItems(
    ["Mobile number must be 8 digits"],
    [text("n", "Number"), text("m", "Mobile number")],
    () => "+65 9000 0001",
  );
  assert.equal(items[0].field.key, "m");
});

// ---- 7 and decision 2: what is kept is what the list says ------------------------------------
test("an answer the person gives is kept and offered next time; declarations never; age is a fact", async (t) => {
  assert.equal(classifyQuestion({ question: "Age" }), "fact");
  assert.equal(saveKind({ question: "Age" }), "library");
  assert.equal(saveKind({ question: "I declare the information is true" }), "never");
  assert.equal(
    saveKind({ question: "Have you ever been convicted of a criminal offence?" }),
    "sensitive",
  );
  assert.equal(saveKind({ question: "Position applied for" }), "application");
  assert.equal(saveKind({ question: "Expected monthly salary (SGD)" }), "library");
  const pages = [
    {
      step: "A",
      nav: "submit",
      fields: [
        text("salary", "Expected monthly salary (SGD)"),
        text("decl", "I declare the information is true", { type: "checkbox", value: false }),
      ],
    },
  ];
  const h = await agentRunner({ pages, model: finishing() });
  t.after(() => h.runner.shutdown?.());
  await h.start("a1", "Harbour Clinic");
  let review = await reviewOf(h);
  const salary = review.rows.find((r) => r.question === "Expected monthly salary (SGD)");
  const decl = review.rows.find((r) => r.question === "I declare the information is true");
  assert.equal(salary.saves, "library");
  assert.equal(decl.saves, "never");
  await h.runner.confirmReview("a1", {
    digest: review.digest,
    decisions: [
      { key: salary.key, action: "edit", value: "4500" },
      { key: decl.key, action: "edit", value: true },
    ],
  });
  await idle(h);
  const bank = h.saved().bank;
  const kept = bank.facts.find((f) => f.phrasings?.some((p) => /salary/iu.test(p.text)));
  assert.equal(kept?.value, "4500");
  // Kept, but never filled by itself.
  assert.equal(kept.reuse, "never");
  assert.ok(!bank.references.some((r) => /declare/iu.test(r.text)));
  // The next application asks the same: offered (yellow), not filled.
  h.driver.fields().find((f) => f.key === "salary").value = "";
  await h.runner.queue([
    { id: "a2", org: "Kestrel Bank", entryUrl: "https://jobs.example.test/apply" },
  ]);
  await h.runner.run();
  await idle(h);
  review = await reviewOf(h, "a2");
  const next = review.rows.find((r) => r.question === "Expected monthly salary (SGD)");
  assert.deepEqual([next.mark, next.state, next.value], ["yellow", "pending", "4500"]);
  assert.ok(next.reasons.includes("from_library"));
});

// ---- 9: an agent that could not run says why --------------------------------------------------
test("an agent session error is shown as its real reason, never as waiting for a stronger model", async (t) => {
  const model = scriptedAgent(async () =>
    Object.assign(new Error("401"), { code: "ai_auth_failed" }),
  );
  const h = await agentRunner({
    pages: [{ step: "A", nav: "submit", fields: [text("why", "Your favourite constellation?")] }],
    model,
  });
  t.after(() => h.runner.shutdown?.());
  await h.start("a1", "Harbour Clinic");
  const review = await reviewOf(h);
  assert.equal(review.notice, "AI 账号未登录或已过期");
  assert.equal(agentErrorText("local_model_unavailable"), "本机模型没有运行");
  const line = parkedText({ kind: "fields", questions: ["Q"], error: "连不上 AI 服务" });
  assert.match(line, /连不上 AI 服务/u);
  assert.doesNotMatch(line, /更强的模型|本机模型没开/u);
});

// ---- Pure checks of the list -----------------------------------------------------------------
test("window rows: unreadable fields offer 已填好, readable ones do not; readback offers 用网站的", () => {
  const app = {
    id: "a1",
    org: "Example",
    state: "waiting_answers",
    answers: [],
    handItems: [
      { key: "k1", kind: "window", question: "Signature", readable: false, unreadKey: "u" },
      { key: "k2", kind: "window", question: "University", fieldKey: "uni", signature: "s" },
      {
        key: "k3",
        kind: "readback",
        question: "Mobile number",
        fieldKey: "m",
        signature: "s",
        written: "+65 9000 0001",
        site: "90000001",
      },
    ],
  };
  const review = buildReviewList(app, []);
  const rb = review.rows.find((r) => r.key === "k3");
  assert.deepEqual(
    [rb.mark, rb.state, rb.written, rb.value],
    ["yellow", "pending", "+65 9000 0001", "90000001"],
  );
  assert.equal(checkDecisions(review, [{ key: "k3", action: "site" }]).get("k3").action, "site");
  assert.equal(checkDecisions(review, [{ key: "k1", action: "done" }]).size, 1);
  assert.throws(() => checkDecisions(review, [{ key: "k2", action: "done" }]), /自动读取/u);
  assert.equal(review.counts.open, 3);
  assert.equal(review.canApprove, false);
});
