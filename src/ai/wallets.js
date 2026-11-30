// What the application helper may spend, kept per source of money or plan quota, not per
// model: the Codex plan, the Claude plan and each API key are one wallet each, so switching
// models inside a wallet keeps what was already used. A person sets a daily allowance per
// wallet; the Codex plan also has a reserve line (default: keep 20% of the week for the
// person's own use). Reaching either pauses every application using that wallet, with one
// notification, until the person chooses how to go on. Nothing falls back to another model
// silently.
//
// Like the usage ledger in budget.js, a call reserves its worst case first and settles to
// what it really used, so a loop stops at the line and not after it.

import { AiBudgetError } from "./budget.js";
import { findPreset } from "./presets.js";
import { callCostUsd } from "./prices.js";
import { createSerial } from "../../public/serial.js";

// One Codex call's share of the week before a calibration: 65 measured calls (about 25k tokens
// each, Luna and Sol, PRD section 10) moved the weekly reading by one point, so at most 0.03.
export const DEFAULT_PERCENT_PER_CALL = 0.03;
// The worst case reserved for one Codex call, as a multiple of its usual share.
export const PERCENT_RESERVE_FACTOR = 1.5;
// A daily share of the week to use while Codex's own reading cannot be found.
export const UNREAD_DAILY_PERCENT = 2;
export const DEFAULT_RESERVE_PERCENT = 20;
export const DEFAULT_CLAUDE_DAILY_USD = 1;
export const DEFAULT_API_DAILY_USD = 0.5;
export const DEFAULT_API_RPM = 30;
const KEEP_DAYS = 31;
const RECENT_APPLICATIONS = 20;
const MIN_APPLICATIONS_FOR_AVERAGE = 3;
const QUESTION_KEY = /^[A-Za-z0-9:_.-]{1,120}$/u;
const MODEL_KEY = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,140}$/u;

export const PAUSE_REASONS = Object.freeze(["daily", "reserve", "quota_error", "balance"]);

export function walletIdFor(presetId) {
  const preset = findPreset(presetId);
  if (!preset || preset.kind === "ollama") return "local";
  if (preset.id === "codex-cli") return "codex-plan";
  if (preset.id === "claude-cli") return "claude-plan";
  return `api:${preset.id}`;
}

export function walletUnit(id) {
  if (id === "local") return "none";
  return id === "codex-plan" ? "percent" : "usd";
}

export function walletName(id) {
  if (id === "local") return "本机";
  if (id === "codex-plan") return "Codex 会员";
  if (id === "claude-plan") return "Claude 会员";
  const preset = findPreset(String(id).replace(/^api:/u, ""));
  return `API · ${preset?.name ?? id}`;
}

function validWalletId(id) {
  if (id === "codex-plan" || id === "claude-plan" || id === "local") return true;
  const preset = /^api:([a-z0-9-]+)$/u.exec(String(id ?? ""));
  return Boolean(preset && findPreset(preset[1])?.group === "api");
}

function dayKey(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

function round(value, places = 4) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function number(value, { min = 0, max = Infinity } = {}) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

// The settings a person may change for one wallet; anything else is ignored.
export function cleanWalletSettings(id, value = {}, current = {}) {
  const next = { ...current };
  if (value.dailyAllowance !== undefined) {
    if (value.dailyAllowance === null || value.dailyAllowance === "")
      next.dailyAllowance = id === "codex-plan" ? null : current.dailyAllowance;
    else {
      const allowance = number(value.dailyAllowance, {
        max: walletUnit(id) === "percent" ? 100 : 1_000,
      });
      if (allowance === null)
        throw new TypeError("The daily allowance is not valid / 每日额度无效");
      next.dailyAllowance = allowance;
    }
  }
  if (value.reserve !== undefined && id === "codex-plan") {
    const reserve = number(value.reserve, { max: 95 });
    if (reserve === null) throw new TypeError("The reserve line is not valid / 保留额度无效");
    next.reserve = reserve;
  }
  if (value.rpm !== undefined && id.startsWith("api:")) {
    const rpm = number(value.rpm, { min: 1, max: 10_000 });
    if (rpm === null) throw new TypeError("Requests per minute is not valid / 每分钟请求数无效");
    next.rpm = Math.floor(rpm);
  }
  if (value.topUpUsd !== undefined && id.startsWith("api:")) {
    if (value.topUpUsd === null || value.topUpUsd === "") next.topUpUsd = null;
    else {
      const topUp = number(value.topUpUsd, { max: 1_000_000 });
      if (topUp === null) throw new TypeError("The top-up amount is not valid / 充值金额无效");
      next.topUpUsd = topUp;
      // A new top-up starts counting from now.
      next.spentSinceTopUp = 0;
    }
  }
  return next;
}

function freshWallet(id) {
  const unit = walletUnit(id);
  const base = { unit, days: {}, paused: null };
  if (id === "codex-plan")
    return {
      ...base,
      dailyAllowance: null,
      reserve: DEFAULT_RESERVE_PERCENT,
      reading: null,
      readingProblem: null,
      calibration: {},
      estimates: [],
    };
  if (id === "claude-plan") return { ...base, dailyAllowance: DEFAULT_CLAUDE_DAILY_USD };
  if (id === "local") return { unit, days: {}, paused: null };
  return {
    ...base,
    dailyAllowance: DEFAULT_API_DAILY_USD,
    rpm: DEFAULT_API_RPM,
    topUpUsd: null,
    spentSinceTopUp: 0,
  };
}

export function pauseMessage(id, reason, wallet) {
  const name = walletName(id);
  if (reason === "reserve")
    return `${name}：本周额度已用 ${round(100 - (wallet?.reserve ?? DEFAULT_RESERVE_PERCENT), 1)}%，申请助手已暂停`;
  if (reason === "quota_error") return `${name}：额度已用完，申请助手已暂停`;
  if (reason === "balance") return `${name}：余额已用完，申请助手已暂停`;
  return `${name}：今日额度已用完，申请助手已暂停`;
}

export function createWallets({
  repository,
  clock = () => new Date(),
  // Reads Codex's own weekly reading (codex-usage.js); absent, only estimates are used.
  codexUsage = null,
  // Called once each time a wallet pauses: { walletId, reason, message, resetsAt }.
  onPause = null,
}) {
  let state = null;
  const serial = createSerial();
  // "Continue with the floor only" lasts for this run of the app, not across restarts.
  const floorOnly = new Set();
  // Units reserved and not yet settled, per wallet (this run only). The week's reading does
  // not hold them yet, so two calls at once cannot both pass the reserve line.
  const inFlight = new Map();
  const flying = (id) => inFlight.get(id) ?? 0;
  const fly = (id, units) => {
    const next = round(flying(id) + units, 6);
    if (next > 1e-9) inFlight.set(id, next);
    else inFlight.delete(id);
  };
  const now = () => new Date(clock());

  async function load() {
    if (state) return state;
    const saved = await repository.load();
    state = {
      version: 1,
      wallets: saved?.wallets && typeof saved.wallets === "object" ? saved.wallets : {},
      applications:
        saved?.applications && typeof saved.applications === "object" ? saved.applications : {},
    };
    for (const [id, wallet] of Object.entries(state.wallets)) {
      if (!validWalletId(id) || !wallet || typeof wallet !== "object") delete state.wallets[id];
      else state.wallets[id] = { ...freshWallet(id), ...wallet };
    }
    return state;
  }

  async function persist() {
    const cutoff = dayKey(new Date(now().getTime() - KEEP_DAYS * 86_400_000));
    for (const wallet of Object.values(state.wallets)) {
      for (const key of Object.keys(wallet.days ?? {})) if (key < cutoff) delete wallet.days[key];
    }
    const oldest = now().getTime() - KEEP_DAYS * 86_400_000;
    for (const [id, entry] of Object.entries(state.applications))
      if (Date.parse(entry.at) < oldest) delete state.applications[id];
    await repository.save(state);
  }

  function wallet(id) {
    if (!validWalletId(id)) throw new TypeError("Unknown wallet / 未知的额度来源");
    return (state.wallets[id] ??= freshWallet(id));
  }

  function today(entry) {
    return (entry.days[dayKey(now())] ??= { units: 0, calls: 0 });
  }

  // Calls and units per tier within a day, for the card's "floor · 42 calls" line.
  function tierCount(day, tier, calls, units) {
    const key = tier === "ceiling" ? "ceiling" : "floor";
    const entry = ((day.byTier ??= {})[key] ??= { calls: 0, units: 0 });
    entry.calls = Math.max(0, entry.calls + calls);
    entry.units = Math.max(0, round(entry.units + units, 6));
  }

  async function refreshReading(entry, { fresh = false } = {}) {
    if (!codexUsage) return;
    let result;
    try {
      result = await codexUsage.read({ fresh });
    } catch {
      result = { ok: false, reason: "unreadable" };
    }
    if (!result?.ok || !result.weekly) {
      entry.readingProblem = result?.reason ?? "no_rate_limits";
      return;
    }
    acceptReading(entry, result);
  }

  // A newer reading includes everything used before it, our own calls too, so estimates
  // made before it are dropped.
  function acceptReading(entry, result) {
    const observedAt = result.observedAt ?? result.readAt ?? now().toISOString();
    if (entry.reading && Date.parse(entry.reading.observedAt) > Date.parse(observedAt)) return;
    entry.reading = {
      usedPercent: result.weekly.usedPercent,
      windowMinutes: result.weekly.windowMinutes,
      resetsAt: result.weekly.resetsAt,
      fiveHour: result.fiveHour ?? null,
      observedAt,
      readAt: result.readAt ?? now().toISOString(),
      source: result.source ?? "codex_sessions",
    };
    entry.readingProblem = null;
    entry.estimates = (entry.estimates ?? []).filter(
      (estimate) => Date.parse(estimate.at) > Date.parse(observedAt),
    );
  }

  // The week's share used: Codex's own reading plus what our calls used since it, because
  // our calls may not reach Codex's logs until the person next uses Codex. Unknown is null,
  // never zero.
  function weeklyUsed(entry) {
    const reading = entry.reading;
    if (!reading) return null;
    const at = now().getTime();
    const reset = reading.resetsAt ? Date.parse(reading.resetsAt) : NaN;
    const afterReset = Number.isFinite(reset) && at >= reset;
    const base = afterReset ? 0 : reading.usedPercent;
    const since = afterReset ? reset : Date.parse(reading.observedAt);
    const ours = (entry.estimates ?? [])
      .filter((estimate) => Date.parse(estimate.at) > since)
      .reduce((sum, estimate) => sum + estimate.units, 0);
    return round(Math.min(100, base + ours));
  }

  function resetsAt(entry) {
    const reset = entry.reading?.resetsAt;
    if (!reset) return null;
    const at = Date.parse(reset);
    if (at > now().getTime()) return reset;
    // A past reset moves on by the window's length.
    const step = (entry.reading.windowMinutes || 10_080) * 60_000;
    return new Date(at + Math.ceil((now().getTime() - at) / step) * step).toISOString();
  }

  // Today's allowance. For Codex without a set amount: what is left above the reserve,
  // shared over the days until the week resets, rounded down to half a point (all of it when
  // less than half a point is left). It is fixed for the day and the week once worked out, so
  // spending does not shrink it twice, and the week's reset works it out again.
  function allowanceToday(id, entry) {
    if (entry.unit === "none") return null;
    if (entry.dailyAllowance !== null && entry.dailyAllowance !== undefined)
      return entry.dailyAllowance;
    const day = today(entry);
    const week = resetsAt(entry);
    if (Number.isFinite(day.allowance) && (day.allowanceWeek ?? null) === week)
      return day.allowance;
    const used = weeklyUsed(entry);
    if (used === null) return UNREAD_DAILY_PERCENT;
    const usedAtStart = Math.max(0, used - (day.units ?? 0));
    const left = Math.max(0, 100 - entry.reserve - usedAtStart);
    const reset = resetsAt(entry);
    const days = reset
      ? Math.max(1, Math.ceil((Date.parse(reset) - now().getTime()) / 86_400_000))
      : 7;
    const shared = Math.floor((left / days) * 2) / 2;
    day.allowance = shared > 0 ? shared : round(Math.min(left, 0.5));
    day.allowanceWeek = week;
    return day.allowance;
  }

  // A pause ends on its own when its cause has gone: a new day, the week's reset, or the
  // person raising the allowance or lowering the reserve.
  function clearStalePause(id, entry) {
    const paused = entry.paused;
    if (!paused) return;
    const eps = 1e-9;
    if (paused.reason === "daily") {
      if (paused.day !== dayKey(now())) entry.paused = null;
      else if (allowanceToday(id, entry) > (paused.allowance ?? Infinity) + eps)
        entry.paused = null;
    } else if (paused.reason === "reserve") {
      const used = weeklyUsed(entry);
      if (100 - entry.reserve > (paused.line ?? Infinity) + eps) entry.paused = null;
      else if (used !== null && used < (paused.used ?? -Infinity) - eps) entry.paused = null;
    } else if (paused.reason === "quota_error") {
      if (paused.until && Date.parse(paused.until) <= now().getTime()) entry.paused = null;
    } else if (paused.reason === "balance") {
      if (!entry.topUpUsd || (entry.spentSinceTopUp ?? 0) < (paused.spent ?? Infinity) - eps)
        entry.paused = null;
    }
  }

  // Which line `extra` more units would cross, or null. At reserve time a call that would
  // go past a line is refused, counting the calls still in flight; after a call, reaching the
  // line is enough. The week's reserve line comes first: when the week is at its line, that is
  // why it stopped, whatever today's share says.
  function lineCrossed(id, entry, extra, { reaching = false } = {}) {
    const over = (used, line) => (reaching ? used >= line - 1e-9 : used + extra > line + 1e-9);
    if (id === "codex-plan") {
      const used = weeklyUsed(entry);
      if (used !== null && over(used + (reaching ? 0 : flying(id)), 100 - entry.reserve))
        return "reserve";
    }
    const allowance = allowanceToday(id, entry);
    if (allowance !== null && over(today(entry).units ?? 0, allowance)) return "daily";
    if (entry.topUpUsd && over(entry.spentSinceTopUp ?? 0, entry.topUpUsd)) return "balance";
    return null;
  }

  function pause(id, entry, reason, extra = {}) {
    if (entry.paused?.reason === reason) return;
    // What the line stood at, so the pause lifts only when the line or the reading moves.
    const marks = {
      allowance: allowanceToday(id, entry),
      ...(id === "codex-plan" ? { line: 100 - entry.reserve, used: weeklyUsed(entry) } : {}),
      ...(entry.topUpUsd ? { spent: entry.spentSinceTopUp ?? 0 } : {}),
    };
    entry.paused = { reason, at: now().toISOString(), day: dayKey(now()), ...marks, ...extra };
    floorOnly.delete(id);
    try {
      onPause?.({
        walletId: id,
        reason,
        message: pauseMessage(id, reason, entry),
        resetsAt: id === "codex-plan" ? resetsAt(entry) : null,
      });
    } catch {}
  }

  function pausedError(id, entry) {
    return Object.assign(
      new AiBudgetError("wallet_paused", pauseMessage(id, entry.paused.reason, entry)),
      { walletId: id, pauseReason: entry.paused.reason },
    );
  }

  function applicationEntry(applicationId, { walletId, model, org } = {}) {
    if (!applicationId) return null;
    const entry = (state.applications[applicationId] ??= {
      wallet: walletId ?? null,
      units: 0,
      unit: walletId ? walletUnit(walletId) : "none",
      calls: { floor: 0, ceiling: 0 },
      tokens: 0,
      localTokens: 0,
      escalations: { asked: 0, passed: 0, keys: {} },
      model: model ?? null,
      org: null,
      at: now().toISOString(),
    });
    if (walletId && walletId !== "local" && (!entry.wallet || entry.wallet === "local")) {
      entry.wallet = walletId;
      entry.unit = walletUnit(walletId);
    }
    if (model && walletId && walletId !== "local") entry.model = model;
    if (typeof org === "string" && org.trim()) entry.org = org.trim().slice(0, 80);
    entry.at = now().toISOString();
    return entry;
  }

  function percentPerCall(entry, modelKey) {
    const calibrated = entry.calibration?.[modelKey]?.percentPerCall;
    return Number.isFinite(calibrated) && calibrated > 0 ? calibrated : DEFAULT_PERCENT_PER_CALL;
  }

  // Applications done with one model, newest first, for "about N more at this model".
  function moreAtModel(id, modelKey, remaining) {
    if (!modelKey || remaining === null) return null;
    const done = Object.values(state.applications)
      .filter((entry) => entry.wallet === id && entry.model === modelKey && entry.units > 0)
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .slice(0, RECENT_APPLICATIONS);
    if (done.length < MIN_APPLICATIONS_FOR_AVERAGE) return null;
    const average = done.reduce((sum, entry) => sum + entry.units, 0) / done.length;
    return average > 0 ? Math.max(0, Math.floor(remaining / average + 1e-9)) : null;
  }

  function statusOf(id, { modelKey } = {}) {
    const entry = wallet(id);
    clearStalePause(id, entry);
    const allowance = allowanceToday(id, entry);
    const used = round(today(entry).units ?? 0);
    const remaining = allowance === null ? null : Math.max(0, round(allowance - used));
    const startOfDay = new Date(now());
    startOfDay.setHours(0, 0, 0, 0);
    const applicationsToday = Object.entries(state.applications)
      .filter(([, app]) => Date.parse(app.at) >= startOfDay.getTime())
      .map(([applicationId, app]) => ({ applicationId, ...app }));
    return {
      id,
      name: walletName(id),
      unit: entry.unit,
      allowanceToday: allowance,
      dailyAllowance: entry.dailyAllowance ?? null,
      usedToday: used,
      callsToday: today(entry).calls ?? 0,
      byTier: structuredClone(today(entry).byTier ?? {}),
      remaining,
      remainingShare:
        allowance === null ? 1 : allowance > 0 ? round(Math.min(1, remaining / allowance), 3) : 0,
      paused: Boolean(entry.paused),
      pauseReason: entry.paused?.reason ?? null,
      pauseMessage: entry.paused ? pauseMessage(id, entry.paused.reason, entry) : null,
      floorOnly: floorOnly.has(id),
      resetsAt: id === "codex-plan" ? resetsAt(entry) : null,
      // No reading from Codex: the numbers are this program's own estimates.
      estimateOnly: id === "codex-plan" && !entry.reading,
      readingProblem: id === "codex-plan" ? (entry.readingProblem ?? null) : null,
      ...(id === "codex-plan"
        ? {
            weekly: {
              usedPercent: weeklyUsed(entry),
              loggedPercent: entry.reading?.usedPercent ?? null,
              reserve: entry.reserve,
              line: 100 - entry.reserve,
              readAt: entry.reading?.readAt ?? null,
              observedAt: entry.reading?.observedAt ?? null,
              fiveHour: entry.reading?.fiveHour ?? null,
            },
          }
        : {}),
      ...(id.startsWith("api:")
        ? {
            rpm: entry.rpm,
            topUpUsd: entry.topUpUsd ?? null,
            spentSinceTopUp: entry.spentSinceTopUp,
          }
        : {}),
      applicationsToday,
      moreAtThisModel: moreAtModel(id, modelKey, remaining),
    };
  }

  return {
    walletIdFor,
    floorOnly: (id) => floorOnly.has(id),
    percentPerCall: (modelKey) =>
      serial(async () => {
        await load();
        return percentPerCall(wallet("codex-plan"), modelKey);
      }),

    // Before a call. `estimateUnits` is the worst case in the wallet's unit; for Codex it
    // may be left out and the model's calibrated share is used.
    reserve(id, { estimateUnits, applicationId, tier = "floor", model, org } = {}) {
      return serial(async () => {
        await load();
        if (id === "local") {
          if (applicationId) {
            applicationEntry(applicationId, { walletId: "local", org });
            await persist();
          }
          return { walletId: "local", local: true, applicationId, tier };
        }
        const entry = wallet(id);
        if (id === "codex-plan") await refreshReading(entry, { fresh: true });
        clearStalePause(id, entry);
        if (entry.paused) {
          await persist();
          throw pausedError(id, entry);
        }
        const units = Math.max(
          0,
          Number.isFinite(Number(estimateUnits)) && estimateUnits !== null
            ? Number(estimateUnits)
            : id === "codex-plan"
              ? percentPerCall(entry, model) * PERCENT_RESERVE_FACTOR
              : 0,
        );
        const crossed = lineCrossed(id, entry, units);
        if (crossed) {
          pause(id, entry, crossed);
          await persist();
          throw pausedError(id, entry);
        }
        const day = today(entry);
        day.units = round((day.units ?? 0) + units, 6);
        day.calls = (day.calls ?? 0) + 1;
        tierCount(day, tier, 1, units);
        fly(id, units);
        if (id === "codex-plan") day.estimated = true;
        const app = applicationEntry(applicationId, { walletId: id, model, org });
        if (app) {
          app.units = round(app.units + units, 6);
          app.calls[tier === "ceiling" ? "ceiling" : "floor"] += 1;
        }
        await persist();
        return {
          walletId: id,
          units,
          day: dayKey(now()),
          applicationId: applicationId ?? null,
          tier,
          model: model ?? null,
          at: now().toISOString(),
        };
      });
    },

    // After a call: what it really used replaces the reservation. `costUsd` is the plan's
    // own figure (Claude), `usage` with `price` the API's tokens, `rateLimits` a reading
    // Codex sent back with the answer. Without any of them the reservation stands.
    settle(ticket, { usage = null, costUsd, price = null, rateLimits = null } = {}) {
      return serial(async () => {
        await load();
        if (!ticket) return;
        const tokens = (Number(usage?.inputTokens) || 0) + (Number(usage?.outputTokens) || 0);
        if (ticket.local) {
          const app = applicationEntry(ticket.applicationId);
          if (app) {
            app.calls[ticket.tier === "ceiling" ? "ceiling" : "floor"] += 1;
            app.localTokens += tokens;
          }
          const entry = wallet("local");
          const day = today(entry);
          day.calls = (day.calls ?? 0) + 1;
          day.tokens = (day.tokens ?? 0) + tokens;
          tierCount(day, ticket.tier, 1, 0);
          await persist();
          return { units: 0 };
        }
        const entry = wallet(ticket.walletId);
        fly(ticket.walletId, -ticket.units);
        let actual = ticket.units;
        if (ticket.walletId === "codex-plan") {
          if (rateLimits?.weekly)
            acceptReading(entry, {
              ...rateLimits,
              source: "codex_reply",
              readAt: now().toISOString(),
            });
          actual = percentPerCall(entry, ticket.model);
          (entry.estimates ??= []).push({ at: ticket.at, units: actual });
        } else if (Number.isFinite(Number(costUsd)) && costUsd !== null) {
          actual = Math.max(0, Number(costUsd));
        } else if (ticket.walletId.startsWith("api:") && usage) {
          actual = callCostUsd(usage, price).usd;
        }
        const delta = actual - ticket.units;
        const day = (entry.days[ticket.day] ??= { units: 0, calls: 0 });
        day.units = Math.max(0, round(day.units + delta, 6));
        tierCount(day, ticket.tier, 0, delta);
        day.tokens = (day.tokens ?? 0) + tokens;
        if (entry.topUpUsd) entry.spentSinceTopUp = round((entry.spentSinceTopUp ?? 0) + actual, 6);
        const app = ticket.applicationId ? state.applications[ticket.applicationId] : null;
        if (app) {
          app.units = Math.max(0, round(app.units + delta, 6));
          app.tokens += tokens;
        }
        const crossed = lineCrossed(ticket.walletId, entry, 0, { reaching: true });
        if (crossed) pause(ticket.walletId, entry, crossed);
        await persist();
        return { units: actual };
      });
    },

    // A call that cannot have cost anything (refused before reaching the model) gives its
    // reservation back.
    cancel(ticket) {
      return serial(async () => {
        await load();
        if (!ticket || ticket.local) return;
        const entry = wallet(ticket.walletId);
        fly(ticket.walletId, -ticket.units);
        const day = entry.days[ticket.day];
        if (day) {
          day.units = Math.max(0, round(day.units - ticket.units, 6));
          day.calls = Math.max(0, (day.calls ?? 1) - 1);
          tierCount(day, ticket.tier, -1, -ticket.units);
        }
        const app = ticket.applicationId ? state.applications[ticket.applicationId] : null;
        if (app) {
          app.units = Math.max(0, round(app.units - ticket.units, 6));
          const tier = ticket.tier === "ceiling" ? "ceiling" : "floor";
          app.calls[tier] = Math.max(0, app.calls[tier] - 1);
        }
        await persist();
      });
    },

    // The plan said its allowance is used up.
    quotaError(id, { until = null } = {}) {
      return serial(async () => {
        await load();
        if (id === "local") return;
        const entry = wallet(id);
        pause(id, entry, "quota_error", until ? { until } : {});
        await persist();
      });
    },

    // The pause banner's buttons. `floorOnly` keeps the wallet paused and lets the
    // applications go on with a floor on this computer; otherwise the pause is lifted, and
    // comes back at the next call if the line is still crossed.
    resume(id, { floorOnly: onlyFloor = false } = {}) {
      return serial(async () => {
        await load();
        const entry = wallet(id);
        if (onlyFloor) floorOnly.add(id);
        else {
          floorOnly.delete(id);
          entry.paused = null;
        }
        await persist();
        return statusOf(id);
      });
    },

    configure(id, patch = {}) {
      return serial(async () => {
        await load();
        const entry = wallet(id);
        if (id === "local") return statusOf(id);
        Object.assign(entry, cleanWalletSettings(id, patch, entry));
        // A changed allowance or reserve is worked out again.
        if (patch.dailyAllowance !== undefined || patch.reserve !== undefined)
          delete today(entry).allowance;
        clearStalePause(id, entry);
        await persist();
        return statusOf(id);
      });
    },

    // Codex's share of the week per call, for one "model:effort", from a measurement.
    calibrate(modelKey, percent, samples = 1) {
      return serial(async () => {
        await load();
        const value = number(percent, { min: 0.0001, max: 100 });
        if (!MODEL_KEY.test(String(modelKey ?? "")) || value === null)
          throw new TypeError("Calibration is not valid / 校准值无效");
        wallet("codex-plan").calibration[modelKey] = {
          percentPerCall: value,
          samples: Math.max(1, Math.floor(Number(samples) || 1)),
        };
        await persist();
      });
    },

    // One escalation to the ceiling, and later whether the person kept its answer.
    recordEscalation(applicationId, questionKey) {
      return serial(async () => {
        await load();
        const app = applicationEntry(applicationId);
        if (!app || !QUESTION_KEY.test(String(questionKey ?? ""))) return;
        if (questionKey in app.escalations.keys) return;
        app.escalations.keys[questionKey] = null;
        app.escalations.asked += 1;
        await persist();
      });
    },
    escalationResult(applicationId, questionKey, passed) {
      return serial(async () => {
        await load();
        const app = state.applications[applicationId];
        if (!app || !(questionKey in (app.escalations?.keys ?? {}))) return;
        const before = app.escalations.keys[questionKey];
        app.escalations.keys[questionKey] = Boolean(passed);
        app.escalations.passed += (passed ? 1 : 0) - (before ? 1 : 0);
        await persist();
      });
    },

    // Names the company on an application's spending bar.
    noteApplication(applicationId, { org } = {}) {
      return serial(async () => {
        await load();
        applicationEntry(applicationId, { org });
        await persist();
      });
    },

    application(applicationId) {
      return serial(async () => {
        await load();
        const entry = state.applications[applicationId];
        return entry ? structuredClone(entry) : null;
      });
    },

    status(id, options = {}) {
      return serial(async () => {
        await load();
        const entry = wallet(id);
        if (id === "codex-plan") await refreshReading(entry);
        const status = statusOf(id, options);
        await persist();
        return status;
      });
    },

    // Today's local-model use, for "free" counts on the card.
    localToday() {
      return serial(async () => {
        await load();
        const day = wallet("local").days[dayKey(now())] ?? {};
        return {
          calls: day.calls ?? 0,
          tokens: day.tokens ?? 0,
          byTier: structuredClone(day.byTier ?? {}),
        };
      });
    },
  };
}
