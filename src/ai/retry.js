import { AiCallError } from "./errors.js";

// How each kind of model call is tried again after an error. The caller keeps its own budget
// accounting (a reservation per try or one for all, and when a failure is recorded); this only
// decides whether to try again and how long to wait first. A try's own deadline is not a retry
// rule: the agent's per-tier deadlines are TIER_TIMEOUTS_MS in src/apply/agent/models.js.
export const RETRY_POLICIES = Object.freeze({
  // Screening batches and role suggestions, within one search. Errors a short wait usually
  // cures, and how many more tries each gets; a timeout gets one, since each try can take the
  // whole wait again. The wait doubles from baseMs, with a random part so many callers do not
  // retry in step, and is never shorter than what the service asked for. A service that asks
  // for longer than serviceWaitMaxMs is left for the next search.
  search: Object.freeze({
    tries: Object.freeze({ ai_rate_limited: 2, ai_server_error: 2, ai_timeout: 1 }),
    schedule: "doubling",
    baseMs: 1_000,
    serviceWait: "at_least",
    serviceWaitMaxMs: 30_000,
    overMax: "give_up",
    onlyAiCallError: false,
  }),
  // One agent step on an API key, inside a page step the person is waiting on. Only a busy
  // service ("too many requests") is asked again, after the wait it names (capped) or after
  // 2, 4 and 8 seconds; after the third retry the error goes up and the step counts as a tool
  // error.
  agentStep: Object.freeze({
    tries: Object.freeze({ ai_rate_limited: 3 }),
    schedule: Object.freeze([2_000, 4_000, 8_000]),
    serviceWait: "instead",
    serviceWaitMaxMs: 60_000,
    overMax: "clamp",
    onlyAiCallError: true,
  }),
  // Plan CLI and local agent steps, agent sessions and the helper's multiple-choice call:
  // a single try.
  none: Object.freeze({ tries: Object.freeze({}) }),
});

// ms to wait before the next try, or null for none. `attempt` counts every earlier failed try
// of this call, whatever its code.
export function retryWait(
  policy,
  error,
  attempt,
  { baseMs = policy.baseMs, random = Math.random } = {},
) {
  if (policy.schedule === "doubling") {
    if (attempt >= (policy.tries[error?.code] ?? 0)) return null;
    const asked = Number(error?.retryAfterMs);
    if (Number.isFinite(asked) && asked > policy.serviceWaitMaxMs) return null;
    const backoff = baseMs * 2 ** attempt + Math.floor(random() * baseMs);
    return Math.max(backoff, Number.isFinite(asked) ? asked : 0);
  }
  if (Array.isArray(policy.schedule)) {
    if (policy.onlyAiCallError && !(error instanceof AiCallError)) return null;
    if (!Object.hasOwn(policy.tries, error?.code)) return null;
    if (attempt >= policy.tries[error.code]) return null;
    const named = Number(error.retryAfterMs);
    return Number.isFinite(named) && named >= 0
      ? Math.min(named, policy.serviceWaitMaxMs)
      : policy.schedule[attempt];
  }
  return null;
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Calls `call(attempt)` until it succeeds or retryWait says stop; rethrows the last error.
export async function withRetries(
  call,
  { policy, sleep = defaultSleep, onRetry, baseMs, random } = {},
) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await call(attempt);
    } catch (error) {
      const wait = retryWait(policy, error, attempt, { baseMs, random });
      if (wait === null) throw error;
      onRetry?.({ attempt: attempt + 1, waitMs: wait });
      await sleep(wait);
    }
  }
}
