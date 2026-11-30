import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { EventEmitter } from "node:events";
import { classifyCookieChoice, WORKDAY_NEXT_IDS } from "../src/apply/page/platforms.js";
import {
  createNetworkTracker,
  settlePage,
  pageChange,
  typeWithKeys,
} from "../src/desktop/page-settle.js";
import { createElectronApplySessions } from "../src/desktop/apply-sessions.js";

const saved = (name) =>
  readFile(
    new URL(`../agent-notes/model-choice/spike-page-choice/pages/${name}.json`, import.meta.url),
  )
    .then((text) => JSON.parse(text))
    .catch(() => null);

test("cookie choices: only reject or necessary-only is a decline, on the saved real pages too", async () => {
  // Captions as they appear on the saved public pages (EY Yello, OCBC's Workday job page).
  const ey = await saved("ey-yello-job");
  const ocbc = await saved("ocbc-job");
  const captions = (page) => (page?.controls ?? []).map((c) => c.text);
  if (ey) {
    assert.ok(captions(ey).includes("Accept Necessary Cookies Only"));
    assert.ok(captions(ey).includes("Accept All"));
  }
  if (ocbc) {
    assert.ok(captions(ocbc).includes("拒绝"));
    assert.ok(captions(ocbc).includes("接受 Cookie"));
  }
  for (const [text, kind] of [
    ["Accept Necessary Cookies Only", "decline"],
    ["Accept All", "accept"],
    ["Cookie Preferences", "settings"],
    ["拒绝", "decline"],
    ["接受 Cookie", "accept"],
    ["Reject all", "decline"],
    ["Reject All Cookies", "decline"],
    ["Decline", "decline"],
    ["Necessary only", "decline"],
    ["Only essential", "decline"],
    ["Use necessary cookies only", "decline"],
    ["仅必要", "decline"],
    ["只接受必要的 Cookie", "decline"],
    ["拒绝所有", "decline"],
    ["Allow all cookies", "accept"],
    ["全部接受", "accept"],
    ["Cookies Settings", "settings"],
    ["Manage preferences", "settings"],
  ])
    assert.equal(classifyCookieChoice(text), kind, text);
  // Words that are not cookie choices, or that mix "all" with accepting, are never a decline.
  for (const text of ["Apply", "Sign in", "Close", "Accept all necessary cookies", "Submit"])
    assert.notEqual(classifyCookieChoice(text), "decline", text);
  for (const text of captions(ey).concat(captions(ocbc)))
    if (/accept all|接受 cookie/iu.test(text))
      assert.notEqual(classifyCookieChoice(text), "decline");
});

test("Workday's step button ids are known", () => {
  assert.deepEqual(WORKDAY_NEXT_IDS, ["bottom-navigation-next-button", "pageFooterNextButton"]);
});

function clock() {
  let time = 0;
  return {
    now: () => time,
    delay: async (ms) => {
      time += ms;
    },
  };
}

test("waiting ends when the page is quiet and no request is in flight, never before", async () => {
  let time = 0;
  const now = () => time;
  const network = createNetworkTracker(now);
  network.onMessage("Network.requestWillBeSent", { requestId: "job", type: "XHR" });
  // A WebSocket never holds the wait.
  network.onMessage("Network.requestWillBeSent", { requestId: "live", type: "WebSocket" });
  // The request answers at 400 ms and the page then draws its button.
  let drawnAt = null;
  const delay = async (ms) => {
    time += ms;
    if (time >= 400 && drawnAt === null) {
      network.onMessage("Network.loadingFinished", { requestId: "job" });
      drawnAt = time;
    }
  };
  const probe = async () => ({
    idle: drawnAt === null ? 500 : time - drawnAt,
    ready: "complete",
    url: "https://x.test/",
    n: drawnAt === null ? 0 : 1,
    doc: 1,
  });
  const result = await settlePage({ probe, network, now, delay, capMs: 3000 });
  assert.equal(result.why, "quiet");
  assert.ok(result.ms >= 480, String(result.ms));
  assert.equal(result.probe.n, 1);
});

test("waiting is bounded on a page that never goes quiet, and a broken probe ends it", async () => {
  const c = clock();
  const busy = await settlePage({
    probe: async () => ({ idle: 0, ready: "complete", url: "u", n: 1, doc: 1 }),
    now: c.now,
    delay: c.delay,
    capMs: 800,
  });
  assert.equal(busy.why, "cap");
  assert.ok(busy.ms >= 800 && busy.ms < 900);
  const loading = await settlePage({
    probe: async () => ({ idle: 999, ready: "loading", url: "u", n: 1, doc: 1 }),
    now: c.now,
    delay: c.delay,
    capMs: 800,
  });
  // A document still loading gets 3 s, then the page is read anyway.
  assert.equal(loading.why, "cap");
  assert.ok(loading.ms >= 3000 && loading.ms < 3100);
  const broken = await settlePage({
    probe: async () => ({ ok: true }),
    now: c.now,
    delay: c.delay,
  });
  assert.equal(broken.why, "error");
  // A probe lost to a navigation is retried until the new document answers.
  let calls = 0;
  const lost = await settlePage({
    probe: async () => {
      if (++calls < 3) throw new Error("context destroyed");
      return { idle: 100, ready: "complete", url: "v", n: 0, doc: 2 };
    },
    now: c.now,
    delay: c.delay,
  });
  assert.equal(lost.why, "quiet");
});

test("old requests are treated as long polls, and a click's change is told", () => {
  const c = clock();
  const network = createNetworkTracker(c.now);
  network.onMessage("Network.requestWillBeSent", { requestId: "poll", type: "Fetch" });
  assert.equal(network.pending(), 1);
  c.delay(1600);
  assert.equal(network.pending(), 0);
  const before = { idle: 0, ready: "complete", url: "https://x.test/a", n: 3, doc: 1 };
  assert.equal(pageChange(before, { ...before }), "none");
  assert.equal(pageChange(before, { ...before, n: 4 }), "changed");
  assert.equal(pageChange(before, { ...before, doc: 2 }), "navigated");
  assert.equal(pageChange(before, { ...before, url: "https://x.test/b" }), "navigated");
  assert.equal(pageChange(before, null), "unknown");
});

test("typing sends select-all, then the text, then End, and stops when the field lost focus", async () => {
  const sent = [];
  const send = async (method, params) =>
    sent.push([method, params.type ?? null, params.text ?? null]);
  assert.equal(await typeWithKeys(send, "Ada"), true);
  assert.deepEqual(sent, [
    ["Input.dispatchKeyEvent", "rawKeyDown", null],
    ["Input.dispatchKeyEvent", "keyUp", null],
    ["Input.insertText", null, "Ada"],
    // One key that writes nothing, so key listeners see the whole value.
    ["Input.dispatchKeyEvent", "rawKeyDown", null],
    ["Input.dispatchKeyEvent", "keyUp", null],
  ]);
  sent.length = 0;
  // A value ending in a line break or tab is inserted as text; no key is pressed, so Enter
  // never sends a form and Tab never moves on.
  assert.equal(await typeWithKeys(send, "Ada\n"), true);
  assert.deepEqual(sent.slice(2), [["Input.insertText", null, "Ada\n"]]);
  sent.length = 0;
  assert.equal(await typeWithKeys(send, "Ada", async () => false), false);
  // Only the select-all was sent; no character went anywhere.
  assert.deepEqual(
    sent.map(([method]) => method),
    ["Input.dispatchKeyEvent", "Input.dispatchKeyEvent"],
  );
});

function electronFake(respond) {
  const windows = [];
  const commands = [];
  class Window extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.destroyed = false;
      this.url = "";
      this.webContents = new EventEmitter();
      const debug = new EventEmitter();
      let attached = false;
      Object.assign(debug, {
        isAttached: () => attached,
        attach: () => {
          attached = true;
        },
        detach: () => {
          attached = false;
        },
        sendCommand: async (name, params) => {
          commands.push({ name, params });
          return {};
        },
      });
      Object.assign(this.webContents, {
        setWindowOpenHandler: () => {},
        isLoadingMainFrame: () => false,
        stop() {},
        getURL: () => this.url,
        executeJavaScript: async (script) => respond(script),
        debugger: debug,
      });
      windows.push(this);
    }
    async loadURL(url) {
      this.url = url;
    }
    show() {}
    hide() {}
    focus() {}
    setTitle() {}
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
      this.emit("closed");
    }
  }
  const sessions = createElectronApplySessions({
    BrowserWindow: Window,
    session: {
      fromPartition: () => ({ setPermissionRequestHandler() {}, setPermissionCheckHandler() {} }),
    },
    shell: { openExternal: async () => {} },
  });
  return { sessions, windows, commands };
}

test("a click covered by a cookie notice declines it first, then clicks; steps carry no text", async () => {
  let n = 0;
  let declined = false;
  let clicks = 0;
  const h = electronFake((script) => {
    if (script.includes("__careerRadarSettle"))
      return { idle: 500, ready: "complete", url: "https://jobs.example/apply", n, doc: 7 };
    if (script.includes("async function declineCookies(")) {
      declined = true;
      n++;
      return { present: true, declined: true };
    }
    if (script.includes("async function clickEntry(")) {
      clicks++;
      if (!declined) return { ok: false, reason: "covered", covered: "cookie" };
      n++;
      return { ok: true };
    }
    return { ok: true };
  });
  const driver = h.sessions.createDriver({ entryUrl: "https://jobs.example/apply" });
  const steps = [];
  driver.onStep((name, extra) => steps.push({ name, ...extra }));
  const result = await driver.click("entry", "Apply");
  assert.equal(result.ok, true);
  assert.equal(result.cookieDeclined, true);
  assert.equal(result.change, "changed");
  assert.equal(clicks, 2);
  assert.deepEqual(steps, [
    { name: "cookie_declined" },
    { name: "click", kind: "entry", change: "changed" },
  ]);
  assert.ok(h.commands.some((c) => c.name === "Network.enable"));
  await h.sessions.shutdown();
});

test("a read for the person's own window never answers a cookie notice", async () => {
  let declines = 0;
  const page = { fields: [], errors: [], entries: [], blockers: {} };
  const h = electronFake((script) => {
    if (script.includes("__careerRadarSettle"))
      return { idle: 500, ready: "complete", url: "https://jobs.example/apply", n: 0, doc: 3 };
    if (script.includes("async function declineCookies(")) {
      declines++;
      return { present: true, declined: true };
    }
    if (script.includes("function pageSignals(")) return { resultErrors: [] };
    return page;
  });
  const driver = h.sessions.createDriver({ entryUrl: "https://jobs.example/apply" });
  await driver.read({ cookies: false });
  assert.equal(declines, 0);
  await driver.read();
  assert.equal(declines, 1);
  await h.sessions.shutdown();
});

test("a cookie notice drawn late on a one-document site is still declined when it covers a click", async () => {
  let notice = false;
  let declines = 0;
  let looks = 0;
  const page = { fields: [], errors: [], entries: [], blockers: {} };
  const h = electronFake((script) => {
    if (script.includes("__careerRadarSettle"))
      return { idle: 500, ready: "complete", url: "https://acme.wd3.example/apply", n: 0, doc: 9 };
    if (script.includes("async function declineCookies(")) {
      looks++;
      if (!notice) return { present: false, declined: false };
      declines++;
      notice = false;
      return { present: true, declined: true };
    }
    if (script.includes("async function clickNavigation("))
      return notice ? { ok: false, reason: "covered", covered: "cookie" } : { ok: true };
    if (script.includes("function pageSignals(")) return { resultErrors: [] };
    return page;
  });
  const driver = h.sessions.createDriver({ entryUrl: "https://acme.wd3.example/apply" });
  // Several steps of the same document: the reads stop looking after a few tries.
  for (let i = 0; i < 7; i++) await driver.read();
  assert.equal(looks, 5);
  notice = true;
  const result = await driver.click("next", "Save and Continue");
  assert.equal(result.ok, true);
  assert.equal(result.cookieDeclined, true);
  assert.equal(declines, 1);
  // Answered once: neither reads nor later covered clicks look again on this document.
  await driver.read();
  await driver.click("next", "Save and Continue");
  assert.equal(looks, 6);
  await h.sessions.shutdown();
});

test("a click under a sign-in dialog is not made and says so", async () => {
  const h = electronFake((script) => {
    if (script.includes("__careerRadarSettle"))
      return { idle: 500, ready: "complete", url: "https://jobs.example/apply", n: 0, doc: 1 };
    if (script.includes("async function clickNavigation("))
      return { ok: false, reason: "covered", covered: "sign_in" };
    return { present: false, declined: false };
  });
  const driver = h.sessions.createDriver({ entryUrl: "https://jobs.example/apply" });
  const result = await driver.click("next", "Save and Continue");
  assert.deepEqual(
    { ok: result.ok, covered: result.covered, change: result.change },
    { ok: false, covered: "sign_in", change: "none" },
  );
  await h.sessions.shutdown();
});

test("typing into a field needs the reader's field and its focus", async () => {
  let focus = true;
  const h = electronFake((script) => {
    if (script.includes("async function focusTextField("))
      return script.includes(",true)") ? { ok: focus } : { ok: true };
    if (script.includes("__careerRadarSettle"))
      return { idle: 500, ready: "complete", url: "https://jobs.example/apply", n: 0, doc: 1 };
    return {};
  });
  const driver = h.sessions.createDriver({ entryUrl: "https://jobs.example/apply" });
  await driver.load("https://jobs.example/apply");
  const locator = { question: "First Name", type: "text", target: { by: "id", value: "f" } };
  assert.deepEqual(await driver.type(locator, "Ada"), { ok: true });
  assert.ok(h.commands.some((c) => c.name === "Input.insertText" && c.params.text === "Ada"));
  focus = false;
  const before = h.commands.filter((c) => c.name === "Input.insertText").length;
  assert.equal((await driver.type(locator, "Ada")).ok, false);
  assert.equal(h.commands.filter((c) => c.name === "Input.insertText").length, before);
  await h.sessions.shutdown();
});
