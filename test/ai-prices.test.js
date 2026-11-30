import test from "node:test";
import assert from "node:assert/strict";

import { createAiBudget } from "../src/ai/budget.js";
import { AiCallError } from "../src/ai/errors.js";
import {
  callCostUsd,
  cleanPrices,
  createRateGate,
  estimateCallUsd,
  priceFor,
  RATE_LIMIT_WAITS_MS,
  UNPRICED_CALL_USD,
  withRateLimitRetries,
} from "../src/ai/prices.js";
import { createWallets } from "../src/ai/wallets.js";
import { createAgentModels } from "../src/apply/agent/models.js";

function memoryRepository() {
  let saved = {};
  return {
    load: async () => structuredClone(saved),
    save: async (value) => {
      saved = structuredClone(value);
    },
  };
}

test("an API call costs input tokens x input price plus output tokens x output price", () => {
  const price = { input: 0.25, output: 2, checkedAt: "2026-11-22" };
  const cost = callCostUsd({ inputTokens: 4_000, outputTokens: 500 }, price);
  assert.equal(cost.estimated, false);
  assert.equal(cost.usd, 0.002);
  assert.equal(estimateCallUsd({ promptTokens: 4_000, maxOutputTokens: 1_000 }, price), 0.003);
});

test("a model without a price counts a cautious fixed amount per call, marked as an estimate", () => {
  assert.deepEqual(callCostUsd({ inputTokens: 1e6, outputTokens: 1e6 }, null), {
    usd: UNPRICED_CALL_USD,
    estimated: true,
  });
  assert.equal(priceFor("openai", "gpt-6-luna", {}), null);
  const overrides = cleanPrices({
    "openai:gpt-6-luna": { input: 0.2, output: 1.6, checkedAt: "2026-11-20" },
  });
  assert.deepEqual(priceFor("openai", "gpt-6-luna", overrides), {
    input: 0.2,
    output: 1.6,
    checkedAt: "2026-11-20",
  });
});

test("price settings drop malformed entries", () => {
  assert.deepEqual(
    cleanPrices({
      "openai:gpt-6-luna": { input: "0.2", output: 1 },
      "no colon": { input: 1, output: 1 },
      "openai:bad model": { input: 1, output: 1 },
      "openai:neg": { input: -1, output: 1 },
      "openai:date": { input: 1, output: 1, checkedAt: "yesterday" },
    }),
    {
      "openai:gpt-6-luna": { input: 0.2, output: 1, checkedAt: null },
      "openai:date": { input: 1, output: 1, checkedAt: null },
    },
  );
});

test("'too many requests' is retried after 2, 4 and 8 seconds, then given up", async () => {
  const waits = [];
  let attempts = 0;
  await assert.rejects(
    withRateLimitRetries(
      async () => {
        attempts += 1;
        throw new AiCallError("ai_rate_limited", "Too many requests (HTTP 429) / 请求太频繁");
      },
      { sleep: async (ms) => waits.push(ms) },
    ),
    (error) => error.code === "ai_rate_limited",
  );
  assert.equal(attempts, 4);
  assert.deepEqual(waits, [...RATE_LIMIT_WAITS_MS]);
});

test("the wait the service names is used, and other errors are not retried", async () => {
  const waits = [];
  let attempts = 0;
  const result = await withRateLimitRetries(
    async () => {
      attempts += 1;
      if (attempts === 1)
        throw Object.assign(new AiCallError("ai_rate_limited", "429"), { retryAfterMs: 1500 });
      return "ok";
    },
    { sleep: async (ms) => waits.push(ms) },
  );
  assert.equal(result, "ok");
  assert.deepEqual(waits, [1500]);
  let failed = 0;
  await assert.rejects(
    withRateLimitRetries(
      async () => {
        failed += 1;
        throw new AiCallError("ai_server_error", "500");
      },
      { sleep: async () => {} },
    ),
  );
  assert.equal(failed, 1);
});

test("the request rate per key is held to its requests per minute", async () => {
  let now = 0;
  const waits = [];
  const gate = createRateGate({
    rpm: 2,
    clock: () => now,
    sleep: async (ms) => {
      waits.push(ms);
      now += ms;
    },
  });
  await gate.take();
  await gate.take();
  assert.deepEqual(waits, []);
  await gate.take();
  assert.deepEqual(waits, [30_000]);
});

test("an API call through the agent: priced from its tokens, retried on 429, settled once", async () => {
  const clock = () => new Date("2026-11-22T10:00:00+08:00");
  const wallets = createWallets({ repository: memoryRepository(), clock });
  const budget = createAiBudget({ repository: memoryRepository(), clock, wallets });
  let attempts = 0;
  const waits = [];
  const models = createAgentModels({
    budget,
    wallets,
    getTiers: async () => ({
      floor: { provider: "ollama", model: "qwen3.5:9b" },
      ceiling: { provider: "openai", model: "gpt-6-luna" },
      allowPlanFacts: false,
    }),
    getPrices: async () => ({
      "openai:gpt-6-luna": { input: 1, output: 10, checkedAt: "2026-11-22" },
    }),
    clientFor: async () => ({
      complete: async () => {
        attempts += 1;
        if (attempts < 3) throw new AiCallError("ai_rate_limited", "429");
        return { text: "{}", usage: { inputTokens: 1_000, outputTokens: 100 } };
      },
    }),
    sleep: async (ms) => waits.push(ms),
    clock: () => clock().getTime(),
  });
  const answer = await models.ask({
    tier: "ceiling",
    system: "s",
    prompt: "p",
    applicationId: "a",
  });
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [2_000, 4_000]);
  assert.equal(answer.walletId, "api:openai");
  assert.equal(answer.unit, "usd");
  assert.equal(answer.units, 0.002);
  const status = await wallets.status("api:openai");
  assert.equal(status.usedToday, 0.002);
  assert.equal(status.callsToday, 1);
});
