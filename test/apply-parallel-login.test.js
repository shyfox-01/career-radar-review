// B-8 (A-19): while one site's login window is open, an application that needs no login fills
// to the approval page, one that meets a login page mid-way fills up to it and queues its own
// sign-in, and the site being signed in to goes on as soon as the sign-in is seen. The
// register route fills only the e-mail and name, never a password, and clicks nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { createMemoryStore } from "../src/apply/memory/store.js";
import { recordId } from "../src/apply/memory/records.js";
import { siteKey } from "../src/apply/todo.js";
import { bankOf, text } from "./apply-agent-harness.js";

const AT = "2026-01-01T00:00:00.000Z";
const URLS = {
  a: "https://acme.wd3.myworkdayjobs.com/en-US/careers/job/a1",
  b: "https://boards.greenhouse.io/beta/jobs/1",
  c: "https://careers.gamma.test/jobs/1",
};
const BANK = bankOf([
  ["full_name", "Ada Example", "Full name"],
  ["first_name", "Ada", "First name"],
  ["email", "ada@example.test", "Email"],
]);

function sites() {
  const events = [];
  const notices = [];
  let shownForLogin = 0;
  let maxShown = 0;
  const signedIn = new Set();
  const make = (app) => {
    const id = app.id;
    const listeners = new Set();
    let index = 0;
    let shown = false;
    const name = text("name", "Full name");
    // c: a sign-up page on its second step until the person registers.
    const register = {
      fields: [text("email", "Email address", { type: "email" }), text("first", "First name")],
      said: "",
    };
    const read = async () => {
      events.push([id, "read", index]);
      const workday = id === "a";
      if (workday)
        return {
          url: URLS.a,
          platform: "workday",
          supported: true,
          step: "Review",
          pageKind: "review",
          fields: [structuredClone(name)],
          blockers: { loginRequired: false },
          signedIn: signedIn.has("a"),
          navigation: { submit: { buttons: [{ text: "Submit" }], ambiguous: false } },
          entries: [],
          errors: [],
        };
      if (id === "c" && index === 1 && !signedIn.has("c"))
        return {
          url: "https://careers.gamma.test/register",
          supported: true,
          title: "Create your account",
          step: "Create account",
          mainText: register.said,
          fields: structuredClone(register.fields),
          blockers: { loginRequired: true },
          account: { passwords: 2, confirmPassword: true, createAccount: true, sso: 0 },
          navigation: {},
          entries: [],
          errors: [],
        };
      const review = index >= 1;
      return {
        url: `${URLS[id]}${review ? "/review" : ""}`,
        platform: id === "b" ? "greenhouse" : undefined,
        supported: true,
        step: review ? "Review" : "Details",
        fields: review ? [] : [structuredClone(name)],
        blockers: { loginRequired: false },
        navigation: review
          ? { submit: { buttons: [{ text: "Submit application" }], ambiguous: false } }
          : { next: { buttons: [{ text: "Next" }], ambiguous: false } },
        entries: [],
        errors: [],
      };
    };
    return {
      id,
      isClosed: () => false,
      load: async () => {
        events.push([id, "load"]);
        index = 0;
      },
      read,
      fill: async (plan) => {
        for (const item of plan) {
          events.push([id, "fill", item.locator.key]);
          const target = [...register.fields, name].find((f) => f.key === item.locator.key);
          if (target) target.value = item.value ?? item.option;
        }
        return plan.map(() => ({ ok: true }));
      },
      click: async (kind) => {
        events.push([id, "click", kind]);
        if (kind === "next") index++;
        return { ok: true };
      },
      controls: async () => [],
      upload: async () => ({ ok: true, readback: [] }),
      currentUrl: async () => (await read()).url,
      getLoginHosts: () => [],
      show: async (options) => {
        events.push([id, "show", Boolean(options?.login)]);
        if (options?.login && !shown) shownForLogin++;
        shown = true;
        maxShown = Math.max(maxShown, shownForLogin);
      },
      hide: async () => {},
      close: async () => {
        if (shown) shownForLogin--;
        shown = false;
        events.push([id, "close"]);
      },
      notice: (value) => notices.push([id, value]),
      onPageChange(callback) {
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
      // The person's own actions in the window.
      say(words) {
        register.said = words;
        for (const callback of [...listeners]) callback();
      },
      signIn() {
        signedIn.add(id);
        if (id === "c") index = 2;
        for (const callback of [...listeners]) callback();
      },
    };
  };
  const drivers = new Map();
  return {
    events,
    notices,
    maxShown: () => maxShown,
    driverFactory: async (app) => {
      if (!drivers.has(app.id)) drivers.set(app.id, make(app));
      return drivers.get(app.id);
    },
    driver: (id) => drivers.get(id),
  };
}

test("B-8: others fill while one site's login is open; the register route fills e-mail and name only", async (t) => {
  let saved = initialApplyState();
  saved.bank = BANK;
  const memory = createMemoryStore();
  const world = sites();
  const runner = createApplyRunner({
    repository: {
      load: async () => structuredClone(saved),
      update: async (fn) => {
        saved = await fn(structuredClone(saved));
        return structuredClone(saved);
      },
    },
    memory,
    resolveEntry: async (app) => ({ url: URLS[app.id] }),
    hashResume: async () => "a".repeat(64),
    now: () => AT,
    driverFactory: world.driverFactory,
  });
  t.after(() => runner.shutdown());
  const settle = async () => {
    for (let i = 0; i < 8; i++) await runner.waitIdle();
  };
  const app = async (id) => (await runner.state()).applications.find((a) => a.id === id);
  const job = (id) => ({ id, org: `Org ${id}`, entryUrl: URLS[id] });
  await runner.setResume({ path: "synthetic.pdf", filename: "synthetic.pdf" });
  await runner.queue([job("a")]);
  await runner.run();
  await settle();
  assert.equal((await app("a")).state, "needs_login");
  // A Workday tenant this computer has no record of: register.
  assert.equal((await runner.state()).loginQueue[0].route, "register");
  await runner.startLogins();
  await settle();
  assert.deepEqual(
    world.events.filter(([, kind, login]) => kind === "show" && login),
    [["a", "show", true]],
  );
  // While a's login window is open: b fills to the approval page, page by page; c fills its
  // first page and meets a sign-up page on the second.
  await runner.queue([job("b"), job("c")]);
  await settle();
  assert.equal((await app("b")).state, "ready_for_approval");
  const c = await app("c");
  assert.equal(c.loginPending, true);
  let queue = (await runner.state()).loginQueue;
  assert.deepEqual(
    queue.map((l) => [l.siteKey, l.status, l.route]),
    [
      [siteKey(URLS.a), "open", "register"],
      [siteKey(URLS.c), "pending", "register"],
    ],
  );
  assert.equal((await app("a")).state, "needs_login");
  assert.equal(world.maxShown(), 1);
  // a's window showed only a notice; nothing was filled or clicked in it.
  assert.equal(
    world.events.some(([id, kind]) => id === "a" && ["fill", "click"].includes(kind)),
    false,
  );
  // The person signs in to a: a goes on, and c's sign-up window opens next.
  world.driver("a").signIn();
  await settle();
  assert.equal((await app("a")).state, "ready_for_approval");
  assert.deepEqual(
    world.events.filter(([, kind, login]) => kind === "show" && login).map(([id]) => id),
    ["a", "c"],
  );
  // c's sign-up form: e-mail and first name filled from confirmed answers, no click, no
  // password (the page reader never lists one), and the person is told what to do.
  const cEvents = world.events.filter(([id]) => id === "c");
  const opened = cEvents.findIndex(([, kind, login]) => kind === "show" && login);
  assert.deepEqual(
    cEvents
      .slice(opened)
      .filter(([, kind]) => kind === "fill")
      .map(([, , key]) => key),
    ["email", "first"],
  );
  assert.equal(
    cEvents.slice(opened).some(([, kind]) => kind === "click"),
    false,
  );
  assert.match(world.notices.filter(([id]) => id === "c").at(-1)[1], /设置密码/u);
  // The site says the e-mail is registered already: a sign-in, said plainly.
  world.driver("c").say("An account with this email already exists. Please sign in.");
  await settle();
  queue = (await runner.state()).loginQueue;
  assert.equal(queue[0].route, "login");
  assert.equal(queue[0].existedBefore, true);
  assert.match(world.notices.filter(([id]) => id === "c").at(-1)[1], /已注册过此网站/u);
  world.driver("c").signIn();
  await settle();
  assert.equal((await app("c")).state, "ready_for_approval");
  // What this computer keeps about each account: how it came about, no password, no e-mail.
  const record = memory.get(recordId("procedure/account", siteKey(URLS.c)));
  assert.equal(record.content.registeredVia, "existed_before");
  assert.equal(
    memory.get(recordId("procedure/account", siteKey(URLS.a))).content.registeredVia,
    "this_app",
  );
  assert.doesNotMatch(JSON.stringify(memory.all()), /password/iu);
  assert.doesNotMatch(JSON.stringify(record), /ada@example\.test/u);
  // Nothing was ever sent.
  assert.equal(
    world.events.some(([, kind, what]) => kind === "click" && what === "submit"),
    false,
  );
});
