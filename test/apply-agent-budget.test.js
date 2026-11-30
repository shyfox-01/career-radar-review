// The agent's sessions go through the app's own model path: budget.js and the wallets hold
// every paid session, the application's backstop caps stop it with its progress kept, and the
// CLI reaches the page only through the app's MCP server and tool host.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { AT, agentRunner, bankOf, scriptedAgent, text } from "./apply-agent-harness.js";
import { APPLICATION_LIMITS } from "../src/apply/agent/limits.js";
import { createAgentModels } from "../src/apply/agent/models.js";
import { createAiBudget } from "../src/ai/budget.js";
import { createWallets } from "../src/ai/wallets.js";
import { createClaudeCliClient, createCodexCliClient } from "../src/ai/clients/cli.js";

const FAKE_CLI = fileURLToPath(
  new URL("./fixtures/apply/agent/fake-agent-cli.mjs", import.meta.url),
);
const BANK = bankOf([
  ["full_name", "Ada Example", "Full name"],
  ["city", "Singapore", "City"],
]);
const PAGES = (n = 1) =>
  Array.from({ length: n }, (_, i) => ({
    step: `Step ${i + 1}`,
    fields: [text(`name${i}`, "Full name"), text(`star${i}`, "Your favourite constellation?")],
    nav: i + 1 < n ? "next" : "submit",
  }));
const stopOf = (app) => [app.state, app.reason, app.agent?.stop?.reason];

function memoryRepository() {
  let saved = {};
  return {
    load: async () => structuredClone(saved),
    save: async (value) => {
      saved = structuredClone(value);
    },
  };
}
// The fake CLI is a Node script; the clients run it as they would run the real program.
const viaNode = (command, args, options) => spawn(process.execPath, [FAKE_CLI, ...args], options);

function plan({ provider = "claude-cli", allowPlanFacts = true, client } = {}) {
  const clock = () => new Date(AT);
  const wallets = createWallets({ repository: memoryRepository(), clock });
  const budget = createAiBudget({ repository: memoryRepository(), clock, wallets });
  const models = createAgentModels({
    budget,
    wallets,
    getTiers: async () => ({
      floor: {
        provider,
        model: provider === "claude-cli" ? "claude-haiku-5-5" : "gpt-6-luna",
        effort: "low",
      },
      ceiling: {
        provider,
        model: provider === "claude-cli" ? "claude-sonnet-5-5" : "gpt-6.1-sol",
        effort: "low",
      },
      allowPlanFacts,
    }),
    clientFor: async () =>
      client ??
      (provider === "claude-cli"
        ? createClaudeCliClient({ file: "claude", model: "claude-haiku-5-5", spawnImpl: viaNode })
        : createCodexCliClient({ file: "codex", model: "gpt-6-luna", spawnImpl: viaNode })),
    clock: () => clock().getTime(),
  });
  return { models, wallets, budget };
}

for (const provider of ["claude-cli", "codex-cli"])
  test(`a ${provider} session drives the page over MCP and its use is booked in the wallet`, async () => {
    const { models, wallets, budget } = plan({ provider });
    const h = await agentRunner({ pages: PAGES(), bank: BANK, model: models });
    const app = await h.start();
    // The fake CLI filled the name through the tools, and "submit" was no tool.
    assert.equal(h.driver.fields().find((f) => f.key === "name0").value, "Ada Example");
    assert.ok(app.agentFills.some((f) => f.fieldKey === "name0" && f.how === "library"));
    assert.deepEqual(
      h.driver.events.filter(([kind]) => kind === "click"),
      [],
    );
    const wallet = await wallets.status(provider === "claude-cli" ? "claude-plan" : "codex-plan");
    assert.equal(wallet.applicationsToday.length, 1);
    if (provider === "claude-cli") assert.equal(app.agent.limits.paid.usd, 0.004);
    assert.equal((await budget.status()).today.calls, 1);
    await models.close();
  });

test("without the person's leave, a plan model never runs the agent; the rules and cards go on", async () => {
  let ran = 0;
  const { models } = plan({
    allowPlanFacts: false,
    client: { agentSession: async () => ran++, complete: async () => ({ text: "{}" }) },
  });
  const h = await agentRunner({ pages: PAGES(), bank: BANK, model: models });
  const app = await h.start();
  assert.equal(ran, 0);
  assert.equal(app.state, "waiting_answers");
  assert.equal(app.agentFills, undefined);
  assert.equal(h.driver.fields().find((f) => f.key === "name0").value, "Ada Example");
});

test("an application's spending never goes past its cap: checked before each session", async () => {
  let sessions = 0;
  const { models } = plan({
    client: {
      agentSession: async ({ mcp }) => {
        sessions++;
        assert.equal(mcp.name, "career");
        return {
          usage: { inputTokens: 9000, outputTokens: 300 },
          costUsd: 0.04,
          outcome: "success",
        };
      },
    },
  });
  const limits = { ...APPLICATION_LIMITS, paidUnits: { usd: 0.03, percent: 1 } };
  const tiers = {
    floor: { provider: "claude-cli", model: "claude-haiku-5-5", effort: "low" },
    ceiling: { provider: "claude-cli", model: "claude-sonnet-5-5", effort: "low" },
  };
  const h = await agentRunner({ pages: PAGES(), bank: BANK, model: models, limits, tiers });
  const app = await h.start();
  // The first session (0.04) passed the cap: the stronger model's session is never started.
  assert.equal(sessions, 1);
  assert.deepEqual(stopOf(app), ["waiting_answers", "budget_limit", "budget:paid"]);
});

test("the tool-call backstop stops a session going round in circles; one more try raises it", async () => {
  const model = scriptedAgent(async ({ call }) => {
    for (let i = 0; i < 50; i++) {
      const out = await call("read_page");
      if (/backstop was reached/u.test(out)) return;
    }
  });
  const limits = { ...APPLICATION_LIMITS, toolCalls: 6 };
  const h = await agentRunner({ pages: PAGES(), bank: BANK, model, limits });
  let app = await h.start();
  assert.deepEqual(stopOf(app), ["waiting_answers", "budget_limit", "budget:tool_calls"]);
  assert.equal(app.agent.limits.toolCalls, 6);
  const card = (await h.runner.state()).todo.find((t) => t.type === "agent_stop");
  assert.equal(card.canRetry, true);
  await h.runner.retryAgent("a1");
  for (let i = 0; i < 3; i++) await h.runner.waitIdle();
  app = (await h.runner.state()).applications[0];
  assert.equal(app.agent.limits.toolCalls, 9);
  assert.equal(app.agent.limits.extended, true);
  await assert.rejects(h.runner.retryAgent("a1"), /已重试过一次/u);
});

test("a wallet at its line stops the application before the session starts", async () => {
  let sessions = 0;
  const { models, wallets } = plan({
    client: { agentSession: async () => sessions++ },
  });
  await wallets.configure("claude-plan", { dailyAllowance: 0 });
  const h = await agentRunner({ pages: PAGES(), bank: BANK, model: models });
  const app = await h.start();
  assert.equal(sessions, 0);
  assert.equal(app.state, "waiting_answers");
  assert.equal(app.reason, "wallet_paused");
});

test("a session that ends without finishing gets the stronger model once; then the person", async () => {
  const tiers = [];
  const model = scriptedAgent(async ({ call, tier }) => {
    tiers.push(tier);
    await call("read_page");
    if (tier === "ceiling") await call("finish", { summary: "handled" });
  });
  const h = await agentRunner({
    pages: PAGES(),
    bank: BANK,
    model,
    tiers: {
      floor: { provider: "claude-cli", model: "claude-haiku-5-5", effort: "low" },
      ceiling: { provider: "claude-cli", model: "claude-sonnet-5-5", effort: "low" },
    },
  });
  const app = await h.start();
  assert.deepEqual(tiers, ["floor", "ceiling"]);
  assert.equal(app.state, "waiting_answers");
  assert.equal(app.reason, "questions");
});
