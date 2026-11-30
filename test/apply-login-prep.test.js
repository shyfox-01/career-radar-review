import test from "node:test";
import assert from "node:assert/strict";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { sitePlatform } from "../src/apply/todo.js";
import { loginComplete } from "../src/desktop/apply-login.js";
import { bankWith, field, AT } from "./apply-fixtures.js";

// Synthetic tenants only; no real site is opened.
const DESTINATIONS = {
  o1: "https://ocbc.wd102.myworkdayjobs.com/en-US/Careers/job/o1",
  o2: "https://ocbc.wd102.myworkdayjobs.com/en-US/Careers/job/o2",
  o3: "https://ocbc.wd102.myworkdayjobs.com/en-US/Careers/job/o3",
  o4: "https://ocbc.wd102.myworkdayjobs.com/en-US/Careers/job/o4",
  o5: "https://ocbc.wd102.myworkdayjobs.com/en-US/Careers/job/o5",
  r1: "https://richemont.wd3.myworkdayjobs.com/en-US/careers/job/r1",
  r2: "https://richemont.wd3.myworkdayjobs.com/en-US/careers/job/r2",
  p1: "https://boards.greenhouse.io/chenguang/jobs/1",
  p2: "https://boards.greenhouse.io/chenguang/jobs/2",
  // A system this program cannot fill, behind a sign-in page.
  t1: "https://qingshi.taleo.net/careersection/2/jobdetail.ftl",
};
const OCBC = "ocbc.wd102.myworkdayjobs.com:ocbc";
const RICHEMONT = "richemont.wd3.myworkdayjobs.com:richemont";
const ORGS = { o: "华侨银行", r1: "积家", r2: "朗格", p: "晨光公司", e: "远山咨询", t: "青石集团" };
const job = (id) => ({
  id,
  org: ORGS[id] ?? ORGS[id[0]],
  entryUrl: `https://www.linkedin.com/jobs/view/${id}`,
});

function harness({
  saved: initial,
  cookies = new Set(),
  marker = true,
  expired = new Set(),
  // How many login windows fail to show (the window cannot be drawn).
  failShow = { count: 0 },
  // Applications whose page cannot be loaded into a new window.
  failLoad = new Set(),
} = {}) {
  let saved = structuredClone(initial ?? initialApplyState());
  if (!initial) saved.bank = bankWith({ commonId: "full_name", value: "Ada Example" });
  const events = [];
  const drivers = [];
  let open = 0;
  let maxOpen = 0;
  const runner = createApplyRunner({
    repository: {
      load: async () => structuredClone(saved),
      update: async (fn) => {
        saved = await fn(structuredClone(saved));
        return structuredClone(saved);
      },
    },
    resolveEntry: async (app) => {
      const id = app.entryUrl.split("/").at(-1);
      events.push([app.id, "resolve"]);
      if (id.startsWith("e")) return { blocked: "easy_apply", reason: "Easy Apply / 快速申请" };
      return { url: DESTINATIONS[id] };
    },
    hashResume: async () => "a".repeat(64),
    now: () => AT,
    driverFactory: async (app) => {
      const key = app.siteKey;
      const workday = sitePlatform(key) === "workday";
      const listeners = new Set();
      let closed = false;
      let shown = false;
      let value = "";
      let url = app.entryUrl;
      const hideWindow = () => {
        if (shown) open--;
        shown = false;
      };
      const driver = {
        id: app.id,
        siteKey: key,
        isClosed: () => closed,
        load: async (target) => {
          if (failLoad.has(app.id)) throw new Error("Synthetic load failure");
          url = target;
          events.push([app.id, "load"]);
        },
        read: async () => {
          events.push([app.id, "read"]);
          if (/\.taleo\.net$/u.test(key))
            return {
              url,
              platform: "taleo",
              supported: false,
              step: "Sign in",
              fields: [],
              blockers: { loginRequired: true },
              navigation: {},
              entries: [],
              errors: [],
            };
          return {
            url,
            platform: sitePlatform(key) ?? undefined,
            supported: true,
            step: workday ? "Review" : "details",
            ...(workday ? { pageKind: "review" } : {}),
            title: "Application",
            fields: [field("Full name", { key: "name", value, locator: { key: "name" } })],
            // A Workday job page shows no password field whether or not anyone is signed in.
            blockers: { loginRequired: expired.has(key) },
            signedIn: workday && marker && cookies.has(key) && !expired.has(key),
            navigation: { submit: { buttons: [{ text: "Submit" }], ambiguous: false } },
            entries: [],
            errors: [],
          };
        },
        fill: async (plan) => {
          events.push([app.id, "fill"]);
          value = plan[0].value;
          return plan.map(() => ({ ok: true }));
        },
        click: async (kind) => {
          events.push([app.id, "click", kind]);
          return { ok: true };
        },
        upload: async () => {
          throw new Error("No upload in this fixture");
        },
        show: async (options) => {
          if (options?.login && failShow.count > 0) {
            failShow.count--;
            throw new Error("Synthetic window failure");
          }
          events.push([app.id, "show", Boolean(options?.login)]);
          if (!shown) open++;
          shown = true;
          maxOpen = Math.max(maxOpen, open);
        },
        hide: async () => hideWindow(),
        close: async () => {
          hideWindow();
          closed = true;
          events.push([app.id, "close"]);
        },
        currentUrl: async () => url,
        getLoginHosts: () => [],
        onPageChange(callback) {
          listeners.add(callback);
          return () => listeners.delete(callback);
        },
        // The person signs in inside the window; the page then changes.
        signIn() {
          cookies.add(key);
          for (const callback of [...listeners]) callback();
        },
      };
      drivers.push(driver);
      return driver;
    },
  });
  const settle = async () => {
    for (let i = 0; i < 6; i++) await runner.waitIdle();
  };
  return {
    runner,
    events,
    drivers,
    cookies,
    settle,
    open: () => open,
    maxOpen: () => maxOpen,
    saved: () => structuredClone(saved),
    loginWindow: () => drivers.find((d) => !d.isClosed() && d.shownForLogin),
    async start(ids) {
      if (!saved.resume)
        await runner.setResume({ path: "synthetic.pdf", filename: "synthetic.pdf" });
      await runner.queue(ids.map(job));
      await runner.run();
      await settle();
    },
    state: () => runner.state(),
    async app(id) {
      return (await runner.state()).applications.find((a) => a.id === id);
    },
  };
}
const openLogin = (h) =>
  h.events.filter(([, kind, login]) => kind === "show" && login).at(-1)?.[0] ?? null;
const driverOf = (h, id) => h.drivers.filter((d) => d.id === id && !d.isClosed()).at(-1);

test("AC-1 preparation finds every entry first and lists the sites to sign in to by company", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  await h.start(["o1", "o2", "o3", "r1", "r2", "p1", "e1"]);
  const state = await h.state();
  assert.equal(state.loginPrep.status, "awaiting_start");
  assert.equal(state.loginPrep.total, 7);
  assert.equal(state.loginPrep.resolved, 7);
  // Every entry was found before anything was filled, and no Workday form was touched.
  const lastResolve = h.events.findLastIndex(([, kind]) => kind === "resolve");
  const firstFill = h.events.findIndex(([, kind]) => kind === "fill");
  assert.ok(firstFill === -1 || firstFill > lastResolve);
  assert.equal(
    h.events.some(([id, kind]) => /^[or]/u.test(id) && ["fill", "click"].includes(kind)),
    false,
  );
  // No window is shown while preparing; one page is read per account.
  assert.equal(
    h.events.some(([id, kind]) => /^[or]/u.test(id) && kind === "show"),
    false,
  );
  assert.deepEqual(
    h.drivers.filter((d) => /^[or]/u.test(d.id)).map((d) => d.id),
    ["o1", "r1"],
  );
  const batch = state.todo.find((item) => item.type === "login_batch");
  assert.equal(batch.total, 2);
  assert.deepEqual(
    batch.sites.map((s) => [s.siteKey, s.orgs, s.system, s.count, s.status]),
    [
      [OCBC, ["华侨银行"], "workday", 3, "pending"],
      [RICHEMONT, ["积家", "朗格"], "workday", 2, "pending"],
    ],
  );
  assert.equal(state.todo[0].type, "login_batch");
  assert.deepEqual(
    state.loginQueue.map((l) => [l.siteKey, l.status]),
    [
      [OCBC, "pending"],
      [RICHEMONT, "pending"],
    ],
  );
  for (const id of ["o1", "o2", "o3", "r1", "r2"]) {
    const app = await h.app(id);
    assert.equal(app.state, "needs_login");
    assert.equal(app.loginPending, true);
  }
  // A public board needs no account and is filled; a blocked entry asks for no login.
  assert.equal((await h.app("p1")).state, "ready_for_approval");
  assert.equal((await h.app("e1")).state, "blocked");
  assert.equal(
    state.loginQueue.some((l) => l.applicationIds.includes("e1")),
    false,
  );
});

test("AC-2 logins open one window at a time, close on success, skip moves on, then filling runs hidden", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  await h.start(["o1", "o2", "o3", "r1", "r2"]);
  const mark = h.events.length;
  await h.runner.startLogins();
  await h.settle();
  let state = await h.state();
  assert.equal(state.loginPrep.status, "logging_in");
  assert.equal(openLogin(h), "o1");
  assert.equal(h.open(), 1);
  let batch = state.todo.find((item) => item.type === "login_batch");
  assert.equal(batch.position, 1);
  assert.equal(batch.current, OCBC);
  // Workday needs its signed-in marker: "我已登录" before signing in does not pass.
  assert.equal((await h.runner.login(OCBC, { action: "done" })).reason, "login_unverified");
  assert.equal(h.open(), 1);
  driverOf(h, "o1").signIn();
  await h.settle();
  state = await h.state();
  assert.equal(openLogin(h), "r1");
  assert.equal(h.open(), 1);
  assert.equal(h.maxOpen(), 1);
  batch = state.todo.find((item) => item.type === "login_batch");
  assert.deepEqual(
    batch.sites.map((s) => s.status),
    ["done", "open"],
  );
  assert.equal(batch.position, 2);
  // Applications to a site still waiting for its sign-in are held; the company just signed in
  // goes on filling while the next site's window is open (A-19).
  assert.equal(
    h.events.slice(mark).some(([id, kind]) => /^r/u.test(id) && kind === "fill"),
    false,
  );
  assert.equal((await h.app("o1")).state, "ready_for_approval");
  await h.runner.login(RICHEMONT, { action: "skip" });
  await h.settle();
  state = await h.state();
  assert.equal(state.loginPrep.status, "idle");
  assert.equal(
    state.todo.some((item) => item.type === "login_batch"),
    false,
  );
  for (const id of ["r1", "r2"]) {
    const app = await h.app(id);
    assert.equal(app.state, "needs_login");
    assert.equal(app.reason, "login_skipped");
  }
  assert.deepEqual(
    state.loginQueue.map((l) => [l.siteKey, l.status, l.reason]),
    [[RICHEMONT, "deferred", "skipped"]],
  );
  for (const id of ["o1", "o2", "o3"]) assert.equal((await h.app(id)).state, "ready_for_approval");
  // One login for the company's three applications, and filling never showed a window.
  const shows = h.events.filter(([, kind]) => kind === "show");
  assert.deepEqual(shows, [
    ["o1", "show", true],
    ["r1", "show", true],
  ]);
  assert.equal(
    h.events.some(([, kind]) => kind === "click"),
    false,
  );
  assert.equal(h.maxOpen(), 1);
});

test("AC-4 a signed-in tenant is remembered across a restart and new applications skip login", async (t) => {
  const first = harness();
  await first.start(["o1"]);
  await first.runner.startLogins();
  await first.settle();
  driverOf(first, "o1").signIn();
  await first.settle();
  assert.equal((await first.app("o1")).state, "ready_for_approval");
  await first.runner.shutdown();
  const saved = first.saved();
  assert.deepEqual(saved.sites[OCBC], {
    platform: "workday",
    accountCreated: true,
    sessionValid: true,
    checkedAt: AT,
  });
  // Even without a readable signed-in marker, the recorded session counts.
  const restarted = harness({ saved, cookies: first.cookies, marker: false });
  t.after(() => restarted.runner.shutdown());
  await restarted.start(["o4"]);
  const state = await restarted.state();
  assert.equal(state.loginPrep.status, "idle");
  assert.deepEqual(state.loginQueue, []);
  assert.equal(
    state.todo.some((item) => item.type === "login_batch"),
    false,
  );
  const app = await restarted.app("o4");
  assert.equal(app.state, "ready_for_approval");
  assert.equal(app.accountCreated, true);
  assert.equal(
    restarted.events.some(([, kind]) => kind === "show"),
    false,
  );
});

test("an expired session queues the site again while the account stays known", async (t) => {
  const first = harness();
  await first.start(["o1"]);
  await first.runner.startLogins();
  await first.settle();
  driverOf(first, "o1").signIn();
  await first.settle();
  await first.runner.shutdown();
  const restarted = harness({
    saved: first.saved(),
    cookies: first.cookies,
    expired: new Set([OCBC]),
  });
  t.after(() => restarted.runner.shutdown());
  await restarted.start(["o5"]);
  const state = await restarted.state();
  assert.equal(state.loginPrep.status, "awaiting_start");
  assert.deepEqual(state.loginQueue[0].applicationIds, ["o5"]);
  assert.equal(restarted.saved().sites[OCBC].accountCreated, true);
  assert.equal(restarted.saved().sites[OCBC].sessionValid, false);
  assert.equal((await restarted.app("o1")).state, "ready_for_approval");
});

test("a skipped site is asked again at the next preparation", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  await h.start(["r1"]);
  await h.runner.startLogins();
  await h.settle();
  await h.runner.login(RICHEMONT, { action: "skip" });
  await h.settle();
  assert.equal((await h.state()).loginPrep.status, "idle");
  await h.runner.queue([job("p2")]);
  await h.settle();
  let state = await h.state();
  assert.equal(state.loginPrep.status, "awaiting_start");
  const batch = state.todo.find((item) => item.type === "login_batch");
  assert.deepEqual(
    batch.sites.map((s) => [s.siteKey, s.status]),
    [[RICHEMONT, "pending"]],
  );
  await h.runner.startLogins();
  await h.settle();
  state = await h.state();
  assert.equal(state.loginQueue[0].status, "open");
  assert.equal((await h.app("r1")).reason, null);
  assert.equal(openLogin(h), "r1");
});

test("opening one site's card starts the waiting batch from that site", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  await h.start(["o1", "r1"]);
  await h.runner.login(RICHEMONT, { action: "open" });
  await h.settle();
  const state = await h.state();
  assert.equal(state.loginPrep.status, "logging_in");
  assert.equal(openLogin(h), "r1");
  assert.equal(h.open(), 1);
});

test("a system the program cannot fill is never put in the login queue", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  await h.start(["t1", "o1"]);
  const state = await h.state();
  assert.deepEqual(
    state.loginQueue.map((l) => l.siteKey),
    [OCBC],
  );
  const app = await h.app("t1");
  assert.equal(app.state, "blocked");
  assert.equal(app.reason, "needs_adapter");
  assert.equal(app.loginPending, undefined);
  assert.equal(
    h.events.some(([id, kind, login]) => id === "t1" && kind === "show" && login),
    false,
  );
});

test("applications added while signing in: one needing no login fills, one for the open site waits for it (A-19)", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  await h.start(["o1", "r1"]);
  await h.runner.startLogins();
  await h.settle();
  assert.equal(openLogin(h), "o1");
  const mark = h.events.length;
  await h.runner.queue([job("o2"), job("p1")]);
  await h.settle();
  // A public board needs no account: it is filled while the login window stays open.
  assert.equal((await h.app("p1")).state, "ready_for_approval");
  // The same company as the open login joins it and waits, with no window of its own.
  const o2 = await h.app("o2");
  assert.equal(o2.state, "needs_login");
  assert.deepEqual((await h.state()).loginQueue[0].applicationIds, ["o1", "o2"]);
  assert.equal(
    h.events.slice(mark).some(([id, kind]) => id === "o2" && ["fill", "show"].includes(kind)),
    false,
  );
  assert.equal(openLogin(h), "o1");
  driverOf(h, "o1").signIn();
  await h.settle();
  assert.equal(openLogin(h), "r1");
  await h.runner.login(RICHEMONT, { action: "skip" });
  await h.settle();
  const state = await h.state();
  // The company signed in during this batch needs no second login.
  assert.equal((await h.app("o2")).state, "ready_for_approval");
  assert.equal((await h.app("p1")).state, "ready_for_approval");
  assert.equal(
    state.loginQueue.some((l) => l.applicationIds.includes("o2")),
    false,
  );
  assert.equal(h.maxOpen(), 1);
});

test("withdrawing every application that waits on a login ends the waiting batch", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  await h.start(["o1"]);
  assert.equal((await h.state()).loginPrep.status, "awaiting_start");
  await h.runner.withdraw("o1");
  const state = await h.state();
  assert.equal(state.loginPrep.status, "idle");
  assert.deepEqual(state.loginQueue, []);
  assert.equal(
    state.todo.some((item) => item.type === "login_batch"),
    false,
  );
});

test("a 0.11.0 runtime without login preparation fields loads and works", async (t) => {
  const old = initialApplyState();
  delete old.loginPrep;
  delete old.sites;
  old.bank = bankWith({ commonId: "full_name", value: "Ada Example" });
  const h = harness({ saved: old });
  t.after(() => h.runner.shutdown());
  await h.start(["p1"]);
  const state = await h.state();
  assert.equal(state.loginPrep.status, "idle");
  assert.equal((await h.app("p1")).state, "ready_for_approval");
  assert.equal(h.saved().sites["boards.greenhouse.io:chenguang"], undefined);
});

test("Workday applications 0.11.0 stopped as not supported start again from login preparation", async (t) => {
  const first = harness();
  await first.start(["o1", "t1"]);
  await first.runner.shutdown();
  const saved = first.saved();
  assert.equal(saved.applications.find((a) => a.id === "t1").reason, "needs_adapter");
  // As 0.11.0 left it: Workday was not supported, so nothing waited on a login.
  const o1 = saved.applications.find((a) => a.id === "o1");
  Object.assign(o1, { state: "blocked", reason: "needs_adapter", detail: "not supported" });
  saved.logins = [];
  saved.loginPrep = { status: "idle", resolved: 0, total: 0 };
  delete saved.sites;
  delete saved.adapterLevel;
  const restarted = harness({ saved, cookies: first.cookies });
  t.after(() => restarted.runner.shutdown());
  await restarted.runner.run();
  await restarted.settle();
  const app = await restarted.app("o1");
  assert.equal(app.state, "needs_login");
  assert.equal(app.detail, null);
  assert.ok(
    app.events.some(
      (e) => e.from === "blocked" && e.to === "queued" && e.reason === "adapter_added",
    ),
  );
  const state = await restarted.state();
  assert.equal(state.loginPrep.status, "awaiting_start");
  assert.deepEqual(
    state.loginQueue.map((item) => item.siteKey),
    [OCBC],
  );
  // A system still not supported stays where it was.
  const other = await restarted.app("t1");
  assert.equal(other.state, "blocked");
  assert.equal(other.reason, "needs_adapter");
  // Only once: a Workday application this version stops as needs_adapter stays stopped.
  await restarted.runner.shutdown();
  const later = restarted.saved();
  Object.assign(
    later.applications.find((a) => a.id === "o1"),
    { state: "blocked", reason: "needs_adapter" },
  );
  const again = harness({ saved: later, cookies: first.cookies });
  t.after(() => again.runner.shutdown());
  await again.runner.run();
  await again.settle();
  assert.equal((await again.app("o1")).state, "blocked");
});

test("Workday login completion requires a signed-in marker; other sites keep the two-signal rule", () => {
  const page = { blockers: { loginRequired: false }, fields: [{}] };
  const url = "https://acme.wd3.myworkdayjobs.com/en-US/careers/job/1/apply";
  assert.equal(loginComplete(page, url), true);
  assert.equal(loginComplete(page, url, { platform: "workday" }), false);
  assert.equal(loginComplete({ ...page, signedIn: true }, url, { platform: "workday" }), true);
  assert.equal(
    loginComplete({ ...page, signedIn: true, blockers: { loginRequired: true } }, url, {
      platform: "workday",
    }),
    false,
  );
  assert.equal(
    loginComplete({ ...page, signedIn: true, emailConfirmation: true }, url, {
      platform: "workday",
    }),
    false,
  );
  assert.equal(sitePlatform(OCBC), "workday");
  assert.equal(sitePlatform("boards.greenhouse.io:acme"), "greenhouse");
  assert.equal(sitePlatform("careers.example.com"), null);
});

// Runtime diagnostics: the failing step is recorded, never the site's error text or a value.
const SECRET = "S3cret-value-from-page";
function diagnosticHarness(failing, message = SECRET) {
  let saved = initialApplyState();
  saved.bank = bankWith({ commonId: "full_name", value: "Ada Example" });
  const control = { fail: true };
  const pages = () => [
    {
      step: "details",
      fields: [
        field("Full name", { key: "name", value: "", locator: { key: "name" } }),
        ...(failing === "upload"
          ? [field("Resume", { key: "cv", type: "file", value: [], locator: { key: "cv" } })]
          : []),
      ],
      navigation: { next: { buttons: [{ text: "Next" }], ambiguous: false } },
    },
    { step: "Review", fields: [], navigation: { submit: { buttons: [{ text: "Submit" }] } } },
  ];
  const boom = (name) => {
    if (control.fail && failing === name) throw new Error(message);
  };
  const runner = createApplyRunner({
    repository: {
      load: async () => structuredClone(saved),
      update: async (fn) => {
        saved = await fn(structuredClone(saved));
      },
    },
    resolveEntry: async (app) => {
      boom("resolveEntry");
      return { url: app.entryUrl };
    },
    hashResume: async () => "a".repeat(64),
    now: () => AT,
    driverFactory: async () => {
      const forms = pages();
      let index = 0;
      let closed = false;
      return {
        isClosed: () => closed,
        load: async () => {
          boom("load");
          index = 0;
        },
        read: async () => {
          boom("read");
          return {
            url: "https://jobs.example.test/apply",
            title: "Application",
            supported: true,
            blockers: {},
            entries: [],
            errors: [],
            ...structuredClone(forms[index]),
          };
        },
        fill: async (plan) => {
          boom("fill");
          for (const p of plan)
            forms[index].fields.find((f) => f.key === p.locator.key).value = p.value;
          return plan.map(() => ({ ok: true }));
        },
        upload: async (locator) => {
          boom("upload");
          forms[index].fields.find((f) => f.key === locator.key).value = ["cv.pdf"];
          return { ok: true, readback: ["cv.pdf"] };
        },
        click: async (kind) => {
          boom("click");
          if (kind === "next") index++;
          return { ok: true };
        },
        show: async () => {},
        hide: async () => {},
        close: async () => {
          closed = true;
        },
        currentUrl: async () => "https://jobs.example.test/apply",
      };
    },
  });
  return {
    runner,
    control,
    saved: () => saved,
    async app() {
      return (await runner.state()).applications[0];
    },
  };
}

for (const [failing, expected] of [
  ["resolveEntry", { name: "resolve_entry" }],
  ["load", { name: "open_page" }],
  ["read", { name: "read_page" }],
  ["fill", { name: "fill_field", fieldType: "text" }],
  ["upload", { name: "upload_resume" }],
  ["click", { name: "navigate", kind: "next" }],
])
  test(`AC-9 a runtime error in ${failing} records the step without page text`, async (t) => {
    const h = diagnosticHarness(failing);
    t.after(() => h.runner.shutdown());
    await h.runner.setResume({ path: "synthetic.pdf", filename: "synthetic.pdf" });
    await h.runner.queue([
      { id: "a", org: "Example", entryUrl: "https://jobs.example.test/apply" },
    ]);
    await h.runner.run();
    await h.runner.waitIdle();
    const app = await h.app();
    assert.equal(app.runtimeIssue, "runtime_unavailable");
    assert.deepEqual(app.runtimeStep, { ...expected, code: "other", at: AT });
    assert.doesNotMatch(JSON.stringify(h.saved()), new RegExp(SECRET, "u"));
    assert.doesNotMatch(JSON.stringify(app.runtimeStep), /Ada Example|Full name|jobs\.example/u);
    h.control.fail = false;
    await h.runner.run();
    for (let i = 0; i < 3; i++) await h.runner.waitIdle();
    const recovered = await h.app();
    assert.equal(recovered.runtimeIssue, undefined);
    assert.equal(recovered.runtimeStep, undefined);
  });

test("AC-9 only the program's own error codes are kept with the step", async (t) => {
  const h = diagnosticHarness("read", "page_timeout");
  t.after(() => h.runner.shutdown());
  await h.runner.setResume({ path: "synthetic.pdf", filename: "synthetic.pdf" });
  await h.runner.queue([{ id: "a", org: "Example", entryUrl: "https://jobs.example.test/apply" }]);
  await h.runner.run();
  await h.runner.waitIdle();
  assert.deepEqual((await h.app()).runtimeStep, {
    name: "read_page",
    code: "page_timeout",
    at: AT,
  });
});

test("an open login window is read again without a page change, so a Workday dialog sign-in is seen", async () => {
  const { createApplyLogin } = await import("../src/desktop/apply-login.js");
  const queue = [{ siteKey: OCBC, applicationIds: ["o1"], status: "pending" }];
  let signedIn = false;
  let closed = false;
  const completed = [];
  let login;
  const driver = {
    show: async () => {},
    close: async () => {
      closed = true;
    },
    // No onPageChange: the sign-in dialog never navigates.
    read: async () => ({ blockers: { loginRequired: false }, fields: [], accountMarker: signedIn }),
    currentUrl: async () => "https://ocbc.wd102.myworkdayjobs.com/zh-CN/External/job/1",
  };
  login = createApplyLogin({
    getDriver: async () => driver,
    getApplication: (id) => ({ id }),
    queue: () => queue,
    save: async () => {},
    onComplete: async (ids) => completed.push(...ids),
    onDetected: (key) => void login.detect(key),
    recheckMs: 10,
  });
  await login.openNext();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(closed, false);
  signedIn = true;
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(closed, true);
  assert.deepEqual(completed, ["o1"]);
  assert.equal(login.isActive(), false);
});

test("a login window that cannot be shown releases the filling hold and lets the person start again", async (t) => {
  const failShow = { count: 1 };
  const h = harness({ failShow });
  t.after(() => h.runner.shutdown());
  await h.start(["o1"]);
  assert.equal((await h.state()).loginPrep.status, "awaiting_start");
  await assert.rejects(h.runner.startLogins(), /登录窗口/u);
  await h.settle();
  let state = await h.state();
  assert.equal(state.loginPrep.status, "awaiting_start");
  assert.deepEqual(
    state.loginQueue.map((l) => [l.siteKey, l.status]),
    [[OCBC, "pending"]],
  );
  // The window that failed is closed, not left behind as the open login.
  assert.equal(driverOf(h, "o1"), undefined);
  // Filling is not held: a public board added now is filled.
  await h.runner.queue([job("p1")]);
  await h.runner.run();
  await h.settle();
  assert.equal((await h.app("p1")).state, "ready_for_approval");
  // Start again: the window opens this time.
  await h.runner.startLogins();
  await h.settle();
  state = await h.state();
  assert.equal(state.loginPrep.status, "logging_in");
  assert.equal(openLogin(h), "o1");
  assert.deepEqual(
    state.loginQueue.map((l) => [l.siteKey, l.status]),
    [[OCBC, "open"]],
  );
});

// After the first site's sign-in, the next site's window cannot be shown or loaded: the batch
// ends, filling goes on, and the site waits for a later preparation.
async function nextLoginFails(t, how, finish) {
  const failShow = { count: 0 };
  const failLoad = new Set();
  const h = harness({ failShow, failLoad });
  t.after(() => h.runner.shutdown());
  await h.start(["o1", "r1"]);
  await h.runner.startLogins();
  await h.settle();
  assert.equal(openLogin(h), "o1");
  if (how === "show") failShow.count = 1;
  else {
    // r1's page is gone; a new window must load it, and loading fails.
    await driverOf(h, "r1").close();
    failLoad.add("r1");
  }
  const result = await finish(h);
  await h.settle();
  const state = await h.state();
  assert.equal(state.loginPrep.status, "idle", `${how}: filling is not held`);
  assert.equal(h.open(), 0, `${how}: no window left open`);
  assert.ok(!state.loginQueue.some((l) => l.status === "open"), `${how}: no open login`);
  assert.equal(
    state.todo.some((item) => item.type === "login_batch" && item.status === "logging_in"),
    false,
  );
  // A later application that needs no sign-in is filled.
  await h.runner.queue([job("p1")]);
  await h.runner.run();
  await h.settle();
  assert.equal((await h.app("p1")).state, "ready_for_approval", `${how}: p1 filled`);
  return { h, result, state };
}

test("a next login window that cannot be shown after a sign-in ends the batch and filling goes on", async (t) => {
  const { h, result, state } = await nextLoginFails(t, "show", async (h) => {
    driverOf(h, "o1").signIn();
  });
  void result;
  assert.equal((await h.app("o1")).state, "ready_for_approval");
  assert.deepEqual(
    state.loginQueue.map((l) => [l.siteKey, l.status, l.reason]),
    [[RICHEMONT, "deferred", "window_unavailable"]],
  );
  assert.equal((await h.app("r1")).state, "needs_login");
});

test("a next login page that cannot be loaded after 我已登录 ends the batch and filling goes on", async (t) => {
  const { h, result, state } = await nextLoginFails(t, "load", async (h) => {
    h.cookies.add(OCBC);
    return h.runner.login(OCBC, { action: "done" });
  });
  assert.equal(result.ok, true);
  assert.equal((await h.app("o1")).state, "ready_for_approval");
  assert.deepEqual(
    state.loginQueue.map((l) => [l.siteKey, l.status]),
    [[RICHEMONT, "deferred"]],
  );
  // The window that failed to load is not kept as r1's.
  assert.equal(driverOf(h, "r1"), undefined);
});

test("稍后再登 whose next window cannot be shown ends the batch and filling goes on", async (t) => {
  const { result, state } = await nextLoginFails(t, "show", (h) =>
    h.runner.login(OCBC, { action: "later" }),
  );
  assert.equal(result.ok, true);
  assert.deepEqual(
    state.loginQueue.map((l) => [l.siteKey, l.status]),
    [
      [OCBC, "deferred"],
      [RICHEMONT, "deferred"],
    ],
  );
});

test("withdrawing the signing-in application when the next window cannot be shown releases filling", async (t) => {
  const { h, result } = await nextLoginFails(t, "show", (h) => h.runner.withdraw("o1"));
  assert.deepEqual(result, { ok: true });
  assert.equal((await h.app("o1")).state, "withdrawn");
});

// 自己去投 on a stopped application opened its site's sign-in during a batch; the person then
// closes it or marks it applied while the next site's page cannot be loaded.
for (const action of ["close", "submitted"])
  test(`${action === "close" ? "未投递，关闭" : "我已投递"} while the next login page cannot load ends cleanly and filling goes on`, async (t) => {
    const first = harness();
    await first.start(["o1", "r1"]);
    first.runner.shutdown();
    const saved = first.saved();
    const o1 = saved.applications.find((a) => a.id === "o1");
    o1.state = "blocked";
    o1.reason = "closed";
    const failLoad = new Set(["r1"]);
    const h = harness({ saved, failLoad });
    t.after(() => h.runner.shutdown());
    await h.runner.startLogins();
    await h.settle();
    assert.equal((await h.state()).loginPrep.status, "logging_in");
    await h.runner.selfApply("o1", { action: "open" });
    await h.settle();
    assert.equal(openLogin(h), "o1");
    assert.equal((await h.app("o1")).selfApply.status, "login");
    assert.deepEqual(await h.runner.selfApply("o1", { action }), { ok: true });
    await h.settle();
    const state = await h.state();
    assert.equal(state.loginPrep.status, "idle");
    assert.equal((await h.app("o1")).state, action === "close" ? "blocked" : "submitted");
    assert.deepEqual(
      state.loginQueue.map((l) => [l.siteKey, l.status]),
      [[RICHEMONT, "deferred"]],
    );
    assert.equal(h.open(), 0);
    await h.runner.queue([job("p1")]);
    await h.runner.run();
    await h.settle();
    assert.equal((await h.app("p1")).state, "ready_for_approval");
  });

test("opening a site's login whose window cannot be shown gives a plain message and holds nothing", async (t) => {
  const failShow = { count: 1 };
  const h = harness({ failShow });
  t.after(() => h.runner.shutdown());
  await h.start(["o1"]);
  await assert.rejects(h.runner.login(OCBC, { action: "open" }), (error) => {
    assert.match(error.message, /登录窗口无法打开/u);
    assert.doesNotMatch(error.message, /Synthetic/u);
    return true;
  });
  await h.settle();
  assert.notEqual((await h.state()).loginPrep.status, "logging_in");
  await h.runner.queue([job("p1")]);
  await h.runner.run();
  await h.settle();
  assert.equal((await h.app("p1")).state, "ready_for_approval");
});

test("a site's card whose window cannot open leaves the batch waiting for start; nothing opens unasked", async (t) => {
  const failShow = { count: 0 };
  const h = harness({ failShow });
  t.after(() => h.runner.shutdown());
  await h.start(["o1", "r1", "p1"]);
  assert.equal((await h.state()).loginPrep.status, "awaiting_start");
  failShow.count = 1;
  await assert.rejects(h.runner.login(RICHEMONT, { action: "open" }), /登录窗口无法打开/u);
  await h.settle();
  let state = await h.state();
  assert.equal(state.loginPrep.status, "awaiting_start");
  assert.ok(state.todo.some((item) => item.type === "login_batch"));
  // Withdrawing another application later opens no login window by itself.
  const mark = h.events.length;
  await h.runner.withdraw("p1");
  await h.settle();
  state = await h.state();
  assert.deepEqual(
    h.events.slice(mark).filter(([, kind, login]) => kind === "show" && login),
    [],
  );
  assert.equal(h.open(), 0);
  assert.equal(state.loginPrep.status, "awaiting_start");
  // Filling is not held meanwhile.
  await h.runner.queue([job("p2")]);
  await h.runner.run();
  await h.settle();
  assert.equal((await h.app("p2")).state, "ready_for_approval");
});

test("a site's card whose window cannot open mid-batch waits for the next preparation; the batch goes on", async (t) => {
  const failShow = { count: 0 };
  const h = harness({ failShow });
  t.after(() => h.runner.shutdown());
  await h.start(["o1", "r1"]);
  await h.runner.startLogins();
  await h.settle();
  const first = openLogin(h);
  assert.ok(first);
  const other = first === "o1" ? RICHEMONT : OCBC;
  failShow.count = 1;
  await assert.rejects(h.runner.login(other, { action: "open" }), /登录窗口无法打开/u);
  await h.settle();
  const state = await h.state();
  const failed = state.loginQueue.find((l) => l.siteKey === other);
  assert.equal(failed.status, "deferred");
  assert.equal(failed.reason, "window_unavailable");
  // The batch went on: the remaining site's window is open again.
  assert.equal(state.loginPrep.status, "logging_in");
  assert.equal(h.open(), 1);
  assert.ok(state.loginQueue.some((l) => l.siteKey !== other && l.status === "open"));
});

test("a same-site window that cannot reload after a sign-in is closed; the sign-in completes", async (t) => {
  const first = harness();
  await first.start(["o1", "o2", "r1"]);
  first.runner.shutdown();
  const saved = first.saved();
  // o2 cannot be filled by the program; the person applies in its own window (自己去投),
  // which waits for the same site's sign-in.
  const o2 = saved.applications.find((a) => a.id === "o2");
  o2.state = "blocked";
  o2.reason = "closed";
  const failLoad = new Set();
  const h = harness({ saved, failLoad });
  t.after(() => h.runner.shutdown());
  await h.runner.startLogins();
  await h.settle();
  assert.equal(openLogin(h), "o1");
  await h.runner.selfApply("o2", { action: "open" });
  await h.settle();
  assert.ok(driverOf(h, "o2"));
  failLoad.add("o2");
  driverOf(h, "o1").signIn();
  await h.settle();
  const state = await h.state();
  assert.ok(!state.loginQueue.some((l) => l.siteKey === OCBC), "the signed-in site left the queue");
  // The window that could not reload was closed; the next site's login window opened.
  assert.equal(driverOf(h, "o2"), undefined);
  assert.equal(openLogin(h), "r1");
  assert.equal(state.loginPrep.status, "logging_in");
  // Filling waits for the batch to end, no longer for this sign-in.
  assert.equal((await h.app("o1")).state, "filling");
});
