import test from "node:test";
import assert from "node:assert/strict";
import { createKeyedSerial, createSerial } from "../public/serial.js";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const outcome = (results) =>
  results.map((r) => (r.status === "fulfilled" ? r.value : `error:${r.reason.message}`));

// Five tasks: slow success, async throw, sync success, sync throw, and one that shows
// whether it was given an argument.
async function trace(run) {
  const log = [];
  const results = await Promise.allSettled([
    run(async () => {
      log.push("a+");
      await delay(5);
      log.push("a-");
      return 1;
    }),
    run(async () => {
      log.push("b");
      throw new Error("b");
    }),
    run(() => {
      log.push("c");
      return 3;
    }),
    run(() => {
      throw new Error("sync");
    }),
    run((...args) => {
      log.push(`args:${args.length}`);
      return 5;
    }),
  ]);
  return { log, results: outcome(results) };
}

test("tasks run in call order; an error does not stop the next; each call gets its own result", async () => {
  const { log, results } = await trace(createSerial());
  assert.deepEqual(log, ["a+", "a-", "b", "c", "args:0"]);
  assert.deepEqual(results, [1, "error:b", 3, "error:sync", 5]);
});

test("a task waits until the one before it settles", async () => {
  const run = createSerial();
  const log = [];
  let release;
  const first = run(
    () =>
      new Promise((resolve) => {
        release = resolve;
        log.push("first started");
      }),
  );
  const second = run(() => log.push("second started"));
  await delay(5);
  assert.deepEqual(log, ["first started"]);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(log, ["first started", "second started"]);
});

test("idle waits for queued work and never rejects", async () => {
  const run = createSerial();
  let done = false;
  run(async () => {
    await delay(5);
    done = true;
    throw new Error("x");
  }).catch(() => {});
  assert.equal(await run.idle(), undefined);
  assert.equal(done, true);
});

test("a keyed queue keeps the same order and results per key", async () => {
  const run = createKeyedSerial();
  const { log, results } = await trace((task) => run("x", task));
  assert.deepEqual(log, ["a+", "a-", "b", "c", "args:0"]);
  assert.deepEqual(results, [1, "error:b", 3, "error:sync", 5]);
});

test("keys run in parallel and the key function normalises ids", async () => {
  const run = createKeyedSerial({ key: (id) => id.toLowerCase() });
  const log = [];
  await Promise.all([
    run("A", async () => {
      await delay(10);
      log.push("A");
    }),
    run("b", () => log.push("b")),
    run("a", () => log.push("a after A")),
  ]);
  assert.deepEqual(log, ["b", "A", "a after A"]);
});

test("a key's entry is removed once its queue is empty, also after a failure", async () => {
  const run = createKeyedSerial({ key: (id) => id.toLowerCase() });
  const busy = run("X", () => 1);
  assert.equal(run.has("x"), true);
  assert.equal(run.has("y"), false);
  await busy;
  await assert.rejects(
    run("y", async () => {
      throw new Error("last");
    }),
  );
  await delay(1);
  assert.equal(run.size(), 0);
  assert.equal(run.has("x"), false);
});

test("a caller awaiting through an async wrapper sees the key free again", async () => {
  const run = createKeyedSerial();
  const wrapped = async (id, task) => await run(id, task);
  await wrapped("x", () => 1);
  assert.equal(run.has("x"), false);
  await wrapped("x", async () => {
    throw new Error("x");
  }).catch(() => {});
  assert.equal(run.has("x"), false);
});

test("keyed idle waits for that key only and never rejects", async () => {
  const run = createKeyedSerial();
  let done = false;
  run("x", async () => {
    await delay(5);
    done = true;
    throw new Error("x");
  }).catch(() => {});
  assert.equal(await run.idle("other"), undefined);
  assert.equal(done, false);
  await run.idle("x");
  assert.equal(done, true);
});
