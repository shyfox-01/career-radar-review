import test from "node:test";
import assert from "node:assert/strict";

import { createAiBudget } from "../src/ai/budget.js";
import { retryAfterMs } from "../src/ai/clients/http.js";
import { AiCallError } from "../src/ai/errors.js";
import { retryDelay, screenListings } from "../src/ai/screen.js";

function memoryRepository() {
  let value = {};
  return {
    async load() {
      return structuredClone(value);
    },
    async save(next) {
      value = structuredClone(next);
    },
  };
}

const items = [1, 2, 3].map((n) => ({
  key: `k${n}`,
  listing: { title: `Data Analyst ${n}`, company: `Company ${n}` },
}));

// Fails with the given codes in turn, then keeps everything.
function client(failures) {
  const calls = [];
  return {
    calls,
    model: "fake",
    async complete({ prompt }) {
      calls.push(prompt);
      const code = failures.shift();
      if (code) throw new AiCallError(code, `failed with ${code}`);
      const keep = [...prompt.matchAll(/^(J\d+) \|/gmu)].map((match) => ({
        ref: match[1],
        why: ["SQL"],
        gaps: [],
      }));
      return { text: JSON.stringify({ keep }), usage: { inputTokens: 100, outputTokens: 10 } };
    },
  };
}

async function screen(model, budget = createAiBudget({ repository: memoryRepository() })) {
  const waits = [];
  const decisions = new Map();
  const result = await screenListings({
    client: model,
    budget,
    allowance: budget.startSearch(),
    providerId: "openai",
    metered: true,
    resume: "SQL",
    items,
    batchSize: 3,
    random: () => 0.5,
    sleep: async (ms) => waits.push(ms),
    onBatch: async (batch) => {
      for (const [key, decision] of batch) decisions.set(key, decision);
    },
  });
  return { ...result, waits, decisions, budget };
}

test("a busy service is tried again with growing, jittered waits", () => {
  const busy = { code: "ai_rate_limited" };
  assert.equal(retryDelay(busy, 0, { random: () => 0.5 }), 1_500);
  assert.equal(retryDelay(busy, 1, { random: () => 0.5 }), 2_500);
  assert.equal(retryDelay(busy, 2), null, "two more tries at most");
  assert.equal(retryDelay({ code: "ai_server_error" }, 1, { random: () => 0 }), 2_000);
  assert.equal(retryDelay({ code: "ai_timeout" }, 0, { random: () => 0 }), 1_000);
  assert.equal(retryDelay({ code: "ai_timeout" }, 1), null, "a timeout gets one more try");
  assert.equal(retryDelay({ code: "ai_bad_output" }, 0), null);
  assert.equal(retryDelay({ code: "ai_quota_exhausted" }, 0), null);
  // The service's own wait wins when it is longer, and a long one is left for later.
  assert.equal(retryDelay({ ...busy, retryAfterMs: 5_000 }, 0, { random: () => 0 }), 5_000);
  assert.equal(retryDelay({ ...busy, retryAfterMs: 60_000 }, 0), null);
});

test("Retry-After is read as seconds or as a date", () => {
  assert.equal(retryAfterMs("5"), 5_000);
  assert.equal(retryAfterMs("1.5"), 1_500);
  const now = Date.parse("2026-11-06T10:00:00Z");
  assert.equal(retryAfterMs("Fri, 06 Nov 2026 10:00:20 GMT", now), 20_000);
  assert.equal(retryAfterMs(""), null);
  assert.equal(retryAfterMs("soon"), null);
});

test("a refusal fails the whole batch without retry, reasking or dropping any listing", async () => {
  assert.equal(retryDelay({ code: "ai_refused" }, 0), null);
  const model = client(["ai_refused"]);
  const result = await screen(model);
  assert.equal(model.calls.length, 1);
  assert.deepEqual(result.waits, []);
  assert.equal(result.decisions.size, 0);
  assert.equal(result.usage.reasked, 0);
  assert.equal(result.usage.retried, 0);
  assert.deepEqual(
    result.failed.map(({ keys, code }) => ({ keys, code })),
    [{ keys: ["k1", "k2", "k3"], code: "ai_refused" }],
  );
});

test("a batch that meets a busy service twice still gets its verdicts", async () => {
  const model = client(["ai_rate_limited", "ai_server_error"]);
  const result = await screen(model);
  assert.equal(model.calls.length, 3);
  assert.deepEqual(result.waits, [1_500, 2_500]);
  assert.equal(result.usage.retried, 2);
  assert.equal(result.usage.calls, 1);
  assert.deepEqual(result.failed, []);
  assert.equal(result.decisions.get("k1").keep, true);
  // The success clears the count toward a pause, so the connection is still open.
  await result.budget.reserve(result.budget.startSearch(), {
    providerId: "openai",
    estimatedTokens: 10,
  });
});

test("a service still busy after its retries fails the batch and pauses the connection", async () => {
  const model = client(["ai_rate_limited", "ai_rate_limited", "ai_rate_limited"]);
  const result = await screen(model);
  assert.equal(model.calls.length, 3);
  assert.deepEqual(
    result.failed.map((entry) => entry.code),
    ["ai_rate_limited"],
  );
  await assert.rejects(
    result.budget.reserve(result.budget.startSearch(), {
      providerId: "openai",
      estimatedTokens: 10,
    }),
    { code: "ai_stopped" },
  );
});

test("a stop during a retry ends without waiting", async () => {
  const budget = createAiBudget({ repository: memoryRepository() });
  const model = client(["ai_rate_limited"]);
  const waits = [];
  const result = await screenListings({
    client: model,
    budget,
    allowance: budget.startSearch(),
    providerId: "openai",
    resume: "SQL",
    items,
    batchSize: 3,
    shouldStop: () => model.calls.length > 0,
    sleep: async (ms) => waits.push(ms),
  });
  assert.equal(model.calls.length, 1);
  assert.deepEqual(waits, []);
  assert.deepEqual(
    result.failed.map((entry) => entry.code),
    ["ai_rate_limited"],
  );
});

test("a stop pressed while waiting to try again sends no further paid request", async () => {
  const budget = createAiBudget({ repository: memoryRepository() });
  const model = client(["ai_rate_limited"]);
  let stopped = false;
  const waits = [];
  const result = await screenListings({
    client: model,
    budget,
    allowance: budget.startSearch(),
    providerId: "openai",
    resume: "SQL",
    items,
    batchSize: 3,
    shouldStop: () => stopped,
    // The stop comes during the wait.
    sleep: async (ms) => {
      waits.push(ms);
      stopped = true;
    },
  });
  assert.equal(model.calls.length, 1, "no request after the stop");
  assert.equal(waits.length, 1);
  assert.deepEqual(
    result.failed.map((entry) => entry.code),
    ["ai_rate_limited"],
  );
});
