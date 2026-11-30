import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { replaceFile } from "../src/store/replace-file.js";

const busy = (code) => Object.assign(new Error(code), { code });

async function scratch() {
  const dir = path.resolve(".career-radar-data", "test-temp", `replace-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  const temporary = path.join(dir, "next.tmp");
  const target = path.join(dir, "data.json");
  await writeFile(temporary, "new");
  await writeFile(target, "old");
  return { temporary, target };
}

test("a save waits out a file Windows briefly holds, then replaces it", async () => {
  const { temporary, target } = await scratch();
  const waits = [];
  let calls = 0;
  await replaceFile(temporary, target, {
    renameFile: async (from, to) => {
      calls += 1;
      if (calls <= 2) throw busy(calls === 1 ? "EPERM" : "EBUSY");
      const { rename } = await import("node:fs/promises");
      return rename(from, to);
    },
    wait: async (ms) => waits.push(ms),
  });
  assert.equal(calls, 3);
  assert.deepEqual(waits, [50, 100]);
  assert.equal(await readFile(target, "utf8"), "new");
  assert.equal(existsSync(temporary), false);
});

test("a save gives up after its attempts and leaves the old file and no temporary file", async () => {
  const { temporary, target } = await scratch();
  let calls = 0;
  await assert.rejects(
    replaceFile(temporary, target, {
      renameFile: async () => {
        calls += 1;
        throw busy("EACCES");
      },
      wait: async () => {},
      attempts: 4,
    }),
    { code: "EACCES" },
  );
  assert.equal(calls, 4);
  assert.equal(await readFile(target, "utf8"), "old");
  assert.equal(existsSync(temporary), false);
});

test("a save does not retry errors that waiting cannot fix", async () => {
  const { temporary, target } = await scratch();
  let calls = 0;
  await assert.rejects(
    replaceFile(temporary, target, {
      renameFile: async () => {
        calls += 1;
        throw busy("ENOSPC");
      },
      wait: async () => assert.fail("must not wait"),
    }),
    { code: "ENOSPC" },
  );
  assert.equal(calls, 1);
});

test("R30 #25 replacement fsyncs file before rename and directory after rename", async () => {
  const calls = [];
  await replaceFile("synthetic.tmp", "synthetic.json", {
    openFile: async (name) => ({
      sync: async () => calls.push(["sync", name]),
      close: async () => calls.push(["close", name]),
    }),
    renameFile: async () => calls.push(["rename"]),
  });
  assert.deepEqual(calls, [
    ["sync", "synthetic.tmp"],
    ["close", "synthetic.tmp"],
    ["rename"],
    ["sync", "."],
    ["close", "."],
  ]);
});

test("R30 #25 a failed file flush forbids rename while Windows directory flush is best effort", async () => {
  const calls = [];
  await assert.rejects(
    replaceFile("synthetic.tmp", "synthetic.json", {
      openFile: async () => ({
        sync: async () => {
          throw Error("flush failure");
        },
        close: async () => {},
      }),
      renameFile: async () => calls.push("rename"),
    }),
    /flush failure/u,
  );
  assert.deepEqual(calls, []);
  await replaceFile("synthetic.tmp", "synthetic.json", {
    platform: "win32",
    openFile: async (name) => {
      if (name === ".") throw busy("EPERM");
      return { sync: async () => {}, close: async () => {} };
    },
    renameFile: async () => calls.push("rename"),
  });
  assert.deepEqual(calls, ["rename"]);
});
