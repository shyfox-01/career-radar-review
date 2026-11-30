import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import * as visibility from "../public/job-visibility.js";
import * as usageRing from "../public/usage-ring.js";
import * as budgetSettings from "../public/budget-settings.js";
import * as placePay from "../public/place-pay.js";
import * as jobLabels from "../public/job-labels.js";
import { createApplyView } from "../public/apply-ui.js";
import { createDemoApplyController, demoApplyState, demoAnswerBank } from "../src/apply/demo.js";
import { routeApply } from "../src/apply/controller.js";

const source = (await readFile(new URL("../public/app.js", import.meta.url), "utf8"))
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
  replaceChildren(...children) {
    this.children = children;
  }
  setAttribute(key, value) {
    this[key] = ["disabled", "checked", "hidden"].includes(key) ? true : value;
  }
  addEventListener(name, fn) {
    (this.listeners[name] ??= []).push(fn);
  }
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
function app(desktop) {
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
  const document = {
    getElementById: node,
    querySelector: node,
    createElement: (tag) => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
    querySelectorAll: (selector) =>
      selector === "[data-fit-count]" ? fits : selector === "[data-job-mode]" ? modes : [],
    listeners: {},
    addEventListener(name, fn) {
      (this.listeners[name] ??= []).push(fn);
    },
    body: new Element(),
    activeElement: null,
  };
  for (const element of nodes.values()) element.ownerDocument = document;
  document.createElement = (tag) => Object.assign(new Element(tag), { ownerDocument: document });
  const timers = new Map();
  let timerId = 0,
    clock = 0;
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
    Date: class extends Date {
      static now() {
        return clock;
      }
    },
    window: {
      careerRadarDesktop: desktop,
      addEventListener() {},
      clearTimeout(id) {
        timers.delete(id);
      },
      setTimeout(fn, ms) {
        timers.set(++timerId, { fn, at: clock + ms });
        return timerId;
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
  });
  vm.runInContext(source, context);
  const run = (code) => vm.runInContext(code, context);
  run("renderNav = () => {}; renderRoleSuggestions = () => {}; renderMetrics = () => {};");
  return {
    node,
    run,
    context,
    fits,
    advance(ms) {
      clock += ms;
      for (const [id, timer] of [...timers])
        if (timer.at <= clock) {
          timers.delete(id);
          timer.fn();
        }
    },
    setWorkspace(value) {
      context.fixture = value;
      run("workspace = fixture");
    },
  };
}
const job = (id, company = "Acme", listed = true) => ({
  id,
  company,
  title: "Analyst",
  fitLevel: "strong",
  shortlist: { listed, rank: 1, why: [] },
});

test("R21 desktop save notification shows the saved path and reveals only its download id", async () => {
  let saved, failed;
  const revealed = [];
  const ui = app({
    onExportSaved: (callback) => {
      saved = callback;
    },
    onExportError: (callback) => {
      failed = callback;
    },
    showExportInFolder: async (id) => {
      revealed.push(id);
    },
  });
  saved({ id: "download-1", path: "E:\\exports\\职位 <example>.xlsx" });
  assert.match(ui.node("toast").textContent, /已保存到 E:\\exports\\职位 <example>\.xlsx/);
  const button = descendants(ui.node("toast")).find((n) => n.tagName === "button");
  assert.equal(button.textContent, "打开所在文件夹");
  await button.fire("click");
  assert.deepEqual(revealed, ["download-1"]);
  failed("保存失败，请重新导出。");
  assert.equal(ui.node("toast").textContent, "保存失败，请重新导出。");
  assert.ok(ui.node("toast").classList.contains("error"));
});

test("R20 A1 A2 import toast explains adopted roles and unread sheets", async () => {
  const ui = app();
  ui.setWorkspace({ jobs: [] });
  ui.run("render = () => {};");
  ui.context.fetch = async () => ({
    ok: true,
    headers: { get: () => "application/json" },
    json: async () => ({
      workspace: { jobs: [] },
      summary: {
        updated: 0,
        added: 3,
        adoptedRoles: ["Nurse", "Analyst"],
        unreadSheets: ["全部·正式", "待复核"],
      },
    }),
  });
  ui.node("jobs-csv-file").files = [
    { name: "friend.xlsx", arrayBuffer: async () => new ArrayBuffer(0) },
  ];
  await ui.node("jobs-csv-file").fire("change");
  assert.match(ui.node("toast").textContent, /已按文件中的 2 个岗位生成投递清单/);
  assert.match(ui.node("toast").textContent, /以下工作表未识别到表头，已跳过：全部·正式、待复核/);
});

test("R20 #4 expired and replaced toast buttons are removed and stale actions cannot run", async () => {
  const ui = app();
  ui.run(
    "globalThis.undoCount = 0; toast('test', false, {label:'撤销', run: () => { undoCount++; }});",
  );
  const first = descendants(ui.node("toast")).find((el) => el.tagName === "button");
  ui.advance(12001);
  assert.equal(
    descendants(ui.node("toast")).some((el) => el.tagName === "button"),
    false,
  );
  await first.fire("click");
  assert.equal(ui.context.undoCount, 0);
  ui.run("toast('test', false, {label:'撤销', run: () => { undoCount++; }});");
  const second = descendants(ui.node("toast")).find((el) => el.tagName === "button");
  ui.run("toast('replacement');");
  await second.fire("click");
  assert.equal(ui.context.undoCount, 0);
});

test("R20 #5 toast countdown pauses over click-through text or focused controls and resumes remaining time", async () => {
  const ui = app();
  ui.run("toast('test', false, {label:'撤销', run: () => {}});");
  ui.advance(1000);
  for (const fn of ui.context.document.listeners.pointermove ?? [])
    fn({ clientX: 150, clientY: 120 });
  ui.advance(20000);
  assert.equal(ui.node("toast").classList.contains("show"), true);
  const undo = descendants(ui.node("toast")).find((el) => el.tagName === "button");
  undo.focus();
  await ui.node("toast").fire("focusin");
  for (const fn of ui.context.document.listeners.pointermove ?? []) fn({ clientX: 0, clientY: 0 });
  ui.advance(20000);
  assert.equal(ui.node("toast").classList.contains("show"), true);
  ui.context.document.activeElement = null;
  await ui.node("toast").fire("focusout", { relatedTarget: null });
  ui.advance(10999);
  assert.equal(ui.node("toast").classList.contains("show"), true);
  ui.advance(2);
  assert.equal(ui.node("toast").classList.contains("show"), false);
});

test("R20 #4 #5 undo gets focus after row removal restores row focus and rejects later quiet changes", async () => {
  const ui = app();
  const original = { ...job("a"), status: "new" };
  ui.setWorkspace({ jobs: [original] });
  const toggle = Object.assign(new Element("button"), { ownerDocument: ui.context.document });
  ui.node("jobs-body").querySelector = () =>
    ui.run("workspace.jobs[0].shortlist.listed") ? toggle : null;
  ui.run("renderJobs = () => {};");
  const calls = [];
  ui.context.fetch = async (_, options) => {
    const body = JSON.parse(options.body);
    calls.push(body);
    return {
      ok: true,
      headers: { get: () => "application/json" },
      json: async () => ({
        jobs: [
          {
            ...original,
            status: body.status,
            shortlist: { listed: body.status === "new", rank: 1 },
          },
        ],
      }),
    };
  };
  await ui.run("updateStatus('a', 'applied')");
  let undo = descendants(ui.node("toast")).find((el) => el.tagName === "button");
  assert.equal(ui.context.document.activeElement, undo);
  await undo.fire("click");
  assert.equal(ui.context.document.activeElement, toggle);
  await ui.run("updateStatus('a', 'applied')");
  undo = descendants(ui.node("toast")).find((el) => el.tagName === "button");
  await ui.run("updateStatus('a', 'interview', {quiet: true})");
  const count = calls.length;
  await undo.fire("click");
  assert.equal(calls.length, count);
  assert.equal(ui.run("workspace.jobs[0].status"), "interview");
});

test("R20 #13 only visible toast actions intercept pointer input", async () => {
  const css = await readFile(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css.match(/\.toast \{([^}]+)\}/)[1], /pointer-events:\s*none/);
  assert.doesNotMatch(css.match(/\.toast\.show \{([^}]+)\}/)[1], /pointer-events:\s*auto/);
  assert.match(css, /\.toast\.show \.toast-action\s*\{[^}]*pointer-events:\s*auto/);
});

test("R20 #22 ZIP workbook bytes select Excel import even without an xlsx extension", async () => {
  for (const name of ["朋友的清单", "朋友的清单.xlsm"]) {
    const ui = app();
    ui.setWorkspace({ jobs: [] });
    ui.run("render = () => {};");
    const calls = [];
    ui.context.fetch = async (url) => {
      calls.push(url);
      return {
        ok: false,
        headers: { get: () => "application/json" },
        json: async () => ({
          error: "Invalid workbook / 无法读取 Excel 文件，请选择有效的 .xlsx 文件",
        }),
      };
    };
    const bytes = Uint8Array.from([0x50, 0x4b, 0x03, 0x04]).buffer;
    ui.node("jobs-csv-file").files = [{ name, arrayBuffer: async () => bytes }];
    await ui.node("jobs-csv-file").fire("change");
    assert.equal(calls[0], "/api/workspaces/default/import.xlsx");
    assert.match(ui.node("toast").textContent, /导入失败：无法读取 Excel 文件/);
  }
});
const buttons = (ui, item) => {
  ui.context.item = item;
  return descendants(ui.run("jobDetail(item)")).filter((el) => el.tagName === "button");
};
const button = (ui, item, text) => buttons(ui, item).find((el) => el.textContent === text);
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("R19 Excel import selects the endpoint, refreshes jobs and reports updates, preserved states and skipped rows", async () => {
  const ui = app();
  ui.setWorkspace({ jobs: [] });
  ui.run("render = () => { globalThis.refreshCount = (globalThis.refreshCount ?? 0) + 1; }");
  const bytes = new ArrayBuffer(4);
  const calls = [];
  ui.context.fetch = async (url, options) => {
    calls.push({ url, options });
    return {
      ok: true,
      headers: { get: () => "application/json" },
      json: async () => ({
        workspace: { jobs: [job("imported")] },
        summary: { updated: 2, added: 1, keptApp: 3, skipped: 4 },
      }),
    };
  };
  ui.node("jobs-csv-file").files = [{ name: "朋友的清单.XLSX", arrayBuffer: async () => bytes }];
  await ui.node("jobs-csv-file").fire("change");
  assert.equal(calls[0].url, "/api/workspaces/default/import.xlsx");
  assert.equal(calls[0].options.body, bytes);
  assert.equal(decodeURIComponent(calls[0].options.headers["x-filename"]), "朋友的清单.XLSX");
  assert.equal(
    ui.node("toast").textContent,
    "已导入：更新 2 个投递状态，新增 1 个职位；3 个以 App 中较新的状态为准；4 行缺少职位或链接，已跳过",
  );
  assert.equal(ui.run("workspace.jobs[0].id"), "imported");
  assert.equal(ui.context.refreshCount, 1);
  assert.equal(ui.node("jobs-csv-file").value, "");
});

test("R19 title and original-post links silently mark only new jobs viewed, including middle click", async () => {
  for (const location of ["title", "detail", "middle"]) {
    const ui = app();
    const item = { ...job("link"), url: "https://example.test/job/link", status: "new" };
    ui.setWorkspace({ jobs: [item] });
    const calls = [];
    ui.context.fetch = async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return {
        ok: true,
        headers: { get: () => "application/json" },
        json: async () => ({ jobs: [{ ...item, status: "viewed" }] }),
      };
    };
    ui.context.item = item;
    const row = ui.run(location === "detail" ? "jobDetail(item)" : "jobRow(item)");
    const link = descendants(row).find((el) => el.tagName === "a");
    assert.equal(link.href, item.url);
    await link.fire(location === "middle" ? "auxclick" : "click", {
      button: location === "middle" ? 1 : 0,
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].body, { status: "viewed", onlyIfNew: true });
    assert.equal(ui.run("workspace.jobs[0].status"), "viewed");
    assert.equal(ui.node("toast").textContent, "");
    await link.fire("click");
    assert.equal(calls.length, 1, "stale rendered links must check current state");
    ui.setWorkspace({ jobs: [{ ...item, status: "applied" }] });
    await link.fire("click");
    assert.equal(calls.length, 1);
  }
});

test("R19 shortlist status toast offers undo and restores the prior status and list", async () => {
  for (const status of ["applied", "interview", "offer", "rejected"]) {
    const ui = app();
    const first = { ...job("first"), status: "saved" };
    const next = { ...job("next", "Beta", false), status: "new" };
    ui.setWorkspace({ jobs: [first, next] });
    const calls = [];
    ui.context.fetch = async (url, options) => {
      const chosen = JSON.parse(options.body).status;
      calls.push(chosen);
      const restored = chosen === "saved";
      return {
        ok: true,
        headers: { get: () => "application/json" },
        json: async () => ({
          jobs: [
            { ...first, status: chosen, shortlist: { listed: restored, rank: 1 } },
            { ...next, shortlist: { listed: !restored, rank: 1 } },
          ],
        }),
      };
    };
    await ui.run(`updateStatus("first", "${status}")`);
    const label = {
      applied: "已投递",
      interview: "面试中",
      offer: "已获 Offer",
      rejected: "未通过",
    }[status];
    assert.equal(ui.node("toast").textContent, `已移到“${label}”，投递清单已补入下一个职位撤销`);
    assert.equal(ui.run("workspace.jobs[0].shortlist.listed"), false);
    const undo = descendants(ui.node("toast")).find((el) => el.tagName === "button");
    await undo.fire("click");
    assert.deepEqual(calls, [status, "saved"]);
    assert.equal(ui.run("workspace.jobs[0].status"), "saved");
    assert.equal(ui.run("workspace.jobs[0].shortlist.listed"), true);
    assert.equal(
      descendants(ui.node("toast")).some((el) => el.tagName === "button"),
      false,
    );
  }
});

test("R19 shortlist toast does not promise a replacement when there are no more candidates", async () => {
  const ui = app();
  const item = { ...job("only"), status: "new" };
  ui.setWorkspace({ jobs: [item] });
  ui.context.fetch = async () => ({
    ok: true,
    headers: { get: () => "application/json" },
    json: async () => ({ jobs: [{ ...item, status: "applied", shortlist: { listed: false } }] }),
  });
  await ui.run('updateStatus("only","applied")');
  assert.doesNotMatch(ui.node("toast").textContent, /补上/);
  assert.match(ui.node("toast").textContent, /撤销/);
});

test("#3 #41 company actions send serialized deltas and display pending state across rows", async () => {
  const ui = app();
  ui.setWorkspace({ jobs: [job("a"), job("b", "Beta")], preferences: {} });
  const calls = [];
  const pending = [];
  ui.context.fetch = (url, options) =>
    new Promise((resolve) => {
      calls.push({ url, options });
      pending.push((workspace) =>
        resolve({
          ok: true,
          headers: { get: () => "application/json" },
          json: async () => workspace,
        }),
      );
    });
  const first = button(ui, job("a"), "不看这家公司").fire("click");
  const second = button(ui, job("b", "Beta"), "不看这家公司").fire("click");
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/workspaces/default/company-preference");
  assert.equal(calls[0].options.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].options.body), { company: "Acme", action: "exclude" });
  const waiting = buttons(ui, job("b", "Beta")).filter((el) => el.textContent === "保存中…");
  assert.equal(waiting.length, 2);
  assert.ok(waiting.every((el) => el.disabled));
  pending.shift()({ jobs: [], preferences: { excludedCompanies: ["Acme"] } });
  await tick();
  assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(calls[1].options.body), { company: "Beta", action: "exclude" });
  pending.shift()({ jobs: [], preferences: { excludedCompanies: ["Acme", "Beta"] } });
  await Promise.all([first, second]);
  assert.equal(ui.run("workspace.preferences.excludedCompanies.length"), 2);
  assert.equal(calls.length, 2);
});

test("#39 company response updates clean textareas and preserves unsaved drafts", async () => {
  const ui = app();
  ui.setWorkspace({ jobs: [], preferences: { preferredCompanies: ["Saved"] } });
  ui.run("renderPreferences()");
  ui.node("preferences-form").elements.preferredCompanies.value = "Draft";
  ui.context.fetch = async () => ({
    ok: true,
    headers: { get: () => "application/json" },
    json: async () => ({
      jobs: [],
      preferences: { preferredCompanies: ["Saved"], excludedCompanies: ["Acme"] },
    }),
  });
  await button(ui, job("a"), "不看这家公司").fire("click");
  assert.equal(ui.node("preferences-form").elements.preferredCompanies.value, "Draft");
  assert.equal(ui.node("preferences-form").elements.excludedCompanies.value, "Acme");
});

test("#6 #21 full company lists disable additions with Chinese reason but allow removal", () => {
  const ui = app();
  const companies = Array.from({ length: 50 }, (_, i) => `Company ${i}`);
  ui.setWorkspace({
    jobs: [],
    preferences: { preferredCompanies: companies, excludedCompanies: companies },
  });
  for (const label of ["关注这家公司", "不看这家公司"]) {
    const add = button(ui, job("a"), label);
    assert.equal(add.disabled, true);
    assert.match(add.title, /50.*家/);
  }
  assert.equal(button(ui, job("b", "Company 0"), "取消关注").disabled, false);
  assert.equal(button(ui, job("b", "Company 0"), "恢复显示").disabled, false);
});

test("#6 company save failure is Chinese and releases pending buttons", async () => {
  const ui = app();
  ui.setWorkspace({ jobs: [], preferences: {} });
  ui.context.fetch = async () => {
    throw new Error("Failed to fetch");
  };
  await button(ui, job("a"), "关注这家公司").fire("click");
  assert.match(ui.node("toast").textContent, /保存失败/);
  assert.doesNotMatch(ui.node("toast").textContent, /Failed to fetch/);
  assert.equal(button(ui, job("a"), "关注这家公司").disabled, false);
});

test("#7 #15 #16 unknown company never offers a company sibling filter", () => {
  const ui = app();
  ui.setWorkspace({
    jobs: [job("a", ""), { ...job("b", ""), shortlist: { fold: "company_cap" } }],
    preferences: {},
  });
  assert.ok(buttons(ui, job("a", "")).every((el) => !el.textContent.includes("这家公司还有")));
});

test("#17 #33 tracked-copy summary uses a Chinese explanation", () => {
  const ui = app();
  ui.setWorkspace({ jobs: [], preferences: {} });
  ui.run(
    "workspace.shortlistSummary = { listed: 0, candidates: 1, folded: { tracked_copy: 1 } }; renderJobs()",
  );
  assert.match(ui.node("shortlist-summary").textContent, /与已收藏\/已投递重复/);
  assert.doesNotMatch(ui.node("shortlist-summary").textContent, /tracked_copy/);
});

test("#13 year-only start evidence does not invent January", () => {
  const text = visibility.shortlistWhyText({
    shortlist: { why: ["start_fits"] },
    shortlistEvidence: { start: { year: 2027, month: 1, yearOnly: true } },
  });
  assert.match(text, /写明\s*2027\s*年开始/);
  assert.doesNotMatch(text, /1 月|1月/);
});

test("#34 AI summary displays excluded-company not-sent counts", () => {
  const ui = app();
  ui.setWorkspace({ lastAiScreening: { listings: 0, notSentExcluded: 3 } });
  ui.run("renderAiScreening()");
  assert.equal(ui.node("ai-screening").hidden, false);
  assert.match(ui.node("ai-screening-summary").textContent, /不看的公司 3 个/);
});

test("#8 empty shortlist directs users to the functional all toggle", async () => {
  const ui = app();
  ui.setWorkspace({ jobs: [job("a", "Acme", false)], preferences: {} });
  ui.run("renderJobs()");
  assert.match(ui.node("jobs-body").textContent, /投递清单暂时为空，点“全部”查看 1 个职位/);
  await ui.node("mode-all").fire("click");
  assert.match(ui.node("jobs-body").textContent, /Analyst/);
});

test("rows show the city and pay, and say why a job was folded for them", () => {
  const ui = app();
  const place = (cities) => ({ place: { market: "CN", cities, anywhere: false } });
  ui.setWorkspace({
    jobs: [
      {
        ...job("bj", "Acme", false),
        location: "北京 朝阳区",
        salary: "8-10K",
        shortlist: { listed: false, fold: "city", cities: ["北京"] },
        shortlistEvidence: place(["北京"]),
      },
      {
        ...job("low", "Beta", false),
        location: "某开发区",
        salary: "8-10K·13薪",
        shortlist: { listed: false, fold: "pay", market: "CN", minimum: 20000 },
        shortlistEvidence: place([]),
      },
      { ...job("sg", "Gamma"), location: "Central", salary: "K" },
    ],
    preferences: {},
  });
  ui.run('jobMode = "all"; renderJobs()');
  const text = ui.node("jobs-body").textContent;
  assert.match(text, /北京 · 8-10K/u);
  assert.match(text, /城市不在你选的范围（北京）/u);
  assert.match(text, /城市未识别 · 8-10K·13薪/u);
  assert.match(text, /工资 8-10K·13薪，明显低于你的最低月薪 2 万/u);
  assert.match(text, /Central/u);
  assert.doesNotMatch(text, //u);
});

test("the 方向 page shows chosen cities as chips and saves a removal at once", async () => {
  const ui = app();
  ui.node("criteria-form").querySelectorAll = () => [{ value: "CN" }];
  ui.setWorkspace({ jobs: [], preferences: { chinaCities: ["上海", "苏州"], minMonthlyPay: {} } });
  ui.run(
    "sent = []; request = async (url, options) => { sent.push([url, JSON.parse(options.body)]); return { ...workspace, preferences: JSON.parse(options.body) }; }",
  );
  ui.run("placePay.render()");
  assert.equal(ui.node("city-group").hidden, false);
  assert.equal(ui.node("pay-group").hidden, false);
  assert.match(ui.node("city-chips").textContent, /上海苏州/u);
  const remove = descendants(ui.node("city-chips")).find(
    (n) => n.tagName === "button" && n["aria-label"] === "移除上海",
  );
  await remove.fire("click");
  await ui.run("preferenceWrites");
  const [[url, body]] = ui.run("sent");
  assert.equal(url, "/api/workspaces/default/preferences");
  assert.deepEqual([...body.chinaCities], ["苏州"]);
  assert.match(ui.node("city-chips").textContent, /^苏州$/u);
  ui.node("criteria-form").querySelectorAll = () => [{ value: "SG" }];
  ui.run("placePay.render()");
  assert.equal(ui.node("city-group").hidden, true);
});

test("#9 quality counts match the current mode and type/status facet counts", () => {
  const ui = app();
  ui.setWorkspace({
    jobs: [job("a"), { ...job("b", "Beta", false), fitLevel: "adjacent" }],
    preferences: {},
  });
  ui.run("renderJobs()");
  assert.match(ui.node("job-quality-summary").textContent, /强匹配 1 · 较匹配 0 · 可尝试 0/);
  assert.equal(ui.fits.find((el) => el.dataset.fitCount === "adjacent").textContent, "0");
  ui.run('jobMode = "all"; typeFilter = "internship"; renderJobs()');
  assert.match(ui.node("job-quality-summary").textContent, /强匹配 0 · 较匹配 0 · 可尝试 0/);
});

test("#22 approving roles refreshes rows metrics and navigation from returned workspace", async () => {
  const ui = app();
  ui.node("custom-roles").value = "Nurse";
  ui.context.fetch = async () => ({
    ok: true,
    headers: { get: () => "application/json" },
    json: async () => ({ approvedRoles: ["Nurse"], jobs: [] }),
  });
  ui.run(
    'globalThis.draws = []; renderJobs = () => draws.push("jobs"); renderMetrics = () => draws.push("metrics"); renderNav = () => draws.push("nav");',
  );
  await ui.node("approve-roles").fire("click");
  assert.deepEqual(Array.from(ui.context.draws).sort(), ["jobs", "metrics", "nav"]);
});

test("#5 default shortlist settings and residency do not count as profile information", () => {
  const ui = app();
  ui.setWorkspace({
    preferences: {
      shortlistSize: 100,
      companyCap: 3,
      fullTimeBeforeGraduation: "graduate_only",
      singaporeResidency: "pass",
    },
  });
  assert.equal(ui.run("hasPreferences()"), false);
  ui.run('workspace.preferences.careerNote = "Nursing"');
  assert.equal(ui.run("hasPreferences()"), true);
});

test("#8 manual additions and CSV imports explain jobs outside the shortlist", async () => {
  for (const method of ["manual", "csv"]) {
    const ui = app();
    ui.setWorkspace({ jobs: [], preferences: {} });
    ui.run("render = () => {}");
    const updated = { jobs: [job("new", "Acme", false)], preferences: {} };
    ui.context.fetch = async () => ({
      ok: true,
      headers: { get: () => "application/json" },
      json: async () =>
        method === "manual"
          ? updated
          : {
              workspace: updated,
              summary: { added: 1, accepted: 1, normalized: 0, merged: 0, quarantined: 0 },
            },
    });
    if (method === "manual") {
      ui.node("manual-job-form").values = { title: "Analyst", company: "Acme" };
      await ui.node("manual-job-form").fire("submit");
    } else {
      ui.node("jobs-csv-file").files = [
        { name: "jobs.csv", arrayBuffer: async () => new ArrayBuffer(0) },
      ];
      await ui.node("jobs-csv-file").fire("change");
    }
    assert.match(
      ui.node("toast").textContent,
      method === "manual"
        ? /已添加到“全部”（不在投递清单中）/
        : /部分新职位不在投递清单中，可在“全部”中查看/,
    );
  }
});

test("#3 form preference replacement queues behind deltas and keeps clean company changes", async () => {
  const ui = app();
  ui.setWorkspace({ jobs: [], preferences: { preferredCompanies: [], excludedCompanies: [] } });
  ui.run("renderPreferences()");
  const calls = [];
  const pending = [];
  ui.context.fetch = (url, options) =>
    new Promise((resolve) => {
      calls.push({ url, options });
      pending.push((workspace) =>
        resolve({
          ok: true,
          headers: { get: () => "application/json" },
          json: async () => workspace,
        }),
      );
    });
  const action = button(ui, job("a"), "不看这家公司").fire("click");
  ui.node("preferences-form").values = {
    preferredCompanies: "",
    excludedCompanies: "",
    careerNote: "My new note",
    shortlistSize: "100",
    companyCap: "3",
    fullTimeBeforeGraduation: "graduate_only",
  };
  const save = ui.node("preferences-form").fire("submit");
  await tick();
  assert.equal(calls.length, 1);
  pending.shift()({
    jobs: [],
    preferences: { excludedCompanies: ["Acme"], preferredCompanies: [] },
  });
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.method, "PUT");
  assert.deepEqual(JSON.parse(calls[1].options.body).excludedCompanies, ["Acme"]);
  pending.shift()({ jobs: [], preferences: { ...JSON.parse(calls[1].options.body) } });
  await Promise.all([action, save]);
});

test("#38 shortlist summary groups thousands in visible counts", () => {
  assert.equal(
    visibility.shortlistSummaryText(
      { listed: 100, candidates: 4564, folded: { not_named: 2026 } },
      { not_named: "标题不含目标岗位" },
    ),
    "投递清单 100 / 候选 4,564 · 收起：标题不含目标岗位 2,026",
  );
});

test("#3 residency writes share the preference queue without overwriting company deltas", async () => {
  const ui = app();
  ui.setWorkspace({ jobs: [], preferences: {} });
  ui.run(
    "renderResidency = () => {}; applyApplicantRules = () => {}; renderLocalModel = () => {}; renderSearchDiagnostics = () => {};",
  );
  const calls = [];
  const pending = [];
  ui.context.fetch = (url, options) =>
    new Promise((resolve) => {
      calls.push({ url, options });
      pending.push((workspace) =>
        resolve({
          ok: true,
          headers: { get: () => "application/json" },
          json: async () => workspace,
        }),
      );
    });
  const action = button(ui, job("a"), "关注这家公司").fire("click");
  const status = ui.node("residency-group").fire("change", {
    target: { name: "singaporeResidency", value: "pass" },
    stopPropagation() {},
  });
  await tick();
  assert.equal(calls.length, 1);
  pending.shift()({ jobs: [], preferences: { preferredCompanies: ["Acme"] } });
  await tick();
  assert.equal(calls.length, 2);
  assert.deepEqual(JSON.parse(calls[1].options.body), {
    preferredCompanies: ["Acme"],
    singaporeResidency: "pass",
  });
  pending.shift()({
    jobs: [],
    preferences: { preferredCompanies: ["Acme"], singaporeResidency: "pass" },
  });
  await Promise.all([action, status]);
});

test("#3 #41 follow unfollow restore send individual actions and queue recovers after failure", async () => {
  const ui = app();
  ui.setWorkspace({ jobs: [], preferences: {} });
  const actions = [];
  ui.context.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    actions.push(body.action);
    if (actions.length === 1) throw new Error("Failed to fetch");
    return {
      ok: true,
      headers: { get: () => "application/json" },
      json: async () => ({
        jobs: [],
        preferences: { preferredCompanies: ["Acme"], excludedCompanies: ["Acme"] },
      }),
    };
  };
  await button(ui, job("a"), "关注这家公司").fire("click");
  await button(ui, job("a"), "关注这家公司").fire("click");
  await button(ui, job("a"), "取消关注").fire("click");
  await button(ui, job("a"), "恢复显示").fire("click");
  assert.deepEqual(actions, ["follow", "follow", "unfollow", "restore"]);
});

test("#6 #21 each company textarea labels the 50 company limit", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  for (const name of ["preferredCompanies", "excludedCompanies"])
    assert.match(html, new RegExp(`每行一个，最多50家[^<]*</span><textarea name="${name}"`));
});

test("with the helper off, the 申请 page says what it does and 开启 turns the helper on", async () => {
  const ui = app();
  const puts = [];
  ui.context.fetch = async (url, options = {}) => {
    if (options.method === "PUT") puts.push({ url, body: JSON.parse(options.body) });
    const body =
      url === "/api/features"
        ? { applyHelper: options.method === "PUT" }
        : url.endsWith("/state")
          ? demoApplyState()
          : {};
    return { ok: true, headers: { get: () => "application/json" }, json: async () => body };
  };
  await ui.run("loadFeatures()");
  assert.equal(ui.node("apply-intro").hidden, false);
  assert.equal(ui.node("apply-content").hidden, true);
  assert.deepEqual(puts, []);

  await ui.node("apply-enable").fire("click");
  assert.deepEqual(puts, [{ url: "/api/features", body: { applyHelper: true } }]);
  assert.equal(ui.node("apply-intro").hidden, true);
  assert.equal(ui.node("apply-content").hidden, false);
  assert.equal(ui.node("feature-apply-helper").checked, true);
  assert.equal(ui.node("apply-enable").disabled, false);
  assert.match(ui.node("toast").textContent, /已开启申请助手/u);
});

async function applyHarness({ unavailable = false, snapshot, respond } = {}) {
  const ui = app();
  // These checks are about the application helper, so it is switched on.
  ui.run("features = { applyHelper: true }");
  const controller = createDemoApplyController();
  const calls = [],
    confirmations = [],
    navigations = [];
  let accepted = true;
  ui.context.window.confirm = (message) => {
    confirmations.push(message);
    return accepted;
  };
  ui.context.go = (view) => navigations.push(view);
  ui.context.fetch = async (url, options = {}) => {
    const method = options.method ?? "GET",
      payload = options.body ? JSON.parse(options.body) : {};
    calls.push({ url, method, payload });
    const result =
      (await respond?.({ url, method, payload })) ??
      (unavailable
        ? { ok: false, code: "desktop_required" }
        : snapshot && url.endsWith("/state")
          ? structuredClone(snapshot)
          : await routeApply({ method, pathname: url, readJson: async () => payload, controller }));
    return { ok: true, headers: { get: () => "application/json" }, json: async () => result };
  };
  ui.run("getApplyUi().setVisible(true)");
  await ui.run("getApplyUi().refresh()");
  return {
    ...ui,
    calls,
    confirmations,
    navigations,
    accept: (value) => {
      accepted = value;
    },
    refresh: () => ui.run("getApplyUi().refresh()"),
    card: (id) => descendants(ui.node("apply-content")).find((n) => n["data-todo-id"] === id),
  };
}
const findButton = (root, text) =>
  descendants(root).find((n) => n.tagName === "button" && n.textContent === text);

test("R28 all cards and typed inputs render in Chinese without internal codes", async () => {
  const ui = await applyHarness();
  const root = ui.node("apply-content"),
    text = root.textContent;
  for (const label of [
    "确认简历信息",
    "待登录",
    "待回答",
    "相似问题",
    "声明和同意",
    "待批准",
    "答案库",
    "暂无说明",
    "正在生成说明…",
    "新增",
    "修改",
    "删除",
    "保留",
  ])
    assert.ok(text.includes(label), label);
  for (const type of ["text", "radio", "checkbox", "date", "month", "number"])
    assert.ok(
      descendants(root).some((n) => n.type === type),
      type,
    );
  for (const tag of ["textarea", "select"])
    assert.ok(descendants(root).some((n) => n.tagName === tag));
  assert.ok(text.includes("Can you work without employer sponsorship?"));
  assert.ok(text.includes("注意：问法相反"));
  assert.doesNotMatch(
    text,
    /resume_review|needs_login|waiting_answers|ready_for_approval|submit_unknown|needs_adapter|direct_submit_entry|application_limit|easy_apply|checkboxgroup|work_auth|full_name|demo-fact|field-\d|default:|\bundefined\b|\[object Object\]/u,
  );
  assert.equal(ui.node("nav-apply-count").textContent, String(demoApplyState().todo.length));
  await findButton(ui.card("approval-default:demo-5"), "查看全部答案").fire("click");
  for (const source of ["答案库", "简历", "你填的", "网站已有"])
    assert.ok(ui.card("approval-default:demo-5").textContent.includes(source));
});

test("R28 use-reference only populates input; company exclusions and allowed promotion are submitted explicitly", async () => {
  const ui = await applyHarness();
  const card = ui.card("question-0");
  const before = ui.calls.length;
  await findButton(card, "用这个").fire("click");
  assert.equal(ui.calls.length, before);
  const input = descendants(card).find((n) => n.tagName === "input" && n.type === "text");
  assert.equal(input.value, "小雨");
  const company = descendants(card).find(
    (n) => n.tagName === "label" && n.textContent === "远山咨询",
  );
  company.children[0].checked = false;
  const reuse = descendants(card).find(
    (n) => n.tagName === "label" && n.textContent === "存为同类题答案",
  );
  reuse.children[0].checked = true;
  assert.ok(reuse);
  assert.ok(!ui.card("question-1").textContent.includes("存为同类题答案"));
  input.focus();
  await ui.refresh();
  assert.equal(ui.card("question-0"), card);
  assert.equal(input.value, "小雨");
  assert.equal(ui.context.document.activeElement, input);
  assert.equal(company.children[0].checked, false);
  await findButton(card, "保存").fire("click");
  const call = ui.calls.find((c) => c.url.endsWith("/todo/question-0"));
  assert.deepEqual(call.payload, {
    value: "小雨",
    applicationIds: ["default:demo-4", "question-third"],
    reuse: true,
  });
  assert.match(ui.node("toast").textContent, /已用于 2 份申请/u);
});

test("R28 approvals require confirmation and batch contains only selected ready applications", async () => {
  const ui = await applyHarness();
  ui.accept(false);
  await findButton(ui.card("approval-default:demo-5"), "批准并提交").fire("click");
  assert.ok(!ui.calls.some((c) => c.url.endsWith("/approve")));
  assert.equal(ui.confirmations[0], "批准并提交 1 份申请？提交后无法撤回。");
  for (const id of ["approval-default:demo-5", "approval-approval-second"]) {
    const checkbox = descendants(ui.card(id)).find((n) => n.type === "checkbox");
    checkbox.checked = true;
    await checkbox.fire("change");
  }
  ui.accept(true);
  await findButton(ui.node("apply-content"), "批准所选（2）").fire("click");
  assert.deepEqual(ui.calls.find((c) => c.url.endsWith("/approve")).payload.ids, [
    "default:demo-5",
    "approval-second",
  ]);
});

test("R28 confirm uses the displayed direction and declaration reference is read-only", async () => {
  const ui = await applyHarness();
  assert.match(ui.card("confirm-demo").textContent, /已答：否/u);
  await findButton(ui.card("confirm-demo"), "是，用此答案").fire("click");
  assert.deepEqual(ui.calls.find((c) => c.url.endsWith("/todo/confirm-demo")).payload, {
    same: true,
    polarity: "same",
  });
  const declaration = ui.card("declaration-demo");
  assert.match(declaration.textContent, /仅供参考/u);
  assert.equal(findButton(declaration, "用这个"), undefined);
  assert.equal(findButton(declaration, "存为同类题答案"), undefined);
  await findButton(declaration, "保存").fire("click");
  assert.ok(!ui.calls.some((c) => c.url.endsWith("/todo/declaration-demo")));
  const input = descendants(declaration).find((n) => n.tagName === "select");
  input.value = "false";
  await findButton(declaration, "保存").fire("click");
  assert.equal(ui.calls.find((c) => c.url.endsWith("/todo/declaration-demo")).payload.value, false);
});

test("R28 job detail and shortlist queue buttons skip duplicates and offer actionable navigation", async () => {
  const ui = await applyHarness();
  ui.setWorkspace({ jobs: [job("new"), job("demo-0")], preferences: {} });
  ui.context.fixtureJob = job("new");
  const detail = ui.run("jobDetail(fixtureJob)");
  await findButton(detail, "加入申请").fire("click");
  assert.deepEqual(ui.calls.find((c) => c.url.endsWith("/queue")).payload.ids, ["new"]);
  assert.match(ui.node("toast").textContent, /已加入 1 份申请/u);
  await findButton(ui.node("toast"), "查看").fire("click");
  assert.deepEqual(ui.navigations, ["apply"]);
  assert.ok(findButton(ui.run("jobDetail(fixtureJob)"), "已加入申请").disabled);
  ui.setWorkspace({ jobs: [job("batch-new"), job("demo-0")], preferences: {} });
  ui.run("renderJobs()");
  ui.accept(false);
  await ui.node("apply-shortlist").fire("click");
  assert.equal(ui.calls.filter((c) => c.url.endsWith("/queue")).length, 1);
  ui.accept(true);
  await ui.node("apply-shortlist").fire("click");
  assert.deepEqual(ui.calls.filter((c) => c.url.endsWith("/queue")).at(-1).payload.ids, [
    "batch-new",
  ]);
});

test("0.11 with the helper off, job details and the shortlist offer no application buttons", () => {
  const ui = app();
  ui.setWorkspace({ jobs: [job("new")], preferences: {} });
  ui.context.fixtureJob = job("new");
  assert.equal(findButton(ui.run("jobDetail(fixtureJob)"), "加入申请"), undefined);
  ui.run("renderJobs()");
  assert.equal(ui.node("apply-shortlist").hidden, true);
  ui.run("features = { applyHelper: true }");
  assert.ok(findButton(ui.run("jobDetail(fixtureJob)"), "加入申请"));
  ui.run("renderJobs()");
  assert.equal(ui.node("apply-shortlist").hidden, false);
});

test("0.11 the role change note explains the shortlist and links to the roles page", () => {
  const ui = app();
  const summary = { size: 100, listed: 1, candidates: 1, folded: {} };
  ui.setWorkspace({
    jobs: [job("a")],
    preferences: {},
    shortlistSummary: {
      ...summary,
      roleChange: {
        stale: 4564,
        counted: 4564,
        current: 12,
        previousRoles: ["Marketing Executive"],
      },
    },
  });
  ui.run("renderJobs()");
  const note = ui.node("role-change-note");
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /4,564 个职位都是按以前的岗位搜到的（如 Marketing Executive）/u);
  const link = descendants(note).find((n) => n.tagName === "a");
  assert.equal(link.href, "#/targets");
  assert.equal(link.textContent, "「方向」");
  ui.run('jobMode = "all"; renderJobs()');
  assert.equal(note.hidden, true);
  ui.run('jobMode = "shortlist"');
  ui.setWorkspace({ jobs: [job("a")], preferences: {}, shortlistSummary: summary });
  ui.run("renderJobs()");
  assert.equal(note.hidden, true);
});

test("R28 browser mode and missing resume remain usable without exposing desktop_required", async () => {
  const browser = await applyHarness({ unavailable: true });
  assert.ok(browser.node("apply-content").textContent.includes("申请助手仅桌面版可用"));
  assert.doesNotMatch(browser.node("apply-content").textContent, /desktop_required/u);
  const snapshot = demoApplyState();
  snapshot.resume = null;
  const ui = await applyHarness({ snapshot });
  ui.context.fixtureJob = job("new");
  await findButton(ui.run("jobDetail(fixtureJob)"), "加入申请").fire("click");
  assert.ok(!ui.calls.some((c) => c.url.endsWith("/queue")));
  assert.match(ui.node("toast").textContent, /请先在「申请」页选择简历文件/u);
});

test("R28 polling every two seconds stops on leaving and preserves answer drafts", async () => {
  const ui = await applyHarness();
  const initial = ui.calls.filter((c) => c.url.endsWith("/state")).length;
  ui.advance(1999);
  assert.equal(ui.calls.filter((c) => c.url.endsWith("/state")).length, initial);
  ui.advance(1);
  await ui.refresh();
  assert.equal(ui.calls.filter((c) => c.url.endsWith("/state")).length, initial + 1);
  ui.run("getApplyUi().setVisible(false)");
  ui.advance(10000);
  await Promise.resolve();
  assert.equal(ui.calls.filter((c) => c.url.endsWith("/state")).length, initial + 1);
});

test("R28 answer bank editing and deletion use PUT and keep consent references read-only", async () => {
  const ui = await applyHarness();
  const facts = () =>
    descendants(ui.node("apply-content")).filter((n) => n.className === "apply-fact");
  const row = facts().find((n) => n.textContent.startsWith("姓名"));
  await findButton(row, "编辑").fire("click");
  assert.doesNotMatch(row.textContent, /null|undefined|valueType|full_name/u);
  descendants(row).find((n) => n.tagName === "input").value = "林新雨";
  await findButton(row, "保存").fire("click");
  const edit = ui.calls.find((c) => c.url.endsWith("/answer-bank") && c.method === "PUT");
  assert.equal(edit.payload.facts[0].value, "林新雨");
  const updated = facts().find((n) => n.textContent.startsWith("姓名"));
  assert.ok(updated.textContent.includes("林新雨"));
  await findButton(updated, "删除").fire("click");
  assert.deepEqual(ui.calls.filter((c) => c.method === "PUT").at(-1).payload, {
    facts: [],
    deleteIds: ["demo-fact-0"],
  });
  const reference = facts().find((n) => n.textContent.includes("I agree to the privacy notice."));
  assert.ok(reference);
  assert.ok(!findButton(reference, "编辑"));
  assert.ok(!findButton(reference, "删除"));
});

test("login batch card lists sites by company, starts the batch and skips one site", async () => {
  const ui = await applyHarness();
  const root = ui.node("apply-content");
  const card = ui.card("login_batch");
  assert.ok(card);
  assert.match(
    card.textContent,
    /需登录 3 个网站（星河科技 Workday 3 份、远山咨询 Workday 2 份、晨光公司 1 份）/u,
  );
  assert.match(root.textContent, /申请窗口暂时不可用（填写表单时出错）/u);
  assert.match(root.textContent, /已跳过登录/u);
  assert.doesNotMatch(
    root.textContent,
    /login_batch|login_skipped|fill_field|runtime_unavailable|awaiting_start|logging_in|workday/u,
  );
  await findButton(card, "开始登录").fire("click");
  assert.ok(ui.calls.some((c) => c.url.endsWith("/api/apply/login-prep/start")));
  assert.match(ui.card("login_batch").textContent, /第 1 个，共 3 个：星河科技 Workday/u);
  assert.match(root.textContent, /待登录/u);
  await findButton(ui.card("login-demo"), "跳过").fire("click");
  const skip = ui.calls.findLast((c) => c.url.includes("/login/"));
  assert.deepEqual(skip.payload, { action: "skip" });
  assert.ok(skip.url.endsWith("/login/careers.example.com"));
  assert.match(ui.card("login_batch").textContent, /第 2 个，共 3 个：远山咨询 Workday/u);
});

test("a page the program cannot fill asks the person to fill it in the window, then continue", async () => {
  const ui = await applyHarness();
  const card = ui.card("manual_page:manual-page-demo");
  assert.ok(card);
  assert.match(card.textContent, /需在窗口中填写/u);
  assert.match(card.textContent, /远山咨询.*自愿披露/u);
  assert.match(card.textContent, /待填 2 项：.*Gender.*Veteran Status/u);
  assert.doesNotMatch(ui.node("apply-content").textContent, /manual_page|windowOnly/u);
  await findButton(card, "去填写").fire("click");
  assert.ok(
    ui.calls.findLast((c) => c.url.includes("/window/")).url.endsWith("/window/manual-page-demo"),
  );
  await findButton(card, "继续").fire("click");
  const done = ui.calls.findLast((c) => c.url.includes("/todo/"));
  assert.ok(done.url.endsWith(`/todo/${encodeURIComponent("manual_page:manual-page-demo")}`));
  assert.deepEqual(done.payload, { action: "done" });
});

test("A-13 blocked, failed and fill-in-the-window applications offer 自己去投 with two closing actions", async () => {
  const ui = await applyHarness();
  const root = ui.node("apply-content");
  const rows = descendants(root).filter((n) => hasClass(n, "apply-application"));
  const offered = rows.filter((row) => findButton(row, "手动投递"));
  const state = await createDemoApplyController().state();
  const eligible = state.applications.filter(
    (a) =>
      !a.selfApply &&
      (["blocked", "failed"].includes(a.state) ||
        (a.state === "waiting_answers" &&
          ["manual_page", "needs_stronger_model"].includes(a.reason))),
  );
  assert.equal(offered.length, eligible.length);
  assert.ok(eligible.some((a) => a.state === "failed"));
  // A running application has none.
  assert.ok(rows.some((row) => /填写中/u.test(row.textContent) && !findButton(row, "手动投递")));
  // The demo's open one shows what was filled and the two actions.
  const open = ui.card("self_apply:self-apply-demo");
  assert.match(open.textContent, /已代填 9 项/u);
  assert.ok(findButton(open, "我已投递") && findButton(open, "未投递，关闭"));
  await findButton(offered[0], "手动投递").fire("click");
  const call = ui.calls.findLast((c) => c.url.includes("/self/"));
  assert.ok(call.url.endsWith(`/self/${encodeURIComponent("default:demo-10")}`));
  assert.deepEqual(call.payload, { action: "open" });
  const card = ui.card("self_apply:default:demo-10");
  assert.match(card.textContent, /已代填 9 项/u);
  await findButton(card, "我已投递").fire("click");
  assert.deepEqual(ui.calls.findLast((c) => c.url.includes("/self/")).payload, {
    action: "submitted",
  });
  assert.match(ui.node("apply-content").textContent, /已投递（手动）/u);
  await findButton(ui.card("self_apply:self-apply-demo"), "未投递，关闭").fire("click");
  assert.deepEqual(ui.calls.findLast((c) => c.url.includes("/self/")).payload, {
    action: "close",
  });
  assert.equal(ui.card("self_apply:self-apply-demo"), undefined);
  // LinkedIn Easy Apply: only the LinkedIn job page.
  const easy = descendants(ui.node("apply-content"))
    .filter((n) => hasClass(n, "apply-application"))
    .find((row) => /LinkedIn 快速申请/u.test(row.textContent));
  await findButton(easy, "手动投递").fire("click");
  assert.match(ui.card("self_apply:blocked-easy_apply").textContent, /已打开 LinkedIn 职位页/u);
  assert.doesNotMatch(ui.node("apply-content").textContent, /self_apply|self_applied|selfApply/u);
});

test("R28 login resume withdrawal and manual outcome controls dispatch their existing contracts", async () => {
  const ui = await applyHarness();
  const root = ui.node("apply-content");
  await findButton(ui.card("login-demo"), "打开登录窗口").fire("click");
  assert.deepEqual(ui.calls.find((c) => c.url.endsWith("/login/careers.example.com")).payload, {
    action: "open",
  });
  await findButton(ui.card("login-demo"), "稍后登录").fire("click");
  await findButton(ui.card("login-demo"), "我已登录").fire("click");
  await findButton(root, "更换").fire("click");
  assert.ok(root.textContent.includes("新版示例简历.pdf"));
  const unknown = descendants(root).find(
    (n) => n.className === "source-item apply-application" && n.textContent.includes("结果未知"),
  );
  await findButton(unknown, "未提交").fire("click");
  assert.deepEqual(ui.calls.find((c) => c.url.includes("/outcome/")).payload, { submitted: false });
  const withdraw = findButton(root, "撤回");
  ui.accept(false);
  await withdraw.fire("click");
  assert.ok(!ui.calls.some((c) => c.url.includes("/withdraw/")));
  ui.accept(true);
  await withdraw.fire("click");
  assert.ok(ui.calls.some((c) => c.url.includes("/withdraw/")));
});

test("R28 declarations share one application card while radio groups stay independent", async () => {
  const snapshot = demoApplyState();
  const declaration = snapshot.todo.find((t) => t.type === "declaration");
  snapshot.todo.push({
    ...structuredClone(declaration),
    id: "second-declaration",
    field: { ...declaration.field, question: "I consent to data processing." },
  });
  const radio = snapshot.todo.find((t) => t.field?.type === "radio" && t.type === "question");
  snapshot.todo.push({
    ...structuredClone(radio),
    id: "second-radio",
    field: { ...radio.field, question: "Another choice?" },
  });
  const ui = await applyHarness({ snapshot });
  const declarationGroups = descendants(ui.node("apply-content")).filter(
    (n) => n.className === "card apply-todo-card" && n.textContent.includes("I certify"),
  );
  assert.equal(declarationGroups.length, 1);
  assert.ok(declarationGroups[0].textContent.includes("I consent"));
  const groupName = (id) => descendants(ui.card(id)).find((n) => n.type === "radio").name;
  assert.notEqual(groupName(radio.id), groupName("second-radio"));
  assert.equal(ui.node("nav-apply-count").textContent, String(snapshot.todo.length - 1));
});

test("R28 resume differences submit edits and explicit keep for a deleted row", async () => {
  const ui = await applyHarness();
  const card = ui.card("resume-review");
  const first = descendants(card).find((n) => n.tagName === "input" && n.type === "text");
  first.value = "林新雨";
  const keep = descendants(card).find((n) => n.tagName === "label" && n.textContent === "保留");
  keep.children[0].checked = true;
  await findButton(card, "确认").fire("click");
  const payload = ui.calls.find((c) => c.url.endsWith("/todo/resume-review")).payload;
  assert.equal(payload.rows[0].value, "林新雨");
  assert.equal(payload.rows.find((r) => r.key === "old").keep, true);
  assert.equal(ui.node("toast").textContent, "简历信息已确认。");
});

const hasClass = (node, name) => node.className?.split(/\s/u).includes(name);
const withClass = (node, name) => descendants(node).filter((n) => hasClass(n, name));

test("R30 bank uses two compact rows Chinese category names and expandable original phrasings", async () => {
  const bank = demoAnswerBank();
  bank.facts.push({
    id: "salary-extra",
    commonId: "expected_salary",
    valueType: "money",
    value: { currency: "SGD", monthlyAmount: 4000 },
    phrasings: [{ text: "Expected monthly salary" }],
    lastUsed: { at: "2026-11-08T12:00:00Z" },
  });
  bank.facts.push({
    id: "custom-extra",
    commonId: "unknown",
    value: "Orion",
    phrasings: [{ text: "Your constellation?" }],
  });
  const ui = await applyHarness({
    respond: ({ url, method }) =>
      url.endsWith("/answer-bank") && method === "GET" ? bank : undefined,
  });
  const rows = withClass(ui.node("apply-content"), "apply-fact");
  const row = rows.find((n) => n.textContent.startsWith("期望薪资SGD 4000"));
  assert.ok(row);
  assert.equal(row.children.length, 2);
  const [main, meta] = row.children;
  assert.ok(hasClass(main, "apply-fact-main"));
  assert.match(main.textContent, /期望薪资SGD 4000／月编辑删除/u);
  assert.ok(findButton(main, "编辑"));
  assert.ok(findButton(main, "删除"));
  assert.ok(hasClass(meta, "apply-fact-meta"));
  // No "通用", and a single wording needs no "1 种问法" fold.
  assert.equal(meta.textContent, "最近使用 11/8");
  assert.equal(
    descendants(meta).find((n) => n.tagName === "details"),
    undefined,
  );
  assert.ok(rows.some((n) => n.textContent.startsWith("Your constellation?")));
  const css = await readFile(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.connection-state\.waiting\s*\{[^}]*color:\s*var\(--warn\)/u);
  assert.match(css, /\.connection-state\.waiting::before\s*\{[^}]*background:\s*var\(--warn\)/u);
  assert.match(css, /\.apply-fact-main\s*\{[^}]*grid-template-columns:\s*[^;]*auto/u);
  assert.match(css, /\.apply-fact-meta\s*\{[^}]*color:\s*var\(--ink-3\)/u);
});

test("R30 manual verification uploads and validation use dedicated actionable todos", async () => {
  const snapshot = demoApplyState();
  const id = snapshot.applications[0].id;
  snapshot.todo = [
    { id: "verify", type: "verification", members: [{ applicationId: id }] },
    {
      id: "upload",
      type: "manual_upload",
      members: [{ applicationId: id }],
      field: { question: "Cover Letter", type: "file" },
    },
    {
      id: "validate",
      type: "validation",
      members: [{ applicationId: id }],
      errors: ["Please enter a valid phone number"],
    },
  ];
  snapshot.applications[0].errors = ["Please enter a valid phone number"];
  const ui = await applyHarness({
    snapshot,
    respond: ({ url }) => (/\/(todo|window)\//u.test(url) ? { ok: true } : undefined),
  });
  assert.ok(ui.card("verify"));
  assert.doesNotMatch(ui.card("verify").textContent, /登录/u);
  assert.equal(findButton(ui.card("verify"), "我已登录"), undefined);
  assert.match(ui.card("upload").textContent, /待上传：Cover Letter/u);
  assert.equal(
    descendants(ui.card("upload")).filter((n) => ["input", "textarea"].includes(n.tagName)).length,
    0,
  );
  assert.match(ui.card("validate").textContent, /Please enter a valid phone number/u);
  for (const [todo, label, go] of [
    ["verify", "已验证，继续", "去验证"],
    ["upload", "已上传，继续", "去上传"],
  ]) {
    await findButton(ui.card(todo), go).fire("click");
    await findButton(ui.card(todo), label).fire("click");
    assert.deepEqual(ui.calls.find((c) => c.url.endsWith(`/todo/${todo}`)).payload, {
      action: "done",
    });
  }
  assert.equal(findButton(ui.card("validate"), "已修改，继续"), undefined);
  await findButton(ui.card("validate"), "去修改").fire("click");
  assert.ok(ui.calls.some((c) => c.url.endsWith(`/window/${encodeURIComponent(id)}`)));
  assert.match(
    withClass(ui.node("apply-content"), "apply-application")[0].textContent,
    /Please enter a valid phone number/u,
  );
});

test("R30 uncertain premature submit and recovered runtime show current actionable state", async () => {
  const snapshot = demoApplyState();
  snapshot.applications = [
    {
      id: "a",
      org: "Example",
      title: "Role",
      state: "submit_unknown",
      reason: "premature_submission",
    },
  ];
  const ui = await applyHarness({ snapshot });
  assert.match(ui.node("apply-content").textContent, /可能已提交，请到网站核实/u);
  snapshot.applications[0] = {
    id: "a",
    org: "Example",
    title: "Role",
    state: "filling",
    runtimeIssue: "runtime_unavailable",
  };
  await ui.refresh();
  assert.match(
    withClass(ui.node("apply-content"), "apply-application")[0].textContent,
    /申请窗口暂时不可用/u,
  );
  delete snapshot.applications[0].runtimeIssue;
  snapshot.applications[0].state = "submitted";
  await ui.refresh();
  assert.doesNotMatch(
    withClass(ui.node("apply-content"), "apply-application")[0].textContent,
    /申请窗口暂时不可用/u,
  );
});

test("R30 stalled navigation shows its concrete Chinese reason once", async () => {
  const snapshot = demoApplyState();
  snapshot.applications = [
    {
      id: "a",
      org: "Example",
      title: "Role",
      state: "blocked",
      reason: "needs_adapter",
      detail: "Navigation did not change the page / 点击后页面没有前进，请在窗口中检查",
    },
  ];
  const ui = await applyHarness({ snapshot });
  const row = () => withClass(ui.node("apply-content"), "apply-application")[0];
  assert.match(row().textContent, /点击后页面没有前进，请在窗口中检查/u);
  assert.doesNotMatch(row().textContent, /Navigation did not|needs_adapter/u);
  snapshot.applications[0].detail = "暂不支持此申请系统";
  await ui.refresh();
  assert.equal(row().textContent.split("暂不支持此申请系统").length - 1, 1);
});

test("R30 approval response reports only approved results and explains changed resume", async () => {
  const ui = await applyHarness({
    respond: ({ url, payload }) =>
      url.endsWith("/approve")
        ? {
            ok: true,
            results: payload.ids.map((id) => ({
              id,
              approved: false,
              state: "filling",
              reason: "resume_changed",
            })),
          }
        : undefined,
  });
  await findButton(ui.node("apply-content"), "批准并提交").fire("click");
  assert.match(ui.node("toast").textContent, /因简历更换需重填/u);
  assert.doesNotMatch(ui.node("toast").textContent, /已批准/u);
});

test("R30 mixed batch approval counts successful applications and preserves returned reasons", async () => {
  const ui = await applyHarness({
    respond: ({ url, payload }) =>
      url.endsWith("/approve")
        ? {
            ok: true,
            results: payload.ids.map((id, i) => ({
              id,
              approved: i === 0,
              state: i === 0 ? "approved" : "filling",
              reason: i === 0 ? null : "resume_changed",
            })),
          }
        : undefined,
  });
  const approvals = demoApplyState().todo.filter((t) => t.type === "approval");
  for (const item of approvals) {
    const checkbox = descendants(ui.card(item.id)).find(
      (n) => n.tagName === "input" && n.type === "checkbox",
    );
    checkbox.checked = true;
    await checkbox.fire("change");
  }
  await findButton(ui.node("apply-content"), `批准所选（${approvals.length}）`).fire("click");
  assert.match(ui.node("toast").textContent, /已批准 1 份，1 份因简历更换需重填/u);
});

test("R30 approval sends the displayed summary digests for single and selected applications", async () => {
  const snapshot = demoApplyState();
  const approvals = snapshot.todo.filter((item) => item.type === "approval");
  for (const [index, item] of approvals.entries()) item.approvalDigest = `summary-${index}`;
  const ui = await applyHarness({
    snapshot,
    respond: ({ url, payload }) =>
      url.endsWith("/approve")
        ? {
            ok: true,
            results: payload.ids.map((id) => ({ id, approved: true, state: "approved" })),
          }
        : undefined,
  });
  await findButton(ui.card(approvals[0].id), "批准并提交").fire("click");
  assert.deepEqual(ui.calls.find((call) => call.url.endsWith("/approve")).payload, {
    ids: [approvals[0].members[0].applicationId],
    digests: { [approvals[0].members[0].applicationId]: "summary-0" },
  });
  for (const item of approvals) {
    const checkbox = descendants(ui.card(item.id)).find(
      (n) => n.tagName === "input" && n.type === "checkbox",
    );
    checkbox.checked = true;
    await checkbox.fire("change");
  }
  await findButton(ui.node("apply-content"), `批准所选（${approvals.length}）`).fire("click");
  const payload = ui.calls.filter((call) => call.url.endsWith("/approve")).at(-1).payload;
  assert.deepEqual(
    payload.digests,
    Object.fromEntries(
      approvals.map((item) => [item.members[0].applicationId, item.approvalDigest]),
    ),
  );
});

test("R30 explanation quota and paused retries remain optional beside editable answers", async () => {
  const snapshot = demoApplyState();
  snapshot.explanations = { status: "budget_paused", retryAvailable: true };
  snapshot.todo = snapshot.todo.filter((t) => t.type === "question").slice(0, 1);
  snapshot.todo[0].explanation = null;
  snapshot.todo[0].explanationStatus = "unavailable";
  const ui = await applyHarness({
    snapshot,
    respond: ({ url }) => (url.endsWith("/explanations/retry") ? { ok: true } : undefined),
  });
  const root = ui.node("apply-content");
  assert.match(root.textContent, /今日 AI 额度用于筛选职位，说明稍后生成/u);
  const retry = findButton(root, "重新生成说明");
  assert.ok(retry);
  assert.equal(findButton(ui.card(snapshot.todo[0].id), "重新生成说明"), retry);
  const explanationRow = withClass(ui.card(snapshot.todo[0].id), "apply-explanation")[0]
    .children[0];
  assert.match(explanationRow.textContent, /暂无说明重新生成说明/u);
  assert.ok(!hasClass(retry, "btn-primary"));
  assert.ok(findButton(ui.card(snapshot.todo[0].id), "保存"));
  await retry.fire("click");
  assert.deepEqual(ui.calls.find((c) => c.url.endsWith("/explanations/retry")).payload, {});
});

test("R30 resume preparation pending and failure stay visible while other actions remain available", async () => {
  const snapshot = demoApplyState();
  snapshot.resumePreparation = {
    status: "pending",
    message: "正在整理简历信息，可继续处理其他申请。",
  };
  const ui = await applyHarness({ snapshot });
  const resume = withClass(ui.node("apply-content"), "apply-resume")[0];
  assert.match(resume.textContent, /正在整理简历信息，可继续处理其他申请/u);
  assert.ok(!findButton(ui.node("apply-content"), "开始处理").disabled);
  assert.ok(!findButton(ui.node("apply-content"), "批准并提交").disabled);
  snapshot.resumePreparation = {
    status: "unavailable",
    message: "暂时无法整理简历信息，请重新选择简历后重试。",
  };
  await ui.refresh();
  assert.match(resume.textContent, /暂时无法整理简历信息，请重新选择简历后重试/u);
  assert.doesNotMatch(resume.textContent, /正在整理简历信息/u);
  assert.ok(!findButton(resume, "更换").disabled);
  snapshot.resumePreparation = null;
  await ui.refresh();
  assert.doesNotMatch(resume.textContent, /暂时无法整理简历信息/u);
});

test("R29 buttons sit in flex action rows and the header keeps its primary action", async () => {
  const ui = await applyHarness();
  const root = ui.node("apply-content");
  for (const btn of descendants(root).filter((n) => n.tagName === "button")) {
    const parent = descendants(root).find((n) => n.children.includes(btn));
    assert.ok(hasClass(parent, "apply-actions-row"), btn.textContent);
    assert.ok(!hasClass(btn, "sm"), btn.textContent);
  }
  const head = withClass(root, "apply-head")[0];
  const run = findButton(head, "开始处理");
  assert.ok(hasClass(run, "btn-primary"));
  assert.equal(withClass(head, "run-actions")[0].children.at(-1), run);
});

test("R29 resume rows pair labels badges inputs and inline keep controls", async () => {
  const ui = await applyHarness();
  const rows = withClass(ui.card("resume-review"), "apply-review-row");
  assert.equal(rows.length, 8);
  for (const row of rows) {
    assert.equal(row.children.length, 3);
    const [label, value, choice] = row.children;
    assert.equal(label.tagName, "label");
    assert.ok(withClass(label, "tag").length);
    const input = descendants(value).find((n) => n.type === "text");
    assert.equal(label.for, input.id);
    assert.ok(hasClass(choice, "apply-check"));
    assert.equal(choice.children[0].type, "checkbox");
    assert.match(choice.textContent, /^(不保存|保留)$/u);
  }
  const changed = rows.find((r) => r.textContent.includes("修改"));
  assert.equal(withClass(changed.children[1], "apply-previous")[0].textContent, "原来：数据分析");
  assert.equal(descendants(rows[5]).find((n) => n.tagName === "select").value, "实习");
  assert.ok(withClass(ui.card("resume-review"), "apply-review-actions")[0]);
});

test("R29 question and confirmation companies share one wrapping chip row", async () => {
  const snapshot = demoApplyState();
  const question = snapshot.todo.find((t) => t.id === "question-0");
  snapshot.todo.find((t) => t.type === "confirm").members = structuredClone(question.members);
  const ui = await applyHarness({ snapshot });
  for (const item of snapshot.todo.filter((t) => ["question", "confirm"].includes(t.type))) {
    const card = ui.card(item.id);
    const row = withClass(card, "apply-companies")[0];
    assert.ok(row, item.id);
    assert.equal(row.children[0].textContent, "适用 3 份申请：");
    const chips = withClass(row, "apply-company-chip");
    assert.deepEqual(
      chips.map((n) => n.textContent),
      ["星河科技", "远山咨询", "晨光公司"],
    );
    for (const chip of chips) {
      assert.equal(chip.tagName, "label");
      assert.equal(chip.children[0].type, "checkbox");
      assert.equal(chip.children[0].checked, true);
      assert.equal(row.children.includes(chip), true);
    }
    assert.ok(!card.children.some((n) => n.tagName === "p" && n.textContent.includes("星河科技")));
  }
  const confirmCard = ui.card("confirm-demo");
  const chips = withClass(confirmCard, "apply-company-chip");
  chips.forEach((n) => {
    n.children[0].checked = false;
  });
  await findButton(confirmCard, "是，用此答案").fire("click");
  assert.ok(!ui.calls.some((c) => c.url.endsWith("/todo/confirm-demo")));
  chips[0].children[0].checked = true;
  await findButton(confirmCard, "是，用此答案").fire("click");
  assert.deepEqual(ui.calls.find((c) => c.url.endsWith("/todo/confirm-demo")).payload, {
    same: true,
    polarity: "same",
    applicationIds: ["default:demo-4"],
  });
});

test("R29 reference button and reuse submit controls stay beside their text", async () => {
  const ui = await applyHarness();
  const card = ui.card("question-0");
  const reference = withClass(card, "apply-reference")[0];
  assert.ok(reference);
  assert.equal(reference.children[0].textContent, "上次（晨光公司）：小雨");
  assert.equal(reference.children[1], findButton(card, "用这个"));
  assert.ok(hasClass(reference.children[1], "btn-outline"));
  const actions = withClass(card, "apply-answer-actions")[0];
  assert.equal(actions.children[0].textContent, "存为同类题答案");
  assert.equal(actions.children[1], findButton(card, "保存"));
  assert.ok(hasClass(actions.children[1], "btn-primary"));
  assert.equal(withClass(ui.card("question-1"), "apply-answer-actions")[0].children.length, 1);
});

test("R29 application rows hide empty notes and meaningless progress without repeating blocked reasons", async () => {
  const snapshot = demoApplyState();
  snapshot.applications = [
    { id: "empty", org: "空说明公司", title: "分析员", state: "queued", reason: "", pageNumber: 2 },
    {
      id: "blocked",
      org: "受阻公司",
      title: "分析员",
      state: "blocked",
      reason: "needs_adapter",
      answers: [],
    },
    {
      id: "filling",
      org: "填写公司",
      title: "分析员",
      state: "filling",
      answers: [],
      pageNumber: 1,
    },
    {
      id: "answered",
      org: "已答公司",
      title: "分析员",
      state: "waiting_answers",
      reason: "questions",
      answers: [{}],
      pageNumber: 2,
    },
    {
      id: "checked",
      org: "核查公司",
      title: "分析员",
      state: "failed",
      userOutcome: { submitted: false },
    },
    {
      id: "blocked-runtime",
      org: "窗口公司",
      title: "分析员",
      state: "blocked",
      runtimeIssue: "window_lost",
    },
  ];
  const ui = await applyHarness({ snapshot });
  const rows = withClass(ui.node("apply-content"), "apply-application");
  assert.equal(rows.length, 6);
  assert.doesNotMatch(rows.map((r) => r.textContent).join(""), /暂无说明/u);
  assert.equal(withClass(rows[0], "apply-application-detail").length, 0);
  assert.doesNotMatch(rows[0].textContent, /已填 \d+ 项|第 2 页/u);
  assert.equal(rows[1].textContent.split("暂不支持此申请系统").length - 1, 1);
  assert.equal(withClass(rows[1], "connection-state")[0].textContent, "无法继续");
  assert.match(
    withClass(rows[1], "apply-application-detail")[0].textContent,
    /无法继续：暂不支持此申请系统/u,
  );
  assert.match(rows[2].textContent, /已填 0 项/u);
  // Page 1 is not worth saying; a later page is.
  assert.doesNotMatch(rows[2].textContent, /第 1 页/u);
  assert.match(rows[3].textContent, /有待办 · 已填 1 项 · 第 2 页/u);
  assert.match(rows[4].textContent, /已核查：未提交/u);
  assert.match(rows[5].textContent, /无法继续：详情见申请窗口 · 申请窗口已关闭，需重新确认/u);
  for (const row of rows) {
    assert.equal(row.children.length, 2);
    assert.ok(hasClass(row.children[1], "apply-actions-row"));
    assert.ok(withClass(row.children[1], "connection-state").length);
    assert.ok(findButton(row.children[1], "查看窗口"));
  }
});

test("R30 application status badges use dedicated waiting tone without changing failure colors", async () => {
  const ui = await applyHarness();
  const rows = withClass(ui.node("apply-content"), "apply-application");
  for (const [label, tone] of [
    ["已提交", "ready"],
    ["已批准", "ready"],
    ["待办", "waiting"],
    ["待登录", "waiting"],
    ["待批准", "waiting"],
    ["结果未知", "waiting"],
    ["无法继续", "expired"],
    ["失败", "expired"],
    ["排队中", "neutral"],
  ]) {
    const badge = rows
      .flatMap((r) => withClass(r, "connection-state"))
      .find((n) => n.textContent === label);
    assert.ok(badge, label);
    assert.ok(hasClass(badge, "badge"));
    assert.ok(hasClass(badge, tone), label);
  }
});

test("R29 batch approval requires two cards and selection while approval headers stay compact", async () => {
  for (const count of [0, 1, 2]) {
    const snapshot = demoApplyState();
    const approvals = snapshot.todo.filter((t) => t.type === "approval").slice(0, count);
    snapshot.todo = [...snapshot.todo.filter((t) => t.type !== "approval"), ...approvals];
    const ui = await applyHarness({ snapshot });
    const batch = findButton(ui.node("apply-content"), "批准所选（0）");
    assert.equal(Boolean(batch), count >= 2);
    if (batch) {
      assert.equal(batch.disabled, true);
      await batch.fire("click");
      assert.equal(ui.confirmations.length, 0);
      const c = descendants(ui.card(approvals[0].id)).find((n) => n.type === "checkbox");
      c.checked = true;
      await c.fire("change");
      assert.equal(batch.textContent, "批准所选（1）");
      assert.equal(batch.disabled, false);
      c.checked = false;
      await c.fire("change");
      assert.equal(batch.disabled, true);
      snapshot.todo = snapshot.todo.filter((t) => t.id !== approvals[1].id);
      await ui.refresh();
      assert.equal(findButton(ui.node("apply-content"), "批准所选（0）"), undefined);
    }
    for (const item of approvals.slice(0, 1)) {
      const head = withClass(ui.card(item.id), "apply-approval-head")[0];
      assert.ok(head);
      assert.ok(descendants(head).some((n) => n.type === "checkbox"));
      assert.ok(findButton(head, "查看全部答案"));
      assert.ok(findButton(head, "批准并提交"));
    }
  }
});

test("R29 CSS preserves button height wrapping chips responsive grids and source spacing", async () => {
  const css = await readFile(new URL("../public/styles.css", import.meta.url), "utf8");
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)];
  const rule = (selector) => rules.find((m) => m[1].trim() === selector)?.[2] ?? "";
  for (const [, selectors, declarations] of rules) {
    if (selectors.includes("#apply-content .btn") || selectors.includes("#apply-shortlist")) {
      assert.doesNotMatch(declarations, /height:\s*auto|white-space:\s*normal/u);
    }
  }
  assert.match(rule("#apply-content .btn"), /height:\s*32px/u);
  assert.match(rule("#apply-content .btn"), /white-space:\s*nowrap/u);
  assert.match(rule(".apply-actions-row"), /display:\s*flex/u);
  assert.match(rule(".apply-actions-row"), /gap:\s*var\(--s2\)/u);
  assert.match(rule(".apply-actions-row"), /justify-content:\s*flex-start/u);
  assert.match(rule(".apply-companies"), /display:\s*flex/u);
  assert.match(rule(".apply-companies"), /flex-wrap:\s*wrap/u);
  assert.match(rule("#apply-content .apply-company-chip"), /display:\s*inline-flex/u);
  assert.match(rule(".apply-review-row"), /grid-template-columns:\s*140px minmax\(0, 1fr\) auto/u);
  assert.match(rule(".apply-review-actions"), /padding-left:\s*calc\(140px \+ var\(--s2\)\)/u);
  assert.match(
    rule("#apply-content .apply-answer-actions:has(.apply-check)"),
    /justify-content:\s*space-between/u,
  );
  assert.match(rule(".apply-head .run-actions"), /margin-left:\s*auto/u);
  assert.match(rule("#apply-content .card"), /margin-bottom:\s*0/u);
  assert.match(rule(".apply-applications"), /gap:\s*0/u);
  assert.match(rule(".apply-group h2,\n.apply-section h2"), /font-size:\s*15px/u);
  assert.match(
    rule(".apply-resume,\n.apply-section,\n#apply-content .apply-todo-card"),
    /padding:\s*var\(--s3\) var\(--s4\)/u,
  );
  assert.match(
    rule("#apply-content .apply-application"),
    /grid-template-columns:\s*minmax\(0, 1fr\) auto/u,
  );
  assert.match(rule("#apply-content .apply-application"), /padding:\s*var\(--s2\) var\(--s3\)/u);
  assert.match(rule(".apply-previous,\n.apply-application-detail"), /color:\s*var\(--ink-3\)/u);
  assert.match(
    css,
    /@media \(max-width: 760px\)[\s\S]*?\.apply-review-value\s*\{[^}]*grid-column:\s*1 \/ -1/u,
  );
  assert.match(
    css,
    /@media \(max-width: 760px\)[\s\S]*?#apply-content \.apply-application\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/u,
  );
});

test("0.11 UAT the role note tells the user to press the label the search button shows", () => {
  const ui = app();
  const shortlistSummary = {
    size: 100,
    listed: 1,
    candidates: 1,
    folded: {},
    roleChange: { stale: 5, counted: 5, current: 2, previousRoles: ["Sales Executive"] },
  };
  ui.setWorkspace({
    jobs: [job("a")],
    preferences: {},
    shortlistSummary,
    lastDiscoveryAt: "2026-11-08T02:08:00.000Z",
    searchQueue: { executeIds: ["t1"], queuedIds: ["t2"] },
  });
  ui.run("renderJobs()");
  assert.match(ui.node("role-change-note").textContent, /点「继续搜索」/u);
  ui.setWorkspace({ jobs: [job("a")], preferences: {}, shortlistSummary });
  ui.run("renderJobs()");
  assert.match(ui.node("role-change-note").textContent, /点「开始搜索」/u);
});

test("0.11 UAT skipping a company confirms how many jobs were put away and offers undo", async () => {
  const ui = app();
  const jobs = [job("a"), job("b"), job("c", "Beta")];
  ui.setWorkspace({ jobs, preferences: {} });
  const actions = [];
  ui.context.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    actions.push(body);
    const preferences =
      body.action === "exclude"
        ? { excludedCompanies: [body.company] }
        : body.action === "follow"
          ? { preferredCompanies: [body.company] }
          : {};
    return {
      ok: true,
      headers: { get: () => "application/json" },
      json: async () => ({ jobs, preferences }),
    };
  };
  await button(ui, job("a"), "不看这家公司").fire("click");
  assert.match(ui.node("toast").textContent, /已不看「Acme」，已收起 2 个职位/u);
  const undo = descendants(ui.node("toast")).find((n) => n.tagName === "button");
  assert.equal(undo.textContent, "撤销");
  await undo.fire("click");
  assert.deepEqual(
    actions.map((a) => [a.company, a.action]),
    [
      ["Acme", "exclude"],
      ["Acme", "restore"],
    ],
  );
  assert.match(ui.node("toast").textContent, /已恢复显示「Acme」/u);
  await button(ui, job("c", "Beta"), "关注这家公司").fire("click");
  assert.match(ui.node("toast").textContent, /已关注「Beta」/u);
});

test("0.11 UAT job details show the start the title states instead of 日期未写明", () => {
  const ui = app();
  const stated = {
    ...job("a"),
    shortlistEvidence: { start: { year: 2027, month: 1 } },
    timeline: {
      status: "unknown",
      reasons: ["Internship start or availability date is not stated"],
    },
  };
  ui.setWorkspace({ jobs: [stated, job("b")], preferences: {} });
  ui.context.item = stated;
  const detail = ui.run("jobDetail(item)");
  assert.match(detail.textContent, /写明 2027 年 1 月开始/u);
  assert.doesNotMatch(detail.textContent, /日期未写明/u);
  const chip = descendants(detail).find((n) => n.textContent === "写明 2027 年 1 月开始");
  assert.equal(chip.title, "职位标题里写明的开始时间");
  ui.context.item = job("b");
  assert.match(ui.run("jobDetail(item)").textContent, /日期未写明/u);
});

test("A-18 a drafted card shows the answer and its evidence; only '用这个' sends it", async () => {
  const ui = await applyHarness();
  const card = ui.card("question-draft-text");
  assert.match(card.textContent, /建议答案：Full-time student/u);
  assert.match(card.textContent, /依据：简历：学校 Singapore Management University（在读）/u);
  // The answer box is not filled in: a draft is used only when the person clicks.
  const input = descendants(card).find((n) => n.tagName === "input" && n.type === "text");
  assert.equal(input.value, "");
  const reuse = descendants(card).find(
    (n) => n.tagName === "label" && n.textContent === "存为同类题答案",
  );
  assert.equal(reuse.children[0].checked, true);
  const submit = findButton(card, "保存");
  assert.ok(submit.classList.contains("btn-outline"));
  await findButton(card, "用这个").fire("click");
  assert.deepEqual(ui.calls.find((c) => c.url.endsWith("/todo/question-draft-text")).payload, {
    value: "Full-time student",
    applicationIds: ["default:demo-4", "question-second", "question-third"],
    template: true,
  });
  assert.match(ui.node("toast").textContent, /已存为同类题答案/u);
});

test("A-18 the person can edit a draft, keep it once, or correct what a new type asks", async () => {
  const ui = await applyHarness();
  const card = ui.card("question-draft-choice");
  await findButton(card, "修改").fire("click");
  assert.ok(!ui.calls.some((c) => c.url.endsWith("/todo/question-draft-choice")));
  const picked = descendants(card).find(
    (n) => n.tagName === "input" && n.type === "radio" && n.checked,
  );
  assert.ok(picked);
  const reuse = descendants(card).find(
    (n) => n.tagName === "label" && n.textContent === "存为同类题答案",
  );
  reuse.children[0].checked = false;
  await findButton(card, "保存").fire("click");
  assert.deepEqual(ui.calls.find((c) => c.url.endsWith("/todo/question-draft-choice")).payload, {
    value: "Summer 2027",
    applicationIds: ["default:demo-4", "question-second", "question-third"],
  });
  const fresh = ui.card("question-draft-new");
  const about = descendants(fresh).find(
    (n) => n.tagName === "input" && n.className === "apply-draft-about-input",
  );
  assert.equal(about.value, "你会不会说普通话");
  assert.match(fresh.textContent, /这题问的是：/u);
  about.value = "会说普通话";
  about.focus();
  await ui.refresh();
  // A refresh keeps the corrected words and the focus.
  assert.equal(ui.card("question-draft-new"), fresh);
  assert.equal(about.value, "会说普通话");
  assert.equal(ui.context.document.activeElement, about);
  // A type the model proposed is kept as a template only when the person ticks the box.
  const keep = descendants(fresh).find(
    (n) => n.tagName === "label" && n.textContent === "存为同类题答案",
  );
  assert.equal(keep.children[0].checked, false);
  keep.children[0].checked = true;
  await findButton(fresh, "用这个").fire("click");
  assert.deepEqual(ui.calls.find((c) => c.url.endsWith("/todo/question-draft-new")).payload, {
    value: "Yes",
    applicationIds: ["default:demo-4", "question-second", "question-third"],
    template: true,
    about: "会说普通话",
  });
});

test("A-18 a card without a draft says why: nothing in the resume, or the local model is off", async () => {
  const ui = await applyHarness();
  const none = ui.card("question-draft-none");
  assert.match(none.textContent, /无依据/u);
  assert.ok(!findButton(none, "用这个"));
  // Nothing to keep as a template without a draft the person sees.
  assert.ok(
    !descendants(none).some((n) => n.tagName === "label" && n.textContent === "存为同类题答案"),
  );
  assert.ok(findButton(none, "保存").classList.contains("btn-primary"));
  assert.match(ui.card("question-7").textContent, /本机模型未运行，暂无建议/u);
  // A declaration never carries a suggestion.
  assert.ok(!/建议答案/u.test(ui.card("declaration-demo").textContent));
});
