import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import vm from "node:vm";
import { createElectronApplySessions } from "../src/desktop/apply-sessions.js";
import { resolveLinkedInEntry } from "../src/desktop/apply-entry.js";
import { createApplyLogin, enqueueLogin, loginComplete } from "../src/desktop/apply-login.js";
import { createPageDOM } from "../src/apply/page/dom-runtime.js";
import { createPageLogic } from "../src/apply/page/platforms.js";

function harness(options = {}) {
  const windows = [];
  const external = [];
  class Window extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = new EventEmitter();
      this.page = { fields: [], errors: [], blockers: { loginRequired: false } };
      Object.assign(this.webContents, {
        setWindowOpenHandler: (callback) => {
          this.popup = callback;
        },
        isLoadingMainFrame: () => false,
        stop() {},
        getURL: () => this.url,
        executeJavaScript: async (code) => {
          if (code.includes("readApplicationPage")) return this.page;
          if (code.includes("pageSignals")) return { resultErrors: [] };
          return { ok: true };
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
      return Boolean(this.destroyed);
    }
    destroy() {
      this.destroyed = true;
      this.emit("closed");
    }
  }
  const sessions = createElectronApplySessions({
    BrowserWindow: Window,
    session: { fromPartition: () => ({}) },
    shell: {
      openExternal: async (url) => {
        external.push(url);
      },
    },
    ...options,
  });
  return { sessions, Window, windows, external };
}

function navigate(window, url, isMainFrame = true, type = "will-redirect") {
  let prevented = false;
  window.webContents.emit(
    type,
    {
      url,
      isMainFrame,
      preventDefault() {
        prevented = true;
      },
    },
    url,
    false,
    isMainFrame,
  );
  if (!prevented && isMainFrame) window.url = url;
  return prevented;
}

test("R30 #9 subframe redirects never open a system browser", async () => {
  const h = harness();
  h.sessions.createDriver({ entryUrl: "https://jobs.example/apply" });
  assert.equal(navigate(h.windows[0], "https://ads.example/sync", false), false);
  assert.deepEqual(h.external, []);
  assert.equal(navigate(h.windows[0], "https://other.example/apply"), true);
  // A hidden window opens nothing outside; the person's shown window opens their browser once.
  assert.equal(h.external.length, 0);
  h.windows[0].visible = true;
  assert.equal(navigate(h.windows[0], "https://other.example/apply"), true);
  assert.equal(h.external.length, 1);
  await h.sessions.shutdown();
});

test("R30 #9 LinkedIn never captures an iframe redirect as the application entry", async () => {
  const h = harness();
  class LinkedInWindow extends h.Window {
    async loadURL(url) {
      await super.loadURL(url);
      navigate(this, "https://ads.example/apply", false);
      this.webContents.executeJavaScript = async () => ({ blocked: "needs_adapter" });
    }
  }
  const result = await resolveLinkedInEntry({
    BrowserWindow: LinkedInWindow,
    policy: { partition: "test" },
    application: { entryUrl: "https://www.linkedin.com/jobs/view/1" },
    timeoutMs: 25,
  });
  assert.equal(result.blocked, "needs_adapter");
  assert.equal(result.url, undefined);
});

test("R30 #11 failed submit releases window close protection without another read", async () => {
  const h = harness();
  const driver = h.sessions.createDriver({ entryUrl: "https://jobs.example/apply" });
  const w = h.windows[0];
  w.webContents.executeJavaScript = async () => ({ ok: false, reason: "not_found" });
  assert.equal((await driver.click("submit", "Submit")).ok, false);
  let prevented = false;
  w.emit("close", {
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, false);
  await h.sessions.shutdown();
});

test("R30 #11 failed settle clears submit protection in finally", async () => {
  const h = harness({ loadTimeoutMs: 2 });
  const driver = h.sessions.createDriver({ entryUrl: "https://jobs.example/apply" });
  const w = h.windows[0];
  w.webContents.isLoadingMainFrame = () => true;
  await assert.rejects(driver.click("submit", "Submit"), /page_timeout/);
  let prevented = false;
  w.emit("close", {
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, false);
  await h.sessions.shutdown();
});

test("R30 #26 popups use a separate window and are denied during submission", async () => {
  const h = harness();
  const driver = h.sessions.createDriver({ entryUrl: "https://jobs.example/apply" });
  const w = h.windows[0];
  await driver.load("https://jobs.example/apply");
  assert.deepEqual(w.popup({ url: "https://jobs.example/help" }), { action: "deny" });
  assert.equal(w.url, "https://jobs.example/apply");
  assert.equal(h.windows.length, 2);
  assert.equal(h.windows[1].url, "https://jobs.example/help");
  await driver.click("submit", "Submit");
  w.popup({ url: "https://jobs.example/survey" });
  w.popup({ url: "https://outside.example/survey" });
  assert.equal(h.windows.length, 2);
  assert.deepEqual(h.external, []);
  assert.equal(w.url, "https://jobs.example/apply");
  await driver.read();
  await h.sessions.shutdown();
  assert.equal(
    h.windows.every((window) => window.destroyed),
    true,
  );
});

test("R30 #6 #26 approved Continue has submission popup and close protection", async () => {
  const h = harness();
  const driver = h.sessions.createDriver({ entryUrl: "https://jobs.example/apply" });
  const w = h.windows[0];
  await driver.click("next", "Continue", { submitting: true });
  let prevented = false;
  w.emit("close", {
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  w.popup({ url: "https://jobs.example/survey" });
  assert.equal(h.windows.length, 1);
  await driver.read();
  prevented = false;
  w.emit("close", {
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, false);
  await h.sessions.shutdown();
});

test("R30 #8 #14 external opens are capped per application and explicit run", async () => {
  const h = harness();
  const app = { id: "a", entryUrl: "https://jobs.example/apply" };
  const driver = h.sessions.createDriver(app);
  driver.beginRun(1);
  // The person's shown window (out of sight nothing opens outside at all).
  h.windows[0].visible = true;
  navigate(h.windows[0], "https://one.example/apply");
  navigate(h.windows[0], "https://two.example/apply");
  await driver.close();
  const next = h.sessions.createDriver(app);
  next.beginRun(1);
  h.windows[1].visible = true;
  navigate(h.windows[1], "https://three.example/apply");
  assert.equal(h.external.length, 1);
  next.beginRun(2);
  navigate(h.windows[1], "https://four.example/apply");
  assert.equal(h.external.length, 2);
  await h.sessions.shutdown();
});

test("R30 #27 only login user actions learn SSO hosts and confirmed hosts survive drivers", async () => {
  const h = harness();
  const app = { id: "a", siteKey: "jobs.example", entryUrl: "https://jobs.example/apply" };
  const driver = h.sessions.createDriver(app);
  const w = h.windows[0];
  await driver.show();
  assert.equal(navigate(w, "https://visible-only.example/sso/start"), true);
  await driver.show({ login: true });
  assert.equal(navigate(w, "https://script-only.example/sso/start"), true);
  w.webContents.emit("before-mouse-event", {}, { type: "mouseDown" });
  assert.equal(navigate(w, "https://idp.example/sso/start", true, "will-navigate"), false);
  assert.deepEqual(driver.getLoginHosts(), []);
  navigate(w, app.entryUrl);
  assert.deepEqual(driver.getLoginHosts(), ["idp.example"]);
  await driver.close();
  const next = h.sessions.createDriver(app);
  assert.equal(navigate(h.windows[1], "https://idp.example/sso/start"), false);
  const other = h.sessions.createDriver({
    id: "b",
    siteKey: "other.example",
    entryUrl: "https://other.example/apply",
  });
  assert.equal(navigate(h.windows[2], "https://idp.example/sso/start"), true);
  await next.close();
  await other.close();
  const restarted = harness();
  restarted.sessions.createDriver({ ...app, loginHosts: ["idp.example"] });
  assert.equal(navigate(restarted.windows[0], "https://idp.example/sso/start"), false);
  await restarted.sessions.shutdown();
});

test("R30 #15 #27 existing hidden siblings receive newly confirmed same-site SSO hosts", async () => {
  const h = harness();
  const application = {
    id: "login",
    siteKey: "jobs.example",
    entryUrl: "https://jobs.example/apply",
  };
  const login = h.sessions.createDriver(application);
  h.sessions.createDriver({ ...application, id: "sibling" });
  h.sessions.createDriver({
    id: "unrelated",
    siteKey: "other.example",
    entryUrl: "https://other.example/apply",
  });
  await login.show({ login: true });
  h.windows[0].webContents.emit("before-mouse-event", {}, { type: "mouseDown" });
  assert.equal(
    navigate(h.windows[0], "https://idp.example/sso/start", true, "will-navigate"),
    false,
  );
  navigate(h.windows[0], application.entryUrl);
  assert.deepEqual(login.getLoginHosts(), ["idp.example"]);
  assert.equal(navigate(h.windows[1], "https://idp.example/sso/start"), false);
  assert.equal(navigate(h.windows[2], "https://idp.example/sso/start"), true);
  await h.sessions.shutdown();
});

function loginHarness() {
  const queue = [];
  const drivers = new Map();
  const completed = [];
  const manager = createApplyLogin({
    queue: () => queue,
    save: async () => {},
    getApplication: (id) => ({ id }),
    onComplete: async (ids) => {
      completed.push(...ids);
    },
    getDriver: async (app) => {
      const driver = {
        page: { blockers: { loginRequired: false }, fields: [{}] },
        show: async (options) => {
          driver.shown = options;
        },
        close: async () => {
          driver.closed = true;
        },
        read: async () => driver.page,
        currentUrl: async () => "https://jobs.example/apply",
      };
      drivers.set(app.id, driver);
      return driver;
    },
  });
  const add = (id) =>
    enqueueLogin(queue, { id, siteKey: id, entryUrl: `https://${id}.example/apply` });
  return { queue, drivers, completed, manager, add };
}

test("R30 #20 automatic login detection leaves OTP email and challenge pages open", async () => {
  const h = loginHarness();
  h.add("a");
  await h.manager.openNext();
  const driver = h.drivers.get("a");
  assert.deepEqual(driver.shown, { login: true });
  for (const page of [
    {
      humanRequired: true,
      emailConfirmation: true,
      blockers: { loginRequired: false },
      fields: [{}],
    },
    { blockers: { loginRequired: false, captcha: true }, fields: [{}] },
  ]) {
    driver.page = page;
    assert.equal((await h.manager.detect("a")).ok, false);
    assert.equal(driver.closed, undefined);
    assert.equal(h.queue[0].status, "open");
  }
  driver.page = { blockers: { loginRequired: false }, fields: [{}] };
  assert.equal((await h.manager.detect("a")).ok, true);
  assert.equal(driver.closed, true);
  assert.deepEqual(h.completed, ["a"]);
});

test("R30 #12 scoped login cancellation preserves unrelated active login", async () => {
  const h = loginHarness();
  h.add("a");
  h.add("b");
  await h.manager.openNext();
  const first = h.drivers.get("a");
  h.queue.splice(1, 1);
  h.queue[0] = { ...h.queue[0] };
  await h.manager.closeIfRemoved();
  assert.equal(first.closed, undefined);
  assert.equal(h.manager.ownsDriver(first), true);
  h.queue.splice(0, 1);
  await h.manager.closeIfRemoved();
  assert.equal(first.closed, true);
});

test("R30 #22 newly pending logins precede deferred sites", async () => {
  const h = loginHarness();
  h.add("a");
  await h.manager.openNext();
  await h.manager.action("a", { action: "later" });
  h.add("b");
  await h.manager.openNext();
  assert.equal(h.queue[0].siteKey, "b");
  assert.equal(h.drivers.get("b").shown.login, true);
  assert.equal(h.drivers.get("a").closed, true);
  await h.manager.close();
});

function challengePage(specs, instructions = "") {
  const realm = {
    location: { hostname: "jobs.example", href: "https://jobs.example/apply" },
    getComputedStyle: () => ({ visibility: "visible", display: "block" }),
  };
  const doc = {
    nodeType: 9,
    defaultView: realm,
    body: { innerText: "Application" },
    title: "Apply",
  };
  const nodes = specs.map((spec) => ({
    tagName: spec.tag ?? "DIV",
    ownerDocument: doc,
    contentDocument: null,
    getAttribute: (name) => spec[name] ?? null,
    closest: (selector) => (selector.includes("grecaptcha-badge") && spec.badge ? {} : null),
    matches: () => false,
    getClientRects: () =>
      spec.hidden ? [] : [{ width: spec.width ?? 300, height: spec.height ?? 75 }],
    getBoundingClientRect: () => ({ width: spec.width ?? 300, height: spec.height ?? 75 }),
  }));
  doc.querySelectorAll = (selector) => {
    if (instructions && selector.includes('[role="main"]'))
      return [
        {
          innerText: instructions,
          ownerDocument: doc,
          closest: () => null,
          getClientRects: () => [{}],
        },
      ];
    if (selector === "*") return nodes;
    if (selector === "iframe") return nodes.filter((node) => node.tagName === "IFRAME");
    if (selector.includes(".g-recaptcha")) return nodes.filter((node) => node.tagName !== "IFRAME");
    return [];
  };
  return vm.runInNewContext(
    `(${createPageDOM.toString()})((${createPageLogic.toString()})()).collect().snapshot`,
    { document: doc, window: realm, URL },
  );
}

test("R30 #6 page snapshot includes bounded visible application instructions beyond document title", () => {
  const page = challengePage(
    [],
    "Please review the application before continuing. " + "x".repeat(6000),
  );
  assert.equal(page.title, "Apply");
  assert.match(page.mainText, /^Please review the application before continuing\./u);
  assert.ok(page.mainText.length <= 2000);
});

test("R30 #10 #16 passive captcha badges and invisible widgets do not block forms or login", () => {
  for (const specs of [
    [
      {
        tag: "IFRAME",
        src: "https://www.google.com/recaptcha/api2/anchor?size=invisible",
        badge: true,
      },
      { tag: "TEXTAREA", name: "g-recaptcha-response", hidden: true },
    ],
    [
      { class: "cf-turnstile", "data-size": "invisible", hidden: true },
      { tag: "IFRAME", src: "https://challenges.cloudflare.com/turnstile/invisible", hidden: true },
    ],
    [
      { class: "cf-turnstile" },
      { tag: "IFRAME", src: "https://challenges.cloudflare.com/turnstile/invisible", hidden: true },
    ],
    [{ tag: "BUTTON", class: "g-recaptcha", "data-action": "submit" }],
  ]) {
    const page = challengePage(specs);
    assert.equal(page.blockers.captcha, false);
    assert.equal(page.blockers.unsupportedFrames, 0);
    assert.equal(loginComplete(page, "https://jobs.example/apply"), true);
  }
});

test("R30 #10 #16 visible actionable challenges remain blockers after passive markers are ignored", () => {
  for (const specs of [
    [
      {
        tag: "IFRAME",
        src: "https://www.google.com/recaptcha/api2/bframe",
        title: "recaptcha challenge",
      },
    ],
    [{ class: "g-recaptcha", "data-size": "normal" }],
    [
      {
        tag: "IFRAME",
        src: "https://challenges.cloudflare.com/turnstile/normal",
        title: "Widget containing a Cloudflare security challenge",
      },
    ],
  ]) {
    const page = challengePage(specs);
    assert.equal(page.blockers.captcha, true);
    assert.equal(loginComplete(page, "https://jobs.example/apply"), false);
  }
});

test("an entry link the site's server forwards elsewhere is followed in the window; later jumps are not", async () => {
  const h = harness();
  const driver = h.sessions.createDriver({ entryUrl: "https://ars2.equest.com/?response_id=1" });
  const w = h.windows[0];
  let redirected;
  w.loadURL = async (url) => {
    w.url = url;
    redirected = navigate(w, "https://eyglobal.yello.co/jobs/1");
  };
  await driver.load("https://ars2.equest.com/?response_id=1");
  assert.equal(redirected, false);
  assert.equal(w.url, "https://eyglobal.yello.co/jobs/1");
  assert.deepEqual(h.external, []);
  // Outside the program's own entry load or press, a jump to an unknown site stays blocked,
  // and out of sight it opens nothing outside.
  assert.equal(navigate(w, "https://tracker.example/next"), true);
  assert.deepEqual(h.external, []);
  assert.deepEqual(driver.route(), ["ars2.equest.com", "eyglobal.yello.co"]);
  await h.sessions.shutdown();
});

test("Workday's maintenance page is recognised while the entry loads, not opened outside", async () => {
  const h = harness();
  const entry = "https://acme.wd3.myworkdayjobs.com/acme/job/SG/Intern_JR1/apply";
  const driver = h.sessions.createDriver({ entryUrl: entry });
  const w = h.windows[0];
  w.loadURL = async (url) => {
    w.url = url;
    if (navigate(w, "https://wd3.myworkday.com/wday/drs/outage?t=acme&s=acme"))
      throw new Error("ERR_FAILED (-2) loading");
  };
  await assert.rejects(driver.load(entry), { message: "site_outage" });
  assert.deepEqual(h.external, []);
  await h.sessions.shutdown();
});

test("Workday's signed-in header counts as signed in, in Chinese and English, and Sign In does not", async () => {
  const { pageSignals } = await import("../src/desktop/apply-sessions.js");
  const signals = ({ text = "", controls = [], ids = [] }) => {
    const element = (value) => ({ innerText: value, getClientRects: () => [1] });
    const document = {
      body: { innerText: text },
      querySelector: (selector) =>
        ids.some((id) => selector.includes(`"${id}"`)) ? element("") : null,
      querySelectorAll: (selector) => (selector.includes("button") ? controls.map(element) : []),
    };
    return vm.runInNewContext(`(${pageSignals.toString()})()`, { document });
  };
  const signedIn = { controls: ["简体中文", "设置", "ada@example.com", "Home", "候选人主页"] };
  assert.equal(signals(signedIn).accountMarker, true);
  assert.equal(
    signals({ controls: ["Settings", "Candidate Home", "Search for Jobs"] }).accountMarker,
    true,
  );
  assert.equal(
    signals({ controls: ["拒绝", "接受 Cookie", "登录", "Home", "搜索职务"] }).accountMarker,
    false,
  );
  // An email shown next to a Sign In button is not a signed-in account.
  assert.equal(signals({ controls: ["Sign In", "ada@example.com"] }).accountMarker, false);
  assert.equal(signals({ controls: ["设置"], ids: ["utilityButtonSignIn"] }).accountMarker, false);
  assert.equal(signals({ ids: ["accountSettingsButton"] }).accountMarker, true);
});

test("a site's session sign-in cookie is kept across a restart; lasting and removed cookies are left alone", async () => {
  const { keepSessionCookies, KEEP_SIGN_IN_DAYS } = await import(
    "../src/desktop/apply-sessions.js"
  );
  const cookies = new EventEmitter();
  const set = [];
  cookies.set = async (details) => set.push(details);
  keepSessionCookies(cookies, () => 1_000_000_000_000);
  const base = { path: "/", secure: true, httpOnly: true, sameSite: "no_restriction" };
  cookies.emit(
    "changed",
    {},
    {
      ...base,
      name: "wd-session",
      value: "v",
      domain: ".ocbc.wd102.myworkdayjobs.com",
      session: true,
    },
    "explicit",
    false,
  );
  cookies.emit(
    "changed",
    {},
    {
      ...base,
      name: "__Host-x",
      value: "v",
      domain: "ocbc.wd102.myworkdayjobs.com",
      hostOnly: true,
      session: true,
    },
    "explicit",
    false,
  );
  cookies.emit(
    "changed",
    {},
    { ...base, name: "kept", value: "v", domain: ".a.example", session: false, expirationDate: 5 },
    "explicit",
    false,
  );
  cookies.emit(
    "changed",
    {},
    { ...base, name: "gone", value: "v", domain: ".a.example", session: true },
    "expired",
    true,
  );
  assert.equal(set.length, 2);
  assert.deepEqual(set[0], {
    url: "https://ocbc.wd102.myworkdayjobs.com/",
    name: "wd-session",
    value: "v",
    path: "/",
    secure: true,
    httpOnly: true,
    sameSite: "no_restriction",
    domain: ".ocbc.wd102.myworkdayjobs.com",
    expirationDate: 1_000_000_000 + KEEP_SIGN_IN_DAYS * 86400,
  });
  assert.equal("domain" in set[1], false);
  // Electron's test double has no cookie store: nothing breaks.
  keepSessionCookies(undefined);
});

// Hiding a window that never was on the screen stops Chromium painting its page; a page drawn
// by its own scripts (SmartRecruiters, Yello) then answered no script at all (11-23 trial).
test("a window never shown is left as it is when the program hides it; a shown one is hidden", async () => {
  const h = harness();
  const driver = h.sessions.createDriver({ entryUrl: "https://jobs.example/apply" });
  const w = h.windows[0];
  let hides = 0;
  const hide = w.hide.bind(w);
  w.hide = () => {
    hides++;
    hide();
  };
  await driver.hide();
  assert.equal(hides, 0, "a never-shown window is not hidden again");
  w.visible = true;
  await driver.hide();
  assert.equal(hides, 1, "a window on the screen is hidden");
  assert.equal(w.visible, false);
  await h.sessions.shutdown();
});
