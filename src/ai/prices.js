// What a call to an API key costs, and how fast a key may be called. Prices are US dollars
// per million tokens. Services change them without notice, so each entry carries the date
// it was checked, the settings can override any of them, and a model with no price is
// counted at a fixed, cautious amount per call instead of as free.

import { RETRY_POLICIES, withRetries } from "./retry.js";
import { createSerial } from "../../public/serial.js";

// A call to a model with no known price counts as this much.
export const UNPRICED_CALL_USD = 0.01;

// No price is filled in by default: this build could not check the services' current
// lists, and a wrong price is worse than a marked estimate. A person enters what their
// service's price page says, and the card then shows "按价目表算" instead of "按估算算".
export const DEFAULT_PRICES = Object.freeze({});

const MODEL_KEY = /^[a-z0-9-]{1,40}:[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,99}$/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;

function cleanNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number < 10_000 ? number : null;
}

// Keys are "<presetId>:<model>", for example "openai:gpt-6-luna".
export function cleanPrices(value) {
  const prices = {};
  for (const [key, entry] of Object.entries(value && typeof value === "object" ? value : {})) {
    if (!MODEL_KEY.test(key) || !entry || typeof entry !== "object") continue;
    const input = cleanNumber(entry.input);
    const output = cleanNumber(entry.output);
    if (input === null || output === null) continue;
    prices[key] = {
      input,
      output,
      checkedAt: DATE.test(String(entry.checkedAt ?? "")) ? entry.checkedAt : null,
    };
  }
  return prices;
}

export function priceFor(presetId, model, overrides = {}) {
  const key = `${presetId}:${model}`;
  return overrides[key] ?? DEFAULT_PRICES[key] ?? null;
}

// Dollars for one call's real token counts; without a price, the fixed estimate.
export function callCostUsd(usage, price) {
  if (!price) return { usd: UNPRICED_CALL_USD, estimated: true };
  const input = Math.max(0, Number(usage?.inputTokens) || 0);
  const output = Math.max(0, Number(usage?.outputTokens) || 0);
  return { usd: (input * price.input + output * price.output) / 1_000_000, estimated: false };
}

// The worst case before a call: every token of the prompt and the full answer allowance.
export function estimateCallUsd({ promptTokens, maxOutputTokens }, price) {
  if (!price) return UNPRICED_CALL_USD;
  return callCostUsd({ inputTokens: promptTokens, outputTokens: maxOutputTokens }, price).usd;
}

// Requests per minute for one key, as a token bucket: a burst up to the limit, then one
// request every 60/rpm seconds.
export function createRateGate({
  rpm = 30,
  clock = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  let limit = Math.max(1, Math.floor(Number(rpm) || 30));
  let tokens = limit;
  let updated = clock();
  const serial = createSerial();
  function refill() {
    const now = clock();
    tokens = Math.min(limit, tokens + ((now - updated) * limit) / 60_000);
    updated = now;
  }
  return {
    setRpm(value) {
      limit = Math.max(1, Math.floor(Number(value) || limit));
      tokens = Math.min(tokens, limit);
    },
    take() {
      return serial(async () => {
        refill();
        if (tokens < 1) {
          await sleep(Math.ceil(((1 - tokens) * 60_000) / limit));
          refill();
        }
        tokens = Math.max(0, tokens - 1);
      });
    },
  };
}

// The agent-step row of the retry table (retry.js), under its earlier names.
export const RATE_LIMIT_WAITS_MS = RETRY_POLICIES.agentStep.schedule;
export const withRateLimitRetries = (call, options = {}) =>
  withRetries(call, { ...options, policy: RETRY_POLICIES.agentStep });
