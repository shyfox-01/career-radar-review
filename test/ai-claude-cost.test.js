import test from "node:test";
import assert from "node:assert/strict";

import { createAiBudget } from "../src/ai/budget.js";
import { parseClaudeResult, parseCodexEvents } from "../src/ai/clients/cli.js";
import { AiCallError } from "../src/ai/errors.js";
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

const CLAUDE_TIERS = {
  floor: { provider: "claude-cli", model: "claude-haiku-5-5", effort: "low" },
  ceiling: { provider: "claude-cli", model: "claude-sonnet-5-5", effort: "medium" },
  allowPlanFacts: false,
};

function setup({ reply, tiers = CLAUDE_TIERS, onPause } = {}) {
  const clock = () => new Date("2026-11-22T10:00:00+08:00");
  const wallets = createWallets({ repository: memoryRepository(), clock, onPause });
  const budget = createAiBudget({ repository: memoryRepository(), clock, wallets });
  const calls = [];
  const models = createAgentModels({
    budget,
    wallets,
    getTiers: async () => tiers,
    clientFor: async (tier) => ({
      complete: async (input) => {
        calls.push({ tier, input });
        return reply(input);
      },
    }),
    clock: () => clock().getTime(),
  });
  return { wallets, budget, models, calls };
}

test("the Claude CLI's total_cost_usd is read from its JSON result", () => {
  const answer = parseClaudeResult({
    code: 0,
    stdout: JSON.stringify({
      type: "result",
      subtype: "success",
      result: '{"calls":[]}',
      total_cost_usd: 0.0012,
      usage: { input_tokens: 10, cache_read_input_tokens: 2000, output_tokens: 12 },
    }),
    stderr: "",
  });
  assert.equal(answer.costUsd, 0.0012);
  assert.deepEqual(answer.usage, { inputTokens: 2010, outputTokens: 12 });
  // Without the field nothing is made up.
  const none = parseClaudeResult({
    code: 0,
    stdout: JSON.stringify({ type: "result", subtype: "success", result: "{}" }),
    stderr: "",
  });
  assert.equal("costUsd" in none, false);
});

test("a Codex answer that carries rate limits hands them on; one without has none", () => {
  const events = [
    { type: "thread.started" },
    {
      type: "token_count",
      rate_limits: { primary: { used_percent: 61, window_minutes: 10080, resets_at: 1764000000 } },
    },
    { type: "item.completed", item: { type: "agent_message", text: "{}" } },
    { type: "turn.completed", usage: { input_tokens: 25000, output_tokens: 20 } },
  ];
  const answer = parseCodexEvents({
    code: 0,
    stdout: events.map((event) => JSON.stringify(event)).join("\n"),
    stderr: "",
  });
  assert.equal(answer.rateLimits.weekly.usedPercent, 61);
  const plain = parseCodexEvents({
    code: 0,
    stdout: events
      .filter((event) => event.type !== "token_count")
      .map((event) => JSON.stringify(event))
      .join("\n"),
    stderr: "",
  });
  assert.equal("rateLimits" in plain, false);
});

test("each Claude plan call's own cost adds up in the Claude wallet and on the application", async () => {
  const { wallets, models } = setup({
    reply: () => ({
      text: '{"calls":[]}',
      usage: { inputTokens: 2000, outputTokens: 30 },
      costUsd: 0.0012,
    }),
  });
  for (let i = 0; i < 3; i += 1)
    await models.ask({
      tier: "floor",
      system: "s",
      prompt: "p",
      applicationId: "app-9",
      org: "Raine",
    });
  const status = await wallets.status("claude-plan");
  assert.equal(status.usedToday, 0.0036);
  assert.equal(status.callsToday, 3);
  const app = await wallets.application("app-9");
  assert.equal(app.units, 0.0036);
  assert.equal(app.org, "Raine");
  assert.equal(app.calls.floor, 3);
});

test("the plan's 'usage limit reached' pauses the Claude wallet at once", async () => {
  const notices = [];
  const { wallets, models } = setup({
    onPause: (event) => notices.push(event),
    reply: () => {
      throw new AiCallError(
        "ai_quota_exhausted",
        "The plan's usage limit is reached / 会员额度已用完",
      );
    },
  });
  await assert.rejects(models.ask({ tier: "floor", system: "s", prompt: "p" }), /会员额度已用完/u);
  const status = await wallets.status("claude-plan");
  assert.equal(status.paused, true);
  assert.equal(status.pauseReason, "quota_error");
  assert.equal(notices.length, 1);
  // The next call stops before reaching the plan.
  await assert.rejects(
    models.ask({ tier: "floor", system: "s", prompt: "p" }),
    (error) => error.code === "wallet_paused",
  );
});
