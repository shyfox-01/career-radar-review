import test from "node:test";
import assert from "node:assert/strict";

import { AiCallError } from "../src/ai/errors.js";
import { RETRY_POLICIES, retryWait, withRetries } from "../src/ai/retry.js";

const busy = (retryAfterMs) =>
  Object.assign(
    new AiCallError("ai_rate_limited", "429"),
    retryAfterMs === undefined ? {} : { retryAfterMs },
  );

test("the retry table cannot be changed at run time", () => {
  assert.ok(Object.isFrozen(RETRY_POLICIES));
  for (const policy of Object.values(RETRY_POLICIES)) {
    assert.ok(Object.isFrozen(policy));
    assert.ok(Object.isFrozen(policy.tries));
  }
  assert.ok(Object.isFrozen(RETRY_POLICIES.agentStep.schedule));
});

test("an agent step has one wait for each retry it allows", () => {
  const { agentStep } = RETRY_POLICIES;
  assert.equal(agentStep.tries.ai_rate_limited, agentStep.schedule.length);
});

test("a search waits for what the service names up to 30 s, and gives up beyond it", () => {
  const { search } = RETRY_POLICIES;
  const options = { random: () => 0 };
  assert.equal(retryWait(search, busy(30_000), 0, options), 30_000);
  assert.equal(retryWait(search, busy(30_001), 0, options), null);
  assert.equal(retryWait(search, busy(), 0, options), 1_000);
  assert.equal(retryWait(search, busy(), 1, options), 2_000);
  assert.equal(retryWait(search, busy(), 2, options), null);
  assert.equal(retryWait(search, new AiCallError("ai_timeout", "t"), 1, options), null);
});

test("an agent step caps a named wait at 60 s and retries only a typed 429", () => {
  const { agentStep } = RETRY_POLICIES;
  assert.equal(retryWait(agentStep, busy(60_001), 0), 60_000);
  assert.equal(retryWait(agentStep, busy(0), 0), 0);
  assert.deepEqual(
    [0, 1, 2, 3].map((attempt) => retryWait(agentStep, busy(), attempt)),
    [2_000, 4_000, 8_000, null],
  );
  const plain = Object.assign(new Error("429"), { code: "ai_rate_limited" });
  assert.equal(retryWait(agentStep, plain, 0), null);
  assert.equal(retryWait(agentStep, new AiCallError("ai_server_error", "5xx"), 0), null);
});

test("the single-try row never waits", () => {
  for (const error of [busy(), busy(0), new AiCallError("ai_timeout", "t"), null])
    assert.equal(retryWait(RETRY_POLICIES.none, error, 0), null);
});

test("a single try calls once and passes the same error up", async () => {
  const error = busy(0);
  let calls = 0;
  const waits = [];
  await assert.rejects(
    withRetries(
      async () => {
        calls += 1;
        throw error;
      },
      { policy: RETRY_POLICIES.none, sleep: async (ms) => waits.push(ms) },
    ),
    (thrown) => thrown === error,
  );
  assert.equal(calls, 1);
  assert.deepEqual(waits, []);
});
