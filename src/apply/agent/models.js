// The one way the application agent reaches a model. `session` runs one agent session on a
// page (a CLI with the app's MCP tools, or a tool-calling loop on the local model); `ask` is a
// single answer (the page-state question). Both pick the floor or ceiling client, keep
// personal facts away from plan and API models unless the person allowed it, check the
// application's caps, reserve in the usage ledger and the wallet (budget.js, so every paid
// call still goes through it), and settle to what was really used.

import { AiBudgetError, QUOTA_ERRORS } from "../../ai/budget.js";
import { AiCallError } from "../../ai/errors.js";
import { findPreset } from "../../ai/presets.js";
import { estimateCallUsd, priceFor, createRateGate } from "../../ai/prices.js";
import { RETRY_POLICIES, withRetries } from "../../ai/retry.js";
import { estimateTokens } from "../../ai/screen.js";
import { isLocalTier, tierModelKey, tierWallet } from "../../ai/tiers.js";
import { walletUnit } from "../../ai/wallets.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MCP_SERVER_NAME, createToolHost, mcpLaunch, mcpServerSource } from "./host.js";
import { APPLICATION_LIMITS, checkLimits, paidLeft, recordSpend, remainingMs } from "./limits.js";
import { runOllamaSession } from "./ollama-session.js";

export const TIER_TIMEOUTS_MS = Object.freeze({ floor: 30_000, ceiling: 120_000, codex: 300_000 });
// A Claude session's own fuse (--max-budget-usd), under the application's paid cap.
export const CLAUDE_SESSION_FUSE_USD = 0.15;
// The tokens one plan session is counted at in the usage ledger before it reports: about 25
// tool steps of a page with the library and the resume in view. Its dollars are reserved at
// its fuse (session, below).
const SESSION_TOKENS = { prompt: 40_000, output: 3_000 };
// A Claude plan call with no price entry is reserved at this many dollars.
export const CLAUDE_UNPRICED_RESERVE_USD = 0.05;
const MAX_AGENT_OUTPUT = 4_000;
// Errors raised before the request reached a model, so the call cost nothing.
const NO_COST = new Set([
  "ai_rate_limited",
  "ai_unreachable",
  "ai_cli_missing",
  "ai_auth_failed",
  "ai_cancelled",
  "local_model_unavailable",
]);

export class AgentStopError extends Error {
  constructor(reason) {
    super(`The application reached a cap: ${reason}`);
    this.name = "AgentStopError";
    this.code = reason;
    this.reason = reason;
  }
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu;
const PHONE_LIKE = /\+?\d[\d\s().-]{6,18}\d/gu;
// A mainland mobile number, whatever separates its digits (138/0013/8000 too).
const CN_MOBILE = /(?<!\d)1[3-9]\d(?:[\s./-]?\d){8}(?!\d)/gu;
const NATIONAL_ID = /\b(?:[STFGM]\d{7}[A-Z]|\d{17}[\dXx]|[A-Z]{1,2}\d{6,8}[A-Z0-9]?)\b/gu;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

// A decimal digit of any script as 0-9: digits come in runs of ten starting at zero.
function digitValue(digit) {
  const code = digit.codePointAt(0);
  let start = code;
  while (/\p{Nd}/u.test(String.fromCodePoint(start - 1))) start--;
  return String((code - start) % 10);
}

// One character as the checks below read it: full-width and other compatibility forms
// (１３８, ＠, 𝟏, the ideographic space) as their plain forms, accents dropped, a digit of
// any script as 0-9, and the dashes and dots people put between digits as "-".
function foldChar(char) {
  return char
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/\p{Nd}/gu, digitValue)
    .replace(/[‐-―−·‧・]/gu, "-");
}

// The folded text, and for each of its units where it came from in the original, so what is
// found in the folded text is cut out of the original and everything else stays as written.
function foldedView(text) {
  let folded = "";
  const from = [];
  const to = [];
  let at = 0;
  for (const char of text) {
    const piece = foldChar(char);
    if (!piece && to.length && to.at(-1) === at) to[to.length - 1] = at + char.length;
    for (let i = 0; i < piece.length; i++) {
      from.push(at);
      to.push(at + char.length);
    }
    folded += piece;
    at += char.length;
  }
  return { folded, from, to };
}

// Number-shaped text that is not a phone number: year ranges, dates, a period of study or
// work (2019.09-2023.06), a compact date (20230601) and a pay range (8000-12000元, $4000 - 6000).
function notPhone(match, folded, start) {
  const text = match.trim();
  if (text.replace(/\D/gu, "").length < 8) return true;
  if (/^(?:19|20)\d{2}\s*[-/.]\s*(?:19|20)\d{2}$/u.test(text)) return true;
  if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/u.test(text)) return true;
  if (/^(?:19|20)\d{2}[-/.]\d{1,2}\s*-\s*(?:19|20)\d{2}[-/.]\d{1,2}$/u.test(text)) return true;
  if (/^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/u.test(text)) return true;
  if (/^\d{3,6}\s*-\s*\d{3,6}$/u.test(text)) {
    const after = folded.slice(start + match.length, start + match.length + 4);
    const before = folded.slice(Math.max(0, start - 8), start);
    if (/^\s*(?:元|万|千|k\b|K\b|\/|per\b)/u.test(after)) return true;
    if (/(?:薪|工资|salary|pay|\$|¥|SGD|HKD|RMB|CNY)\s*:?\s*$/iu.test(before)) return true;
  }
  return false;
}

// One of the person's own values, matched in the folded text: accents and width do not
// matter, any run of spaces matches any run. A value that starts or ends with a letter or
// digit of a spaced script (Latin, Greek, Cyrillic) matches only as a whole word; Chinese,
// Japanese and Korean are written without spaces, so there it matches inside a sentence too.
function valueRegex(value) {
  const folded = [...String(value ?? "")].map(foldChar).join("").trim().replace(/\s+/gu, " ");
  if (folded.length < 3) return null;
  const spaced = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}]/u;
  const body = [...folded].map((c) => (c === " " ? "\\s+" : escapeRegExp(c))).join("");
  // A number (a postal code) only must not be part of a longer number; letters may touch it.
  const edge = (char, look) =>
    /\p{N}/u.test(char)
      ? `(?${look}\\p{N})`
      : spaced.test(char)
        ? `(?${look}[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{N}])`
        : "";
  const before = edge(folded[0], "<!");
  const after = edge(folded.at(-1), "!");
  return { length: folded.length, pattern: new RegExp(`${before}${body}${after}`, "giu") };
}

// Contact details are never sent to a plan or API model, even when the person allowed
// facts: e-mail addresses, phone numbers, ID numbers, and any of the person's own contact
// values the caller names. Year ranges, dates and pay ranges stay.
// The shapes go first, so a short value (a postal code) is never cut out of the middle of a
// phone number, leaving the rest of its digits in view; then the person's own values, the
// longest first. Only what is found is replaced: the rest of the text reaches the model as
// the page wrote it, so a menu option the model names still matches the page.
export function redactContacts(text, privateValues = []) {
  const original = String(text ?? "");
  const { folded, from, to } = foldedView(original);
  const cuts = [];
  const cut = (start, end, label) => {
    if (end <= start) return;
    const a = from[start];
    const b = to[end - 1];
    if (cuts.some((c) => a < c.b && c.a < b)) return;
    cuts.push({ a, b, label });
  };
  for (const m of folded.matchAll(EMAIL)) cut(m.index, m.index + m[0].length, "[邮箱]");
  for (const m of folded.matchAll(NATIONAL_ID)) cut(m.index, m.index + m[0].length, "[证件号]");
  for (const m of folded.matchAll(CN_MOBILE)) cut(m.index, m.index + m[0].length, "[电话]");
  for (const m of folded.matchAll(PHONE_LIKE))
    if (!notPhone(m[0], folded, m.index)) cut(m.index, m.index + m[0].length, "[电话]");
  const values = [...new Set(privateValues.map((v) => String(v ?? "")))]
    .map(valueRegex)
    .filter(Boolean)
    .sort((x, y) => y.length - x.length);
  for (const { pattern } of values)
    for (const m of folded.matchAll(pattern)) cut(m.index, m.index + m[0].length, "[已隐去]");
  let out = "";
  let at = 0;
  for (const { a, b, label } of cuts.sort((x, y) => x.a - y.a)) {
    out += original.slice(at, a) + label;
    at = b;
  }
  return out + original.slice(at);
}

export function createAgentModels({
  budget,
  wallets,
  // async () => { floor, ceiling, allowPlanFacts }
  getTiers,
  // async (tier) => a client with complete({ system, prompt, schema, maxOutputTokens, ... })
  clientFor,
  // async () => price overrides from the settings
  getPrices = async () => ({}),
  // async (walletId) => requests per minute for an API key's wallet
  getRpm = async () => 30,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  clock = () => Date.now(),
}) {
  const gates = new Map();

  async function gateFor(walletId) {
    const rpm = await getRpm(walletId);
    let gate = gates.get(walletId);
    if (!gate) {
      gate = createRateGate({ rpm, sleep, clock });
      gates.set(walletId, gate);
    } else gate.setRpm(rpm);
    return gate;
  }

  // Whether a tier can take a call now, without calling it.
  async function available(tierName, { personal = false } = {}) {
    const tiers = await getTiers();
    const tier = tiers?.[tierName];
    if (!tier) return { ok: false, reason: "tier_missing" };
    if (isLocalTier(tier)) return { ok: true, reason: null };
    const walletId = tierWallet(tier);
    if (tierName === "ceiling" && wallets.floorOnly(walletId))
      return { ok: false, reason: "floor_only" };
    if (personal && !tiers.allowPlanFacts) return { ok: false, reason: "private_facts" };
    const status = await wallets.status(walletId);
    if (status.paused)
      return { ok: false, reason: "wallet_paused", pauseReason: status.pauseReason };
    return { ok: true, reason: null };
  }

  async function ask({
    tier: tierName = "floor",
    kind = "agent",
    system,
    prompt,
    schema,
    maxOutputTokens = 512,
    applicationId = null,
    org = null,
    questionKey = null,
    // The prompt holds the person's resume lines or confirmed answers.
    personal = false,
    // The person's own contact values, cut out of anything sent off this computer.
    privateValues = [],
    // This call is an escalation of `questionKey` to the ceiling.
    escalation = false,
    // The application's cap counters (limits.js) and caps; checked before spending.
    limitState = null,
    limits = APPLICATION_LIMITS,
    signal,
  } = {}) {
    const tiers = await getTiers();
    const tier = tiers?.[tierName];
    if (!tier)
      throw new AiCallError(
        "ai_tier_missing",
        "No model is set for this tier / 这一档没有设置模型",
      );
    const local = isLocalTier(tier);
    const walletId = tierWallet(tier);
    const preset = findPreset(tier.provider);
    if (!local && tierName === "ceiling" && wallets.floorOnly(walletId))
      throw Object.assign(new AiBudgetError("wallet_paused", "本次仅用基础模型继续"), {
        walletId,
        pauseReason: "floor_only",
      });
    let sentSystem = String(system ?? "");
    let sentPrompt = String(prompt ?? "");
    if (!local) {
      if (personal && !tiers.allowPlanFacts)
        throw new AiCallError(
          "ai_private_facts",
          "这一步要用到你的简历或答案，你没有允许会员或 API 模型看到 / Personal facts stay on this computer",
        );
      sentSystem = redactContacts(sentSystem, privateValues);
      sentPrompt = redactContacts(sentPrompt, privateValues);
    }
    const outputCap = Math.min(MAX_AGENT_OUTPUT, Math.max(64, Math.floor(maxOutputTokens) || 512));
    const promptTokens =
      estimateTokens(sentSystem + sentPrompt) + (Number(preset?.overheadTokens) || 0);
    const unit = local ? null : walletUnit(walletId);
    const prices = await getPrices();
    const price = local ? null : priceFor(tier.provider, tier.model, prices);
    const modelKey = tierModelKey(tier);
    let estimateUnits;
    if (unit === "percent") estimateUnits = (await wallets.percentPerCall(modelKey)) * 1.5;
    else if (unit === "usd")
      estimateUnits =
        !price && walletId === "claude-plan"
          ? CLAUDE_UNPRICED_RESERVE_USD
          : estimateCallUsd({ promptTokens, maxOutputTokens: outputCap }, price);
    if (limitState) {
      const stop = checkLimits(limitState, clock(), {
        limits,
        next: { unit, units: estimateUnits },
      });
      if (stop) throw new AgentStopError(stop);
    }
    if (walletId.startsWith("api:")) await (await gateFor(walletId)).take();
    const ticket = await budget.reserve(budget.startSearch(), {
      providerId: tier.provider,
      metered: !local,
      estimatedTokens: promptTokens + outputCap,
      wallet: {
        id: walletId,
        estimateUnits,
        applicationId,
        tier: tierName,
        model: modelKey,
        org,
        price,
      },
    });
    const timeoutMs =
      tier.provider === "codex-cli"
        ? TIER_TIMEOUTS_MS.codex
        : tierName === "ceiling"
          ? TIER_TIMEOUTS_MS.ceiling
          : TIER_TIMEOUTS_MS.floor;
    let reply;
    try {
      const client = await clientFor(tier);
      const call = () =>
        client.complete({
          system: sentSystem,
          prompt: sentPrompt,
          schema,
          maxOutputTokens: outputCap,
          timeoutMs,
          ...(tier.effort ? { effort: tier.effort } : {}),
          signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
            : AbortSignal.timeout(timeoutMs),
        });
      reply = await withRetries(call, {
        policy: walletId.startsWith("api:") ? RETRY_POLICIES.agentStep : RETRY_POLICIES.none,
        sleep,
      });
    } catch (error) {
      const code = error?.code ?? "ai_failed";
      if (!local && code === "ai_quota_exhausted") await wallets.quotaError(walletId);
      if (NO_COST.has(code)) await budget.cancel(ticket);
      else {
        // The request reached the model (a timeout, a server error): what was reserved counts
        // as spent, for the wallet and for this application's own cap.
        const spent = await budget.settle(ticket, null, { failed: true }).catch(() => null);
        if (limitState) recordSpend(limitState, { unit, units: Number(spent?.units) || 0 });
      }
      // A full plan or a refused sign-in pauses this wallet only (above), not every
      // connection as it does for screening, so a floor on this computer can go on.
      if (!QUOTA_ERRORS.has(code)) await budget.recordFailure(tier.provider, code, error?.message);
      throw error;
    }
    const spent = await budget.settle(ticket, reply.usage, {
      costUsd: reply.costUsd,
      rateLimits: reply.rateLimits,
    });
    const units = Number(spent?.units) || 0;
    if (limitState) recordSpend(limitState, { unit, units });
    if (escalation && tierName === "ceiling" && applicationId && questionKey)
      await wallets.recordEscalation(applicationId, questionKey);
    return {
      text: String(reply.text ?? ""),
      usage: reply.usage ?? null,
      truncated: Boolean(reply.truncated),
      kind,
      tier: tierName,
      provider: tier.provider,
      model: tier.model,
      effort: tier.effort ?? null,
      walletId,
      unit,
      units,
    };
  }

  let host = null;
  // One agent session on one page: `tools` from tools.js (call, specs, names, ended). The
  // session ends when the agent calls finish, when the application's backstop is reached, or
  // when the model stops by itself. Returns { tier, provider, model, units, unit, usage, turns,
  // outcome } and throws the same errors as ask (ai_private_facts, wallet_paused, a cap).
  async function session({
    tier: tierName = "floor",
    system,
    prompt,
    tools,
    applicationId = null,
    org = null,
    privateValues = [],
    limitState: limitInput = null,
    // A smaller fuse for a session inside another (a section helper), which also does not
    // start when the day has less than that left: it must never pause the wallet for the
    // session it helps.
    fuseCapUsd = null,
    limits = APPLICATION_LIMITS,
    signal,
  } = {}) {
    // The application's counters, or a function that reads them afresh.
    const live = () => (typeof limitInput === "function" ? limitInput() : limitInput);
    const tiers = await getTiers();
    const tier = tiers?.[tierName];
    if (!tier)
      throw new AiCallError(
        "ai_tier_missing",
        "No model is set for this tier / 这一档没有设置模型",
      );
    const local = isLocalTier(tier);
    const preset = findPreset(tier.provider);
    const walletId = tierWallet(tier);
    if (!local && preset?.kind !== "cli")
      throw new AiCallError(
        "ai_agent_unsupported",
        "The application agent runs on a plan CLI or a local model / 申请助手只能用会员 CLI 或本机模型",
      );
    if (!local && tierName === "ceiling" && wallets.floorOnly(walletId))
      throw Object.assign(new AiBudgetError("wallet_paused", "本次仅用基础模型继续"), {
        walletId,
        pauseReason: "floor_only",
      });
    // The agent reads the person's library through its tools; a plan model sees it only when
    // the person allowed it, and never their contact values (masked in the tools and cut out
    // of every result below).
    if (!local && !tiers.allowPlanFacts)
      throw new AiCallError(
        "ai_private_facts",
        "这一步要用到你的简历或答案，你没有允许会员或 API 模型看到 / Personal facts stay on this computer",
      );
    const shown = local
      ? tools
      : {
          ...tools,
          call: async (name, args) => {
            const out = await tools.call(name, args);
            return { ...out, text: redactContacts(out.text, privateValues) };
          },
        };
    const timeLeft = () => (live() ? remainingMs(live(), clock(), limits) : 300_000);
    if (local) {
      const client = await clientFor(tier);
      const usage = { inputTokens: 0, outputTokens: 0 };
      // Every turn of the local loop is a call in the ledger like any other (unmetered).
      const chat = async (input) => {
        const ticket = await budget.reserve(budget.startSearch(), {
          providerId: tier.provider,
          metered: false,
          estimatedTokens: 0,
          wallet: {
            id: walletId,
            estimateUnits: 0,
            applicationId,
            tier: tierName,
            model: tierModelKey(tier),
            org,
            price: null,
          },
        });
        let reply;
        try {
          reply = await client.chat({ ...input, timeoutMs: Math.max(10_000, timeLeft() + 30_000) });
        } catch (error) {
          await budget.cancel(ticket);
          throw error;
        }
        const used = {
          inputTokens: Number(reply?.prompt_eval_count) || 0,
          outputTokens: Number(reply?.eval_count) || 0,
        };
        usage.inputTokens += used.inputTokens;
        usage.outputTokens += used.outputTokens;
        await budget.settle(ticket, used);
        return reply;
      };
      const run = await runOllamaSession({ chat, system, prompt, tools: shown, timeLeft, signal });
      return {
        tier: tierName,
        provider: tier.provider,
        model: tier.model,
        effort: null,
        unit: null,
        units: 0,
        usage,
        ...run,
      };
    }
    const unit = walletUnit(walletId);
    const prices = await getPrices();
    const price = priceFor(tier.provider, tier.model, prices);
    const modelKey = tierModelKey(tier);
    // A Claude session can spend up to its fuse, so that is what it reserves (a session cut
    // off without a report keeps it), and the fuse is never more than the application's or the
    // wallet's day has left.
    let fuseUsd;
    if (unit === "usd") {
      const status = await wallets.status?.(walletId)?.catch?.(() => null);
      const dayLeft = Number.isFinite(Number(status?.remaining))
        ? Number(status.remaining)
        : Infinity;
      const cap = fuseCapUsd ?? CLAUDE_SESSION_FUSE_USD;
      if (fuseCapUsd != null && dayLeft < fuseCapUsd)
        throw new AiCallError("ai_budget_short", "Not enough of today's allowance for a helper");
      fuseUsd = Math.max(
        0.01,
        Math.min(cap, live() ? paidLeft(live(), "usd", limits) : cap, dayLeft),
      );
    }
    const estimateUnits =
      unit === "percent" ? (await wallets.percentPerCall(modelKey)) * 1.5 : fuseUsd;
    if (live()) {
      const stop = checkLimits(live(), clock(), {
        limits,
        next: { unit, units: estimateUnits },
      });
      if (stop) throw new AgentStopError(stop);
    }
    const client = await clientFor(tier);
    if (typeof client.agentSession !== "function")
      throw new AiCallError(
        "ai_agent_unsupported",
        "This connection cannot run the agent / 这个连接不能运行申请助手",
      );
    const ticket = await budget.reserve(budget.startSearch(), {
      providerId: tier.provider,
      metered: true,
      estimatedTokens: SESSION_TOKENS.prompt + SESSION_TOKENS.output,
      wallet: {
        id: walletId,
        estimateUnits,
        applicationId,
        tier: tierName,
        model: modelKey,
        org,
        price,
      },
    });
    host ??= createToolHost();
    const opened = await host.open(shown);
    const folder = await mkdtemp(path.join(os.tmpdir(), "career-radar-agent-"));
    let report;
    try {
      const file = path.join(folder, "mcp-server.mjs");
      await writeFile(file, await mcpServerSource(), "utf8");
      const sessionFile = path.join(folder, "session");
      await writeFile(sessionFile, opened.id, { encoding: "utf8", mode: 0o600 });
      const launch = mcpLaunch({ file, url: opened.url, sessionFile });
      report = await client.agentSession({
        system,
        prompt,
        mcp: { name: MCP_SERVER_NAME, ...launch },
        toolNames: tools.names(),
        timeoutMs: timeLeft() + 60_000,
        until: () => tools.ended.done,
        signal,
        effort: tier.effort ?? "low",
        budgetUsd: fuseUsd,
      });
    } catch (error) {
      const code = error?.code ?? "ai_failed";
      if (code === "ai_quota_exhausted") await wallets.quotaError(walletId);
      if (NO_COST.has(code)) await budget.cancel(ticket);
      else await budget.settle(ticket, null, { failed: true }).catch(() => {});
      if (!QUOTA_ERRORS.has(code)) await budget.recordFailure(tier.provider, code, error?.message);
      throw error;
    } finally {
      opened.close();
      await rm(folder, { recursive: true, force: true }).catch(() => {});
    }
    const spent = await budget.settle(ticket, report.usage, {
      costUsd: report.costUsd,
      rateLimits: report.rateLimits,
    });
    const units = Number(spent?.units) || 0;
    if (live()) recordSpend(live(), { unit, units });
    return {
      tier: tierName,
      provider: tier.provider,
      model: tier.model,
      effort: tier.effort ?? null,
      walletId,
      unit,
      units,
      usage: report.usage,
      costUsd: report.costUsd ?? null,
      turns: report.turns ?? null,
      outcome: report.outcome ?? null,
      foreignItems: report.foreignItems ?? 0,
    };
  }

  // Whether an escalation's answer held, for the wallet's "M 次一次就过" count.
  const escalationResult = (applicationId, questionKey, passed) =>
    wallets.escalationResult(applicationId, questionKey, passed);

  return {
    ask,
    available,
    session,
    escalationResult,
    close: () => host?.close(),
  };
}
