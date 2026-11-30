// Acceptance checks for 在招聘网站上投递, written from the requirement document
// agent-notes/prd-apply-entry-agent.zh.md: section 3.4 and AC-5..AC-8, for what a test can
// reach without a real website or an Electron window:
// - the application runner with a fake board session (boardApply), for what is collected,
//   what the person must do first, what is pressed and what each press leaves behind;
// - the page itself (public/app.js + public/apply-ui.js in a fake document) on the runner's
//   state, for the group starting all ticked and an unticked job never being pressed;
// - the words in public/apply-view.js.
// Nothing here opens a window or a website.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { createEntryResolver } from "../src/apply/entry.js";
import { APPLY_REASONS, TODO_GROUPS, stateLabel } from "../public/apply-view.js";
import * as visibility from "../public/job-visibility.js";
import * as usageRing from "../public/usage-ring.js";
import * as budgetSettings from "../public/budget-settings.js";
import * as placePay from "../public/place-pay.js";
import * as jobLabels from "../public/job-labels.js";
import { createApplyView } from "../public/apply-ui.js";
import { AT, bankWith } from "./apply-fixtures.js";

const ROLE = "Data Analyst";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value || Date.now() > end) return value;
    await delay(20);
  }
}

// Synthetic job pages, one per board; never opened.
const zhipin = (id) => `https://www.zhipin.com/job_detail/${id}x.html`;
const liepin = (n) => `https://www.liepin.com/job/190000000${n}.shtml`;
const SIX_BOARDS = [
  zhipin("six0"),
  "https://www.zhaopin.com/jobdetail/CC000000001.htm",
  "https://jobs.51job.com/shanghai/150000001.html",
  liepin(1),
  "https://www.lagou.com/wn/jobs/10000001.html",
  "https://www.shixiseng.com/intern/inn_abcdefg",
];
// What the fake board does when asked to press: these press the send button first.
const PRESSED = new Set(["sent", "already", "needs_person", "unknown"]);

// ---------- The runner with a fake board session ----------

// `outcome(app, n)` says what the board shows for the n-th request (0-based); default "sent".
// Every request, every press (after beforeClick) and every markApplied is recorded. No page
// driver may be created for a board's job: driverFactory records and fails.
function boardWorld({
  outcome = () => "sent",
  boardGapMs = 0,
  boardDailyCap = 30,
  now = () => AT,
  resolveEntry,
  withBoard = true,
} = {}) {
  let saved = initialApplyState();
  saved.bank = bankWith({ value: "Ada Example", commonId: "full_name" });
  const created = [];
  const calls = [];
  const presses = [];
  const applied = [];
  const opened = [];
  const homes = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const boardApply = async (app, { beforeClick } = {}) => {
    const n = calls.length;
    calls.push(app.id);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      const result = outcome(app, n);
      const url = app.boardUrl ?? app.entryUrl;
      if (PRESSED.has(result)) {
        await beforeClick("立即沟通");
        presses.push({ id: app.id, at: Date.now(), url });
      }
      await delay(5);
      return {
        outcome: result,
        page: {
          url,
          title: app.title,
          sentText: result === "sent" ? "已沟通" : result === "already" ? "已投递" : "",
        },
      };
    } finally {
      inFlight--;
    }
  };
  const repository = {
    load: async () => structuredClone(saved),
    update: async (fn) => {
      saved = await fn(structuredClone(saved));
      return structuredClone(saved);
    },
  };
  const runner = createApplyRunner({
    repository,
    driverFactory: async (application) => {
      created.push(application.id);
      throw new Error("No page window in this test");
    },
    hashResume: async () => "a".repeat(64),
    markApplied: async (...args) => {
      applied.push(structuredClone(args));
    },
    now,
    openSourcePage: async (app) => {
      opened.push([app.id, app.entryUrl]);
    },
    ...(withBoard
      ? {
          boardApply,
          openBoardHome: async (sourceId) => {
            homes.push(sourceId);
          },
          boardGapMs,
          boardDailyCap,
        }
      : {}),
    ...(resolveEntry ? { resolveEntry } : {}),
  });
  const application = (id, entryUrl) => ({
    id,
    workspaceId: "default",
    jobId: `job-${id}`,
    org: `Company ${id}`,
    title: ROLE,
    origin: "shortlist",
    entryUrl,
  });
  const settle = async () => {
    for (let i = 0; i < 6; i++) await runner.waitIdle();
    await delay(60);
    for (let i = 0; i < 3; i++) await runner.waitIdle();
  };
  return {
    runner,
    created,
    calls,
    presses,
    applied,
    opened,
    homes,
    maxInFlight: () => maxInFlight,
    application,
    settle,
    async start(apps) {
      await runner.setResume({ path: "synthetic/resume.pdf", filename: "resume.pdf" });
      await runner.queue(apps);
      await runner.run();
      await settle();
    },
    // Approve with the digests the 在招聘网站上投递 items carry, as the page does.
    async approve(ids) {
      const { todo = [] } = await runner.state();
      const digests = Object.fromEntries(
        todo
          .filter((item) => item.type === "board")
          .flatMap((item) => item.members.map((m) => [m.applicationId, item.approvalDigest]))
          .filter(([id]) => ids.includes(id)),
      );
      const result = await runner.approve(ids, digests);
      await runner.run();
      return result;
    },
    byId: async (id) => (await runner.state()).applications.find((a) => a.id === id),
    boardItems: async () => ((await runner.state()).todo ?? []).filter((i) => i.type === "board"),
    sourceOf: async (id) =>
      (await runner.state()).applications.find((a) => a.id === id)?.board?.sourceId,
    pressedIds: () => presses.map((p) => p.id),
    appliedFor: (app) => applied.some((args) => JSON.stringify(args).includes(app.jobId)),
  };
}
const resultOf = (result, id) => result.results.find((r) => r.id === id);

// =====================================================================================
// AC-5 批量批准只点批准了的
// =====================================================================================

test("AC-5 jobs on the six Chinese boards wait in 在招聘网站上投递 by board, unopened and unpressed", async (t) => {
  const h = boardWorld();
  t.after(() => h.runner.shutdown());
  const apps = SIX_BOARDS.map((url, i) => h.application(`s${i}`, url));
  await h.start(apps);
  const state = await h.runner.state();
  const items = (state.todo ?? []).filter((item) => item.type === "board");
  const sources = new Set();
  const names = new Set();
  for (const app of apps) {
    const listed = state.applications.find((a) => a.id === app.id);
    assert.equal(listed.state, "ready_for_approval", app.entryUrl);
    assert.ok(listed.board, app.entryUrl);
    for (const key of ["sourceId", "name", "action", "url"])
      assert.ok(
        typeof listed.board[key] === "string" && listed.board[key].length > 0,
        `${app.entryUrl}: board.${key}`,
      );
    assert.equal(listed.board.url, new URL(app.entryUrl).href, app.entryUrl);
    sources.add(listed.board.sourceId);
    names.add(listed.board.name);
    const item = items.find((i) => i.id === `board:${app.id}`);
    assert.ok(item, `a 在招聘网站上投递 item for ${app.entryUrl}`);
    assert.deepEqual(item.board, listed.board, app.entryUrl);
    assert.deepEqual(
      item.members.map(({ applicationId, org, title }) => ({ applicationId, org, title })),
      [{ applicationId: app.id, org: app.org, title: ROLE }],
      app.entryUrl,
    );
    assert.equal(typeof item.approvalDigest, "string", app.entryUrl);
    assert.ok(item.approvalDigest.length > 0, app.entryUrl);
  }
  // By board: six boards, six names.
  assert.equal(sources.size, 6);
  assert.equal(names.size, 6);
  // Collected only: no window, no request to the board, nothing pressed before approval.
  assert.deepEqual(h.created, []);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.presses, []);
});

test("AC-5 without the board session a board job is still 需在招聘网站上投递, not a 在招聘网站上投递 item", async (t) => {
  const h = boardWorld({ withBoard: false });
  t.after(() => h.runner.shutdown());
  await h.start([h.application("n1", zhipin("n1"))]);
  const app = await h.byId("n1");
  assert.equal(app.state, "blocked");
  assert.equal(app.reason, "on_board");
  assert.deepEqual(await h.boardItems(), []);
  assert.deepEqual(h.created, []);
});

test("AC-5 only approved jobs are pressed, one at a time, and each press ends with a result", async (t) => {
  const plan = { a1: "sent", a2: "already", a3: "needs_person", a4: "unknown", a5: "sent" };
  const h = boardWorld({ outcome: (app) => plan[app.id] });
  t.after(() => h.runner.shutdown());
  const apps = Object.keys(plan).map((id) => h.application(id, zhipin(id)));
  await h.start(apps);
  const sourceId = await h.sourceOf("a1");
  await h.runner.board(sourceId, { action: "confirm" });
  await h.runner.run();
  await h.settle();
  // Confirming the online resume approves nothing.
  assert.deepEqual(h.calls, []);

  const result = await h.approve(["a1", "a2", "a3", "a4"]);
  for (const id of ["a1", "a2", "a3", "a4"]) assert.equal(resultOf(result, id)?.approved, true, id);
  await until(() => h.presses.length >= 4);
  await h.settle();

  assert.deepEqual(h.pressedIds().toSorted(), ["a1", "a2", "a3", "a4"]);
  assert.equal(h.calls.includes("a5"), false, "a job not approved is never asked for");
  assert.equal(h.maxInFlight(), 1, "one press at a time");
  for (const press of h.presses) assert.equal(press.url, new URL(zhipin(press.id)).href);

  const a1 = await h.byId("a1");
  const a2 = await h.byId("a2");
  assert.equal(a1.state, "submitted");
  assert.equal(a2.state, "submitted");
  assert.equal(stateLabel(a1), "已投递");
  assert.equal(h.appliedFor(apps[0]), true, "已沟通 marks the job applied");
  assert.equal(h.appliedFor(apps[1]), true, "已投递 marks the job applied");
  const a3 = await h.byId("a3");
  assert.deepEqual([a3.state, a3.reason], ["submit_unknown", "board_needs_person"]);
  const a4 = await h.byId("a4");
  assert.deepEqual([a4.state, a4.reason], ["submit_unknown", "board_unknown"]);
  const a5 = await h.byId("a5");
  assert.equal(a5.state, "ready_for_approval");
  // Not approved: still listed, to be approved later.
  assert.ok((await h.boardItems()).some((item) => item.id === "board:a5"));
});

test("AC-5 a button that changed or a closed job is skipped, not pressed, and left with a reason", async (t) => {
  const plan = { c1: "mismatch", c2: "closed" };
  const h = boardWorld({ outcome: (app) => plan[app.id] });
  t.after(() => h.runner.shutdown());
  const apps = Object.keys(plan).map((id) => h.application(id, zhipin(id)));
  await h.start(apps);
  await h.runner.board(await h.sourceOf("c1"), { action: "confirm" });
  await h.approve(["c1", "c2"]);
  await until(() => h.calls.length >= 2);
  await h.settle();
  assert.deepEqual(h.presses, []);
  const c1 = await h.byId("c1");
  assert.deepEqual([c1.state, c1.reason], ["ready_for_approval", "board_changed"]);
  const c2 = await h.byId("c2");
  assert.deepEqual([c2.state, c2.reason], ["blocked", "closed"]);
  assert.deepEqual(h.applied, []);
});

test("AC-5 presses on one board are spaced by the gap", async (t) => {
  const GAP = 80;
  const h = boardWorld({ boardGapMs: GAP, now: () => new Date().toISOString() });
  t.after(() => h.runner.shutdown());
  const ids = ["g1", "g2", "g3"];
  await h.start(ids.map((id) => h.application(id, zhipin(id))));
  await h.runner.board(await h.sourceOf("g1"), { action: "confirm" });
  await h.approve(ids);
  await until(() => h.presses.length >= 3, 5000);
  assert.deepEqual(h.pressedIds().toSorted(), ids);
  for (let i = 1; i < h.presses.length; i++) {
    const gap = h.presses[i].at - h.presses[i - 1].at;
    // A few milliseconds of timer slack.
    assert.ok(gap >= GAP - 10, `press ${i} came ${gap} ms after the one before`);
  }
});

test("AC-5 a board takes at most its daily number of presses; the rest stay 已批准, other boards go on", async (t) => {
  const h = boardWorld({ boardDailyCap: 2 });
  t.after(() => h.runner.shutdown());
  await h.start([
    h.application("d1", zhipin("d1")),
    h.application("d2", zhipin("d2")),
    h.application("d3", zhipin("d3")),
    h.application("l1", liepin(1)),
  ]);
  const boss = await h.sourceOf("d1");
  const other = await h.sourceOf("l1");
  assert.notEqual(boss, other);
  await h.runner.board(boss, { action: "confirm" });
  await h.runner.board(other, { action: "confirm" });
  await h.approve(["d1", "d2", "d3", "l1"]);
  await until(() => h.presses.length >= 3);
  await h.settle();
  const onBoss = h.pressedIds().filter((id) => id.startsWith("d"));
  assert.equal(onBoss.length, 2, `pressed on one board: ${onBoss}`);
  assert.ok(h.pressedIds().includes("l1"), "the other board is pressed");
  const left = ["d1", "d2", "d3"].find((id) => !onBoss.includes(id));
  assert.equal((await h.byId(left)).state, "approved");
  assert.equal(h.calls.includes(left), false);
  const record = (await h.runner.state()).boards?.[boss];
  assert.equal(record?.sentToday, 2);
  assert.equal(record?.dailyCap, 2);
});

// The page on the runner's state, with the page's requests answered by the runner.
const appSource = (await readFile(new URL("../public/app.js", import.meta.url), "utf8"))
  .replace(/^import[\s\S]*?from "[^"\n]+";\r?\n/gm, "")
  .replace(
    /const workspaceLoaded = refresh\(\);[\s\S]*?\.catch\(\(error\) => toast\(error.message, true\)\);/,
    "",
  );

class Element {
  constructor(tag = "div") {
    this.tagName = tag;
    this.children = [];
    this.listeners = {};
    this.dataset = {};
    this.value = "";
    this.checked = false;
    this.disabled = false;
    const classes = new Set();
    this.classList = {
      toggle(name, on) {
        if (on) classes.add(name);
        else classes.delete(name);
      },
      add(name) {
        classes.add(name);
      },
      remove(name) {
        classes.delete(name);
      },
      contains(name) {
        return classes.has(name);
      },
    };
    this.elements = new Proxy({}, { get: (target, key) => (target[key] ??= new Element("input")) });
  }
  set textContent(value) {
    this.children = [String(value)];
  }
  get textContent() {
    return this.children
      .map((child) => (typeof child === "string" ? child : child.textContent))
      .join("");
  }
  append(...children) {
    this.children.push(...children);
  }
  prepend(...children) {
    this.children.unshift(...children);
  }
  replaceChildren(...children) {
    this.children = children;
  }
  remove() {}
  setAttribute(key, value) {
    this[key] = ["disabled", "checked", "hidden"].includes(key) ? true : value;
  }
  removeAttribute(key) {
    this[key] = ["disabled", "checked", "hidden"].includes(key) ? false : undefined;
  }
  addEventListener(name, fn) {
    (this.listeners[name] ??= []).push(fn);
  }
  removeEventListener() {}
  querySelectorAll() {
    return [];
  }
  querySelector() {
    return null;
  }
  closest() {
    return null;
  }
  contains(node) {
    return descendants(this).includes(node);
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  scrollIntoView() {}
  click() {}
  getBoundingClientRect() {
    return { left: 100, right: 300, top: 100, bottom: 150 };
  }
  reset() {}
  async fire(name, extra = {}) {
    if (name === "click" && this.disabled) return;
    for (const fn of this.listeners[name] ?? [])
      await fn({ currentTarget: this, target: this, preventDefault() {}, ...extra });
  }
}
function descendants(node) {
  return [
    node,
    ...node.children.flatMap((child) => (typeof child === "string" ? [] : descendants(child))),
  ];
}

function pageOnRunner(runner) {
  const nodes = new Map();
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, new Element());
    return nodes.get(id);
  };
  const fits = ["all", "strong", "adjacent", "broad"].map((fitCount) =>
    Object.assign(new Element(), { dataset: { fitCount } }),
  );
  const modes = ["shortlist", "all"].map((jobMode) =>
    Object.assign(node(`mode-${jobMode}`), { dataset: { jobMode } }),
  );
  const helperOnly = ["nav-apply-count", "apply-shortlist", "auto-apply-switch"].map(node);
  const document = {
    getElementById: node,
    querySelector: node,
    createElement: (tag) => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
    querySelectorAll: (selector) =>
      selector === "[data-fit-count]"
        ? fits
        : selector === "[data-job-mode]"
          ? modes
          : selector === '[data-feature="apply-helper"]'
            ? helperOnly
            : [],
    listeners: {},
    addEventListener(name, fn) {
      (this.listeners[name] ??= []).push(fn);
    },
    body: new Element(),
    activeElement: null,
  };
  document.createElement = (tag) => Object.assign(new Element(tag), { ownerDocument: document });
  const requests = [];
  const confirmations = [];
  const answer = async (url, options) => {
    const body = options?.body ? JSON.parse(options.body) : undefined;
    const path = url.replace(/^.*\/api\//u, "");
    requests.push([path, body]);
    if (path === "apply/state") return runner.state();
    if (path === "features") return { applyHelper: true };
    if (path === "apply/approve") {
      const result = await runner.approve(body.ids, body.digests);
      await runner.run();
      return result;
    }
    const board = /^apply\/board\/(.+)$/u.exec(path);
    if (board) return runner.board(decodeURIComponent(board[1]), body);
    return {};
  };
  const context = vm.createContext({
    ...visibility,
    ...usageRing,
    ...budgetSettings,
    ...placePay,
    ...jobLabels,
    createApplyView,
    document,
    URL,
    console,
    CSS: { escape: (value) => value },
    window: {
      addEventListener() {},
      clearTimeout() {},
      setTimeout() {
        return 0;
      },
      confirm: (message) => {
        confirmations.push(message);
        return true;
      },
    },
    setInterval() {},
    onViewChange() {},
    go() {},
    goBack() {},
    previousWorkView() {},
    FormData: class {
      constructor(form) {
        return Object.entries(form.values ?? {});
      }
    },
    fetch: async (url, options = {}) => {
      const value = structuredClone(await answer(url, options));
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        json: async () => value,
        text: async () => JSON.stringify(value),
      };
    },
  });
  vm.runInContext(appSource, context);
  const run = (code) => vm.runInContext(code, context);
  run("renderNav = () => {}; renderRoleSuggestions = () => {}; renderMetrics = () => {};");
  run("features = { applyHelper: true }");
  context.fixture = { jobs: [], preferences: {} };
  run("workspace = fixture");
  run("getApplyUi().setVisible(true)");
  return {
    requests,
    confirmations,
    refresh: () => run("getApplyUi().refresh()"),
    content: () => node("apply-content"),
  };
}

test("AC-5 在招聘网站上投递 starts all ticked; an unticked job is not approved or pressed", async (t) => {
  const h = boardWorld();
  t.after(() => h.runner.shutdown());
  const ids = ["u1", "u2", "u3"];
  await h.start(ids.map((id) => h.application(id, zhipin(id))));
  await h.runner.board(await h.sourceOf("u1"), { action: "confirm" });
  const ui = pageOnRunner(h.runner);
  await ui.refresh();
  const all = descendants(ui.content());
  assert.ok(
    all.some((n) => n.tagName === "h2" && n.textContent === "在招聘网站上投递"),
    "the group is headed 在招聘网站上投递",
  );
  const checkboxOf = (id) => {
    const row = all.find(
      (n) =>
        n.tagName !== "input" &&
        n.children.some((c) => typeof c !== "string") &&
        n.textContent.includes(`Company ${id}`) &&
        descendants(n).filter((d) => d.tagName === "input").length === 1,
    );
    return row && descendants(row).find((d) => d.tagName === "input");
  };
  for (const id of ids) {
    const box = checkboxOf(id);
    assert.ok(box, `a tick box for ${id}`);
    assert.equal(box.checked, true, `${id} starts ticked`);
  }
  const approveButton = () =>
    descendants(ui.content()).find(
      (n) => n.tagName === "button" && /^批准所选（\d+）$/u.test(n.textContent),
    );
  assert.equal(approveButton()?.textContent, "批准所选（3）");
  const box = checkboxOf("u2");
  box.checked = false;
  await box.fire("change");
  assert.equal(approveButton()?.textContent, "批准所选（2）");
  // Nothing pressed until the person approves.
  assert.deepEqual(h.calls, []);
  await approveButton().fire("click");
  const approvals = ui.requests.filter(([path]) => path === "apply/approve");
  assert.equal(approvals.length, 1);
  assert.deepEqual(approvals[0][1].ids.toSorted(), ["u1", "u3"]);
  await until(() => h.presses.length >= 2);
  await h.settle();
  assert.deepEqual(h.pressedIds().toSorted(), ["u1", "u3"]);
  assert.equal(h.calls.includes("u2"), false);
  assert.equal((await h.byId("u2")).state, "ready_for_approval");
});

// =====================================================================================
// AC-6 每个网站第一次投之前，先请你确认在线简历；没确认的网站，一份都不点
// =====================================================================================

test("AC-6 a board whose online resume is not confirmed is never pressed; approval says board_resume", async (t) => {
  const h = boardWorld();
  t.after(() => h.runner.shutdown());
  await h.start([h.application("r1", zhipin("r1")), h.application("r2", zhipin("r2"))]);
  const sourceId = await h.sourceOf("r1");
  const refused = await h.approve(["r1", "r2"]);
  for (const id of ["r1", "r2"]) {
    const r = resultOf(refused, id);
    assert.equal(r?.approved, false, id);
    assert.equal(r?.reason, "board_resume", id);
  }
  await h.settle();
  assert.deepEqual(h.calls, []);
  for (const id of ["r1", "r2"]) assert.equal((await h.byId(id)).state, "ready_for_approval", id);

  // 打开在线简历 shows the board's site, and confirms nothing.
  await h.runner.board(sourceId, { action: "resume" });
  assert.deepEqual(h.homes, [sourceId]);
  assert.notEqual((await h.runner.state()).boards?.[sourceId]?.resumeConfirmed, true);
  assert.deepEqual(h.calls, []);

  // 简历没问题: confirmed, and still nothing pressed until the person approves.
  await h.runner.board(sourceId, { action: "confirm" });
  assert.equal((await h.runner.state()).boards?.[sourceId]?.resumeConfirmed, true);
  await h.runner.run();
  await h.settle();
  assert.deepEqual(h.calls, []);

  const approved = await h.approve(["r1", "r2"]);
  for (const id of ["r1", "r2"]) assert.equal(resultOf(approved, id)?.approved, true, id);
  await until(() => h.presses.length >= 2);
  assert.deepEqual(h.pressedIds().toSorted(), ["r1", "r2"]);
});

test("AC-6 confirming one board's resume does not confirm another; a confirmed board is not asked again", async (t) => {
  const h = boardWorld();
  t.after(() => h.runner.shutdown());
  await h.start([h.application("b1", zhipin("b1")), h.application("l1", liepin(1))]);
  const boss = await h.sourceOf("b1");
  const other = await h.sourceOf("l1");
  await h.runner.board(boss, { action: "confirm" });
  const result = await h.approve(["b1", "l1"]);
  assert.equal(resultOf(result, "b1")?.approved, true);
  assert.equal(resultOf(result, "l1")?.approved, false);
  assert.equal(resultOf(result, "l1")?.reason, "board_resume");
  await until(() => h.presses.length >= 1);
  await h.settle();
  assert.deepEqual(h.pressedIds(), ["b1"]);
  assert.equal(h.calls.includes("l1"), false);
  assert.notEqual((await h.runner.state()).boards?.[other]?.resumeConfirmed, true);

  // A later batch on the confirmed board goes ahead without asking again.
  await h.runner.queue([h.application("b2", zhipin("b2"))]);
  await h.runner.run();
  await h.settle();
  assert.equal((await h.byId("b2")).state, "ready_for_approval");
  const later = await h.approve(["b2"]);
  assert.equal(resultOf(later, "b2")?.approved, true);
  await until(() => h.presses.length >= 2);
  assert.deepEqual(h.pressedIds(), ["b1", "b2"]);
});

test("AC-6 打开 on a 在招聘网站上投递 job opens its page in the signed-in window and presses nothing", async (t) => {
  const h = boardWorld();
  t.after(() => h.runner.shutdown());
  await h.start([h.application("o1", zhipin("o1"))]);
  await h.runner.board("o1", { action: "open" });
  assert.deepEqual(h.opened, [["o1", new URL(zhipin("o1")).href]]);
  assert.deepEqual(h.created, []);
  assert.deepEqual(h.calls, []);
  assert.equal((await h.byId("o1")).state, "ready_for_approval");
});

// =====================================================================================
// AC-7 网站出现验证码或「操作过于频繁」，这个网站立刻停下，不再点同一批里剩下的
// =====================================================================================

test("AC-7 a check or 操作过于频繁 stops the board's batch at once; the rest go back unpressed", async (t) => {
  // On the busy board the first request is pressed, the second meets a check, any later one
  // would be pressed. The other board is fine.
  let onBoss = 0;
  const h = boardWorld({
    outcome: (app) => (app.id.startsWith("k") ? (onBoss++ === 1 ? "stop" : "sent") : "sent"),
  });
  t.after(() => h.runner.shutdown());
  const ids = ["k1", "k2", "k3", "k4"];
  await h.start([
    ...ids.map((id) => h.application(id, zhipin(id))),
    h.application("l1", liepin(1)),
  ]);
  const boss = await h.sourceOf("k1");
  const other = await h.sourceOf("l1");
  await h.runner.board(boss, { action: "confirm" });
  await h.runner.board(other, { action: "confirm" });
  await h.approve([...ids, "l1"]);
  await until(() => h.calls.filter((id) => id.startsWith("k")).length >= 2);
  await until(() => h.presses.some((p) => p.id === "l1"));
  await h.settle();

  const asked = h.calls.filter((id) => id.startsWith("k"));
  assert.equal(asked.length, 2, `asked the stopped board ${asked.length} times (no retry)`);
  const [first, stoppedAt] = asked;
  assert.deepEqual(
    h.pressedIds().filter((id) => id.startsWith("k")),
    [first],
  );
  assert.equal((await h.byId(first)).state, "submitted");
  for (const id of ids.filter((x) => x !== first)) {
    const app = await h.byId(id);
    assert.deepEqual([app.state, app.reason], ["ready_for_approval", "board_stopped"], id);
  }
  assert.ok(ids.includes(stoppedAt));
  assert.ok((await h.runner.state()).boards?.[boss]?.stopped, "the board is marked stopped");
  // Only that board stops.
  assert.equal((await h.byId("l1")).state, "submitted");
  assert.ok(!(await h.runner.state()).boards?.[other]?.stopped);
});

test("AC-7 a sign-in page stops the board's batch with board_signin and presses nothing", async (t) => {
  const h = boardWorld({ outcome: () => "signin" });
  t.after(() => h.runner.shutdown());
  const ids = ["s1", "s2", "s3"];
  await h.start(ids.map((id) => h.application(id, zhipin(id))));
  const boss = await h.sourceOf("s1");
  await h.runner.board(boss, { action: "confirm" });
  await h.approve(ids);
  await until(() => h.calls.length >= 1);
  await h.settle();
  assert.equal(h.calls.length, 1, "no retry after the sign-in page");
  assert.deepEqual(h.presses, []);
  for (const id of ids) {
    const app = await h.byId(id);
    assert.deepEqual([app.state, app.reason], ["ready_for_approval", "board_signin"], id);
  }
  assert.ok((await h.runner.state()).boards?.[boss]?.stopped);
});

test("AC-7 a new approval of the stopped board lifts the stop and pressing goes on", async (t) => {
  let stopped = false;
  const h = boardWorld({
    outcome: () => {
      if (stopped) return "sent";
      stopped = true;
      return "stop";
    },
  });
  t.after(() => h.runner.shutdown());
  const ids = ["w1", "w2"];
  await h.start(ids.map((id) => h.application(id, zhipin(id))));
  const boss = await h.sourceOf("w1");
  await h.runner.board(boss, { action: "confirm" });
  await h.approve(ids);
  await until(() => h.calls.length >= 1);
  await h.settle();
  assert.deepEqual(h.presses, []);
  assert.ok((await h.runner.state()).boards?.[boss]?.stopped);

  const again = await h.approve(ids);
  for (const id of ids) assert.equal(resultOf(again, id)?.approved, true, id);
  assert.ok(!(await h.runner.state()).boards?.[boss]?.stopped, "approving again clears the stop");
  await until(() => h.presses.length >= 2);
  assert.deepEqual(h.pressedIds().toSorted(), ids);
});

test("AC-7 知道了 (dismiss) clears the stop and presses nothing by itself", async (t) => {
  const h = boardWorld({ outcome: () => "stop" });
  t.after(() => h.runner.shutdown());
  await h.start([h.application("x1", zhipin("x1")), h.application("x2", zhipin("x2"))]);
  const boss = await h.sourceOf("x1");
  await h.runner.board(boss, { action: "confirm" });
  await h.approve(["x1", "x2"]);
  await until(() => h.calls.length >= 1);
  await h.settle();
  assert.ok((await h.runner.state()).boards?.[boss]?.stopped);
  const asked = h.calls.length;
  await h.runner.board(boss, { action: "dismiss" });
  assert.ok(!(await h.runner.state()).boards?.[boss]?.stopped);
  await h.runner.run();
  await h.settle();
  assert.equal(h.calls.length, asked);
  assert.deepEqual(h.presses, []);
  for (const id of ["x1", "x2"]) assert.equal((await h.byId(id)).state, "ready_for_approval", id);
});

// =====================================================================================
// AC-8 领英快速申请不进这一组，程序不替你点
// =====================================================================================

const LINKEDIN_JOB = "https://www.linkedin.com/jobs/view/4000001";

test("AC-8 a LinkedIn job never joins 在招聘网站上投递: without a LinkedIn reader it is needs_adapter", async (t) => {
  const h = boardWorld();
  t.after(() => h.runner.shutdown());
  await h.start([h.application("li1", LINKEDIN_JOB)]);
  const app = await h.byId("li1");
  assert.deepEqual([app.state, app.reason], ["blocked", "needs_adapter"]);
  assert.equal(app.board, undefined);
  assert.deepEqual(await h.boardItems(), []);
  assert.deepEqual(h.calls, []);
});

test("AC-8 LinkedIn Easy Apply is blocked easy_apply and never pressed, even when approved", async (t) => {
  const h = boardWorld({
    resolveEntry: createEntryResolver({ linkedin: async () => ({ blocked: "easy_apply" }) }),
  });
  t.after(() => h.runner.shutdown());
  await h.start([h.application("li2", LINKEDIN_JOB)]);
  const app = await h.byId("li2");
  assert.deepEqual([app.state, app.reason], ["blocked", "easy_apply"]);
  assert.equal(app.board, undefined);
  assert.deepEqual(await h.boardItems(), []);
  // Approving it anyway is refused or does nothing; it is never pressed.
  try {
    const result = await h.approve(["li2"]);
    assert.notEqual(resultOf(result, "li2")?.approved, true);
  } catch {
    // Refusing to approve a stopped application is fine too.
  }
  await h.settle();
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.presses, []);
  assert.equal((await h.byId("li2")).state, "blocked");
});

// =====================================================================================
// 3.4 the words the person sees
// =====================================================================================

test("3.4 在招聘网站上投递 comes right after 待批准, and every board reason has Chinese words", () => {
  const approval = TODO_GROUPS.findIndex(([type]) => type === "approval");
  assert.ok(approval >= 0);
  assert.deepEqual(TODO_GROUPS[approval], ["approval", "待批准"]);
  assert.deepEqual(TODO_GROUPS[approval + 1], ["board", "在招聘网站上投递"]);
  for (const code of [
    "board_resume",
    "board_signin",
    "board_stopped",
    "board_changed",
    "board_failed",
    "board_needs_person",
    "board_unknown",
  ]) {
    assert.equal(typeof APPLY_REASONS[code], "string", code);
    assert.match(APPLY_REASONS[code], /\p{Script=Han}/u, code);
  }
  const board = { sourceId: "x", name: "X", action: "x", url: "https://x.test/" };
  assert.equal(stateLabel({ state: "submitted", board }), "已投递");
});
