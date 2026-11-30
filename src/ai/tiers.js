// The application helper's two model tiers. The floor is the agent model that drives every
// page; the ceiling, the stronger model, takes a page once when the floor's session ended
// without finishing. The floor may be the model on this computer, or a plan's or key's
// model; the ceiling then has to come from the same wallet, so the two can be compared and
// switching between them spends one allowance.

import { findPreset } from "./presets.js";
import { walletIdFor } from "./wallets.js";

export const TIER_EFFORTS = Object.freeze(["low", "medium", "high", "xhigh"]);
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,99}$/u;

// The local models the defaults prefer, best first (qwen3.5:9b identified 98% of the test
// questions, llama3.1:8b 90%).
export const LOCAL_PREFERENCE = Object.freeze(["qwen3.5:9b", "llama3.1:8b"]);

// The agent-harness experiment (2026-11-22, 32 applications each): Claude Haiku 5.5 low
// finished all, 40 of 46 library facts right, none wrong, about $0.0013 per application;
// Sonnet 5.5 low did no better at 18 times the price. Codex gpt-6-luna low filled the most
// but guessed more; gpt-6.1-sol low is its stronger model (the gpt-6.2 models do not exist
// for a ChatGPT account).
const PLAN_DEFAULTS = Object.freeze({
  "codex-cli": Object.freeze({
    floor: { model: "gpt-6-luna", effort: "low" },
    ceiling: { model: "gpt-6.1-sol", effort: "low" },
  }),
  "claude-cli": Object.freeze({
    floor: { model: "claude-haiku-5-5", effort: "low" },
    ceiling: { model: "claude-sonnet-5-5", effort: "low" },
  }),
});

export function isLocalTier(tier) {
  return findPreset(tier?.provider)?.kind === "ollama";
}

export function tierWallet(tier) {
  return tier ? walletIdFor(tier.provider) : null;
}

export function tierModelKey(tier) {
  if (!tier) return null;
  return tier.effort ? `${tier.model}:${tier.effort}` : String(tier.model ?? "");
}

export function tierLabel(tier) {
  if (!tier) return "";
  if (isLocalTier(tier)) return `本机 · ${tier.model}`;
  const preset = findPreset(tier.provider);
  const source =
    tier.provider === "codex-cli"
      ? "Codex"
      : tier.provider === "claude-cli"
        ? "Claude"
        : (preset?.name ?? tier.provider);
  return [source, tier.model, tier.effort].filter(Boolean).join(" · ");
}

function pickLocal(localModels, preferred) {
  const names = new Set(localModels);
  return preferred.find((name) => names.has(name)) ?? localModels[0] ?? null;
}

// The defaults:
// - a plan (with or without a local model): the plan's agent model and its stronger model;
//   in the experiment the local models filled wrong values the plan models did not;
// - a local model only: qwen3.5:9b as floor and ceiling (llama3.1:8b without qwen); the
//   same model one tier up is never asked (the agent leaves such a question to the person);
// - an API key: its chosen model for the ceiling (and the floor if nothing is local).
// `connection` is the AI connection the person chose; the Codex plan is used first when
// both plans are offered (PRD 9.1).
export function defaultTiers({ localModels = [], connection = null, model = null } = {}) {
  const local = [...new Set(localModels.filter((name) => MODEL_NAME.test(String(name))))];
  const preset = findPreset(connection);
  const planId = preset?.group === "plan" ? preset.id : null;
  const localFloor = pickLocal(local, LOCAL_PREFERENCE);
  const base = { allowPlanFacts: false };
  if (planId) {
    const plan = PLAN_DEFAULTS[planId];
    return {
      ...base,
      floor: { provider: planId, ...plan.floor },
      ceiling: { provider: planId, ...plan.ceiling },
    };
  }
  if (preset?.group === "api") {
    const apiModel = model || preset.model;
    if (!apiModel) return localOnly(local, base);
    const ceiling = { provider: preset.id, model: apiModel };
    if (localFloor) return { ...base, floor: { provider: "ollama", model: localFloor }, ceiling };
    return { ...base, floor: { ...ceiling }, ceiling };
  }
  return localOnly(local, base);
}

function localOnly(local, base) {
  if (!local.length) return { ...base, floor: null, ceiling: null };
  // qwen identified more questions and filled fewer wrong answers than llama (PRD 10.2).
  const floor = pickLocal(local, LOCAL_PREFERENCE);
  const ceiling = floor;
  return {
    ...base,
    floor: { provider: "ollama", model: floor },
    ceiling: { provider: "ollama", model: ceiling },
  };
}

function cleanTier(value, offered) {
  if (!value || typeof value !== "object") return null;
  const preset = findPreset(value.provider);
  if (!preset || preset.id === "custom" || (offered && !offered.includes(preset.id))) return null;
  const model = String(value.model ?? "").trim();
  if (!MODEL_NAME.test(model)) return null;
  const tier = { provider: preset.id, model };
  if (preset.kind !== "ollama" && value.effort !== undefined && value.effort !== null) {
    if (!TIER_EFFORTS.includes(value.effort)) return null;
    tier.effort = value.effort;
  }
  return tier;
}

// Why a pair of tiers cannot be used together, or null.
export function tierProblem(floor, ceiling) {
  if (!floor || !ceiling) return "missing";
  if (isLocalTier(floor)) return null;
  if (tierWallet(floor) !== tierWallet(ceiling)) return "different_source";
  return null;
}

// What the settings may hold. A saved pair that no longer fits (a connection removed, a
// ceiling from another source) falls back to the defaults instead of half-working.
export function normalizeTiers(value, defaults, { offered = null } = {}) {
  const floor = cleanTier(value?.floor, offered);
  const ceiling = cleanTier(value?.ceiling, offered);
  const allowPlanFacts = value?.allowPlanFacts === true;
  if (floor && ceiling && !tierProblem(floor, ceiling))
    return { floor, ceiling, allowPlanFacts, custom: true };
  return { ...defaults, allowPlanFacts, custom: false };
}

// A person's change, checked strictly: a bad value is refused with a reason.
export function checkTiers(value, { offered = null } = {}) {
  const floor = cleanTier(value?.floor, offered);
  const ceiling = cleanTier(value?.ceiling, offered);
  if (!floor || !ceiling)
    throw new TypeError("Choose a floor and a ceiling model / 请选择基础模型和高级模型");
  if (tierProblem(floor, ceiling) === "different_source")
    throw new TypeError(
      "The ceiling must use the same plan or key as the floor / 高级模型需与基础模型使用同一会员或 API key",
    );
  return { floor, ceiling, allowPlanFacts: value?.allowPlanFacts === true };
}

// A suggestion by graphics memory (PRD 9.8): about 8 GB runs the 8B-9B models used now.
export function recommendLocal({ vramGb } = {}) {
  const gb = Number(vramGb);
  if (!Number.isFinite(gb) || gb <= 0) return null;
  if (gb >= 8)
    return {
      size: "8b",
      models: ["qwen3.5:9b", "llama3.1:8b"],
      text: "这台电脑的显存够跑 8B–9B 的本机模型（例如 qwen3.5:9b）",
    };
  if (gb >= 4)
    return {
      size: "3b",
      models: [],
      text: "显存较小，建议用 3B 左右的本机模型，或者不用本机模型",
    };
  return { size: "none", models: [], text: "显存太小，建议不用本机模型" };
}

// ---- Escalation -----------------------------------------------------------------------
// Kept on the application (app.agent.escalation): question keys, reason codes and tiers
// only, never an answer.

export const ESCALATION_WHY = Object.freeze([
  "agent_asked",
  "check_failed:identify_question",
  "check_failed:propose_answer",
  "check_failed:choose",
]);
// The program's own checks that send a question up one tier when they fail.
export const ESCALATING_CHECKS = Object.freeze(["identify_question", "propose_answer", "choose"]);

export function createEscalationState() {
  return { escalated: {}, log: [], active: null, pending: [] };
}

export function escalationWhyForCheck(check) {
  return ESCALATING_CHECKS.includes(check) ? `check_failed:${check}` : null;
}

// Whether this question may go to the ceiling now. One escalation per question and four per
// application (the limits are passed in from the application's caps).
export function canEscalate(
  state,
  questionKey,
  { perQuestion = 1, perApplication = 4, ceilingAvailable = true } = {},
) {
  if (!ceilingAvailable) return { ok: false, reason: "ceiling_unavailable" };
  if ((state.escalated[questionKey] ?? 0) >= perQuestion)
    return { ok: false, reason: "question_used" };
  if (state.log.length >= perApplication) return { ok: false, reason: "application_used" };
  return { ok: true, reason: null };
}

// Sends one question (or, with scope "page", the rest of one page) to the ceiling. When the
// ceiling is Codex, escalations on a page are queued and sent together once the floor has
// finished the page, since each Codex call carries about 25k tokens of its own instructions.
export function beginEscalation(
  state,
  { questionKey, why, tier = "ceiling", scope = "question", pageKey = null, batch = false },
  limits = {},
) {
  if (!ESCALATION_WHY.includes(why)) throw new TypeError(`Unknown escalation reason: ${why}`);
  const allowed = canEscalate(state, questionKey, limits);
  if (!allowed.ok) return allowed;
  state.escalated[questionKey] = (state.escalated[questionKey] ?? 0) + 1;
  const entry = { questionKey, why, tier, scope, pageKey, passed: null };
  state.log.push(entry);
  if (batch) state.pending.push({ questionKey, pageKey });
  else state.active = { questionKey, scope, pageKey };
  return { ok: true, reason: null, entry };
}

// The questions queued for one page's single Codex call; taking them empties the queue.
export function takePageBatch(state, pageKey) {
  const batch = state.pending.filter((entry) => entry.pageKey === pageKey);
  state.pending = state.pending.filter((entry) => entry.pageKey !== pageKey);
  return batch.map((entry) => entry.questionKey);
}

// Which tier answers this question: the ceiling only while its escalation is active.
export function tierFor(state, { questionKey, pageKey = null } = {}) {
  const active = state.active;
  if (!active) return "floor";
  if (active.scope === "page") return active.pageKey === pageKey ? "ceiling" : "floor";
  return active.questionKey === questionKey ? "ceiling" : "floor";
}

// The ceiling finished its question or page; the next one starts on the floor again.
export function finishEscalation(state, { questionKey = null, pageKey = null } = {}) {
  const active = state.active;
  if (!active) return;
  if (active.scope === "page" ? active.pageKey === pageKey : active.questionKey === questionKey)
    state.active = null;
}

// Filled in when the person confirms the review list: unchanged means the ceiling was right.
export function recordEscalationResult(state, questionKey, passed) {
  for (const entry of state.log)
    if (entry.questionKey === questionKey && entry.passed === null) entry.passed = Boolean(passed);
}
