import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createAiManager } from "../src/ai/manager.js";
import { createCareerRadarServer } from "../src/server.js";

// A stand-in for the Ollama provider: two installed models, answers in JSON.
function fakeOllama(asked = []) {
  return {
    id: "ollama",
    name: "Ollama (local model)",
    detect: async () => ({ installed: true }),
    status: async () => ({ id: "ollama", state: "ready", installed: true, model: "llama3.1:8b" }),
    capabilities: () => ({ discovery: true, localModel: true, sourceIds: [] }),
    discover: async () => ({ jobs: [] }),
    installedModels: async () => ["llama3.1:8b", "qwen3.5:9b"],
    completionClient: async ({ model } = {}) => ({
      kind: "local",
      model,
      complete: async (input) => {
        asked.push({ model, input });
        return { text: '{"calls":[]}', usage: { inputTokens: 700, outputTokens: 20 } };
      },
    }),
  };
}

function codexReading(usedPercent) {
  return {
    read: async () => ({
      ok: true,
      source: "codex_sessions",
      observedAt: "2026-11-22T01:00:00.000Z",
      readAt: "2026-11-22T01:00:00.000Z",
      weekly: { usedPercent, windowMinutes: 10_080, resetsAt: "2026-11-24T18:14:18.000Z" },
      fiveHour: null,
    }),
  };
}

async function tempRoot(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "career-radar-wallets-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("local-only tiers: qwen is floor and ceiling by default, and its calls show as free", async (t) => {
  const root = await tempRoot(t);
  const asked = [];
  const manager = createAiManager({
    dataRoot: root,
    ollama: fakeOllama(asked),
    codexUsage: codexReading(0),
    clock: () => Date.parse("2026-11-22T10:00:00+08:00"),
  });
  const models = manager.agentModels();
  assert.equal(manager.provider.agentModels(), models);
  await models.ask({ tier: "floor", system: "s", prompt: "p", applicationId: "a1", org: "Raine" });
  await models.ask({ tier: "ceiling", system: "s", prompt: "p", applicationId: "a1" });
  assert.deepEqual(
    asked.map((entry) => entry.model),
    ["qwen3.5:9b", "qwen3.5:9b"],
  );
  const status = await manager.walletStatus();
  assert.equal(status.wallet.id, "local");
  assert.equal(status.wallet.free, true);
  assert.equal(status.wallet.remainingShare, 1);
  assert.deepEqual(
    {
      label: status.tiers.floor.label,
      free: status.tiers.floor.free,
      calls: status.tiers.floor.calls,
    },
    { label: "本机 · qwen3.5:9b", free: true, calls: 1 },
  );
  assert.equal(status.tiers.ceiling.calls, 1);
  assert.equal(status.applications[0].org, "Raine");
  assert.deepEqual(status.local, { calls: 2, tokens: 1440 });
  // Screening's own ledger is not charged for local calls.
  assert.equal((await manager.view()).usage.today.calls, 0);
});

test("a Codex ceiling shows the Codex wallet with Codex's own weekly reading", async (t) => {
  const root = await tempRoot(t);
  const manager = createAiManager({
    dataRoot: root,
    ollama: fakeOllama(),
    codexUsage: codexReading(57),
    locateCli: async () => null,
    clock: () => Date.parse("2026-11-22T10:00:00+08:00"),
  });
  await manager.update({ provider: "codex-cli" });
  // With a plan the agent model is the plan's own; here the person put the local model first.
  assert.equal((await manager.walletStatus()).tiers.floor.label, "Codex · gpt-6-luna · low");
  await manager.updateTiers({
    tiers: {
      floor: { provider: "ollama", model: "qwen3.5:9b" },
      ceiling: { provider: "codex-cli", model: "gpt-6.1-sol", effort: "low" },
    },
  });
  const status = await manager.walletStatus();
  assert.equal(status.wallet.id, "codex-plan");
  assert.equal(status.wallet.unit, "percent");
  assert.equal(status.wallet.weekly.usedPercent, 57);
  assert.equal(status.wallet.weekly.line, 80);
  assert.equal(status.wallet.allowanceToday, 7.5);
  assert.equal(status.tiers.floor.label, "本机 · qwen3.5:9b");
  assert.equal(status.tiers.ceiling.label, "Codex · gpt-6.1-sol · low");
  assert.equal(status.canFloorOnly, false);
  // The Codex CLI is not installed here: the ceiling call fails before spending anything.
  await assert.rejects(
    manager.agentModels().ask({ tier: "ceiling", system: "s", prompt: "p" }),
    (error) => error.code === "ai_cli_missing",
  );
  assert.equal((await manager.walletStatus()).wallet.usedToday, 0);
  // "Continue with the floor only" needs a local floor, which this has.
  const floorOnly = await manager.resumeWallet("codex-plan", { mode: "floor_only" });
  assert.equal(floorOnly.wallet.floorOnly, true);
  await assert.rejects(manager.resumeWallet("codex-plan", { mode: "hurry" }), /继续方式/u);
  await assert.rejects(manager.resumeWallet("someone-else", {}), /未知的钱包/u);
});

test("tier settings: checked, saved, and kept when other AI settings change", async (t) => {
  const root = await tempRoot(t);
  const manager = createAiManager({
    dataRoot: root,
    ollama: fakeOllama(),
    codexUsage: codexReading(10),
    locateCli: async () => null,
  });
  let view = await manager.tiersView();
  assert.equal(view.custom, false);
  assert.deepEqual(view.candidates.local, ["llama3.1:8b", "qwen3.5:9b"]);
  assert.ok(view.candidates.plans.find((plan) => plan.provider === "codex-cli").models.length >= 2);
  await assert.rejects(
    manager.updateTiers({
      tiers: {
        floor: { provider: "codex-cli", model: "gpt-6-luna", effort: "low" },
        ceiling: { provider: "claude-cli", model: "claude-sonnet-5-5", effort: "medium" },
      },
    }),
    /同一会员/u,
  );
  view = await manager.updateTiers({
    tiers: {
      floor: { provider: "ollama", model: "qwen3.5:9b" },
      ceiling: { provider: "claude-cli", model: "claude-sonnet-5-5", effort: "medium" },
      allowPlanFacts: true,
    },
    limits: { toolCalls: 90, paidUnits: { usd: 0.1 } },
    agent: true,
    wallets: { "claude-plan": { dailyAllowance: 2 } },
    prices: { "openai:gpt-6-luna": { input: 0.2, output: 1.6 } },
  });
  assert.equal(view.custom, true);
  assert.equal(view.tiers.allowPlanFacts, true);
  assert.equal(view.limits.toolCalls, 90);
  assert.equal(view.agent, true);
  await assert.rejects(manager.updateTiers({ agent: "yes" }), /开或关/u);
  assert.deepEqual(view.limits.paidUnits, { usd: 0.1, percent: 1 });
  assert.equal(view.wallets["claude-plan"].dailyAllowance, 2);
  assert.equal(view.prices["openai:gpt-6-luna"].input, 0.2);
  await assert.rejects(
    manager.updateTiers({ wallets: { "codex-plan": { reserve: 200 } } }),
    /保留额度/u,
  );
  // Changing the screening connection keeps the tiers.
  await manager.update({ provider: "claude-cli" });
  view = await manager.tiersView();
  assert.equal(view.tiers.ceiling.model, "claude-sonnet-5-5");
  const saved = JSON.parse(await readFile(path.join(root, "ai-settings.json"), "utf8"));
  assert.equal(saved.applyLimits.toolCalls, 90);
  assert.equal(saved.applyAgent, true);
  // Turning the privacy choice off alone keeps the chosen models.
  view = await manager.updateTiers({ tiers: { allowPlanFacts: false } });
  assert.equal(view.tiers.allowPlanFacts, false);
  assert.equal(view.custom, true);
  view = await manager.updateTiers({ reset: true });
  assert.equal(view.custom, false);
});

test("the three routes answer the usage ring, the tier settings and the pause buttons", async (t) => {
  const root = await tempRoot(t);
  const server = createCareerRadarServer({
    dataRoot: root,
    localModelProvider: fakeOllama(),
    allowPlanCli: false,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (pathname, method = "GET", body) => {
    const response = await fetch(base + pathname, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const ring = await call("/api/ai/wallet-status");
  assert.equal(ring.status, 200);
  assert.equal(ring.body.wallet.id, "local");
  assert.equal(ring.body.tiers.ceiling.label, "本机 · qwen3.5:9b");
  const tiers = await call("/api/ai/tiers");
  assert.equal(tiers.status, 200);
  // Plans are not offered in this deployment.
  assert.deepEqual(tiers.body.candidates.plans, []);
  const refused = await call("/api/ai/tiers", "PUT", {
    tiers: {
      floor: { provider: "codex-cli", model: "gpt-6-luna" },
      ceiling: { provider: "codex-cli", model: "gpt-6.2-sol" },
    },
  });
  assert.equal(refused.status, 400);
  const saved = await call("/api/ai/tiers", "PUT", { limits: { minutes: 20 } });
  assert.equal(saved.body.limits.minutes, 20);
  const resumed = await call(`/api/ai/wallets/${encodeURIComponent("api:openai")}/resume`, "POST", {
    mode: "floor_only",
  });
  assert.equal(resumed.status, 200);
  const unknown = await call("/api/ai/wallets/codex-plan/resume", "POST", {});
  assert.equal(unknown.status, 400);
});
