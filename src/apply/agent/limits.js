// The backstop caps of one application: tool calls, minutes the agent worked, agent sessions per
// page and what it may spend. They are a fuse, not a way of steering the agent: the agent
// decides what to do on a page, and a cap only ends its work there when something went wrong
// (a model going round in circles, a CLI that hangs). The check runs before every tool call and
// every model session. Everything here is kept on the application (`app.agent.limits`) as
// counts, never a value.

// The spike's backstop (2026-11-22): 60 tool calls or 5 minutes per application never fired for
// the plan models (most used 8-9 calls and 10-20 seconds per application, at most 24 calls and
// 36 seconds), and fired for the 8B local model only when it was lost. To be measured again on
// the agent in the app; the person can raise them in the settings. The holdout exam (2026-11-22)
// hit the 60 calls on its long forms only, so both caps now grow with the form (FIELDS_PER_CAP).
export const APPLICATION_LIMITS = Object.freeze({
  toolCalls: 60,
  minutes: 5,
  // A page gets one session; a second only when the first ended without finishing (a crash,
  // a cut-off), on the stronger model when there is one.
  sessionsPerPage: 2,
  // At most this much spent on one application: dollars, or points of Codex's week.
  paidUnits: Object.freeze({ usd: 0.25, percent: 1.0 }),
});

export const STOP_REASONS = Object.freeze([
  "budget:tool_calls",
  "budget:time",
  "budget:paid",
  "budget:wallet_daily",
  "budget:wallet_reserve",
  "budget:wallet_paused",
]);

const COUNT_LIMITS = ["toolCalls", "minutes", "sessionsPerPage"];

// Like budget.js's cleanLimits: anything missing or not a number keeps the default.
export function cleanApplyLimits(value = {}) {
  const limits = { ...APPLICATION_LIMITS, paidUnits: { ...APPLICATION_LIMITS.paidUnits } };
  for (const key of COUNT_LIMITS) {
    const number = Number(value?.[key]);
    if (Number.isFinite(number) && number >= 1 && number <= 10_000)
      limits[key] = Math.floor(number);
  }
  for (const unit of ["usd", "percent"]) {
    const number = Number(value?.paidUnits?.[unit]);
    if (Number.isFinite(number) && number >= 0 && number <= 1_000) limits.paidUnits[unit] = number;
  }
  return limits;
}

export function createLimitState() {
  return {
    toolCalls: 0,
    // Milliseconds the agent worked, added up over its sessions (the person's time between
    // pages does not count).
    workedMs: 0,
    sessionStartedAt: null,
    sessions: 0,
    paid: { usd: 0, percent: 0 },
    // Raised by half once, when the person gives a stopped application one more try.
    extended: false,
  };
}

// The tool-call and time caps are set for an application of this many fields; one with more
// (a long charity form, five Workday steps) gets them raised in proportion, so a long form is
// not cut off for being long.
export const FIELDS_PER_CAP = 40;
// The fields an application has shown the agent so far: the most seen on each page.
export function noteFields(state, pageKey, count) {
  state.fieldsSeen ??= {};
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n > (state.fieldsSeen[pageKey] ?? 0)) state.fieldsSeen[pageKey] = n;
}
const fieldsOf = (state) =>
  Object.values(state?.fieldsSeen ?? {}).reduce((sum, n) => sum + (Number(n) || 0), 0);

// The caps with the application's size and the person's one extension applied.
export function effectiveLimits(limits = APPLICATION_LIMITS, state = {}) {
  const size = Math.max(1, fieldsOf(state) / FIELDS_PER_CAP);
  const sized =
    size > 1
      ? {
          ...limits,
          toolCalls: Math.ceil(limits.toolCalls * size),
          minutes: Math.ceil(limits.minutes * size),
        }
      : limits;
  if (!state.extended) return sized;
  const raise = (n) => Math.ceil(n * 1.5);
  return {
    ...sized,
    toolCalls: raise(sized.toolCalls),
    minutes: raise(sized.minutes),
    paidUnits: {
      usd: (limits.paidUnits?.usd ?? 0) * 1.5,
      percent: (limits.paidUnits?.percent ?? 0) * 1.5,
    },
  };
}

export function startSession(state, now) {
  state.sessions += 1;
  state.sessionStartedAt = now;
}
export function endSession(state, now) {
  if (state.sessionStartedAt != null) state.workedMs += Math.max(0, now - state.sessionStartedAt);
  state.sessionStartedAt = null;
}
export function elapsedMinutes(state, now) {
  const running = state.sessionStartedAt != null ? Math.max(0, now - state.sessionStartedAt) : 0;
  return (state.workedMs + running) / 60_000;
}
// Milliseconds left before the time cap.
export function remainingMs(state, now, limits = APPLICATION_LIMITS) {
  const cap = effectiveLimits(limits, state).minutes * 60_000;
  return Math.max(0, cap - elapsedMinutes(state, now) * 60_000);
}

// The cap that the next step would pass, or null. `next`: { toolCall: true } or
// { unit: "usd" | "percent", units } for a paid session about to start.
export function checkLimits(state, now, { limits = APPLICATION_LIMITS, next = {} } = {}) {
  const caps = effectiveLimits(limits, state);
  if (next.toolCall && state.toolCalls + 1 > caps.toolCalls) return "budget:tool_calls";
  if (elapsedMinutes(state, now) >= caps.minutes) return "budget:time";
  if (next.unit && caps.paidUnits?.[next.unit] != null) {
    const spent = state.paid?.[next.unit] ?? 0;
    if (spent >= caps.paidUnits[next.unit]) return "budget:paid";
  }
  return null;
}

export function recordToolCall(state) {
  state.toolCalls += 1;
}
export function recordSpend(state, { unit = null, units = 0 } = {}) {
  if (!unit) return;
  state.paid ??= { usd: 0, percent: 0 };
  state.paid[unit] = (state.paid[unit] ?? 0) + (Number(units) || 0);
}
// What is left of the application's paid allowance in this unit (for a CLI's own fuse).
export function paidLeft(state, unit, limits = APPLICATION_LIMITS) {
  const cap = effectiveLimits(limits, state).paidUnits?.[unit];
  if (cap == null) return Infinity;
  return Math.max(0, cap - (state.paid?.[unit] ?? 0));
}

// "再给它一次机会": the caps go up by half, once per application.
export function extendOnce(state) {
  if (!state || state.extended) return false;
  state.extended = true;
  return true;
}
