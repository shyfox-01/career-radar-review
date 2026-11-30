import test from "node:test";
import assert from "node:assert/strict";

import { AiBudgetError, createAiBudget } from "../src/ai/budget.js";
import {
  createWallets,
  DEFAULT_PERCENT_PER_CALL,
  UNREAD_DAILY_PERCENT,
  walletIdFor,
} from "../src/ai/wallets.js";

function memoryRepository(initial = {}) {
  let saved = structuredClone(initial);
  return {
    load: async () => structuredClone(saved),
    save: async (value) => {
      saved = structuredClone(value);
    },
    get value() {
      return saved;
    },
  };
}

function fakeClock(start = "2026-11-22T10:00:00+08:00") {
  let at = Date.parse(start);
  const clock = () => new Date(at);
  clock.advance = (ms) => {
    at += ms;
  };
  clock.set = (iso) => {
    at = Date.parse(iso);
  };
  return clock;
}

function codexReading(usedPercent, { observedAt, resetsAt = "2026-11-25T02:00:00+08:00" } = {}) {
  let current = { usedPercent, observedAt, resetsAt };
  return {
    set(next) {
      current = { ...current, ...next };
    },
    async read() {
      return {
        ok: true,
        source: "codex_sessions",
        observedAt: current.observedAt,
        readAt: current.observedAt,
        weekly: {
          usedPercent: current.usedPercent,
          windowMinutes: 10_080,
          resetsAt: new Date(current.resetsAt).toISOString(),
        },
        fiveHour: null,
      };
    },
  };
}

test("wallets go by source: Codex and Claude plans, each API key, and the local model", () => {
  assert.equal(walletIdFor("codex-cli"), "codex-plan");
  assert.equal(walletIdFor("claude-cli"), "claude-plan");
  assert.equal(walletIdFor("openai"), "api:openai");
  assert.equal(walletIdFor("deepseek"), "api:deepseek");
  assert.equal(walletIdFor("ollama"), "local");
});

test("a call reserves its worst case and settles to the real dollars", async () => {
  const clock = fakeClock();
  const repository = memoryRepository();
  const wallets = createWallets({ repository, clock });
  const ticket = await wallets.reserve("claude-plan", {
    estimateUnits: 0.05,
    applicationId: "app-1",
    tier: "ceiling",
    model: "claude-sonnet-5-5:medium",
  });
  let status = await wallets.status("claude-plan");
  assert.equal(status.usedToday, 0.05);
  await wallets.settle(ticket, { costUsd: 0.0012, usage: { inputTokens: 900, outputTokens: 40 } });
  status = await wallets.status("claude-plan");
  assert.equal(status.usedToday, 0.0012);
  assert.equal(status.allowanceToday, 1);
  assert.equal(status.remainingShare, 0.999);
  const app = await wallets.application("app-1");
  assert.equal(app.units, 0.0012);
  assert.deepEqual(app.calls, { floor: 0, ceiling: 1 });
  assert.equal(app.tokens, 940);
  // Saved after each change, so a restart keeps it.
  const again = createWallets({ repository, clock });
  assert.equal((await again.status("claude-plan")).usedToday, 0.0012);
});

test("the daily allowance pauses the wallet once, with one notice, and a new day lifts it", async () => {
  const clock = fakeClock();
  const notices = [];
  const wallets = createWallets({
    repository: memoryRepository(),
    clock,
    onPause: (event) => notices.push(event),
  });
  await wallets.configure("api:openai", { dailyAllowance: 0.1 });
  const first = await wallets.reserve("api:openai", { estimateUnits: 0.06 });
  await wallets.settle(first, { costUsd: 0.06 });
  await assert.rejects(
    wallets.reserve("api:openai", { estimateUnits: 0.06 }),
    (error) =>
      error instanceof AiBudgetError &&
      error.code === "wallet_paused" &&
      error.pauseReason === "daily",
  );
  // Asking again does not notify again.
  await assert.rejects(wallets.reserve("api:openai", { estimateUnits: 0.01 }), /额度已用完/u);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].walletId, "api:openai");
  assert.equal(notices[0].reason, "daily");
  assert.match(notices[0].message, /今日/u);
  const paused = await wallets.status("api:openai");
  assert.equal(paused.paused, true);
  assert.equal(paused.pauseReason, "daily");
  clock.advance(24 * 3_600_000);
  const next = await wallets.status("api:openai");
  assert.equal(next.paused, false);
  assert.equal(next.usedToday, 0);
  await wallets.reserve("api:openai", { estimateUnits: 0.06 });
});

test("raising today's allowance lifts a daily pause; plain resume lifts it until the next call", async () => {
  const clock = fakeClock();
  const wallets = createWallets({ repository: memoryRepository(), clock });
  await wallets.configure("claude-plan", { dailyAllowance: 0.01 });
  await assert.rejects(wallets.reserve("claude-plan", { estimateUnits: 0.05 }), /额度已用完/u);
  const raised = await wallets.configure("claude-plan", { dailyAllowance: 2 });
  assert.equal(raised.paused, false);
  await wallets.reserve("claude-plan", { estimateUnits: 0.05 });
});

test("the Codex reserve line pauses at 80% of the week and uses the larger of log and estimate", async () => {
  const clock = fakeClock("2026-11-22T10:00:00+08:00");
  const reading = codexReading(79.94, { observedAt: "2026-11-22T09:00:00+08:00" });
  const notices = [];
  const wallets = createWallets({
    repository: memoryRepository(),
    clock,
    codexUsage: reading,
    onPause: (event) => notices.push(event),
  });
  // A large allowance, so only the reserve line is in play.
  await wallets.configure("codex-plan", { dailyAllowance: 50 });
  const ticket = await wallets.reserve("codex-plan", { model: "gpt-6.2-sol:medium" });
  assert.equal(ticket.units, DEFAULT_PERCENT_PER_CALL * 1.5);
  await wallets.settle(ticket, { usage: { inputTokens: 26_000, outputTokens: 300 } });
  // The log still says 79.94, but our call (0.03) was after it, so the week stands at 79.97,
  // and the next call's worst case (0.045) would cross the line.
  let status = await wallets.status("codex-plan");
  assert.equal(status.weekly.loggedPercent, 79.94);
  assert.equal(status.weekly.usedPercent, 79.97);
  await assert.rejects(
    wallets.reserve("codex-plan", { model: "gpt-6.2-sol:medium" }),
    (error) => error.pauseReason === "reserve",
  );
  assert.equal(notices.length, 1);
  assert.match(notices[0].message, /80%/u);
  assert.equal(notices[0].resetsAt, new Date("2026-11-25T02:00:00+08:00").toISOString());
  // A newer reading includes our call; estimates before it are dropped, not counted twice.
  reading.set({ usedPercent: 79.97, observedAt: "2026-11-22T10:30:00+08:00" });
  clock.advance(60 * 60_000);
  status = await wallets.status("codex-plan");
  assert.equal(status.weekly.usedPercent, 79.97);
  assert.equal(status.paused, true);
  // Lowering the reserve (raising the line) lifts the pause.
  const lowered = await wallets.configure("codex-plan", { reserve: 10 });
  assert.equal(lowered.paused, false);
  assert.equal(lowered.weekly.line, 90);
  // After the weekly reset the reading counts from zero again.
  clock.set("2026-11-25T03:00:00+08:00");
  status = await wallets.status("codex-plan");
  assert.equal(status.weekly.usedPercent, 0);
});

test("switching models inside a wallet keeps what was used; another wallet has its own", async () => {
  const clock = fakeClock();
  const wallets = createWallets({ repository: memoryRepository(), clock });
  await wallets.configure("api:openai", { dailyAllowance: 1 });
  const a = await wallets.reserve("api:openai", { estimateUnits: 0.8, model: "gpt-6-luna" });
  await wallets.settle(a, { costUsd: 0.8 });
  // Another model in the same wallet sees 20% left.
  const status = await wallets.status("api:openai", { modelKey: "gpt-6.2-sol" });
  assert.equal(status.remainingShare, 0.2);
  await assert.rejects(
    wallets.reserve("api:openai", { estimateUnits: 0.3, model: "gpt-6.2-sol" }),
    /wallet|额度/u,
  );
  // Another API key is another wallet.
  await wallets.reserve("api:deepseek", { estimateUnits: 0.3, model: "deepseek-flash" });
  assert.equal((await wallets.status("api:deepseek")).usedToday, 0.3);
});

test("'about N more applications' needs three applications on that model", async () => {
  const clock = fakeClock();
  const wallets = createWallets({ repository: memoryRepository(), clock });
  await wallets.configure("claude-plan", { dailyAllowance: 1 });
  const spend = async (applicationId, model, usd) => {
    const ticket = await wallets.reserve("claude-plan", {
      estimateUnits: usd,
      applicationId,
      model,
      tier: "ceiling",
    });
    await wallets.settle(ticket, { costUsd: usd });
    clock.advance(60_000);
  };
  await spend("a", "claude-sonnet-5-5:medium", 0.05);
  await spend("b", "claude-sonnet-5-5:medium", 0.05);
  assert.equal(
    (await wallets.status("claude-plan", { modelKey: "claude-sonnet-5-5:medium" })).moreAtThisModel,
    null,
  );
  await spend("c", "claude-sonnet-5-5:medium", 0.05);
  const status = await wallets.status("claude-plan", { modelKey: "claude-sonnet-5-5:medium" });
  // 0.85 left, 0.05 per application.
  assert.equal(status.moreAtThisModel, 17);
  // A model with no applications yet says nothing.
  assert.equal(
    (await wallets.status("claude-plan", { modelKey: "claude-opus-5-5:high" })).moreAtThisModel,
    null,
  );
});

test("Codex's default daily share is what is left above the reserve over the days to reset", async () => {
  const clock = fakeClock("2026-11-22T10:00:00+08:00");
  const wallets = createWallets({
    repository: memoryRepository(),
    clock,
    codexUsage: codexReading(57, { observedAt: "2026-11-22T09:00:00+08:00" }),
  });
  // 80 - 57 = 23 points over 3 days (reset 11-25 02:00), rounded down to half a point.
  const status = await wallets.status("codex-plan");
  assert.equal(status.allowanceToday, 7.5);
  // Fixed for the day: spending does not shrink it a second time.
  const ticket = await wallets.reserve("codex-plan", { model: "gpt-6-luna:low" });
  await wallets.settle(ticket, {});
  assert.equal((await wallets.status("codex-plan")).allowanceToday, 7.5);
  // The next day works it out again, counting our call: (80 - 57.1) / 2 days = 11.45 -> 11.
  clock.advance(24 * 3_600_000);
  assert.equal((await wallets.status("codex-plan")).allowanceToday, 11);
});

test("without Codex's own reading the wallet uses a cautious daily share and says so", async () => {
  const clock = fakeClock();
  const wallets = createWallets({
    repository: memoryRepository(),
    clock,
    codexUsage: { read: async () => ({ ok: false, reason: "no_sessions" }) },
  });
  const status = await wallets.status("codex-plan");
  assert.equal(status.allowanceToday, UNREAD_DAILY_PERCENT);
  assert.equal(status.estimateOnly, true);
  assert.equal(status.readingProblem, "no_sessions");
  // Unknown is never read as "nothing used".
  assert.equal(status.weekly.usedPercent, null);
});

test("a plan's 'usage limit reached' pauses until resumed; floor-only keeps the pause", async () => {
  const clock = fakeClock();
  const notices = [];
  const wallets = createWallets({
    repository: memoryRepository(),
    clock,
    onPause: (event) => notices.push(event),
  });
  await wallets.quotaError("claude-plan");
  assert.equal(notices[0].reason, "quota_error");
  await assert.rejects(wallets.reserve("claude-plan", { estimateUnits: 0.01 }), /额度已用完/u);
  let status = await wallets.resume("claude-plan", { floorOnly: true });
  assert.equal(status.paused, true);
  assert.equal(status.floorOnly, true);
  assert.equal(wallets.floorOnly("claude-plan"), true);
  status = await wallets.resume("claude-plan");
  assert.equal(status.paused, false);
  assert.equal(status.floorOnly, false);
});

test("a call that never reached the model gives its reservation back", async () => {
  const wallets = createWallets({ repository: memoryRepository(), clock: fakeClock() });
  const ticket = await wallets.reserve("api:openai", { estimateUnits: 0.2, applicationId: "x" });
  await wallets.cancel(ticket);
  assert.equal((await wallets.status("api:openai")).usedToday, 0);
  assert.equal((await wallets.application("x")).units, 0);
});

test("an API top-up amount is a hard line too", async () => {
  const wallets = createWallets({ repository: memoryRepository(), clock: fakeClock() });
  await wallets.configure("api:openai", { topUpUsd: 0.1, dailyAllowance: 5 });
  const ticket = await wallets.reserve("api:openai", { estimateUnits: 0.05 });
  await wallets.settle(ticket, { costUsd: 0.1 });
  await assert.rejects(
    wallets.reserve("api:openai", { estimateUnits: 0.01 }),
    (error) => error.pauseReason === "balance",
  );
  const topped = await wallets.configure("api:openai", { topUpUsd: 5 });
  assert.equal(topped.paused, false);
});

test("bad settings are refused before anything is saved", async () => {
  const wallets = createWallets({ repository: memoryRepository(), clock: fakeClock() });
  await assert.rejects(wallets.configure("codex-plan", { reserve: 120 }), /保留额度/u);
  await assert.rejects(wallets.configure("claude-plan", { dailyAllowance: -1 }), /每日/u);
  await assert.rejects(wallets.configure("api:nope", {}), /未知/u);
});

test("escalations are counted per application, and whether the person kept the answer", async () => {
  const wallets = createWallets({ repository: memoryRepository(), clock: fakeClock() });
  await wallets.recordEscalation("app-1", "q:why_company");
  await wallets.recordEscalation("app-1", "q:why_company");
  await wallets.recordEscalation("app-1", "q:salary");
  await wallets.escalationResult("app-1", "q:why_company", true);
  const app = await wallets.application("app-1");
  assert.equal(app.escalations.asked, 2);
  assert.equal(app.escalations.passed, 1);
});

test("budget.js routes a wallet call through the wallet and leaves search calls unchanged", async () => {
  const clock = fakeClock();
  const wallets = createWallets({ repository: memoryRepository(), clock });
  const budget = createAiBudget({
    repository: memoryRepository(),
    clock,
    limits: { perSearchCalls: 1, perDayCalls: 1 },
    wallets,
  });
  // Search calls keep their own limits and touch no wallet.
  const search = budget.startSearch();
  const plain = await budget.reserve(search, { providerId: "openai", estimatedTokens: 100 });
  assert.equal(plain.walletTicket, null);
  await budget.settle(plain, { inputTokens: 50, outputTokens: 10 });
  await assert.rejects(
    budget.reserve(search, { providerId: "openai", estimatedTokens: 100 }),
    /limit/u,
  );
  // A wallet call is limited by the wallet, not by the search limits.
  const ticket = await budget.reserve(budget.startSearch(), {
    providerId: "claude-cli",
    estimatedTokens: 3_000,
    wallet: { id: "claude-plan", estimateUnits: 0.05, applicationId: "a", tier: "floor" },
  });
  const spent = await budget.settle(
    ticket,
    { inputTokens: 900, outputTokens: 30 },
    { costUsd: 0.002 },
  );
  assert.equal(spent.units, 0.002);
  assert.equal((await wallets.status("claude-plan")).usedToday, 0.002);
  // The stop switch still covers wallet calls.
  await budget.stop();
  await assert.rejects(
    budget.reserve(budget.startSearch(), {
      providerId: "claude-cli",
      wallet: { id: "claude-plan", estimateUnits: 0.01 },
    }),
    (error) => error.code === "ai_stopped",
  );
  assert.equal((await wallets.status("claude-plan")).callsToday, 1);
});

test("a wallet that cannot be read keeps paid calls blocked", async () => {
  const wallets = createWallets({
    repository: {
      load: async () => {
        throw new Error("damaged");
      },
      save: async () => {},
    },
    clock: fakeClock(),
  });
  await assert.rejects(wallets.reserve("claude-plan", { estimateUnits: 0.01 }), /damaged/u);
});

test("with Codex's default daily share, the week at its line pauses as 'reserve', not 'daily'", async () => {
  for (const used of [80, 85]) {
    const notices = [];
    const wallets = createWallets({
      repository: memoryRepository(),
      clock: fakeClock("2026-11-22T10:00:00+08:00"),
      codexUsage: codexReading(used, { observedAt: "2026-11-22T09:00:00+08:00" }),
      onPause: (event) => notices.push(event),
    });
    await assert.rejects(
      wallets.reserve("codex-plan", { model: "gpt-6.2-sol:medium" }),
      (error) => error.pauseReason === "reserve",
    );
    const status = await wallets.status("codex-plan");
    assert.equal(status.pauseReason, "reserve", `at ${used}%`);
    assert.match(status.pauseMessage, /本周额度已用 80%/u);
    assert.deepEqual(
      notices.map((n) => n.reason),
      ["reserve"],
    );
  }
});

test("less than half a point left above the line is still today's to use, up to the line", async () => {
  // 79% with the reset three days away: one point left, a third of a point a day.
  const wallets = createWallets({
    repository: memoryRepository(),
    clock: fakeClock("2026-11-22T10:00:00+08:00"),
    codexUsage: codexReading(79, { observedAt: "2026-11-22T09:00:00+08:00" }),
  });
  const ticket = await wallets.reserve("codex-plan", { model: "gpt-6.2-sol:medium" });
  assert.ok(ticket.units > 0);
  const status = await wallets.status("codex-plan");
  assert.equal(status.paused, false);
  assert.equal(status.allowanceToday, 0.5);
});

test("a reserve pause lifts by itself after the weekly reset, the same day", async () => {
  const clock = fakeClock("2026-11-22T09:00:00+08:00");
  const reading = codexReading(85, {
    observedAt: "2026-11-22T08:00:00+08:00",
    resetsAt: "2026-11-22T10:00:00+08:00",
  });
  const wallets = createWallets({ repository: memoryRepository(), clock, codexUsage: reading });
  await assert.rejects(
    wallets.reserve("codex-plan", { model: "gpt-6.2-sol:medium" }),
    (error) => error.pauseReason === "reserve",
  );
  clock.set("2026-11-22T11:00:00+08:00");
  const status = await wallets.status("codex-plan");
  assert.equal(status.weekly.usedPercent, 0);
  assert.equal(status.paused, false);
  assert.ok(status.allowanceToday > 0);
  const ticket = await wallets.reserve("codex-plan", { model: "gpt-6.2-sol:medium" });
  assert.ok(ticket.units > 0);
});

test("calls still in flight count toward the reserve line, so parallel callers stop at it", async () => {
  const pauses = [];
  const wallets = createWallets({
    repository: memoryRepository(),
    clock: fakeClock("2026-11-22T10:00:00+08:00"),
    codexUsage: codexReading(79.94, { observedAt: "2026-11-22T09:00:00+08:00" }),
    onPause: (event) => pauses.push(event.reason),
  });
  await wallets.configure("codex-plan", { dailyAllowance: 50 });
  const tries = await Promise.allSettled(
    Array.from({ length: 5 }, () => wallets.reserve("codex-plan", { model: "gpt-6.2-sol:medium" })),
  );
  const granted = tries.filter((t) => t.status === "fulfilled").map((t) => t.value);
  // 79.94 + 0.045 stays under 80; a second worst case would not.
  assert.equal(granted.length, 1);
  assert.ok(
    tries.filter((t) => t.status === "rejected").every((t) => t.reason.pauseReason === "reserve"),
  );
  for (const ticket of granted) await wallets.settle(ticket, {});
  const status = await wallets.status("codex-plan");
  assert.ok(status.weekly.usedPercent <= 80, String(status.weekly.usedPercent));
  assert.deepEqual(pauses, ["reserve"]);
  // A reservation given back frees its share for the next call.
  const clock2 = fakeClock("2026-11-22T10:00:00+08:00");
  const other = createWallets({
    repository: memoryRepository(),
    clock: clock2,
    codexUsage: codexReading(79.6, { observedAt: "2026-11-22T09:00:00+08:00" }),
  });
  await other.configure("codex-plan", { dailyAllowance: 50 });
  const first = await other.reserve("codex-plan", { model: "gpt-6.2-sol:medium" });
  const second = await other.reserve("codex-plan", { model: "gpt-6.2-sol:medium" });
  await other.cancel(first);
  await other.cancel(second);
  const third = await other.reserve("codex-plan", { model: "gpt-6.2-sol:medium" });
  assert.ok(third.units > 0);
});
