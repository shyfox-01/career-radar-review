import test from "node:test";
import assert from "node:assert/strict";
import { postJson } from "../src/ai/clients/http.js";
import { runCli } from "../src/ai/clients/cli.js";

// A fetch that never answers until its signal ends it, as a slow service does.
const hangingFetch = (_url, { signal }) =>
  new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));

test("a model call that runs past the caller's time limit is a timeout, not a stop", async () => {
  await assert.rejects(
    postJson("https://api.example.test/v1", {
      body: {},
      fetchImpl: hangingFetch,
      timeoutMs: 60_000,
      signal: AbortSignal.timeout(20),
    }),
    { code: "ai_timeout" },
  );
});

test("a model call the person stops is a stop", async () => {
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 20);
  await assert.rejects(
    postJson("https://api.example.test/v1", {
      body: {},
      fetchImpl: hangingFetch,
      timeoutMs: 60_000,
      signal: stop.signal,
    }),
    { code: "ai_cancelled" },
  );
});

test("an answer cut off by the time limit while it arrives is a timeout", async () => {
  const slowBody = (_url, { signal }) =>
    Promise.resolve({
      ok: true,
      text: () =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason)),
        ),
    });
  await assert.rejects(
    postJson("https://api.example.test/v1", {
      body: {},
      fetchImpl: slowBody,
      timeoutMs: 60_000,
      signal: AbortSignal.timeout(20),
    }),
    { code: "ai_timeout" },
  );
});

test("a CLI call past the caller's time limit is a timeout, a stopped one a stop", async () => {
  const child = () => {
    const listeners = {};
    const stream = () => ({ on: () => {}, end: () => {} });
    return {
      stdout: stream(),
      stderr: stream(),
      stdin: stream(),
      on: (name, fn) => (listeners[name] = fn),
      // A real process reports its end a moment after it is killed.
      kill: () => setTimeout(() => listeners.close?.(null), 0),
    };
  };
  await assert.rejects(
    runCli({
      file: "x",
      args: [],
      timeoutMs: 60_000,
      signal: AbortSignal.timeout(20),
      spawnImpl: child,
    }),
    { code: "ai_timeout" },
  );
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 20);
  await assert.rejects(
    runCli({ file: "x", args: [], timeoutMs: 60_000, signal: stop.signal, spawnImpl: child }),
    { code: "ai_cancelled" },
  );
});
