// Which windows come on the screen. Pages the program uses itself (entry, reading, filling,
// search, connection checks) stay out of sight; a window is shown only when the person must act
// in it (a sign-in, a verification, a field they fill by hand), one at a time, and goes when
// they are done. Fake Electron windows and synthetic pages; no site, no model.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createElectronApplySessions } from "../src/desktop/apply-sessions.js";
import { resolveLinkedInEntry } from "../src/desktop/apply-entry.js";
import { createElectronSourceSessionController } from "../src/desktop/source-sessions.js";
import { attachLoginHealth } from "../src/desktop/login-health.js";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { getSourceById } from "../src/sources/catalog.js";
import { agentRunner, fakeSite, scriptedAgent, text, fieldNo } from "./apply-agent-harness.js";
import { field, AT } from "./apply-fixtures.js";

const tick = () => new Promise((resolve) => setImmediate(resolve));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await wait(20);
  }
  return false;
}

// A BrowserWindow that keeps Electron's rule: shown at creation unless show is false.
function fakeElectron() {
  const windows = [];
  class Window extends EventEmitter {
    constructor(options = {}) {
      super();
      this.options = options;
      this.visible = options.show !== false;
      this.shows = 0;
      this.focuses = 0;
      this.destroyed = false;
      this.url = "";
      this.webContents = new EventEmitter();
      Object.assign(this.webContents, {
        setWindowOpenHandler: (fn) => {
          this.openHandler = fn;
        },
        isLoadingMainFrame: () => false,
        stop() {},
        getURL: () => this.url,
        executeJavaScript: async () => this.script?.() ?? { ok: true },
      });
      windows.push(this);
    }
    async loadURL(url) {
      this.url = url;
    }
    show() {
      this.visible = true;
      this.shows++;
    }
    showInactive() {
      this.show();
    }
    hide() {
      this.visible = false;
    }
    focus() {
      this.focuses++;
    }
    isVisible() {
      return this.visible;
    }
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
      this.emit("closed");
    }
    close() {
      this.destroy();
    }
  }
  const visible = () => windows.filter((w) => !w.destroyed && w.visible);
  return { Window, windows, visible };
}

function applySessions(electron, options = {}) {
  return createElectronApplySessions({
    BrowserWindow: electron.Window,
    session: {
      fromPartition: () => ({ setPermissionRequestHandler() {}, setPermissionCheckHandler() {} }),
    },
    shell: { openExternal: async () => {} },
    ...options,
  });
}

// ---- The desktop layer ---------------------------------------------------------------------
test("an application window is made hidden, and a popup it opens while hidden stays hidden", async () => {
  const e = fakeElectron();
  const sessions = applySessions(e);
  const driver = sessions.createDriver({ entryUrl: "https://company.example/apply" });
  const w = e.windows[0];
  assert.equal(w.options.show, false);
  assert.equal(w.options.webPreferences.backgroundThrottling, false);
  assert.ok(w.options.width >= 1000 && w.options.height >= 700, "a real viewport size");
  await driver.load("https://company.example/apply");
  // The site opens a help page while the program reads: no window comes up.
  assert.deepEqual(w.openHandler({ url: "https://company.example/help" }), { action: "deny" });
  assert.equal(e.windows[1].options.show, false);
  assert.deepEqual(e.visible(), []);
  // The person works in the window (去填写): it shows, and a popup they open there shows too.
  await driver.show();
  assert.deepEqual(e.visible(), [w]);
  w.openHandler({ url: "https://company.example/help-2" });
  assert.equal(e.windows[2].options.show, true);
  // Done there: the window and its popups go out of sight together.
  await driver.hide();
  assert.deepEqual(e.visible(), []);
  await sessions.shutdown();
});

test("test and measuring runs never put an application window on the screen", async () => {
  const e = fakeElectron();
  const sessions = applySessions(e, { hidden: true });
  const driver = sessions.createDriver({ entryUrl: "https://company.example/apply" });
  await driver.show({ login: true });
  assert.equal(driver.shown, true, "the run still records that the person would see it");
  e.windows[0].openHandler({ url: "https://company.example/help" });
  assert.deepEqual(e.visible(), []);
  await sessions.shutdown();
});

test("the LinkedIn entry is read in a hidden window of desktop size, closed afterwards", async () => {
  const e = fakeElectron();
  const BrowserWindow = class extends e.Window {
    constructor(options) {
      super(options);
      this.script = () => ({ url: "https://careers.example.com/apply/1" });
    }
  };
  const result = await resolveLinkedInEntry({
    BrowserWindow,
    policy: { partition: "persist:test" },
    application: { entryUrl: "https://www.linkedin.com/jobs/view/123/" },
    settleMs: 1,
  });
  assert.equal(result.url, "https://careers.example.com/apply/1");
  const [w] = e.windows;
  assert.equal(w.options.show, false);
  assert.ok(w.options.width >= 1000);
  assert.equal(w.shows, 0);
  assert.equal(w.destroyed, true);
});

function sourceController(e, { authentication = "signed_in", ...options } = {}) {
  let records = {};
  const capability = { authentication, extraction: "ready", reason: null };
  return createElectronSourceSessionController({
    BrowserWindow: e.Window,
    session: { fromPartition: () => ({ async clearStorageData() {} }) },
    shell: { openExternal: async () => {} },
    metadataRepository: {
      load: async () => structuredClone(records),
      save: async (next) => {
        records = structuredClone(next);
      },
    },
    adapterRegistry: {
      get: () => ({
        id: "fake",
        probe: async () => ({ ...capability, resultCount: 1 }),
        discover: async ({ task }) => ({
          jobs: [],
          scan: { pagesRead: 1, complete: true, stopReason: "last_page", taskId: task.id },
          capability,
        }),
      }),
    },
    ...options,
  });
}
const searchTask = {
  id: "t1",
  sourceId: "sg-linkedin",
  searchUrl: "https://www.linkedin.com/jobs/",
};

test("a search and a connection check read in a hidden window; nothing comes up", async () => {
  const e = fakeElectron();
  const controller = sourceController(e);
  const result = await controller.discover([searchTask]);
  assert.deepEqual(result.completedTaskIds, ["t1"]);
  assert.equal(e.windows.length, 1);
  assert.equal(e.windows[0].options.show, false);
  assert.equal(e.windows[0].shows, 0);
  await controller.probe("sg-linkedin");
  assert.equal(e.windows.length, 1, "the same window is used again");
  assert.deepEqual(e.visible(), []);
  // A page the hidden window opens for itself stays hidden too.
  const popup = e.windows[0].openHandler({ url: "https://www.linkedin.com/help" });
  assert.equal(popup.action, "allow");
  assert.equal(popup.overrideBrowserWindowOptions.show, false);
  controller.shutdown();
});

test("a site that wants a sign-in during a search shows its one window; signing in is shown", async () => {
  const e = fakeElectron();
  const controller = sourceController(e, { authentication: "signed_out" });
  await controller.discover([searchTask]);
  assert.equal(e.windows.length, 1);
  assert.deepEqual(e.visible(), [e.windows[0]]);
  assert.equal(e.windows[0].shows, 1);
  // The person's own sign-in uses the same window, brought to the front.
  await controller.connect(getSourceById("sg-linkedin"));
  assert.equal(e.windows.length, 1);
  assert.deepEqual(e.visible(), [e.windows[0]]);
  // A sign-in popup of the window the person works in is shown.
  const popup = e.windows[0].openHandler({ url: "https://www.linkedin.com/checkpoint" });
  assert.equal(popup.overrideBrowserWindowOptions.show, true);
  controller.shutdown();
});

test("a fresh sign-in window is shown; with hidden set (test runs) nothing ever is", async () => {
  const shown = fakeElectron();
  const a = sourceController(shown);
  await a.connect(getSourceById("sg-linkedin"));
  assert.equal(shown.windows[0].options.show, true);
  a.shutdown();
  const quiet = fakeElectron();
  const b = sourceController(quiet, { authentication: "signed_out", hidden: true });
  await b.connect(getSourceById("sg-linkedin"));
  await b.discover([searchTask]);
  await b.open(getSourceById("sg-linkedin"), "https://www.linkedin.com/jobs/");
  assert.equal(quiet.windows[0].options.show, false);
  assert.equal(quiet.windows[0].shows, 0);
  assert.deepEqual(quiet.visible(), []);
  b.shutdown();
});

test("a load failure in a hidden reading window is recorded without a dialog", async () => {
  for (const visible of [false, true]) {
    const window = new EventEmitter();
    window.webContents = new EventEmitter();
    window.webContents.getURL = () => "https://www.linkedin.com/jobs/";
    window.isDestroyed = () => false;
    window.isVisible = () => visible;
    const failures = [];
    const dialogs = [];
    attachLoginHealth({
      window,
      source: { id: "sg-linkedin", name: "LinkedIn", evidenceUrl: "https://www.linkedin.com/" },
      onFailure: async (value) => failures.push(value),
      recover: async () => {},
      schedule: () => 0,
      cancel: () => {},
      dialog: {
        showMessageBox: async () => {
          dialogs.push(true);
          return { response: 2 };
        },
      },
    });
    window.webContents.emit("did-fail-load", {}, -105, "ERR_NAME_NOT_RESOLVED", "x", true);
    await tick();
    await tick();
    assert.equal(failures.length, 1);
    assert.equal(dialogs.length, visible ? 1 : 0, `visible=${visible}`);
  }
});

// ---- The runner: when the program asks for a window -----------------------------------------
test("an application filled to its approval point never shows its window", async (t) => {
  const pages = [{ step: "Details", nav: "submit", fields: [text("name", "Full name")] }];
  const model = scriptedAgent(async ({ call }) => {
    const page = await call("read_page");
    const listing = await call("query_memory", { query: "full name" });
    const ref = /^(f_[a-p]{10}) · saved fact full_name/mu.exec(listing)?.[1];
    await call("fill", { field: fieldNo(page, "Full name"), ref });
    await call("finish", { summary: "filled" });
  });
  const h = await agentRunner({ pages, model });
  t.after(() => h.runner.shutdown?.());
  const app = await h.start("a1", "Harbour Clinic");
  assert.equal(app.state, "ready_for_approval");
  assert.equal(h.driver.events.filter(([kind]) => kind === "show").length, 0);
});

test("去填写 uses one window: the next field is framed in it, and another application's is hidden", async (t) => {
  const pages = [
    {
      step: "A",
      nav: "submit",
      fields: [
        text("uni", "University", { type: "combobox", searchable: true }),
        text("city", "City of study", { type: "combobox", searchable: true }),
      ],
    },
  ];
  const sites = {};
  const marks = {};
  const created = [];
  const siteFor = (id) => {
    if (sites[id]) return sites[id];
    const site = fakeSite(pages);
    marks[id] = [];
    site.mark = async (locator) => marks[id].push(locator?.key ?? null);
    created.push(id);
    return (sites[id] = site);
  };
  const finishing = scriptedAgent(async ({ call }) => {
    await call("read_page");
    await call("finish", { summary: "nothing to do" });
  });
  const h = await agentRunner({
    pages,
    model: finishing,
    driverFactory: async (app) => siteFor(app.id),
    handPollMs: 10,
    handStableMs: 30,
    undoMs: 60,
  });
  t.after(() => h.runner.shutdown?.());
  await h.start("a1", "Harbour Clinic");
  await h.start("a2", "Riverside Library");
  const shows = (id) => sites[id].events.filter(([kind]) => kind === "show").length;
  const hides = (id) => sites[id].events.filter(([kind]) => kind === "hide").length;
  // Filling both applications showed nothing.
  assert.equal(shows("a1") + shows("a2"), 0);
  const review = async (id) =>
    (await h.runner.state()).todo.find((i) => i.type === "review" && i.applicationId === id);
  const rowOf = async (id, question) =>
    (await review(id)).rows.find((r) => r.question === question);
  await h.runner.handFill("a1", (await rowOf("a1", "University")).key);
  assert.equal(shows("a1"), 1);
  assert.equal(marks.a1.at(-1), "uni");
  // Filled in the window: ticked off, and the frame moves to the next field in the same window.
  sites.a1.fields().find((f) => f.key === "uni").value = "National University of Singapore";
  assert.ok(await until(async () => marks.a1.at(-1) === "city"));
  assert.equal(shows("a1"), 1, "the window is not brought up a second time");
  assert.equal(created.filter((id) => id === "a1").length, 1, "no second window");
  // 去填写 on another application: the first window is hidden, so one is on screen at a time.
  const hiddenBefore = hides("a1");
  await h.runner.handFill("a2", (await rowOf("a2", "University")).key);
  assert.equal(shows("a2"), 1);
  assert.ok(hides("a1") > hiddenBefore);
  assert.equal(marks.a1.at(-1), null, "the frame on the first page is taken away");
});

test("sign-in shows one window at a time, only after the person starts the batch", async (t) => {
  let saved = initialApplyState();
  const shows = [];
  const drivers = [];
  const runner = createApplyRunner({
    repository: {
      load: async () => structuredClone(saved),
      update: async (fn) => {
        saved = await fn(structuredClone(saved));
        return structuredClone(saved);
      },
    },
    hashResume: async () => "a".repeat(64),
    now: () => AT,
    driverFactory: async (application) => {
      let closed = false;
      const driver = {
        id: application.id,
        visible: false,
        isClosed: () => closed,
        load: async () => {},
        read: async () => ({
          url: application.entryUrl,
          title: "Application",
          step: "details",
          supported: true,
          fields: [field("Your favourite colour?", { key: "q", value: "", locator: { key: "q" } })],
          blockers: { loginRequired: true },
          navigation: {},
          entries: [],
          errors: [],
        }),
        fill: async () => [],
        click: async () => ({ ok: false }),
        show: async (options) => {
          driver.visible = true;
          shows.push([application.id, options?.login === true]);
        },
        hide: async () => {
          driver.visible = false;
        },
        close: async () => {
          closed = true;
          driver.visible = false;
        },
        currentUrl: async () => application.entryUrl,
      };
      drivers.push(driver);
      return driver;
    },
  });
  t.after(() => runner.shutdown());
  await runner.setResume({ path: "synthetic.pdf", filename: "synthetic.pdf" });
  await runner.queue([
    { id: "first", org: "Synthetic", entryUrl: "https://one.example.test/apply/first" },
    { id: "second", org: "Synthetic", entryUrl: "https://two.example.test/apply/second" },
  ]);
  await runner.run();
  await runner.waitIdle();
  // Preparation reads each page out of sight and lists the sign-ins; no window yet.
  assert.deepEqual(shows, []);
  assert.equal(drivers.filter((d) => d.visible).length, 0);
  await runner.startLogins();
  await runner.waitIdle();
  assert.equal(shows.length, 1);
  assert.equal(shows[0][1], true, "shown as a sign-in window");
  assert.equal(drivers.filter((d) => d.visible).length, 1);
});
