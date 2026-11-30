import test from "node:test";
import assert from "node:assert/strict";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { field, AT } from "./apply-fixtures.js";

function harness(initial) {
  let saved = structuredClone(initial ?? initialApplyState());
  const authenticated = new Set();
  const drivers = [];
  const calls = [];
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
      let signedIn = false;
      const driver = {
        id: application.id,
        siteKey: application.siteKey,
        hosts: application.loginHosts,
        loads: [],
        isClosed: () => closed,
        load: async (url) => {
          driver.loads.push(url);
          calls.push([application.id, "load", url]);
          signedIn = authenticated.has(application.siteKey) || application.id === "public";
        },
        read: async () => ({
          url: application.entryUrl,
          title: "Application",
          step: "details",
          supported: true,
          fields: [
            field("Your favourite constellation?", { key: "q", value: "", locator: { key: "q" } }),
          ],
          blockers: { loginRequired: !signedIn },
          navigation: {},
          entries: [],
          errors: [],
        }),
        fill: async () => {
          throw new Error("No answer was authorized in this login fixture");
        },
        click: async () => {
          throw new Error("No click was authorized in this login fixture");
        },
        show: async (options) => {
          calls.push([application.id, "show", options]);
        },
        hide: async () => {},
        close: async () => {
          closed = true;
          calls.push([application.id, "close"]);
        },
        currentUrl: async () => application.entryUrl,
        getLoginHosts: () => ["idp.example.test"],
        signIn() {
          authenticated.add(application.siteKey);
          signedIn = true;
        },
      };
      drivers.push(driver);
      return driver;
    },
  });
  return {
    runner,
    drivers,
    calls,
    saved: () => structuredClone(saved),
    async start(jobs) {
      if (!saved.resume)
        await runner.setResume({ path: "synthetic.pdf", filename: "synthetic.pdf" });
      await runner.queue(jobs);
      await runner.run();
      await runner.waitIdle();
      // Preparation only lists the sites; windows open after the person starts the batch.
      if ((await runner.state()).loginPrep.status === "awaiting_start") {
        await runner.startLogins();
        await runner.waitIdle();
      }
    },
  };
}

const job = (id, host = "jobs.example.test") => ({
  id,
  org: "Synthetic",
  entryUrl: `https://${host}/apply/${id}`,
});

test("R30 #12 withdrawing an unrelated application preserves the active login window", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  await h.start([job("public", "public.example.test"), job("private")]);
  const active = h.drivers.find((driver) => driver.id === "private");
  const before = h.calls.length;
  await h.runner.withdraw("public");
  await h.runner.waitIdle();
  assert.equal(active.isClosed(), false);
  assert.equal(active.loads.length, 1);
  assert.equal(
    h.calls.slice(before).some(([id]) => id === "private"),
    false,
  );
  assert.equal((await h.runner.state()).loginQueue[0].status, "open");
});

test("R30 #12 #22 withdrawing the active application retains its login for same-site siblings", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  await h.start([job("first"), job("second")]);
  const active = h.drivers.find((driver) => driver.id === "first");
  await h.runner.withdraw("first");
  assert.equal(active.isClosed(), false);
  assert.deepEqual((await h.runner.state()).loginQueue[0].applicationIds, ["second"]);
  active.signIn();
  assert.equal((await h.runner.login(active.siteKey, { action: "done" })).ok, true);
  await h.runner.waitIdle();
  assert.deepEqual((await h.runner.state()).loginQueue, []);
  assert.equal(
    (await h.runner.state()).applications.find((app) => app.id === "first").state,
    "withdrawn",
  );
});

test("R30 #15 successful same-site login reloads every sibling at its own entry", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  await h.start([job("first"), job("second"), job("third")]);
  const active = h.drivers.find((driver) => driver.id === "first");
  // Preparation reads one page per account; same-site siblings wait without a window.
  assert.equal(h.drivers.length, 1);
  active.signIn();
  assert.equal((await h.runner.login(active.siteKey, { action: "done" })).ok, true);
  await h.runner.waitIdle();
  const siblings = h.drivers.filter((driver) => driver.id !== "first");
  assert.equal(siblings.length, 2);
  for (const sibling of siblings) {
    assert.equal(sibling.isClosed(), false);
    assert.deepEqual(sibling.loads, [job(sibling.id).entryUrl]);
  }
  const state = await h.runner.state();
  assert.deepEqual(state.loginQueue, []);
  assert.equal(
    state.applications.every((app) => !app.loginPending && app.state === "waiting_answers"),
    true,
  );
});

test("R30 #27 confirmed login hosts persist and seed only the same site after restart", async (t) => {
  const h = harness();
  await h.start([job("first")]);
  const active = h.drivers[0];
  active.signIn();
  await h.runner.login(active.siteKey, { action: "done" });
  await h.runner.waitIdle();
  await h.runner.shutdown();
  const saved = h.saved();
  assert.deepEqual(saved.loginHosts[active.siteKey], ["idp.example.test"]);
  const restarted = harness(saved);
  t.after(() => restarted.runner.shutdown());
  await restarted.start([job("next"), job("other", "other.example.test")]);
  assert.deepEqual(restarted.drivers.find((driver) => driver.id === "next").hosts, [
    "idp.example.test",
  ]);
  assert.deepEqual(restarted.drivers.find((driver) => driver.id === "other").hosts, []);
});
