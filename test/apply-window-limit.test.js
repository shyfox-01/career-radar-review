import test from "node:test";
import assert from "node:assert/strict";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { bankWith, field, AT } from "./apply-fixtures.js";

const HASH = "a".repeat(64);

// Several one-page applications, each in its own window. extraOnReopen: an application whose
// page shows one more field when its window is opened again.
function harness({ ids, windowLimit = 2, windowIdleMs = 60_000, extraOnReopen = [] }) {
  let saved = initialApplyState();
  saved.bank = bankWith({ value: "Ada Example", commonId: "full_name" });
  let clockNow = 1_000_000;
  const open = new Set();
  const opened = new Map();
  const submits = new Map();
  const shown = new Set();
  function makeDriver(app) {
    const count = (opened.get(app.id) ?? 0) + 1;
    opened.set(app.id, count);
    const extra = count > 1 && extraOnReopen.includes(app.id);
    const values = {};
    let sent = false;
    const driver = {
      isClosed: () => !open.has(driver),
      load: async () => {},
      read: async () => ({
        url: `https://jobs.example.test/apply/${app.id}`,
        title: sent ? "Application result" : "Application",
        platform: "generic",
        supported: true,
        step: "Your details",
        stepsAhead: false,
        fields: sent
          ? []
          : [
              field("Full name", {
                key: "name",
                value: values.name ?? "",
                locator: { key: "name" },
              }),
              ...(extra
                ? [
                    field("Preferred pronoun wording", {
                      key: "extra",
                      required: false,
                      value: "",
                      locator: { key: "extra" },
                    }),
                  ]
                : []),
            ],
        blockers: { loginRequired: false },
        entries: [],
        errors: [],
        confirmation: sent ? { text: "Thank you for applying. Application received." } : null,
        navigation: sent
          ? {}
          : { submit: { buttons: [{ text: "Submit application" }], ambiguous: false } },
      }),
      fill: async (plan) => {
        for (const item of plan) values[item.field?.key ?? "name"] = item.value;
        return plan.map((item) => ({ ok: true, readback: item.value }));
      },
      click: async (kind) => {
        if (kind === "submit") {
          sent = true;
          submits.set(app.id, (submits.get(app.id) ?? 0) + 1);
        }
        return { ok: true, change: "navigated" };
      },
      holdSends: () => {},
      heldSincePress: () => null,
      currentUrl: async () => `https://jobs.example.test/apply/${app.id}`,
      show: async () => {
        driver.shown = true;
        shown.add(app.id);
      },
      hide: async () => {
        driver.shown = false;
      },
      close: async () => {
        open.delete(driver);
      },
    };
    open.add(driver);
    return driver;
  }
  const repository = {
    load: async () => structuredClone(saved),
    update: async (fn) => {
      saved = await fn(structuredClone(saved));
      return structuredClone(saved);
    },
  };
  const runner = createApplyRunner({
    repository,
    driverFactory: async (app) => makeDriver(app),
    hashResume: async () => HASH,
    now: () => AT,
    // Each look at the clock is a moment later, so the last used window is known.
    clock: () => clockNow++,
    windowLimit,
    windowIdleMs,
  });
  return {
    runner,
    open,
    opened,
    submits,
    later: (ms) => {
      clockNow += ms;
    },
    async start() {
      await runner.setResume({ path: "synthetic/resume.pdf", filename: "resume.pdf" });
      await runner.queue(
        ids.map((id) => ({
          id,
          org: `Example ${id}`,
          entryUrl: `https://jobs.example.test/apply/${id}`,
        })),
      );
      await runner.run();
      await runner.waitIdle();
    },
    async apps() {
      return (await runner.state()).applications;
    },
  };
}

test("applications waiting for approval keep at most the window limit open", async (t) => {
  const h = harness({ ids: ["a", "b", "c", "d", "e"], windowLimit: 2 });
  t.after(() => h.runner.shutdown());
  await h.start();
  const apps = await h.apps();
  assert.deepEqual(
    apps.map((a) => a.state),
    Array(5).fill("ready_for_approval"),
  );
  assert.ok(h.open.size <= 2, `${h.open.size} windows open`);
});

test("approved applications whose windows were closed are filled again and sent once, without a second approval", async (t) => {
  const h = harness({ ids: ["a", "b", "c", "d", "e"], windowLimit: 2 });
  t.after(() => h.runner.shutdown());
  await h.start();
  await h.runner.approve(["a", "b", "c", "d", "e"]);
  await h.runner.waitIdle();
  const apps = await h.apps();
  assert.deepEqual(
    apps.map((a) => a.state),
    Array(5).fill("submitted"),
  );
  for (const id of ["a", "b", "c", "d", "e"]) assert.equal(h.submits.get(id), 1, `${id} sent once`);
  // The ones closed while waiting were opened again; the windows left open were not.
  assert.ok(
    [...h.opened.values()].some((n) => n === 2),
    "some were opened again",
  );
  assert.equal(h.open.size, 0, "every window is closed once sent");
});

test("a window opened again that shows something new waits for the person's approval again", async (t) => {
  const h = harness({ ids: ["a", "b", "c"], windowLimit: 1, extraOnReopen: ["a"] });
  t.after(() => h.runner.shutdown());
  await h.start();
  await h.runner.approve(["a", "b", "c"]);
  await h.runner.waitIdle();
  const apps = await h.apps();
  const a = apps.find((app) => app.id === "a");
  assert.equal(h.opened.get("a"), 2, "a's window was closed and opened again");
  assert.equal(h.submits.get("a") ?? 0, 0, "nothing was sent for a");
  // It asks about what is new, or waits for approval; either way it is the person's turn.
  assert.ok(["waiting_answers", "ready_for_approval"].includes(a.state), a.state);
  assert.equal(apps.find((app) => app.id === "b").state, "submitted");
});

test("windows left unused past the idle limit are closed, and the application still goes on", async (t) => {
  const h = harness({ ids: ["a", "b"], windowLimit: 3, windowIdleMs: 60_000 });
  t.after(() => h.runner.shutdown());
  await h.start();
  assert.equal(h.open.size, 2);
  h.later(61_000);
  await h.runner.run();
  await h.runner.waitIdle();
  assert.equal(h.open.size, 0, "both unused windows were closed");
  await h.runner.approve(["a"]);
  await h.runner.waitIdle();
  assert.equal((await h.apps()).find((a) => a.id === "a").state, "submitted");
  assert.equal(h.submits.get("a"), 1);
});
