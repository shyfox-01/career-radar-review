// Every call to a model that costs the user money or plan quota goes through this ledger.
// A call reserves its worst case first and settles to the real usage afterwards, so a bug
// or a loop stops at the limit instead of after it, and a crash mid-call still counts.
// The ledger is saved after every change, so limits and a stop survive a restart.

import { createSerial } from "../../public/serial.js";

export const DEFAULT_LIMITS = Object.freeze({
  perSearchCalls: 20,
  perSearchTokens: 200_000,
  perDayCalls: 60,
  perDayTokens: 600_000,
});

// Errors that mean the account or plan is out of credit or quota. Retrying them only
// burns more, so the provider stays stopped until the user resumes it.
export const QUOTA_ERRORS = new Set(["ai_quota_exhausted", "ai_auth_failed"]);
const BREAKER_FAILURES = 3;
const BREAKER_PAUSE_MS = 10 * 60_000;

export class AiBudgetError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "AiBudgetError";
    this.code = code;
  }
}

function dayKey(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

export function cleanLimits(value = {}) {
  const limits = { ...DEFAULT_LIMITS };
  for (const key of Object.keys(DEFAULT_LIMITS)) {
    const number = Number(value[key]);
    if (Number.isFinite(number) && number >= 0) limits[key] = Math.floor(number);
  }
  return limits;
}

export function createAiBudget({
  repository,
  clock = () => new Date(),
  limits = DEFAULT_LIMITS,
  // The application helper's wallets (wallets.js). A call that names a wallet is checked
  // against it as well; a call without one behaves as before.
  wallets = null,
}) {
  let current = cleanLimits(limits);
  let state = null;
  // Changes are applied one at a time so two calls cannot both pass the same last slot.
  const serial = createSerial();

  async function load() {
    if (state) return state;
    const saved = await repository.load();
    state = {
      days: saved?.days && typeof saved.days === "object" ? saved.days : {},
      stopped: saved?.stopped ?? null,
      failures: saved?.failures && typeof saved.failures === "object" ? saved.failures : {},
    };
    return state;
  }

  async function persist() {
    const today = dayKey(clock());
    // Only recent days are kept; the ledger is for limits, not a history.
    for (const key of Object.keys(state.days)) {
      if (key < dayKey(new Date(clock().getTime() - 31 * 86_400_000))) delete state.days[key];
    }
    state.days[today] ??= { calls: 0, tokens: 0 };
    await repository.save(state);
  }

  function usedToday() {
    return state.days[dayKey(clock())] ?? { calls: 0, tokens: 0 };
  }

  function stoppedFor(providerId) {
    if (state.stopped) return state.stopped;
    const failure = state.failures[providerId];
    if (failure?.until && Date.parse(failure.until) > clock().getTime()) return failure;
    return null;
  }

  return {
    setLimits(value) {
      current = cleanLimits(value);
    },
    limits: () => ({ ...current }),

    // One search (one click, including automatic follow-up batches) gets its own allowance.
    startSearch() {
      return { calls: 0, tokens: 0 };
    },

    // A model on this computer costs nothing, so its calls are not counted against the
    // limits; the stop switch still applies to it.
    //
    // A call for the application helper names its wallet: { id, estimateUnits, applicationId,
    // tier, model, org, price }. Its limits are the application's own caps (apply/agent/
    // limits.js) and the wallet's daily allowance and reserve line, so the search limits
    // below are not applied to it; its calls and tokens still count in today's totals.
    reserve(search, { providerId, metered = true, estimatedTokens, wallet = null }) {
      return serial(async () => {
        await load();
        const stopped = stoppedFor(providerId);
        if (stopped)
          throw new AiBudgetError(
            "ai_stopped",
            stopped.reason ?? "AI calls are stopped / AI 调用已停止",
          );
        if (wallet && !wallets)
          throw new AiBudgetError("wallet_missing", "No wallet ledger / 没有钱包账本");
        const walletTicket = wallet
          ? await wallets.reserve(metered ? wallet.id : "local", wallet)
          : null;
        if (!metered)
          return {
            providerId,
            metered: false,
            reserved: 0,
            search,
            day: dayKey(clock()),
            walletTicket,
            price: wallet?.price ?? null,
          };
        const tokens = Math.max(0, Math.ceil(Number(estimatedTokens) || 0));
        const used = usedToday();
        const over = walletTicket
          ? null
          : search.calls + 1 > current.perSearchCalls
            ? "this search's call limit / 本次搜索的调用次数上限"
            : search.tokens + tokens > current.perSearchTokens
              ? "this search's token limit / 本次搜索的 token 上限"
              : used.calls + 1 > current.perDayCalls
                ? "today's call limit / 今天的调用次数上限"
                : used.tokens + tokens > current.perDayTokens
                  ? "today's token limit / 今天的 token 上限"
                  : null;
        if (over) throw new AiBudgetError("ai_limit_reached", `Reached ${over}`);
        const day = (state.days[dayKey(clock())] ??= { calls: 0, tokens: 0 });
        day.calls += 1;
        day.tokens += tokens;
        search.calls += 1;
        search.tokens += tokens;
        await persist();
        return {
          providerId,
          metered: true,
          reserved: tokens,
          search,
          day: dayKey(clock()),
          walletTicket,
          price: wallet?.price ?? null,
        };
      });
    },

    // Real usage replaces the reservation. Without a usage report the reservation stands.
    // `extra` carries what a wallet needs besides tokens: the plan's own cost figure
    // (`costUsd`) or a usage reading sent back with the answer (`rateLimits`).
    async settle(ticket, usage, extra = {}) {
      const spent = ticket?.walletTicket
        ? await wallets.settle(ticket.walletTicket, {
            usage,
            costUsd: extra.costUsd,
            rateLimits: extra.rateLimits,
            price: ticket.price,
          })
        : null;
      await serial(async () => {
        await load();
        const actual = Number(usage?.inputTokens) + Number(usage?.outputTokens);
        const reported = Number.isFinite(actual) && actual >= 0;
        if (ticket.metered && reported) {
          const delta = Math.ceil(actual) - ticket.reserved;
          const day = (state.days[ticket.day] ??= { calls: 0, tokens: 0 });
          day.tokens = Math.max(0, day.tokens + delta);
          ticket.search.tokens = Math.max(0, ticket.search.tokens + delta);
        }
        // A model on this computer is not limited, but what it used is still shown.
        if (!ticket.metered && ticket.day) {
          const day = (state.days[ticket.day] ??= { calls: 0, tokens: 0 });
          day.localCalls = (day.localCalls ?? 0) + 1;
          if (reported) day.localTokens = (day.localTokens ?? 0) + Math.ceil(actual);
        }
        // A call that failed after reaching the model is paid for, but it is not a success:
        // the failures in a row stay counted.
        if (!extra.failed) delete state.failures[ticket.providerId];
        await persist();
      });
      return spent;
    },

    // A call refused before it reached the model gives its wallet reservation back.
    async cancel(ticket) {
      if (ticket?.walletTicket) await wallets.cancel(ticket.walletTicket);
    },

    recordFailure(providerId, code, message) {
      return serial(async () => {
        await load();
        if (QUOTA_ERRORS.has(code)) {
          state.stopped = {
            reason: `${message ?? code} — check the account, then resume / 请检查账户后点"恢复"`,
            at: clock().toISOString(),
            providerId,
          };
        } else {
          const failure = (state.failures[providerId] ??= { count: 0 });
          failure.count += 1;
          if (failure.count >= BREAKER_FAILURES) {
            failure.until = new Date(clock().getTime() + BREAKER_PAUSE_MS).toISOString();
            failure.reason =
              "Paused for 10 minutes after repeated failures / 连续失败，暂停 10 分钟";
            failure.count = 0;
          }
        }
        await persist();
      });
    },

    stop() {
      return serial(async () => {
        await load();
        state.stopped = {
          reason: "Stopped by you / 已手动停止",
          at: clock().toISOString(),
          providerId: null,
        };
        await persist();
      });
    },

    resume() {
      return serial(async () => {
        await load();
        state.stopped = null;
        state.failures = {};
        await persist();
      });
    },

    status() {
      return serial(async () => {
        await load();
        return { limits: { ...current }, today: { ...usedToday() }, stopped: state.stopped };
      });
    },
  };
}
