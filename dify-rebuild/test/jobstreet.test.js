import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import JSZip from "jszip";
import { classifyPage, readPage, searchUrl } from "../src/jobstreet.js";
import {
  configure,
  createScans,
  isScreening,
  readNext,
  screenSaved,
  screeningHalt,
  waitForScreening,
} from "../src/scan.js";
import { createStore, listJobs, simulateWorkflow } from "../src/screening.js";
import { finalize, prepare } from "../workflow/logic.js";
import { exportJobs } from "../src/excel.js";

const first = searchUrl("Data Analyst");
const second = `${first}?page=2`;
const validCard = {
  title: "Data & Reporting Analyst",
  company: "Example Company",
  description: "SQL and Tableau",
  url: "https://sg.jobstreet.com/job/100?tracking=page",
};
const firstPage = { url: first, cards: [validCard], slots: 1, total: 3, next: second };

test("a link overlay can be empty while the card heading carries the visible title", () => {
  const root = {
    querySelector(selector) {
      if (selector.startsWith("a[")) return { href: validCard.url, textContent: "" };
      if (selector === "h3") return { textContent: validCard.title };
      if (selector.includes("jobCompany")) return { textContent: validCard.company };
    },
  };
  const document = {
    title: "Data Analyst jobs",
    querySelector() {},
    querySelectorAll(selector) {
      if (selector.startsWith("article")) return [root];
      if (selector.startsWith("h1")) return [{ textContent: "1 Data Analyst job" }];
      return [];
    },
  };
  const snapshot = runInNewContext(`(${readPage.toString()})()`, {
    document,
    location: new URL(first),
  });
  assert.equal(snapshot.cards[0].title, validCard.title);
  assert.equal(snapshot.cards[0].url, validCard.url);
  assert.equal(snapshot.total, 1);
});

test("a blocked second page remains resumable and its repeated vacancy is archived once", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  configure(db, "sg", "Data Analyst", "Synthetic profile seeking analytics work");
  const read = async (url) => {
    assert.equal(url, first);
    return firstPage;
  };
  assert.equal((await readNext(db, "sg", read, simulateWorkflow)).next, second);
  const paused = await readNext(db, "sg", async (url) => ({ url, auth: true }), simulateWorkflow);
  assert.equal(paused.status, "login_required");
  assert.equal(paused.next, second);
  assert.equal(paused.pages, 1);
  const finished = await readNext(
    db,
    "sg",
    async (url) => {
      assert.equal(url, second);
      return {
        url,
        total: 3,
        slots: 2,
        cards: [validCard, { ...validCard, url: "https://sg.jobstreet.com/job/200" }],
      };
    },
    simulateWorkflow,
  );
  assert.equal(finished.status, "complete");
  assert.equal(finished.pages, 2);
  assert.equal(listJobs(db, "sg").length, 2);
  assert.ok(listJobs(db, "sg").every(({ status }) => status === "keep"));
});

test("an empty or incomplete page provides no end-of-search evidence", () => {
  assert.equal(classifyPage({ url: first, cards: [], slots: 0 }, first, 0).status, "unreadable");
  const stalled = classifyPage({ ...firstPage, next: "" }, first, 0);
  assert.equal(stalled.status, "end_unconfirmed");
  assert.equal(stalled.next, first);
  const spoofed = classifyPage(
    { ...firstPage, cards: [{ ...validCard, url: "https://elsewhere.test/job/100" }] },
    first,
    0,
  );
  assert.equal(spoofed.status, "unreadable");
});

test("Excel export carries original clickable source and the separate coverage sheet", async () => {
  const workbook = await exportJobs([{ ...validCard, title: "=5&3", status: "pending" }], {
    role: "Data Analyst",
    status: "more",
    pages: 1,
    slots: 1,
    next: second,
  });
  const zip = await JSZip.loadAsync(workbook);
  const jobs = await zip.file("xl/worksheets/jobs.xml").async("string");
  const coverage = await zip.file("xl/worksheets/coverage.xml").async("string");
  const links = await zip.file("xl/worksheets/_rels/jobs.xml.rels").async("string");
  assert.match(jobs, /<t xml:space="preserve">=5&amp;3<\/t>/u);
  assert.doesNotMatch(jobs, /<f>/u);
  assert.ok(coverage.includes(second));
  assert.ok(links.includes(validCard.url));
});

test("each page read records stage timings and how many listings were new", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  configure(db, "sg", "Data Analyst", "Synthetic profile seeking analytics work");
  const read = async () => ({ ...firstPage, timing: { navigateMs: 12, scriptMs: 3 } });
  await readNext(db, "sg", read, simulateWorkflow);
  const [row] = db.prepare("SELECT * FROM timings WHERE workspace='sg'").all();
  assert.equal(row.kind, "page");
  assert.equal(row.status, "more");
  assert.equal(row.navigate_ms, 12);
  assert.equal(row.script_ms, 3);
  assert.equal(row.cards, 1);
  assert.equal(row.new_cards, 1);
  assert.equal(row.screened, 1);
  assert.equal(row.workflow_error, 0);
  for (const key of ["read_ms", "save_ms", "screen_ms"]) assert.equal(row[key] >= 0, true);
  const stalled = await readNext(db, "sg", async (url) => ({ url, auth: true }), simulateWorkflow);
  assert.equal(stalled.status, "login_required");
  const rows = db.prepare("SELECT * FROM timings WHERE workspace='sg' ORDER BY rowid").all();
  assert.equal(rows.length, 2);
  assert.equal(rows[1].new_cards, 0);
  assert.equal(rows[1].screen_ms, null);
});

test("screening runs in the background while the next page is read, once per card", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  configure(db, "bg", "Data Analyst", "Synthetic profile seeking analytics work");
  const page = (url, from, next) => ({
    url,
    slots: 20,
    total: 60,
    next,
    cards: Array.from({ length: 20 }, (_, index) => ({
      ...validCard,
      url: `https://sg.jobstreet.com/job/${from + index}`,
    })),
  });
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const sent = [];
  const slow = async (inputs) => {
    sent.push(...JSON.parse(inputs.cards_json).map(({ title }) => title));
    await gate;
    return simulateWorkflow(inputs);
  };
  await readNext(db, "bg", async (url) => page(url, 0, second), slow, "sg-jobstreet", {
    background: true,
  });
  assert.equal(isScreening("bg"), true);
  const afterSecond = await readNext(
    db,
    "bg",
    async (url) => page(url, 100, `${first}?page=3`),
    slow,
    "sg-jobstreet",
    { background: true },
  );
  assert.equal(afterSecond.pages, 2);
  assert.equal(listJobs(db, "bg").length, 40);
  release();
  await waitForScreening("bg");
  assert.equal(isScreening("bg"), false);
  assert.equal(sent.length, 40);
  assert.equal(
    listJobs(db, "bg").some(({ reason }) => reason === "等候筛选"),
    false,
  );
  const screens = db.prepare("SELECT * FROM timings WHERE workspace='bg' AND kind='screen'").all();
  assert.equal(
    screens.reduce((total, row) => total + row.screened, 0),
    40,
  );
});

test("a failing workflow stops the background screener and leaves cards pending", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  configure(db, "bg-fail", "Data Analyst", "Synthetic profile seeking analytics work");
  let calls = 0;
  const down = async () => {
    calls += 1;
    throw new Error("Workflow down");
  };
  await readNext(db, "bg-fail", async () => firstPage, down, "sg-jobstreet", { background: true });
  await waitForScreening("bg-fail");
  assert.equal(calls, 1);
  assert.equal(listJobs(db, "bg-fail")[0].status, "pending");
});

test("a silent model failure stops screening until a retry succeeds", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  configure(db, "bg-silent", "Data Analyst", "Synthetic profile seeking analytics work");
  let calls = 0;
  // Dify reports "succeeded" while its model step returned the default value.
  const silent = async (inputs) => {
    calls += 1;
    const { candidates_json, fixed_json } = prepare(inputs.cards_json);
    return { ...inputs, ...finalize(candidates_json, fixed_json, {}) };
  };
  await readNext(db, "bg-silent", async () => firstPage, silent, "sg-jobstreet", {
    background: true,
  });
  await waitForScreening("bg-silent");
  const scans = createScans(db);
  assert.equal(screeningHalt(scans.get("bg-silent")).reason, "model");

  const secondPage = {
    url: second,
    cards: [{ ...validCard, url: "https://sg.jobstreet.com/job/200" }],
    slots: 1,
    total: 3,
    next: `${first}?page=3`,
  };
  await readNext(db, "bg-silent", async () => secondPage, silent, "sg-jobstreet", {
    background: true,
  });
  await waitForScreening("bg-silent");
  assert.equal(calls, 1, "no batch is sent while screening is stopped");
  assert.equal(listJobs(db, "bg-silent").length, 2, "the page is still saved");
  assert.equal(
    listJobs(db, "bg-silent").find(({ url }) => url.endsWith("/200")).reason,
    "等候筛选",
  );
});

test("a manual retry that succeeds clears the stop", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  configure(db, "bg-retry", "Data Analyst", "Synthetic profile seeking analytics work");
  const down = async () => {
    throw new Error("Workflow down");
  };
  await readNext(db, "bg-retry", async () => firstPage, down, "sg-jobstreet", { background: true });
  await waitForScreening("bg-retry");
  const scans = createScans(db);
  assert.equal(screeningHalt(scans.get("bg-retry")).reason, "dify");
  const { haltScreening, screeningFailure } = await import("../src/scan.js");
  const result = await screenSaved(db, "bg-retry", simulateWorkflow);
  haltScreening(db, "bg-retry", screeningFailure(result));
  assert.equal(screeningHalt(scans.get("bg-retry")), null);
  assert.notEqual(listJobs(db, "bg-retry")[0].reason, "等候筛选");
});
