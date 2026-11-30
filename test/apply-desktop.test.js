import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { temporaryRoot } from "./apply-fixtures.js";
import { createElectronApplySessions, hashResumeFile } from "../src/desktop/apply-sessions.js";
import { readLinkedInApplyButton } from "../src/desktop/apply-entry.js";
import { pageCall } from "../src/apply/page/page-call.js";
import { createApplyLogin } from "../src/desktop/apply-login.js";

function electronFake(options = {}) {
  const windows = [];
  const external = [];
  const commands = [];
  class Window extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.destroyed = false;
      this.visible = false;
      this.webContents = new EventEmitter();
      let attached = false;
      Object.assign(this.webContents, {
        setWindowOpenHandler: (fn) => {
          this.popup = fn;
        },
        isLoadingMainFrame: () => false,
        stop() {},
        getURL: () => this.url,
        executeJavaScript: async (script) => {
          if (script.includes("readApplicationPage")) return this.page;
          if (script.includes("pageSignals")) return { resultErrors: [] };
          return { ok: true };
        },
        debugger: {
          isAttached: () => attached,
          attach: () => {
            attached = true;
          },
          detach: () => {
            attached = false;
          },
          sendCommand: async (name, params) => {
            commands.push({ name, params });
            if (name === "Runtime.evaluate") return { result: { objectId: "fixture-file-input" } };
            if (name === "DOM.setFileInputFiles")
              this.page.fields[0].value = [path.basename(params.files[0])];
            return {};
          },
        },
      });
      windows.push(this);
    }
    async loadURL(url) {
      this.url = url;
    }
    show() {
      this.visible = true;
    }
    hide() {
      this.visible = false;
    }
    isVisible() {
      return Boolean(this.visible);
    }
    focus() {}
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
      this.emit("closed");
    }
  }
  const sessions = createElectronApplySessions({
    ...options,
    BrowserWindow: Window,
    session: {
      fromPartition: () => ({ setPermissionRequestHandler() {}, setPermissionCheckHandler() {} }),
    },
    shell: {
      openExternal: async (url) => {
        external.push(url);
      },
    },
  });
  return { sessions, windows, external, commands };
}

test("review26 preserves script timeout when navigation abandons the page promise", async () => {
  const h = electronFake({ scriptTimeoutMs: 20 });
  const driver = h.sessions.createDriver({ entryUrl: "https://company.example/apply" });
  h.windows[0].webContents.executeJavaScript = () => new Promise(() => {});
  await assert.rejects(driver.fill([]), /script_timeout/);
  await h.sessions.shutdown();
});

test("Electron apply windows secure hidden persistent sessions guard navigation redirects and popups", async () => {
  const h = electronFake();
  const driver = h.sessions.createDriver({ entryUrl: "https://company.example/apply" });
  const w = h.windows[0];
  assert.deepEqual(w.options.webPreferences, {
    partition: w.options.webPreferences.partition,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    backgroundThrottling: false,
  });
  assert.match(w.options.webPreferences.partition, /^persist:career-radar-apply-/u);
  assert.equal(w.options.show, false);
  for (const name of ["will-navigate", "will-redirect"]) {
    let prevented = false;
    w.webContents.emit(
      name,
      {
        preventDefault: () => {
          prevented = true;
        },
      },
      "https://unrelated.example/path",
    );
    assert.equal(prevented, true);
  }
  assert.deepEqual(w.popup({ url: "https://unrelated.example/popup" }), { action: "deny" });
  // Out of sight nothing opens the person's browser; their own shown window still does.
  assert.equal(h.external.length, 0);
  await driver.show();
  assert.equal(w.visible, true);
  assert.deepEqual(w.popup({ url: "https://unrelated.example/popup" }), { action: "deny" });
  assert.equal(h.external.length, 1);
  await driver.hide();
  assert.equal(w.visible, false);
  await h.sessions.shutdown();
});

test("Electron resume upload verifies bytes before CDP and filename after upload", async (t) => {
  const root = await temporaryRoot(t);
  const filename = path.join(root, "synthetic.txt");
  await writeFile(filename, "synthetic fixture");
  const h = electronFake();
  const driver = h.sessions.createDriver({ entryUrl: "https://company.example/apply" });
  const locator = { question: "Resume", type: "file", target: { by: "id", value: "resume" } };
  h.windows[0].page = { fields: [{ key: "resume", type: "file", value: [], locator }] };
  const resume = { path: filename, sha256: await hashResumeFile({ path: filename }) };
  assert.equal((await driver.upload(locator, resume)).ok, true);
  assert.deepEqual(h.commands.find((c) => c.name === "DOM.setFileInputFiles").params, {
    objectId: "fixture-file-input",
    files: [filename],
  });
  // The window's own debugger watches its network requests for waiting; it goes with the window.
  assert.ok(h.commands.some((c) => c.name === "Network.enable"));
  const count = h.commands.length;
  await writeFile(filename, "changed");
  assert.equal((await driver.upload(locator, resume)).reason, "resume_changed");
  assert.equal(h.commands.length, count);
  await h.sessions.shutdown();
  assert.equal(h.windows[0].webContents.debugger.isAttached(), false);
});

test("Electron submission window cannot close between click and outcome read", async () => {
  const h = electronFake();
  const driver = h.sessions.createDriver({ entryUrl: "https://company.example/apply" });
  const w = h.windows[0];
  w.page = { fields: [], errors: [] };
  await driver.click("submit", "Submit application");
  let prevented = false;
  w.emit("close", {
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  await driver.read();
  prevented = false;
  w.emit("close", {
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, false);
  await h.sessions.shutdown();
});

test("LinkedIn selector accepts aria labels, blocks Easy Apply and never clicks form submit", () => {
  let clicks = 0;
  const button = (text, { type = "button", aria = "", href = null } = {}) => ({
    innerText: text,
    tagName: "BUTTON",
    type,
    disabled: false,
    getClientRects: () => [1],
    closest: () => null,
    getAttribute: (name) => (name === "aria-label" ? aria : name === "href" ? href : null),
    click: () => {
      clicks++;
    },
  });
  const inspect = (buttons, click = false) =>
    vm.runInNewContext(pageCall(readLinkedInApplyButton, { click }), {
      document: { querySelectorAll: () => buttons },
      location: { href: "https://www.linkedin.com/jobs/view/1" },
      URL,
    });
  assert.equal(
    inspect([button("", { aria: "Easy Apply to Example" })], true).blocked,
    "easy_apply",
  );
  assert.equal(inspect([button("Apply", { type: "submit" })], true).blocked, "needs_adapter");
  assert.equal(clicks, 0);
  assert.equal(
    inspect([button("", { aria: "Apply to Example", href: "https://company.example/application" })])
      .url,
    "https://company.example/application",
  );
  assert.equal(inspect([button("Apply")], true).clicked, true);
  assert.equal(clicks, 1);
  // The top card and the sticky header repeat the same control; it counts once.
  const company = "https://company.example/apply";
  assert.equal(
    inspect([
      button("", { aria: "Apply to Example on company website", href: company }),
      button("Apply", { href: company }),
    ]).url,
    company,
  );
  assert.equal(inspect([button("申请"), button("申请")], true).clicked, true);
  assert.equal(clicks, 2);
  // Applicant counts and saved states are not apply controls.
  const crowded = inspect([
    button("100 位申请者"),
    button("Over 100 applicants"),
    button("保存"),
    button("Apply"),
  ]);
  assert.equal(crowded.blocked, "needs_adapter");
  assert.equal(crowded.seen, 1);
  assert.equal(inspect([button("100 位申请者")]).seen, 0);
  // Two different controls stay ambiguous and report what was seen.
  const two = inspect([
    button("Apply", { href: "https://one.example/a" }),
    button("Apply", { href: "https://two.example/b" }),
  ]);
  assert.equal(two.blocked, "needs_adapter");
  assert.equal(two.seen, 2);
  // "申请 · 去公司网站申请": a LinkedIn-hosted link that names the company site.
  const link = (href) => ({ ...button("申请", { aria: "去公司网站申请", href }), tagName: "A" });
  assert.equal(
    inspect([
      link("https://www.linkedin.com/redir/redirect?url=https%3A%2F%2Fcareers.example%2Fjob%2F7"),
    ]).url,
    "https://careers.example/job/7",
  );
  // A LinkedIn link without a named destination is followed by a click (navigation only).
  assert.equal(inspect([link("/jobs/view/externalApply/7")], true).clicked, true);
  assert.equal(clicks, 3);
  const closed = vm.runInNewContext(pageCall(readLinkedInApplyButton), {
    document: {
      querySelectorAll: () => [],
      body: { innerText: "No longer accepting applications" },
    },
    location: { href: "https://www.linkedin.com/jobs/view/1" },
    URL,
  });
  assert.equal(closed.blocked, "closed");
});

test("a LinkedIn job page without an apply control reads as closed only when it says so", () => {
  const read = (text, buttons = []) =>
    vm.runInNewContext(pageCall(readLinkedInApplyButton), {
      document: { querySelectorAll: () => buttons, body: { innerText: text } },
      location: { href: "https://www.linkedin.com/jobs/view/1" },
      URL,
    });
  for (const text of [
    "No longer accepting applications",
    "This job is no longer available",
    "The job posting is no longer available.",
    "This job has expired",
    "Applications are closed",
    "不再接受申请",
    "职位已关闭",
    "该公司已停止招聘",
    "职位已下线",
  ])
    assert.equal(read(`Senior Analyst\n${text}\nSimilar jobs`).blocked, "closed", text);
  // Any other page with no apply control stays "no apply button found".
  for (const text of ["Senior Analyst\nAbout the job", "Sign in to see who you already know"]) {
    const result = read(text);
    assert.equal(result.blocked, "needs_adapter", text);
    assert.equal(result.seen, 0);
  }
  // A visible apply control wins over closed-looking text elsewhere on the page.
  const apply = {
    innerText: "Apply",
    tagName: "A",
    getClientRects: () => [1],
    closest: () => null,
    getAttribute: (name) => (name === "href" ? "https://careers.example/job/7" : null),
  };
  assert.equal(
    read("Similar job: applications are closed", [apply]).url,
    "https://careers.example/job/7",
  );
});

test("the 自己去投 notice sits in the window title and the site cannot replace it", async () => {
  const h = electronFake();
  const driver = h.sessions.createDriver({
    id: "a",
    entryUrl: "https://jobs.example.test/apply",
    siteKey: "jobs.example.test",
  });
  const window = h.windows[0];
  window.setTitle = (title) => {
    window.title = title;
  };
  driver.notice("已帮你填 3 栏，其余请你自己填");
  assert.equal(window.title, "Career Radar — 已帮你填 3 栏，其余请你自己填");
  let prevented = false;
  window.emit("page-title-updated", { preventDefault: () => (prevented = true) }, "Site title");
  assert.equal(prevented, true);
  driver.notice(null);
  assert.equal(window.title, "Career Radar — Application");
  prevented = false;
  window.emit("page-title-updated", { preventDefault: () => (prevented = true) }, "Site title");
  assert.equal(prevented, false);
  await h.sessions.shutdown();
});

test("login later and email confirmation rotate queue without opening two windows", async () => {
  const queue = [
    { siteKey: "one", applicationIds: ["a"] },
    { siteKey: "two", applicationIds: ["b"] },
  ];
  let shown = 0;
  let max = 0;
  const completed = [];
  const manager = createApplyLogin({
    queue: () => queue,
    getApplication: (id) => ({ id }),
    save: async () => {},
    onComplete: async (ids) => completed.push(...ids),
    getDriver: async (app) => ({
      show: async () => {
        shown++;
        max = Math.max(max, shown);
      },
      close: async () => {
        shown--;
      },
      currentUrl: async () => "https://example.test/apply",
      read: async () =>
        app.id === "a"
          ? {
              humanRequired: true,
              emailConfirmation: true,
              blockers: { loginRequired: true },
              fields: [],
            }
          : { blockers: { loginRequired: false }, fields: [{}] },
    }),
  });
  await manager.openNext();
  assert.equal((await manager.action("one", { action: "done" })).ok, false);
  assert.equal(shown, 1);
  await manager.action("one", { action: "later", reason: "email_confirmation" });
  assert.equal(queue.at(-1).reason, "email_confirmation");
  assert.equal(max, 1);
  await manager.action("two", { action: "done" });
  assert.deepEqual(completed, ["b"]);
  assert.equal(shown, 0);
  await manager.action("one", { action: "open" });
  await manager.action("one", { action: "later" });
  assert.equal(shown, 0);
  assert.equal(queue[0].status, "deferred");
});

test("runtime sources contain no logging of page values, fill plans, or credentials", async () => {
  for (const name of [
    "src/apply/runner.js",
    "src/apply/choices.js",
    "src/desktop/apply-sessions.js",
    "src/desktop/apply-entry.js",
    "src/desktop/apply-login.js",
  ]) {
    const code = await readFile(name, "utf8");
    assert.doesNotMatch(code, /console\.|logger\.|process\.stdout/u);
  }
});

test("a resume whose receipt shows a few reads later counts as uploaded, and is chosen once", async (t) => {
  const root = await temporaryRoot(t);
  const filename = path.join(root, "synthetic.txt");
  await writeFile(filename, "synthetic fixture");
  const h = electronFake({ uploadReadbackMs: 1 });
  const driver = h.sessions.createDriver({
    entryUrl: "https://acme.wd3.myworkdayjobs.com/acme/apply",
  });
  const locator = { question: "Resume", type: "file", target: { by: "id", value: "resume" } };
  const w = h.windows[0];
  w.page = { fields: [{ key: "resume", type: "file", value: [], locator }] };
  // The site shows the receipt only on the third read after the file is chosen.
  let reads = 0;
  const read = w.webContents.executeJavaScript;
  w.webContents.executeJavaScript = async (script) => {
    if (
      script.includes("readApplicationPage") &&
      h.commands.some((c) => c.name === "DOM.setFileInputFiles")
    ) {
      reads++;
      return { fields: [{ ...w.page.fields[0], value: reads >= 3 ? w.page.fields[0].value : [] }] };
    }
    return read(script);
  };
  const resume = { path: filename, sha256: await hashResumeFile({ path: filename }) };
  assert.equal((await driver.upload(locator, resume)).ok, true);
  assert.equal(reads, 3);
  assert.equal(h.commands.filter((c) => c.name === "DOM.setFileInputFiles").length, 1);
  await h.sessions.shutdown();
});
