// Acceptance checks for the two ways jobs enter the application list (自动填写申请 on the
// search page, and 从搜索结果添加 / 导入表格 on the 申请 page), written from the requirement
// document agent-notes/prd-apply-sources.zh.md: section 5 (AC-1..AC-13), with the behaviour of
// section 3 and the failure handling of section 6 where a test can reach it without a real
// website or an Electron window.
//
// Three kinds of checks:
// - the server with the desktop application controller bound to it (no window is ever
//   created: the controller's run, autoRun and approve are recorded instead of driving a page);
// - the application runner with fake page drivers, for what happens once filling starts;
// - the page itself (public/app.js + public/apply-ui.js in a fake document), talking to the
//   same real server over HTTP, for what the person sees.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";

import { createCareerRadarServer } from "../src/server.js";
import { createDesktopApplyController } from "../src/desktop/apply-controller.js";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { autoIntakePlan, intakeBlocked, sourceJobs } from "../src/apply/intake.js";
import { demoApplyState, demoWalletStatus } from "../src/apply/demo.js";
import * as visibility from "../public/job-visibility.js";
import * as usageRing from "../public/usage-ring.js";
import * as budgetSettings from "../public/budget-settings.js";
import * as placePay from "../public/place-pay.js";
import * as jobLabels from "../public/job-labels.js";
import { createApplyView } from "../public/apply-ui.js";
import { AT, bankWith, temporaryRoot } from "./apply-fixtures.js";

const ROLE = "Marketing Executive";
const PLAN = {
  id: "t1",
  sourceId: "sg-linkedin",
  searchUrl: "https://www.linkedin.com/jobs/search/?keywords=marketing",
  roleTitle: ROLE,
};
// A job whose title names the confirmed role is listed in the 投递清单; a chef is not.
const listedJob = (id, extra = {}) => ({
  id,
  title: ROLE,
  company: `Company ${id}`,
  url: `https://jobs.example.test/${id}`,
  status: "new",
  ...extra,
});
const outsideJob = (id, extra = {}) => listedJob(id, { title: "Pastry Chef", ...extra });
const found = (n) => ({
  title: ROLE,
  company: `Found ${n}`,
  url: `https://www.linkedin.com/jobs/view/${4000 + n}`,
  sourceId: "sg-linkedin",
});
const workspaceBody = (jobs) => ({
  jobs,
  approvedRoles: [ROLE],
  resume: { redactedPreview: "Synthetic candidate" },
  searchPlan: [PLAN],
  searchQueue: { executeIds: [PLAN.id], queuedIds: [] },
});
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value || Date.now() > end) return value;
    await delay(20);
  }
}
const SUBMITTED = new Set(["submitting", "submitted", "submit_unknown"]);

// ---------- The server with the desktop application controller ----------

async function world(t, { jobs = [], root, helper = true, resume = true } = {}) {
  const dataRoot = root ?? (await temporaryRoot(t));
  const controller = createDesktopApplyController({ dataRoot });
  const seen = { autoRun: 0, run: 0, pause: 0, approve: 0, searchHosts: [] };
  // What the next searches find, one batch per search.
  const searches = [];
  const applyController = {
    ...controller,
    // Filling would open an application window; these record that it was asked for instead.
    autoRun: async () => {
      seen.autoRun++;
      return { ok: true, started: true };
    },
    run: async () => {
      seen.run++;
      return { ok: true };
    },
    pause: async (...args) => {
      seen.pause++;
      return controller.pause(...args);
    },
    approve: async (...args) => {
      seen.approve++;
      return controller.approve(...args);
    },
    setSearchHosts: (hosts) => {
      seen.searchHosts.push([...(hosts ?? [])]);
      return controller.setSearchHosts(hosts);
    },
  };
  const server = createCareerRadarServer({
    dataRoot,
    localModelProvider: null,
    applyController,
    sourceSessionController: {
      discover: async (tasks) => ({
        jobs: searches.shift() ?? [],
        completedTaskIds: tasks.map((task) => task.id),
        failedTasks: [],
        unsupportedTaskIds: [],
        pendingTasks: [],
      }),
    },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await controller.shutdown?.();
  };
  t.after(close);
  const call = async (pathname, method = "GET", body) => {
    const response = await fetch(`${base}${pathname}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  if (jobs)
    assert.equal((await call("/api/workspaces/default", "PUT", workspaceBody(jobs))).status, 200);
  if (resume) {
    const file = path.join(dataRoot, "resume.pdf");
    await writeFile(file, "%PDF-1.4 synthetic resume");
    await controller.setResume({ path: file, filename: "resume.pdf" });
  }
  if (helper) await call("/api/features", "PUT", { applyHelper: true });
  const state = async () => (await call("/api/apply/state")).body;
  const listed = async () =>
    (await state()).applications.filter((app) => app.state !== "withdrawn");
  return {
    base,
    call,
    close,
    controller,
    dataRoot,
    seen,
    searches,
    state,
    listed,
    workspace: async () => (await call("/api/workspaces/default")).body,
    search: async (jobsFound = []) => {
      searches.push(jobsFound);
      const result = await call("/api/workspaces/default/discover", "POST");
      assert.equal(result.status, 200, JSON.stringify(result.body));
      return result.body;
    },
    // Waits for the list to reach `count` applications (or gives up and returns what is there).
    listedCount: async (count) => {
      const apps = await until(async () => {
        const now = await listed();
        return now.length === count ? now : null;
      });
      return apps ?? (await listed());
    },
  };
}
const jobIds = (apps) => apps.map((app) => app.jobId).sort();
const shortlistIds = (workspace) =>
  workspace.jobs
    .filter((job) => job.shortlist?.listed)
    .map((job) => job.id)
    .sort();

// ---------- The page in a fake document (as test/ui-review18.test.js does) ----------

const source = (await readFile(new URL("../public/app.js", import.meta.url), "utf8"))
  .replace(/^import[\s\S]*?from "[^"\n]+";\r?\n/gm, "")
  .replace(
    /const workspaceLoaded = refresh\(\);[\s\S]*?\.catch\(\(error\) => toast\(error.message, true\)\);/,
    "",
  );

let clickedInputs = [];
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
  // A file picker opened by the page: the test picks the file and fires "change".
  click() {
    clickedInputs.push(this);
  }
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
const findButton = (root, text) =>
  descendants(root).find((n) => n.tagName === "button" && n.textContent === text);

function app() {
  clickedInputs = [];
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
  // The controls index.html marks data-feature="apply-helper".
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
  const navigations = [];
  const confirmations = [];
  let accepted = true;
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
        return accepted;
      },
    },
    setInterval() {},
    onViewChange() {},
    go: (view) => navigations.push(view),
    goBack() {},
    previousWorkView() {},
    FormData: class {
      constructor(form) {
        return Object.entries(form.values ?? {});
      }
    },
  });
  vm.runInContext(source, context);
  const run = (code) => vm.runInContext(code, context);
  run("renderNav = () => {}; renderRoleSuggestions = () => {}; renderMetrics = () => {};");
  return {
    node,
    run,
    context,
    navigations,
    confirmations,
    accept: (value) => {
      accepted = value;
    },
    setWorkspace(value) {
      context.fixture = value;
      run("workspace = fixture");
    },
    content: () => node("apply-content"),
    toast: () => node("toast").textContent,
  };
}

// The page talking to a real server over HTTP, with the helper's switch read from it.
async function pageOn(w) {
  const ui = app();
  ui.context.fetch = (url, options = {}) => fetch(`${w.base}${url}`, options);
  // The other pages' renderers need a real document; the jobs table and the 申请 page do not.
  ui.run("render = () => renderJobs();");
  await ui.run("loadFeatures()");
  ui.setWorkspace(await w.workspace());
  ui.run("getApplyUi().setVisible(true)");
  await ui.run("getApplyUi().refresh()");
  return {
    ...ui,
    refresh: () => ui.run("getApplyUi().refresh()"),
    // 从搜索结果添加 → the panel's rows.
    async openAddPanel() {
      await findButton(ui.content(), "从搜索结果添加").fire("click");
      return descendants(ui.content()).find((n) => n.className === "apply-add-panel");
    },
    async waitToast(before) {
      return until(() => (ui.toast() !== before ? ui.toast() : null));
    },
  };
}
// The page with a fixed application state and no server, for what the list shows.
function pageWith(snapshot, workspace = { jobs: [], preferences: {} }) {
  const ui = app();
  ui.run("features = { applyHelper: true }");
  ui.context.fetch = async (url) => ({
    ok: true,
    headers: { get: () => "application/json" },
    json: async () =>
      url.endsWith("/api/apply/state")
        ? structuredClone(snapshot)
        : url.endsWith("/api/features")
          ? { applyHelper: true }
          : {},
  });
  ui.setWorkspace(workspace);
  ui.run("getApplyUi().setVisible(true)");
  return ui;
}
const addRow = (panel, label) =>
  descendants(panel).find(
    (n) => n.className === "apply-add-row" && n.children[0]?.textContent === label,
  );
const listHead = (root) =>
  descendants(root).find((n) => String(n.className ?? "").includes("apply-list-head"));

// ---------- The runner with fake page drivers (no window) ----------

function runnerWithFakePages({ siteBusy } = {}) {
  let saved = initialApplyState();
  saved.bank = bankWith({ value: "Ada Example", commonId: "full_name" });
  const opened = [];
  const clicks = [];
  const driverFactory = async (application) => {
    opened.push(application.id);
    let closed = false;
    let page = 0;
    const fields = [
      {
        key: "name",
        question: "Full name",
        type: "text",
        options: [],
        value: "",
        locator: { key: "name" },
      },
    ];
    return {
      fields,
      blockers: {},
      isClosed: () => closed,
      load: async () => {
        page = 0;
      },
      read: async () => ({
        url: application.entryUrl,
        title: "Application",
        supported: true,
        step: page === 0 ? "details" : "review",
        fields: structuredClone(fields),
        blockers: { loginRequired: false },
        entries: [],
        errors: [],
        confirmation: null,
        navigation: {
          [page === 0 ? "next" : "submit"]: {
            buttons: [{ text: page === 0 ? "Next" : "Submit application" }],
            ambiguous: false,
          },
        },
      }),
      fill: async (plan) => {
        for (const item of plan) fields.find((f) => f.key === item.locator.key).value = item.value;
        return plan.map((item) => ({ ok: true, readback: item.value }));
      },
      click: async (kind) => {
        clicks.push([application.id, kind]);
        if (kind === "next") page++;
        return { ok: true };
      },
      upload: async () => ({ ok: true }),
      currentUrl: async () => application.entryUrl,
      show: async () => {},
      hide: async () => {},
      close: async () => {
        closed = true;
      },
    };
  };
  const repository = {
    load: async () => structuredClone(saved),
    update: async (fn) => {
      saved = await fn(structuredClone(saved));
      return structuredClone(saved);
    },
  };
  const options = {
    repository,
    driverFactory,
    hashResume: async () => "a".repeat(64),
    markApplied: async () => {},
    now: () => AT,
    ...(siteBusy ? { siteBusy } : {}),
  };
  const runner = createApplyRunner(options);
  const application = (id, host = "jobs.example.test", origin = "shortlist") => ({
    id,
    workspaceId: "default",
    jobId: id,
    org: `Company ${id}`,
    title: ROLE,
    origin,
    entryUrl: `https://${host}/apply/${id}`,
  });
  return {
    runner,
    opened,
    clicks,
    application,
    // The app opened again on the same data.
    reopen: () => createApplyRunner(options),
    async start(apps) {
      await runner.setResume({ path: "synthetic/resume.pdf", filename: "resume.pdf" });
      return runner.queue(apps);
    },
    byId: async (id) => (await runner.state()).applications.find((a) => a.id === id),
  };
}

// =====================================================================================
// AC-1 打开"自动填写申请"，投递清单里的职位自动出现在申请列表并开始填写
// =====================================================================================

test("AC-1 turning 自动填写申请 on puts every 投递清单 job into the list and starts filling", async (t) => {
  const jobs = [
    ...Array.from({ length: 6 }, (_, i) => listedJob(`s${i}`)),
    outsideJob("o1"),
    outsideJob("o2"),
  ];
  const w = await world(t, { jobs });
  const expected = shortlistIds(await w.workspace());
  assert.equal(expected.length, 6, "fixture: six jobs in the 投递清单");
  assert.deepEqual(await w.listed(), []);

  const on = await w.call("/api/features", "PUT", { autoApply: true });
  assert.equal(on.status, 200);
  assert.equal(on.body.autoApply, true);
  const apps = await w.listedCount(6);
  assert.deepEqual(jobIds(apps), expected);
  assert.ok(apps.every((app) => app.origin === "shortlist"));
  // Filling starts by itself: nobody pressed 开始处理 (run) or 加入申请 (queue).
  await until(() => w.seen.autoRun > 0);
  assert.ok(w.seen.autoRun > 0, "filling was started automatically");
  assert.equal(w.seen.run, 0);
});

test("AC-1 the page's 自动填写申请 switch alone fills the list (no 加入申请, no 开始处理)", async (t) => {
  const w = await world(t, { jobs: [listedJob("a"), listedJob("b"), outsideJob("c")] });
  const ui = await pageOn(w);
  assert.equal(ui.node("auto-apply-switch").hidden, false);
  assert.equal(ui.node("auto-apply").checked, false);
  ui.node("auto-apply").checked = true;
  await ui.node("auto-apply").fire("change");
  assert.match(ui.toast(), /已开启自动填写申请/u);
  assert.equal((await w.call("/api/features")).body.autoApply, true);
  assert.deepEqual(jobIds(await w.listedCount(2)), ["a", "b"]);
  await until(() => w.seen.autoRun > 0);
  assert.ok(w.seen.autoRun > 0);
  assert.equal(w.seen.run, 0);
});

test("AC-1 autoRun alone takes queued applications through filling up to 待批准", async (t) => {
  const h = runnerWithFakePages();
  t.after(() => h.runner.shutdown());
  await h.start([h.application("a"), h.application("b")]);
  const result = await h.runner.autoRun();
  assert.equal(result.started, true);
  await h.runner.waitIdle();
  assert.equal((await h.byId("a")).state, "ready_for_approval");
  assert.equal((await h.byId("b")).state, "ready_for_approval");
});

// =====================================================================================
// AC-2 开关开着时再搜一次，新进清单的职位自动补进来并接着填；已在列表里的不重复
// =====================================================================================

test("AC-2 with the switch on, a search adds the 投递清单's new jobs once and keeps filling", async (t) => {
  const w = await world(t, { jobs: [listedJob("a"), listedJob("b")] });
  await w.call("/api/features", "PUT", { autoApply: true });
  await w.listedCount(2);
  const runsBefore = w.seen.autoRun;

  const searched = await w.search([found(1), found(2)]);
  const expected = shortlistIds(searched);
  assert.equal(expected.length, 4, "fixture: the two found jobs joined the 投递清单");
  const apps = await w.listedCount(4);
  assert.deepEqual(jobIds(apps), expected);
  assert.equal(new Set(apps.map((app) => app.jobId)).size, apps.length, "no job twice");
  await until(() => w.seen.autoRun > runsBefore);
  assert.ok(w.seen.autoRun > runsBefore, "filling goes on after the search");

  // The same jobs found again add nothing.
  await w.search([found(1), found(2)]);
  await delay(300);
  assert.equal((await w.listed()).length, 4);
});

// =====================================================================================
// AC-3 关掉开关，再搜一次，申请列表不再增加；已加入的申请还在
// =====================================================================================

test("AC-3 with the switch off, a search adds nothing and the added applications stay", async (t) => {
  const w = await world(t, { jobs: [listedJob("a"), listedJob("b")] });
  await w.call("/api/features", "PUT", { autoApply: true });
  const before = jobIds(await w.listedCount(2));
  const off = await w.call("/api/features", "PUT", { autoApply: false });
  assert.equal(off.status, 200);
  assert.notEqual(off.body.autoApply, true);

  const searched = await w.search([found(7)]);
  assert.equal(shortlistIds(searched).length, 3, "fixture: the found job joined the 投递清单");
  await delay(300);
  assert.deepEqual(jobIds(await w.listed()), before);
  // The switch stays off after a restart of the settings read.
  assert.notEqual((await w.call("/api/features")).body.autoApply, true);
});

test("3.1 turning 自动填写申请 off stops the application being filled (after its page)", async (t) => {
  const w = await world(t, { jobs: [listedJob("a"), listedJob("b")] });
  await w.call("/api/features", "PUT", { autoApply: true });
  await w.listedCount(2);
  const pausesBefore = w.seen.pause;
  await w.call("/api/features", "PUT", { autoApply: false });
  await delay(200);
  // PRD 3.1: 关掉以后……正在填的那份填完这一页就停. The helper must be told to stop.
  assert.ok(
    w.seen.pause > pausesBefore,
    "turning the switch off did not stop the filling that the switch started",
  );
});

// =====================================================================================
// AC-4 开关关着时，"从搜索结果添加 → 投递清单 · 全部加入"把清单里没加入的职位都加进来，数字对得上
// =====================================================================================

test("AC-4 投递清单 · 全部加入 adds every listed job not yet added, and the numbers match", async (t) => {
  const jobs = [...Array.from({ length: 7 }, (_, i) => listedJob(`s${i}`)), outsideJob("o")];
  const w = await world(t, { jobs });
  // One is already in the list, added from its details.
  await w.call("/api/apply/queue", "POST", { ids: ["s0"], workspaceId: "default", origin: "jobs" });
  const ui = await pageOn(w);
  const panel = await ui.openAddPanel();
  assert.ok(panel && !panel.hidden, "the panel opens");
  const shortlistRow = addRow(panel, "投递清单");
  assert.match(shortlistRow.textContent, /6 个职位/u);
  assert.equal((await w.call("/api/apply/sources")).body.shortlist, 6);

  const toastBefore = ui.toast();
  await findButton(shortlistRow, "全部加入").fire("click");
  assert.match(await ui.waitToast(toastBefore), /已加入 6 份申请/u);
  const apps = await w.listed();
  assert.equal(apps.length, 7);
  assert.deepEqual(jobIds(apps), shortlistIds(await w.workspace()));
  assert.equal(apps.filter((app) => app.origin === "shortlist").length, 6);
  assert.equal(apps.find((app) => app.jobId === "s0").origin, "jobs");
  assert.equal((await w.call("/api/apply/sources")).body.shortlist, 0);
  // 3.5: with the switch off, a manual add waits for 开始处理.
  assert.equal(w.seen.autoRun, 0);
  assert.equal(w.seen.run, 0);
  // 3.4: the list shows 共 N 份 matching the server.
  await ui.refresh();
  assert.match(listHead(ui.content()).textContent, /共 7 份/u);
});

// =====================================================================================
// AC-5 "已收藏 · 全部加入"加入的正好是职位页"已收藏"里还没加入的职位
// =====================================================================================

test("AC-5 已收藏 · 全部加入 adds exactly the 已收藏 jobs of the jobs page that are not yet added", async (t) => {
  const jobs = [
    listedJob("s1"),
    listedJob("s2"),
    listedJob("fav-listed", { status: "saved" }),
    outsideJob("fav-out-1", { status: "saved" }),
    outsideJob("fav-out-2", { status: "saved" }),
    outsideJob("fav-already", { status: "saved" }),
    outsideJob("plain"),
  ];
  const w = await world(t, { jobs });
  await w.call("/api/apply/queue", "POST", {
    ids: ["fav-already"],
    workspaceId: "default",
    origin: "jobs",
  });
  const ui = await pageOn(w);
  // The jobs page's 已收藏: 全部 filtered to the saved status.
  ui.run('statusFilter = "saved"; jobMode = "all"; renderJobs()');
  const rows = ui.node("jobs-body").children.map((row) => row.textContent);
  const savedOnPage = jobs
    .filter((job) => rows.some((text) => text.includes(job.company)))
    .map((job) => job.id)
    .sort();
  assert.deepEqual(savedOnPage, ["fav-already", "fav-listed", "fav-out-1", "fav-out-2"]);

  const panel = await ui.openAddPanel();
  assert.match(addRow(panel, "已收藏").textContent, /3 个职位/u);
  const toastBefore = ui.toast();
  await findButton(addRow(panel, "已收藏"), "全部加入").fire("click");
  assert.match(await ui.waitToast(toastBefore), /已加入 3 份申请/u);
  const added = (await w.listed()).filter((app) => app.origin === "saved");
  assert.deepEqual(
    jobIds(added),
    savedOnPage.filter((id) => id !== "fav-already"),
  );
});

// =====================================================================================
// AC-6 "去职位页挑 →"打开职位页的"全部"，只显示不在投递清单里的职位；
//      在那里点"加入申请"，申请列表多一份，标签是"职位页"
// =====================================================================================

test("AC-6 去职位页挑 opens 全部 with only jobs outside the 投递清单; 加入申请 there is tagged 职位页", async (t) => {
  const jobs = [listedJob("in1"), listedJob("in2"), outsideJob("out1"), outsideJob("out2")];
  const w = await world(t, { jobs });
  const ui = await pageOn(w);
  const panel = await ui.openAddPanel();
  await findButton(addRow(panel, "其他职位"), "去职位页挑 →").fire("click");
  assert.deepEqual(ui.navigations.slice(-1), ["jobs"]);
  assert.equal(ui.run("jobMode"), "all");
  assert.equal(ui.node("mode-all")["aria-pressed"], "true");
  assert.equal(ui.node("outside-filter").hidden, false);
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /id="outside-filter"[^>]*>只看：未入清单/u);
  const rows = ui
    .node("jobs-body")
    .children.map((row) => row.textContent)
    .join("\n");
  assert.ok(rows.includes("Company out1") && rows.includes("Company out2"), rows);
  assert.ok(!rows.includes("Company in1") && !rows.includes("Company in2"), rows);

  ui.context.fixtureJob = (await w.workspace()).jobs.find((job) => job.id === "out1");
  const before = (await w.listed()).length;
  await findButton(ui.run("jobDetail(fixtureJob)"), "加入申请").fire("click");
  const apps = await w.listed();
  assert.equal(apps.length, before + 1);
  assert.equal(apps.find((app) => app.jobId === "out1").origin, "jobs");
  await ui.refresh();
  const row = descendants(ui.content()).find(
    (n) => n.tagName === "h3" && n.textContent.includes("Company out1"),
  );
  assert.ok(row, "the application is listed");
  assert.match(row.textContent, /职位页/u);

  // 清除 brings the whole 全部 back.
  await ui.node("outside-filter").fire("click");
  assert.equal(ui.node("outside-filter").hidden, true);
  assert.ok(
    ui.node("jobs-body").children.some((r) => r.textContent.includes("Company in1")),
    "the 投递清单's jobs are shown again",
  );
});

// =====================================================================================
// AC-7 导入一份自己导出的 Excel：能认出的职位都加入申请，也出现在职位表里；读不了的行列出
//      行号和原因。把同一份表再导一次，不会重复加入。
// =====================================================================================

async function exported(w, workspaceId, jobs) {
  await w.call(`/api/workspaces/${workspaceId}`, "PUT", workspaceBody(jobs));
  const response = await fetch(`${w.base}/api/workspaces/${workspaceId}/export.xlsx`);
  assert.equal(response.status, 200);
  return new Uint8Array(await response.arrayBuffer());
}
const fileOf = (name, bytes) => ({
  name,
  arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
});
async function importOnApplyPage(ui, file) {
  await findButton(ui.content(), "导入表格").fire("click");
  const input = clickedInputs.at(-1);
  assert.ok(input && input.type === "file", "导入表格 opens a file picker");
  const before = ui.toast();
  input.files = [file];
  await input.fire("change");
  return ui.waitToast(before);
}

test("AC-7 导入表格 with an Excel exported from another workspace adds its jobs to both lists, once", async (t) => {
  const w = await world(t, { jobs: [listedJob("mine")] });
  const bytes = await exported(w, "other", [
    listedJob("x1", { url: "https://jobs.example.test/table/x1", company: "Table One" }),
    outsideJob("x2", { url: "https://jobs.example.test/table/x2", company: "Table Two" }),
  ]);
  const ui = await pageOn(w);
  const message = await importOnApplyPage(ui, fileOf("我的职位.xlsx", bytes));
  assert.match(message, /已加入 2 份申请/u);
  const workspace = await w.workspace();
  const tableJobs = workspace.jobs.filter((job) => /^Table /u.test(job.company));
  assert.equal(tableJobs.length, 2, "the table's jobs are in the jobs table");
  const apps = await w.listed();
  assert.deepEqual(jobIds(apps), tableJobs.map((job) => job.id).sort());
  assert.ok(apps.every((app) => app.origin === "import"));
  // The list tags them 表格.
  await ui.refresh();
  assert.match(ui.content().textContent, /表格/u);

  // The same table again: nothing is added twice, in either list.
  await importOnApplyPage(ui, fileOf("我的职位.xlsx", bytes));
  assert.equal((await w.listed()).length, 2);
  assert.equal((await w.workspace()).jobs.filter((job) => /^Table /u.test(job.company)).length, 2);
});

test("AC-7 导入表格 with the person's own export (jobs already in the app) adds them to the list", async (t) => {
  const jobs = [listedJob("a"), listedJob("b"), outsideJob("c")];
  const w = await world(t, { jobs });
  // The person exports their own 职位表 and imports that file on the 申请 page.
  const response = await fetch(`${w.base}/api/workspaces/default/export.xlsx`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const ui = await pageOn(w);
  const message = await importOnApplyPage(ui, fileOf("职位.xlsx", bytes));
  const apps = await w.listed();
  assert.deepEqual(
    jobIds(apps),
    ["a", "b", "c"],
    `every recognised job of the table should be in the application list; the page said: ${message}`,
  );
  assert.ok(apps.every((app) => app.origin === "import"));
});

test("AC-7 rows the import cannot read are listed with their row number and reason", async (t) => {
  const w = await world(t, { jobs: [] });
  const csv = [
    "title,company,url",
    `${ROLE},Readable Co,https://jobs.example.test/csv/1`,
    `${ROLE},Second Co,https://jobs.example.test/csv/2`,
    `${ROLE},No Link Co,`,
  ].join("\n");
  const bytes = new TextEncoder().encode(csv);
  const ui = await pageOn(w);
  const message = await importOnApplyPage(ui, fileOf("jobs.csv", bytes));
  assert.match(message, /已加入 2 份申请/u);
  // Row 4 of the file (the header is row 1) has no link.
  assert.match(message, /第\s*4\s*行/u, `the page said: ${message}`);
  assert.match(message, /链接/u, `the page said: ${message}`);
});

test("6 a table without recognisable job columns adds nothing and says which columns it needs", async (t) => {
  const w = await world(t, { jobs: [] });
  const bytes = new TextEncoder().encode("foo,bar\n1,2\n3,4\n");
  const ui = await pageOn(w);
  const message = await importOnApplyPage(ui, fileOf("unknown.csv", bytes));
  assert.deepEqual(await w.listed(), []);
  assert.match(message, /这份表认不出职位列/u, `the page said: ${message}`);
  assert.match(message, /(职位|标题).*(公司|链接)|(公司|链接).*(职位|标题)/u, message);
});

// =====================================================================================
// AC-8 同一个职位既在清单里、又收藏了、又在表格里，申请列表只有一份
// =====================================================================================

test("AC-8 a job in the 投递清单, 已收藏 and a table is in the application list once", async (t) => {
  const triple = listedJob("triple", { status: "saved" });
  const w = await world(t, { jobs: [triple, listedJob("other")] });
  const bytes = await exported(w, "table", [{ ...triple, status: "new" }]);
  assert.ok(shortlistIds(await w.workspace()).includes("triple"));
  await w.call("/api/apply/add", "POST", { source: "shortlist" });
  await w.call("/api/apply/add", "POST", { source: "saved" });
  const ui = await pageOn(w);
  await importOnApplyPage(ui, fileOf("table.xlsx", bytes));
  await w.call("/api/apply/queue", "POST", {
    ids: ["triple"],
    workspaceId: "default",
    origin: "jobs",
  });
  const apps = (await w.state()).applications.filter((app) => app.jobId === "triple");
  assert.equal(apps.length, 1);
  assert.equal((await w.listed()).length, 2);
  assert.equal(
    (await w.workspace()).jobs.filter((job) => job.url === triple.url).length,
    1,
    "the table did not make a second copy of the job",
  );
});

test("AC-8 the sources skip a job already in the list, whichever source added it", () => {
  const jobs = [
    { ...listedJob("j"), status: "saved", shortlist: { listed: true, rank: 1 } },
    { ...listedJob("k"), shortlist: { listed: true, rank: 2 } },
  ];
  const applications = [{ id: "default:j", jobId: "j", workspaceId: "default", state: "queued" }];
  assert.deepEqual(
    sourceJobs(jobs, "shortlist", { applications }).map((job) => job.id),
    ["k"],
  );
  assert.deepEqual(sourceJobs(jobs, "saved", { applications }), []);
  assert.deepEqual(autoIntakePlan({ jobs, applications }).add, ["k"]);
});

// =====================================================================================
// AC-9 申请页顶部只写"共 N 份"，N 等于列表里的申请数
// =====================================================================================

test("AC-9 the list head says only 共 N 份, with N the applications listed", async () => {
  const snapshot = demoApplyState();
  const origins = ["shortlist", "saved", "jobs", "import"];
  snapshot.applications = snapshot.applications.map((app, i) => ({
    ...app,
    origin: origins[i % origins.length],
  }));
  const shown = snapshot.applications.filter((app) => app.state !== "withdrawn").length;
  snapshot.applications.push({
    ...snapshot.applications[0],
    id: "default:gone",
    jobId: "gone",
    org: "Removed Co",
    state: "withdrawn",
  });
  const ui = pageWith(snapshot);
  await ui.run("getApplyUi().refresh()");
  const head = listHead(ui.content());
  assert.ok(head, "the list has a head");
  const text = head.textContent;
  assert.match(text, new RegExp(`共 ${shown} 份`, "u"));
  assert.doesNotMatch(text.replace(`共 ${shown} 份`, ""), /\d/u, `only one number: ${text}`);
  assert.doesNotMatch(text, /[+＋=＝]/u);
  // The withdrawn application is not listed, so the count is what the list shows.
  assert.doesNotMatch(ui.content().textContent, /Removed Co/u);
  // 3.4: each application carries its origin tag.
  for (const label of ["投递清单", "已收藏", "职位页", "表格"])
    assert.ok(
      descendants(ui.content()).some(
        (n) => n.className === "apply-origin" && n.textContent === label,
      ),
      label,
    );
});

test("3.6 an empty list explains 自动填写申请, 从搜索结果添加 and 导入表格", async () => {
  const snapshot = { ...demoApplyState(), applications: [], todo: [], logins: [] };
  const ui = pageWith(snapshot);
  await ui.run("getApplyUi().refresh()");
  const text = ui.content().textContent;
  assert.match(text, /还没有申请/u);
  assert.match(text, /自动填写申请/u);
  assert.match(text, /从搜索结果添加/u);
  assert.match(text, /导入表格/u);
  assert.doesNotMatch(text, /共 0 份/u);
  assert.doesNotMatch(text, /暂无申请。在职位详情中点「加入申请」添加/u);
});

// =====================================================================================
// AC-10 从申请列表移除的职位，自动模式下不会回来；手动加入时会提示"之前移除过"
// =====================================================================================

test("AC-10 a removed job does not come back with the switch on, after a search or a restart of the switch", async (t) => {
  const w = await world(t, { jobs: [listedJob("a"), listedJob("b")] });
  await w.call("/api/features", "PUT", { autoApply: true });
  await w.listedCount(2);
  const removed = await w.call(
    `/api/apply/withdraw/${encodeURIComponent("default:a")}`,
    "POST",
    {},
  );
  assert.equal(removed.status, 200);
  assert.deepEqual(jobIds(await w.listed()), ["b"]);

  await w.search([found(3)]);
  const apps = await w.listedCount(2);
  assert.ok(!apps.some((app) => app.jobId === "a"), "the removed job came back after a search");
  await w.call("/api/features", "PUT", { autoApply: false });
  await w.call("/api/features", "PUT", { autoApply: true });
  await delay(300);
  assert.ok(
    !(await w.listed()).some((app) => app.jobId === "a"),
    "the removed job came back when the switch was turned on again",
  );
});

test("AC-10 adding a removed job by hand asks first, and adds it only on yes", async (t) => {
  const w = await world(t, { jobs: [listedJob("a"), listedJob("b")] });
  await w.call("/api/apply/queue", "POST", { ids: ["a"], workspaceId: "default", origin: "jobs" });
  await w.call(`/api/apply/withdraw/${encodeURIComponent("default:a")}`, "POST", {});
  const ui = await pageOn(w);
  ui.context.fixtureJob = (await w.workspace()).jobs.find((job) => job.id === "a");

  ui.accept(false);
  await findButton(ui.run("jobDetail(fixtureJob)"), "加入申请").fire("click");
  assert.match(ui.confirmations.at(-1) ?? "", /之前.*移除过/u);
  assert.deepEqual(await w.listed(), []);

  ui.accept(true);
  await findButton(ui.run("jobDetail(fixtureJob)"), "加入申请").fire("click");
  assert.match(ui.confirmations.at(-1) ?? "", /之前.*移除过/u);
  const apps = await w.listed();
  assert.deepEqual(jobIds(apps), ["a"]);
});

test("AC-10 the queue route names a removed job instead of adding it, unless the person confirmed", async (t) => {
  const w = await world(t, { jobs: [listedJob("a")] });
  await w.call("/api/apply/queue", "POST", { ids: ["a"], workspaceId: "default", origin: "jobs" });
  await w.call(`/api/apply/withdraw/${encodeURIComponent("default:a")}`, "POST", {});
  const plain = await w.call("/api/apply/queue", "POST", { ids: ["a"], workspaceId: "default" });
  assert.equal(plain.body.added, 0);
  assert.equal(plain.body.removedBefore.length, 1);
  assert.deepEqual(await w.listed(), []);
  const again = await w.call("/api/apply/queue", "POST", {
    ids: ["a"],
    workspaceId: "default",
    readd: true,
  });
  assert.equal(again.body.added, 1);
  assert.deepEqual(jobIds(await w.listed()), ["a"]);
});

// =====================================================================================
// AC-11 每份申请都停在"待批准"或"自己去投"，没有任何一份被提交
// =====================================================================================

test("AC-11 automatic filling stops every application at 待批准; nothing is submitted without approve", async (t) => {
  const h = runnerWithFakePages();
  t.after(() => h.runner.shutdown());
  await h.start([h.application("a"), h.application("b"), h.application("c", "careers.other.test")]);
  await h.runner.autoRun();
  await h.runner.waitIdle();
  const { applications } = await h.runner.state();
  assert.equal(applications.length, 3);
  for (const app of applications) {
    assert.ok(!SUBMITTED.has(app.state), `${app.id} reached ${app.state}`);
    assert.equal(app.state, "ready_for_approval", app.id);
  }
  assert.deepEqual(
    h.clicks.filter(([, kind]) => kind === "submit"),
    [],
    "no Submit button was pressed",
  );
});

test("AC-11 the server's automatic intake never approves anything", async (t) => {
  const w = await world(t, { jobs: [listedJob("a"), listedJob("b")] });
  await w.call("/api/features", "PUT", { autoApply: true });
  await w.listedCount(2);
  await w.search([found(1)]);
  await w.listedCount(3);
  await w.call("/api/apply/add", "POST", { source: "saved" });
  assert.equal(w.seen.approve, 0);
  assert.ok((await w.listed()).every((app) => !SUBMITTED.has(app.state)));
});

// =====================================================================================
// AC-12 额度到上限时自动暂停，写明原因和重置时间
// =====================================================================================

test("AC-12 a wallet at its limit pauses the helper and says why and when it resets", () => {
  const now = Date.parse("2026-11-22T06:00:00.000Z");
  const weekly = demoWalletStatus(now, { paused: true });
  const banner = usageRing.pauseBanner(weekly);
  assert.ok(banner, "a paused wallet shows the banner");
  assert.match(banner.title, /暂停/u);
  assert.match(banner.title, /额度/u);
  const reset = usageRing.resetText(weekly.wallet.resetsAt);
  assert.ok(reset, "the wallet has a reset time");
  assert.ok(banner.detail.includes(`${reset} 重置`), banner.detail);
  const daily = usageRing.pauseBanner({
    ...weekly,
    wallet: { ...weekly.wallet, pauseReason: "daily" },
  });
  assert.match(daily.title, /今日额度已用完/u);
  assert.match(daily.detail, /明天/u);
});

// =====================================================================================
// AC-13 申请助手没开启时，"自动填写申请"开关不显示
// =====================================================================================

test("AC-13 the 自动填写申请 switch is hidden until the helper is on, beside 自动继续", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const tag = (id) => html.match(new RegExp(`<[a-z]+\\b[^>]*\\bid="${id}"[^>]*>`, "u"))?.[0] ?? "";
  const label = tag("auto-apply-switch");
  assert.match(label, /\shidden(?=[\s>])/u);
  assert.match(label, /data-feature="apply-helper"/u);
  assert.match(label, /不会提交/u, "the hint says nothing is submitted");
  const continueAt = html.indexOf('id="auto-continue-search"');
  const switchAt = html.indexOf('id="auto-apply-switch"');
  const jobsView = html.indexOf('id="view-jobs"');
  assert.ok(jobsView >= 0 && continueAt > jobsView && switchAt > continueAt);
  assert.ok(switchAt - continueAt < 600, "the switch sits beside 自动继续");

  const ui = app();
  ui.context.fetch = async () => ({
    ok: true,
    headers: { get: () => "application/json" },
    json: async () => ({ applyHelper: false }),
  });
  ui.run("showFeatures()");
  assert.equal(ui.node("auto-apply-switch").hidden, true);
  ui.run("features = { applyHelper: true }; showFeatures()");
  assert.equal(ui.node("auto-apply-switch").hidden, false);
  ui.run("features = { applyHelper: false }; showFeatures()");
  assert.equal(ui.node("auto-apply-switch").hidden, true);
});

test("AC-13 with the helper off, 自动填写申请 adds nothing and the sources refuse", async (t) => {
  const w = await world(t, { jobs: [listedJob("a")], helper: false });
  await w.call("/api/features", "PUT", { autoApply: true });
  await delay(300);
  assert.equal((await w.controller.state()).applications.length, 0);
  assert.equal(w.seen.autoRun, 0);
  assert.equal((await w.call("/api/apply/sources")).status, 409);
  assert.equal((await w.call("/api/apply/add", "POST", { source: "shortlist" })).status, 409);
});

// =====================================================================================
// 3.3 不加入的职位 (both ways)
// =====================================================================================

test("3.3 progressed, skipped-company, closed, already-listed and removed jobs are not taken", () => {
  const preferences = { excludedCompanies: ["Skipped Co"] };
  const jobs = [
    listedJob("ok"),
    ...["applied", "interview", "offer", "rejected"].map((status) => listedJob(status, { status })),
    listedJob("skipped", { company: "Skipped Co" }),
    listedJob("expired", { availability: "expired" }),
    listedJob("removed-site", { availability: "possibly_removed" }),
    listedJob("in-list"),
    listedJob("withdrawn"),
  ].map((job, i) => ({ ...job, shortlist: { listed: true, rank: i + 1 } }));
  const applications = [
    { id: "default:in-list", jobId: "in-list", workspaceId: "default", state: "queued" },
    { id: "default:withdrawn", jobId: "withdrawn", workspaceId: "default", state: "withdrawn" },
  ];
  assert.deepEqual(
    sourceJobs(jobs, "shortlist", { applications, preferences }).map((job) => job.id),
    ["ok"],
  );
  assert.deepEqual(autoIntakePlan({ jobs, applications, preferences }).add, ["ok"]);
  for (const status of ["applied", "interview", "offer", "rejected"])
    assert.ok(intakeBlocked(listedJob(status, { status }), preferences), status);
  assert.ok(intakeBlocked(listedJob("s", { company: "Skipped Co" }), preferences));
  assert.ok(intakeBlocked(listedJob("e", { availability: "expired" }), preferences));
  assert.equal(intakeBlocked(listedJob("fine"), preferences), null);
});

test("3.3 the server's counts leave out progressed, skipped-company and closed jobs", async (t) => {
  const w = await world(t, {
    jobs: [
      listedJob("ok"),
      listedJob("done", { status: "applied" }),
      listedJob("closed", { expiresAt: "2020-01-01" }),
      listedJob("skip", { company: "Skipped Co" }),
    ],
  });
  const workspace = await w.workspace();
  await w.call("/api/workspaces/default", "PUT", {
    ...workspace,
    preferences: { ...(workspace.preferences ?? {}), excludedCompanies: ["Skipped Co"] },
  });
  await w.call("/api/apply/add", "POST", { source: "shortlist" });
  assert.deepEqual(jobIds(await w.listed()), ["ok"]);
});

// =====================================================================================
// Section 6 出错时怎么办
// =====================================================================================

test("6 several hundred jobs are all listed, the 投递清单's first ones first", () => {
  const jobs = Array.from({ length: 300 }, (_, i) => ({
    ...listedJob(`j${i}`),
    shortlist: { listed: true, rank: 300 - i },
  }));
  const picked = sourceJobs(jobs, "shortlist").map((job) => job.id);
  assert.equal(picked.length, 300);
  assert.equal(picked[0], "j299");
  assert.equal(picked.at(-1), "j0");
});

test("6 a job that left the 投递清单 is taken back only if added automatically and not started", () => {
  const jobs = [
    { ...listedJob("still"), shortlist: { listed: true, rank: 1 } },
    { ...listedJob("left-queued"), shortlist: { listed: false } },
    { ...listedJob("left-started"), shortlist: { listed: false } },
    { ...listedJob("left-manual"), shortlist: { listed: false } },
    { ...listedJob("left-saved"), status: "saved", shortlist: { listed: false } },
  ];
  // Applications 自动填写申请 added carry auto: true; 全部加入 by hand gives origin shortlist without it.
  const app = (jobId, state, origin, auto = origin === "shortlist") => ({
    id: `default:${jobId}`,
    jobId,
    workspaceId: "default",
    state,
    origin,
    ...(auto ? { auto: true } : {}),
  });
  const applications = [
    app("still", "queued", "shortlist"),
    app("left-queued", "queued", "shortlist"),
    app("left-started", "waiting_answers", "shortlist"),
    app("left-manual", "queued", "jobs"),
    app("left-saved", "queued", "shortlist"),
    app("left-by-hand", "queued", "shortlist", false),
  ];
  jobs.push({ ...listedJob("left-by-hand"), shortlist: { listed: false } });
  const plan = autoIntakePlan({ jobs, applications });
  assert.deepEqual(plan.drop, ["default:left-queued"]);
  assert.deepEqual(plan.add, []);
});

test("6 a search taking a job off the 投递清单 removes its unstarted automatic application", async (t) => {
  const w = await world(t, { jobs: [listedJob("a"), listedJob("b")] });
  await w.call("/api/features", "PUT", { autoApply: true });
  await w.listedCount(2);
  const workspace = await w.workspace();
  await w.call("/api/workspaces/default", "PUT", {
    ...workspace,
    jobs: [
      ...workspace.jobs.map((job) => (job.id === "b" ? { ...job, title: "Pastry Chef" } : job)),
    ],
  });
  await w.search([]);
  const apps = await w.listedCount(1);
  assert.deepEqual(jobIds(apps), ["a"]);
});

test("6 a started application whose job left the 投递清单 is kept and marked 已不在投递清单", async () => {
  const snapshot = demoApplyState();
  const base = snapshot.applications[0];
  snapshot.applications = [
    {
      ...base,
      id: "default:left",
      jobId: "left",
      org: "Left Co",
      title: ROLE,
      state: "waiting_answers",
      origin: "shortlist",
    },
  ];
  const ui = pageWith(snapshot, {
    jobs: [{ ...listedJob("left", { company: "Left Co" }), shortlist: { listed: false } }],
    preferences: {},
  });
  await ui.run("getApplyUi().refresh()");
  const row = descendants(ui.content()).find(
    (n) => n.className === "apply-application-summary" && n.textContent.includes("Left Co"),
  );
  assert.ok(row, "the started application is still listed");
  assert.ok(row.textContent.includes("已不在投递清单"), `the row says: ${row.textContent}`);
});

test("6 applications on a site a search is reading wait, others go on, and they resume after", async (t) => {
  const busy = new Set(["sg.linkedin.test"]);
  const h = runnerWithFakePages({ siteBusy: (host) => busy.has(host) });
  t.after(() => h.runner.shutdown());
  await h.start([h.application("on-site", "sg.linkedin.test"), h.application("elsewhere")]);
  await h.runner.autoRun();
  await h.runner.waitIdle();
  assert.equal((await h.byId("elsewhere")).state, "ready_for_approval");
  assert.notEqual((await h.byId("on-site")).state, "ready_for_approval");
  assert.ok(!h.opened.includes("on-site"), "no window opened on the searched site");
  busy.clear();
  h.runner.siteFreed();
  await h.runner.waitIdle();
  assert.equal((await h.byId("on-site")).state, "ready_for_approval");
});

test("6 a search names the sites it reads while it runs, and frees them when it ends", async (t) => {
  const w = await world(t, { jobs: [listedJob("a")] });
  await w.search([]);
  assert.deepEqual(w.seen.searchHosts.at(0), ["linkedin.com"]);
  assert.deepEqual(w.seen.searchHosts.at(-1), []);
});

test("6 after the person presses 暂停, automatic filling does not start again by itself", async (t) => {
  const h = runnerWithFakePages();
  t.after(() => h.runner.shutdown());
  await h.start([h.application("a")]);
  h.runner.pause();
  const result = await h.runner.autoRun();
  assert.equal(result.started, false);
  await h.runner.waitIdle();
  assert.equal((await h.byId("a")).state, "queued");
  // 开始处理 by the person lets it go on.
  await h.runner.run();
  await h.runner.waitIdle();
  assert.equal((await h.byId("a")).state, "ready_for_approval");
});

test("6 the person's 暂停 holds after a restart; turning 自动填写申请 on starts filling again", async (t) => {
  const h = runnerWithFakePages();
  t.after(() => h.runner.shutdown());
  await h.start([h.application("a")]);
  h.runner.pause();
  await h.runner.waitIdle();
  assert.equal((await h.runner.state()).runtime.held, true);
  await h.runner.shutdown();
  const again = h.reopen();
  t.after(() => again.shutdown());
  assert.equal((await again.state()).runtime.held, true);
  assert.equal((await again.autoRun()).started, false);
  // 自动填写申请 turned on is the person's own go-ahead.
  assert.equal((await again.autoRun({ resume: true })).started, true);
  await again.waitIdle();
  assert.equal((await again.state()).applications[0].state, "ready_for_approval");
});

test("6 an automatic start after a search does not retry applications that stopped", async (t) => {
  const h = runnerWithFakePages();
  t.after(() => h.runner.shutdown());
  await h.start([h.application("a")]);
  await h.runner.autoRun();
  await h.runner.waitIdle();
  const before = (await h.runner.state()).applications[0];
  assert.equal(before.state, "ready_for_approval");
  const opened = h.opened.length;
  await h.runner.autoRun();
  await h.runner.waitIdle();
  assert.equal(h.opened.length, opened, "nothing is opened again");
  assert.equal((await h.runner.state()).applications[0].state, "ready_for_approval");
});

test("6 after the app is closed and opened again, the switch is still on and filling goes on", async (t) => {
  const first = await world(t, { jobs: [listedJob("a"), listedJob("b")] });
  await first.call("/api/features", "PUT", { autoApply: true });
  await first.listedCount(2);
  await first.close();
  const second = await world(t, { root: first.dataRoot, jobs: null, resume: false, helper: false });
  assert.deepEqual((await second.call("/api/features")).body, {
    applyHelper: true,
    autoApply: true,
  });
  assert.deepEqual(jobIds(await second.listed()), ["a", "b"]);
  await until(() => second.seen.autoRun > 0);
  assert.ok(second.seen.autoRun > 0, "filling goes on at start-up");
});
