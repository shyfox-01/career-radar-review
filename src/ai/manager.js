import path from "node:path";

import { createJsonFileRepository } from "../store/json-file.js";
import { AiBudgetError, cleanLimits, createAiBudget } from "./budget.js";
import { createScreeningCache } from "./cache.js";
import { createSecretStore } from "./secrets.js";
import { AI_PRESETS, findPreset, publicPreset } from "./presets.js";
import { createScreeningProvider } from "./screening-provider.js";
import { SCREENING_RULES } from "./rules.js";
import { outputCapFor } from "./screen.js";
import { createOpenAiCompatibleClient } from "./clients/openai-compatible.js";
import { createAnthropicClient } from "./clients/anthropic.js";
import { checkedBaseUrl } from "./clients/http.js";
import { connectDify, createDifyNotes, createDifyScreener } from "./dify.js";
import {
  CLI_PROGRAMS,
  cliSignInStatus,
  createClaudeCliClient,
  createCodexCliClient,
  findCli,
} from "./clients/cli.js";
import { AiCallError } from "./errors.js";
import { createQuestionExplanationCache } from "./explain-question.js";
import { createCodexUsageReader } from "./codex-usage.js";
import { callCostUsd, cleanPrices, priceFor } from "./prices.js";
import {
  checkTiers,
  defaultTiers,
  isLocalTier,
  normalizeTiers,
  tierLabel,
  tierModelKey,
  tierWallet,
} from "./tiers.js";
import { cleanWalletSettings, createWallets, walletName } from "./wallets.js";
import { cleanApplyLimits } from "../apply/agent/limits.js";
import { createAgentModels } from "../apply/agent/models.js";

// Connections whose key the settings store: an API's key, or a Dify workflow's app key.
const takesKey = (preset) => preset.group === "api" || preset.kind === "dify";
// The optional key of the Dify notes workflow, stored next to the screening app key.
const NOTES_KEY = "dify-notes";
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,99}$/u;
// Printable characters without spaces; a pasted key with a line break is cut at it.
const KEY_TEXT = /^[\x21-\x7e]{8,500}$/u;
const CLI_CHECK_TTL_MS = 30_000;

// A damaged settings or cache file starts over empty instead of stopping the app. The
// usage ledger is not wrapped: if it cannot be read, paid calls stay blocked.
function forgiving(repository) {
  return {
    async load() {
      try {
        return await repository.load();
      } catch {
        return {};
      }
    },
    save: (value) => repository.save(value),
  };
}

function cleanModels(value) {
  const models = {};
  for (const [id, model] of Object.entries(value && typeof value === "object" ? value : {})) {
    const preset = findPreset(id);
    if (!preset || typeof model !== "string" || !MODEL_NAME.test(model)) continue;
    // A model this app once suggested and has since replaced follows the new suggestion,
    // since the service has retired it or soon will.
    if (preset.replaces?.includes(model)) continue;
    models[id] = model;
  }
  return models;
}

function cleanBaseUrls(value) {
  const urls = {};
  for (const [id, url] of Object.entries(value && typeof value === "object" ? value : {})) {
    if (!findPreset(id)?.editableBaseUrl || typeof url !== "string") continue;
    try {
      urls[id] = checkedBaseUrl(url);
    } catch {}
  }
  return urls;
}

// Owns the user's AI choice: which connection, its model, key and limits. The rest of
// the program holds one provider object from here, which always acts for the current
// choice, so switching connections needs no restart.
export function createAiManager({
  dataRoot,
  // The Ollama provider, or null where local models are not offered.
  ollama = null,
  cipher = null,
  // Undefined uses the screening provider's own source searches.
  searchTools,
  // A deployment can leave out the plan CLIs, for example where plan terms forbid it.
  allowPlanCli = true,
  fetchImpl = fetch,
  spawnImpl,
  env = process.env,
  locateCli = (name) => findCli(name, { env }),
  readCliSignIn = (name, file) => cliSignInStatus(name, { file, env, spawnImpl }),
  clock = () => Date.now(),
  // Reads Codex's own weekly reading; tests pass a stand-in.
  codexUsage = createCodexUsageReader({ env }),
  // Told once each time an application-helper wallet pauses, for a desktop notification.
  onWalletPaused = null,
}) {
  const settingsRepository = forgiving(
    createJsonFileRepository(path.join(dataRoot, "ai-settings.json")),
  );
  const wallets = createWallets({
    repository: createJsonFileRepository(path.join(dataRoot, "ai-wallets.json")),
    clock: () => new Date(clock()),
    codexUsage,
    onPause: (event) => {
      try {
        onWalletPaused?.(event);
      } catch {}
    },
  });
  const budget = createAiBudget({
    repository: createJsonFileRepository(path.join(dataRoot, "ai-usage.json")),
    wallets,
  });
  const cache = createScreeningCache({
    repository: forgiving(createJsonFileRepository(path.join(dataRoot, "ai-screening-cache.json"))),
  });
  const secrets = createSecretStore({
    repository: createJsonFileRepository(path.join(dataRoot, "ai-keys.json")),
    cipher,
  });
  const questionCache = createQuestionExplanationCache(dataRoot);
  const offered = AI_PRESETS.filter((preset) => allowPlanCli || preset.group !== "plan");
  const cliChecks = new Map();
  let settings = null;
  let loading = null;
  let current = null;

  function normalize(value) {
    const chosen = offered.find((preset) => preset.id === value?.provider);
    return {
      provider: chosen?.id ?? "ollama",
      ollamaMode: value?.ollamaMode === "agent" ? "agent" : "screen",
      models: cleanModels(value?.models),
      // The model a workflow connection last said it screens with (Dify picks its own).
      workflowModels: cleanModels(value?.workflowModels),
      baseUrls: cleanBaseUrls(value?.baseUrls),
      limits: cleanLimits(value?.limits),
      // The application helper's floor and ceiling as the person set them; null uses the
      // defaults for what is connected (tiers.js).
      applyTiers:
        value?.applyTiers && typeof value.applyTiers === "object"
          ? {
              ...(value.applyTiers.floor ? { floor: value.applyTiers.floor } : {}),
              ...(value.applyTiers.ceiling ? { ceiling: value.applyTiers.ceiling } : {}),
              allowPlanFacts: value.applyTiers.allowPlanFacts === true,
            }
          : null,
      applyLimits: cleanApplyLimits(value?.applyLimits),
      // The application agent drives each page with its tools. Off until the person turns it
      // on (额度设置); the review list follows it. Without it the batch-1 model layer answers.
      applyAgent: value?.applyAgent === true,
      prices: cleanPrices(value?.prices),
      // Set once the user has saved a choice; until then the interface opens on it.
      setupComplete: value?.setupComplete === true,
    };
  }

  function ready() {
    loading ??= settingsRepository.load().then((saved) => {
      settings = normalize(saved);
      budget.setLimits(settings.limits);
    });
    return loading;
  }

  // Saved so the top bar can name the model after a restart; a name that is not a plain
  // model name is ignored.
  async function rememberWorkflowModel(preset, name) {
    if (typeof name !== "string" || settings.workflowModels[preset.id] === name) return;
    const workflowModels = cleanModels({ ...settings.workflowModels, [preset.id]: name });
    if (workflowModels[preset.id] !== name) return;
    settings = { ...settings, workflowModels };
    await settingsRepository.save(settings);
  }

  const modelFor = (preset) => settings.models[preset.id] || preset.model || "";
  const baseUrlFor = (preset) =>
    preset.editableBaseUrl ? (settings.baseUrls[preset.id] ?? "") : preset.baseUrl;

  async function apiClient(preset, { requireModel = true, model: chosenModel = null } = {}) {
    const apiKey = await secrets.get(preset.id);
    // A server on this computer, such as LM Studio, usually needs no key.
    if (!apiKey && preset.id !== "custom")
      throw new AiCallError(
        "ai_auth_failed",
        "Add an API key in AI settings / 请先在 AI 设置中填写 API key",
      );
    const model = chosenModel || modelFor(preset);
    if (requireModel && !model)
      throw new TypeError("Choose a model in AI settings / 请在 AI 设置中填写模型名称");
    if (preset.kind === "anthropic")
      return createAnthropicClient({ apiKey, model, baseUrl: preset.baseUrl, fetchImpl });
    return createOpenAiCompatibleClient({
      baseUrl: baseUrlFor(preset),
      apiKey,
      model,
      tokenParam: preset.tokenParam,
      temperature: preset.temperature === undefined ? 0 : preset.temperature,
      jsonMode: preset.jsonMode ?? true,
      schemaOutput: Boolean(preset.schemaOutput),
      extraBody: preset.extraBody,
      supportsEffort: preset.supportsEffort,
      keyCheckPath: preset.keyCheckPath ?? null,
      fetchImpl,
    });
  }

  // Finding the CLI and reading its sign-in start a process, so the answer is reused
  // for half a minute; a search always checks again.
  async function cliState(preset, { fresh = false } = {}) {
    const cached = cliChecks.get(preset.cli);
    if (!fresh && cached && clock() - cached.at < CLI_CHECK_TTL_MS) return cached;
    const file = await locateCli(preset.cli);
    const signIn = file ? await readCliSignIn(preset.cli, file) : null;
    const state = { at: clock(), file, signIn };
    cliChecks.set(preset.cli, state);
    return state;
  }

  function screening(preset, overrides) {
    const { batchSize = preset.batchSize ?? 25, ...rest } = overrides;
    return createScreeningProvider({
      id: preset.id,
      name: preset.name,
      budget,
      cache,
      questionCache,
      ...(searchTools ? { searchTools } : {}),
      batchSize,
      // Room for a full answer to every listing, so no answer is cut off by the limit.
      maxOutputTokens: Math.max(preset.maxOutputTokens ?? 0, outputCapFor(batchSize)),
      overheadTokens: preset.overheadTokens ?? 0,
      rules: SCREENING_RULES,
      ...rest,
    });
  }

  function build(preset) {
    if (preset.kind === "ollama") {
      if (!ollama) return null;
      // The older mode lets the model run its own searches; it uses many more tokens.
      if (settings.ollamaMode === "agent" || typeof ollama.completionClient !== "function")
        return ollama;
      const provider = screening(preset, {
        name: ollama.name,
        mode: "local",
        metered: false,
        // Small local models answer more reliably with fewer listings at a time.
        batchSize: 15,
        getClient: () => ollama.completionClient(),
        checkStatus: async () => {
          const status = await ollama.status();
          return {
            installed: status.installed,
            authenticated: status.authenticated,
            compatible: status.compatible,
            model: status.model,
            detail: status.detail,
          };
        },
      });
      return {
        ...provider,
        ensureRunning: () => ollama.ensureRunning?.() ?? false,
        prepare: () => ollama.prepare?.(),
      };
    }
    if (preset.kind === "dify") {
      // Only screening goes to the workflow; everything else in the app is unchanged.
      const appKey = async () => {
        const key = await secrets.get(preset.id);
        if (!key)
          throw new AiCallError(
            "ai_auth_failed",
            "Add the Dify app key in AI settings / 请先在 AI 设置中填写 Dify 应用密钥",
          );
        if (!baseUrlFor(preset))
          throw new AiCallError(
            "ai_auth_failed",
            "Enter the Dify API address in AI settings / 请先在 AI 设置中填写 Dify API 地址",
          );
        return key;
      };
      return screening(preset, {
        mode: "workflow",
        metered: false,
        getClient: async () => {
          await appKey();
          return { model: "workflow" };
        },
        screener: async (args) => {
          const run = connectDify(baseUrlFor(preset), await appKey(), fetchImpl);
          return createDifyScreener({
            run: async (inputs) => {
              const output = await run(inputs);
              await rememberWorkflowModel(preset, output?.model);
              return output;
            },
            workspace: "career-radar-app",
          })(args);
        },
        checkStatus: async () => {
          const address = baseUrlFor(preset);
          const hasKey = await secrets.has(preset.id);
          return {
            installed: Boolean(address),
            authenticated: hasKey,
            compatible: true,
            // The workflow picks its own model and names it in each answer; until it has
            // answered once, the provider name alone says where screening runs.
            model: settings.workflowModels[preset.id] ?? null,
            detail: !address
              ? "Enter the Dify API address / 请填写 Dify API 地址"
              : !hasKey
                ? "Add the Dify app key / 请填写 Dify 应用密钥"
                : null,
          };
        },
      });
    }
    if (preset.group === "api") {
      return screening(preset, {
        mode: "api",
        metered: true,
        getClient: () => apiClient(preset),
        checkStatus: async () => {
          const address = baseUrlFor(preset);
          const hasKey = preset.id === "custom" || (await secrets.has(preset.id));
          const model = modelFor(preset);
          return {
            installed: Boolean(address),
            authenticated: hasKey,
            compatible: Boolean(model),
            model: model || null,
            detail: !address
              ? "Enter the service address / 请填写服务地址"
              : !hasKey
                ? "Add an API key / 请填写 API key"
                : !model
                  ? "Choose a model / 请填写模型名称"
                  : null,
          };
        },
      });
    }
    const program = CLI_PROGRAMS[preset.cli].name;
    return screening(preset, {
      mode: "cli",
      metered: true,
      getClient: async () => {
        const { file, signIn } = await cliState(preset, { fresh: true });
        if (!file)
          throw new AiCallError(
            "ai_cli_missing",
            `${program} CLI is not installed / 未找到 ${program} CLI`,
          );
        if (!signIn?.signedIn)
          throw new AiCallError(
            "ai_auth_failed",
            signIn?.detail ?? `${program} CLI is not signed in / 未登录`,
          );
        const model = modelFor(preset);
        return preset.cli === "claude"
          ? createClaudeCliClient({ file, model, env, spawnImpl })
          : createCodexCliClient({ file, model, env, spawnImpl });
      },
      checkStatus: async () => {
        const { file, signIn } = await cliState(preset);
        return {
          installed: Boolean(file),
          authenticated: Boolean(signIn?.signedIn),
          model: modelFor(preset) || "default",
          detail: !file
            ? `${program} CLI is not installed / 未安装 ${program} CLI`
            : (signIn?.detail ?? null),
        };
      },
    });
  }

  // ---- The application helper's floor and ceiling, and its wallets ----------------------

  let installed = null;
  async function localModels() {
    if (typeof ollama?.installedModels !== "function") return [];
    if (installed && clock() - installed.at < CLI_CHECK_TTL_MS) return installed.names;
    const names = await ollama.installedModels().catch(() => []);
    installed = { at: clock(), names: Array.isArray(names) ? names : [] };
    return installed.names;
  }
  const offeredIds = () => offered.map((preset) => preset.id);
  const walletIds = () => [
    ...(offered.some((preset) => preset.id === "codex-cli") ? ["codex-plan"] : []),
    ...(offered.some((preset) => preset.id === "claude-cli") ? ["claude-plan"] : []),
    ...offered
      .filter((preset) => preset.group === "api" && preset.id !== "custom")
      .map((preset) => `api:${preset.id}`),
  ];

  async function tierDefaults() {
    await ready();
    const preset = findPreset(settings.provider);
    return defaultTiers({
      localModels: await localModels(),
      connection: preset.id,
      model: preset.group === "api" ? modelFor(preset) : null,
    });
  }

  async function applyTiers() {
    await ready();
    return normalizeTiers(settings.applyTiers, await tierDefaults(), { offered: offeredIds() });
  }

  // A client for one tier's own model and effort, whatever connection screening uses.
  async function clientForTier(tier) {
    await ready();
    const preset = offered.find((entry) => entry.id === tier?.provider);
    if (!preset)
      throw new AiCallError(
        "ai_tier_missing",
        "This tier's connection is not offered / 这一档的连接不可用",
      );
    if (preset.kind === "ollama") {
      if (typeof ollama?.completionClient !== "function")
        throw new AiCallError(
          "local_model_unavailable",
          "No local model is offered here / 此处不提供本地模型",
        );
      return ollama.completionClient({ model: tier.model });
    }
    if (preset.group === "api") return apiClient(preset, { model: tier.model });
    const program = CLI_PROGRAMS[preset.cli].name;
    const { file, signIn } = await cliState(preset, { fresh: true });
    if (!file)
      throw new AiCallError(
        "ai_cli_missing",
        `${program} CLI is not installed / 未找到 ${program} CLI`,
      );
    if (!signIn?.signedIn)
      throw new AiCallError(
        "ai_auth_failed",
        signIn?.detail ?? `${program} CLI is not signed in / 未登录`,
      );
    return preset.cli === "claude"
      ? createClaudeCliClient({
          file,
          model: tier.model,
          effort: tier.effort ?? "low",
          env,
          spawnImpl,
        })
      : createCodexCliClient({
          file,
          model: tier.model,
          reasoningEffort: tier.effort ?? "low",
          env,
          spawnImpl,
        });
  }

  let agentModels = null;
  function agentModelsFor() {
    agentModels ??= createAgentModels({
      budget,
      wallets,
      getTiers: applyTiers,
      clientFor: clientForTier,
      getPrices: async () => {
        await ready();
        return settings.prices;
      },
      getRpm: async (walletId) => (await wallets.status(walletId)).rpm ?? 30,
      clock,
    });
    return agentModels;
  }

  function tierCounts(tierName, tier, local, wallet) {
    if (!tier) return null;
    const free = isLocalTier(tier);
    const counts = (free ? local.byTier : wallet.byTier)?.[tierName] ?? {};
    return {
      label: tierLabel(tier),
      provider: tier.provider,
      model: tier.model,
      effort: tier.effort ?? null,
      free,
      calls: counts.calls ?? 0,
      units: free ? 0 : (counts.units ?? 0),
    };
  }

  // What the usage ring and its card show (GET /api/ai/wallet-status). The wallet shown is
  // the ceiling's, or the floor's when both are on this computer.
  async function walletStatus() {
    await ready();
    const tiers = await applyTiers();
    if (!tiers.floor) return { available: false, wallet: null, tiers: null, applications: [] };
    const shown = tiers.ceiling && !isLocalTier(tiers.ceiling) ? tiers.ceiling : tiers.floor;
    const walletId = tierWallet(shown);
    const status = await wallets.status(walletId, { modelKey: tierModelKey(tiers.ceiling) });
    const local = await wallets.localToday();
    const ceilingPrice = tiers.ceiling
      ? priceFor(tiers.ceiling.provider, tiers.ceiling.model, settings.prices)
      : null;
    const today = [...status.applicationsToday].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const ours = today.filter((entry) => entry.wallet === walletId);
    const escalations = today.reduce(
      (sum, entry) => ({
        count: sum.count + (entry.escalations?.asked ?? 0),
        passed: sum.passed + (entry.escalations?.passed ?? 0),
      }),
      { count: 0, passed: 0 },
    );
    const { applicationsToday, byTier, ...wallet } = status;
    return {
      available: true,
      wallet: { ...wallet, free: walletId === "local" },
      tiers: {
        floor: tierCounts("floor", tiers.floor, local, status),
        ceiling: tierCounts("ceiling", tiers.ceiling, local, status),
      },
      applications: today.slice(0, 8).map((entry) => ({
        org: entry.org ?? null,
        units: entry.wallet === walletId ? entry.units : 0,
        unit: entry.wallet === walletId ? entry.unit : "none",
        calls: { ...entry.calls },
        at: entry.at,
      })),
      applicationsToday: today.length,
      averageUnits: ours.length
        ? Math.round((ours.reduce((sum, entry) => sum + entry.units, 0) / ours.length) * 1e4) / 1e4
        : null,
      escalations,
      moreAtThisModel: status.moreAtThisModel,
      savedByLocal:
        status.unit === "usd" && ceilingPrice && local.tokens
          ? Math.round(callCostUsd({ inputTokens: local.tokens }, ceilingPrice).usd * 1e4) / 1e4
          : null,
      priced: status.unit === "usd" ? Boolean(ceilingPrice) : null,
      canFloorOnly: status.paused && isLocalTier(tiers.floor),
      allowPlanFacts: tiers.allowPlanFacts,
      local: { calls: local.calls, tokens: local.tokens },
    };
  }

  function checkedWalletId(id) {
    if (!walletIds().includes(id)) throw new TypeError("Unknown wallet / 未知的钱包");
    return id;
  }

  // The pause banner's buttons: "这次只用地板继续" (only with a floor on this computer) or,
  // after the allowance or reserve was changed, plain resume.
  async function resumeWallet(id, { mode = "resume" } = {}) {
    await ready();
    checkedWalletId(id);
    if (mode !== "resume" && mode !== "floor_only")
      throw new TypeError("Unknown way to continue / 未知的继续方式");
    if (mode === "floor_only" && !isLocalTier((await applyTiers()).floor))
      throw new TypeError(
        "Continuing with the floor only needs a floor on this computer / 仅当基础模型是本机模型时可用",
      );
    await wallets.resume(id, { floorOnly: mode === "floor_only" });
    return walletStatus();
  }

  async function tiersView() {
    await ready();
    const tiers = await applyTiers();
    const walletSettings = {};
    for (const id of walletIds()) {
      if (id.startsWith("api:") && !(await secrets.has(id.slice(4)))) continue;
      const status = await wallets.status(id);
      walletSettings[id] = {
        name: walletName(id),
        unit: status.unit,
        dailyAllowance: status.dailyAllowance,
        allowanceToday: status.allowanceToday,
        ...(status.weekly ? { reserve: status.weekly.reserve } : {}),
        ...(status.rpm !== undefined ? { rpm: status.rpm, topUpUsd: status.topUpUsd } : {}),
      };
    }
    return {
      tiers: { floor: tiers.floor, ceiling: tiers.ceiling, allowPlanFacts: tiers.allowPlanFacts },
      agent: settings.applyAgent === true,
      custom: tiers.custom,
      defaults: await tierDefaults(),
      candidates: {
        local: await localModels(),
        plans: offered
          .filter((preset) => preset.tierModels)
          .map((preset) => ({
            provider: preset.id,
            name: preset.name,
            models: preset.tierModels.map((entry) => ({
              model: entry.model,
              efforts: [...entry.efforts],
            })),
          })),
        apis: offered
          .filter((preset) => preset.group === "api" && preset.id !== "custom")
          .map((preset) => ({ provider: preset.id, name: preset.name, model: modelFor(preset) })),
      },
      limits: structuredClone(settings.applyLimits),
      wallets: walletSettings,
      prices: structuredClone(settings.prices),
    };
  }

  // PUT /api/ai/tiers: { tiers?, reset?, agent?, limits?, wallets?: { [id]: {...} }, prices? }.
  // Everything is checked before anything is saved.
  async function updateTiers(patch = {}) {
    await ready();
    const next = structuredClone(settings);
    if (patch.reset) next.applyTiers = null;
    if (patch.agent !== undefined) {
      if (typeof patch.agent !== "boolean")
        throw new TypeError("Turn the agent on or off / 申请助手只能开或关");
      next.applyAgent = patch.agent;
    }
    if (patch.tiers !== undefined) {
      if (patch.tiers && !patch.tiers.floor && !patch.tiers.ceiling)
        next.applyTiers = {
          ...(next.applyTiers ?? {}),
          allowPlanFacts: patch.tiers.allowPlanFacts === true,
        };
      else next.applyTiers = checkTiers(patch.tiers, { offered: offeredIds() });
    }
    if (patch.limits !== undefined)
      next.applyLimits = cleanApplyLimits({
        ...next.applyLimits,
        ...patch.limits,
        paidUnits: { ...next.applyLimits.paidUnits, ...(patch.limits?.paidUnits ?? {}) },
      });
    if (patch.prices !== undefined) {
      const merged = { ...next.prices };
      for (const [key, value] of Object.entries(patch.prices ?? {})) {
        if (value === null) delete merged[key];
        else
          merged[key] = {
            checkedAt: new Date(clock()).toISOString().slice(0, 10),
            ...value,
          };
      }
      next.prices = cleanPrices(merged);
    }
    const walletPatches = Object.entries(patch.wallets ?? {});
    for (const [id, value] of walletPatches) {
      checkedWalletId(id);
      cleanWalletSettings(id, value ?? {});
    }
    await settingsRepository.save(next);
    settings = next;
    for (const [id, value] of walletPatches) await wallets.configure(id, value ?? {});
    return tiersView();
  }

  async function active() {
    await ready();
    current ??= { provider: build(findPreset(settings.provider)) };
    return current.provider;
  }

  const missing = (detail) => ({
    id: settings?.provider ?? null,
    name: "AI connection",
    state: "missing",
    installed: false,
    authenticated: false,
    compatible: false,
    capabilities: { discovery: true, sourceIds: [] },
    detail,
  });

  async function activeStatus() {
    const provider = await active();
    if (!provider) return missing("No local model is offered here / 此处不提供本地模型");
    try {
      return await provider.status();
    } catch (error) {
      return missing(error.message);
    }
  }

  // The object the server and the search hold. It always acts for the current choice.
  const provider = {
    id: "ai",
    name: "AI connection",
    async detect() {
      return (await active())?.detect() ?? { installed: false };
    },
    status: activeStatus,
    capabilities() {
      return current?.provider?.capabilities() ?? { discovery: true, sourceIds: [] };
    },
    async ensureRunning() {
      return (await (await active())?.ensureRunning?.()) ?? false;
    },
    async prepare() {
      return (await active())?.prepare?.();
    },
    async beginSearch() {
      (await active())?.beginSearch?.();
    },
    async discover(input, options) {
      const chosen = await active();
      if (!chosen) throw new TypeError("No AI connection is set up / 未设置 AI 连接");
      // The stop switch covers every connection, including a local model.
      const { stopped } = await budget.status();
      if (stopped) throw new AiBudgetError("ai_stopped", stopped.reason);
      return chosen.discover(input, options);
    },
    async screen(input, options) {
      const chosen = await active();
      if (typeof chosen?.screen !== "function")
        throw new TypeError(
          "This AI connection cannot judge listings from site readers / 当前 AI 连接不能判断网站读取到的职位",
        );
      const { stopped } = await budget.status();
      if (stopped) throw new AiBudgetError("ai_stopped", stopped.reason);
      return chosen.screen(input, options);
    },
    async suggestRoles(input, options) {
      const chosen = await active();
      if (typeof chosen?.suggestRoles !== "function")
        throw new TypeError("This AI connection cannot suggest roles / 当前 AI 连接不能建议岗位");
      const { stopped } = await budget.status();
      if (stopped) throw new AiBudgetError("ai_stopped", stopped.reason);
      return chosen.suggestRoles(input, options);
    },
    async explainQuestions(input) {
      const chosen = await active();
      if (typeof chosen?.explainQuestions !== "function")
        throw new TypeError(
          "This AI connection cannot explain questions / 当前 AI 连接不能解释题目",
        );
      return chosen.explainQuestions(input);
    },
    // The application helper's multiple-choice questions go to a model on this computer
    // only: they can hold a saved answer. Another connection is skipped for now.
    async chooseOne(input) {
      const chosen = await active();
      if (
        !chosen ||
        typeof chosen.chooseOne !== "function" ||
        chosen.capabilities?.()?.localModel !== true
      )
        throw new AiCallError("ai_not_local", "No local model is set up / 没有设置本机模型");
      const { stopped } = await budget.status();
      if (stopped) throw new AiBudgetError("ai_stopped", stopped.reason);
      return chosen.chooseOne(input);
    },
    // Names the person's model choice (connection and model) without calling anything.
    async choiceIdentity() {
      await ready();
      const preset = findPreset(settings.provider);
      const model =
        preset.kind === "ollama"
          ? settings.models[preset.id] || env.CAREER_RADAR_OLLAMA_MODEL || "auto"
          : modelFor(preset) || "default";
      return `${preset.id}:${model}`;
    },
    // The application agent's model calls (apply/agent/models.js): floor and ceiling,
    // wallets, caps and the privacy gate.
    agentModels: () => agentModelsFor(),
    // The application's caps (applyLimits) and the floor and ceiling, for the runner.
    async agentLimits() {
      await ready();
      return structuredClone(settings.applyLimits);
    },
    agentTiers: () => applyTiers(),
    async agentEnabled() {
      await ready();
      return settings.applyAgent === true || env.CAREER_RADAR_APPLY_AGENT === "1";
    },
    async seedResume(input) {
      const chosen = await active();
      if (typeof chosen?.seedResume !== "function")
        throw new TypeError(
          "This AI connection cannot read resumes / 当前 AI 连接不能提取简历信息",
        );
      return chosen.seedResume(input);
    },
  };

  async function view() {
    await ready();
    const keys = {};
    for (const preset of offered)
      if (takesKey(preset)) keys[preset.id] = await secrets.has(preset.id);
    return {
      settings: {
        provider: settings.provider,
        ollamaMode: settings.ollamaMode,
        models: { ...settings.models },
        baseUrls: { ...settings.baseUrls },
        limits: budget.limits(),
        setupComplete: settings.setupComplete,
      },
      presets: offered.map(publicPreset),
      keys,
      // Suggestions after the decision: offered while the Dify connection is chosen and its
      // notes workflow has a key.
      notes: {
        hasKey: await secrets.has(NOTES_KEY),
        available:
          findPreset(settings.provider)?.kind === "dify" &&
          Boolean(baseUrlFor(findPreset(settings.provider))) &&
          (await secrets.has(NOTES_KEY)),
      },
      keysPersist: await secrets.persistent(),
      status: await activeStatus(),
      usage: await budget.status(),
    };
  }

  async function update(patch = {}) {
    await ready();
    const next = structuredClone(settings);
    if (patch.provider !== undefined) {
      const chosen = offered.find((preset) => preset.id === patch.provider);
      if (!chosen) throw new TypeError("Unknown AI connection / 未知的 AI 连接");
      next.provider = chosen.id;
    }
    // Model, address and key apply to the connection named, or to the chosen one.
    const target = offered.find((preset) => preset.id === (patch.target ?? next.provider));
    if (!target) throw new TypeError("Unknown AI connection / 未知的 AI 连接");
    if (patch.model !== undefined) {
      const model = String(patch.model ?? "").trim();
      if (model && !MODEL_NAME.test(model))
        throw new TypeError("The model name is not valid / 模型名称无效");
      // The suggested model is not stored, so a later suggestion replaces it.
      if (model && model !== target.model) next.models[target.id] = model;
      else delete next.models[target.id];
    }
    if (patch.baseUrl !== undefined) {
      if (!target.editableBaseUrl)
        throw new TypeError("This connection's address is fixed / 此连接的地址不可修改");
      const url = String(patch.baseUrl ?? "").trim();
      if (url) next.baseUrls[target.id] = checkedBaseUrl(url);
      else delete next.baseUrls[target.id];
    }
    if (patch.ollamaMode !== undefined) {
      if (!["screen", "agent"].includes(patch.ollamaMode))
        throw new TypeError("Unknown local model mode / 未知的本地模型模式");
      next.ollamaMode = patch.ollamaMode;
    }
    if (patch.limits !== undefined) next.limits = cleanLimits({ ...next.limits, ...patch.limits });
    let key = null;
    if (patch.apiKey !== undefined && patch.apiKey !== "") {
      if (!takesKey(target))
        throw new TypeError("This connection takes no API key / 此连接不需要 API key");
      key = String(patch.apiKey).trim();
      if (!KEY_TEXT.test(key))
        throw new TypeError("The API key does not look right / API key 格式不对");
    }
    let notesKey = null;
    if (patch.notesKey !== undefined && patch.notesKey !== "") {
      if (target.kind !== "dify")
        throw new TypeError(
          "Only the Dify connection has a notes workflow / 只有 Dify 连接有建议工作流",
        );
      notesKey = String(patch.notesKey).trim();
      if (!KEY_TEXT.test(notesKey))
        throw new TypeError("The API key does not look right / API key 格式不对");
    }
    // Another workflow may use another model: forget the name until it answers again.
    if (
      next.workflowModels[target.id] &&
      (key || patch.clearKey || next.baseUrls[target.id] !== settings.baseUrls[target.id])
    )
      delete next.workflowModels[target.id];
    // Everything is checked before anything is saved.
    if (key) await secrets.set(target.id, key);
    if (notesKey) await secrets.set(NOTES_KEY, notesKey);
    if (patch.clearNotesKey) await secrets.remove(NOTES_KEY);
    if (patch.clearKey) await secrets.remove(target.id);
    // Saving a choice ends the first-run setup; saving it only to test it does not.
    if (patch.completeSetup !== false) next.setupComplete = true;
    await settingsRepository.save(next);
    settings = next;
    budget.setLimits(next.limits);
    current = null;
    return view();
  }

  // Checks the chosen connection without spending tokens: an API's model list, a CLI's
  // sign-in, or the local model server.
  async function test() {
    await ready();
    const preset = findPreset(settings.provider);
    if (preset.group === "api") {
      try {
        const client = await apiClient(preset, { requireModel: false });
        const models = await client.listModels();
        const model = modelFor(preset);
        const listed = !model || !models.length || models.includes(model);
        return {
          ok: listed,
          models: models.slice(0, 300),
          detail: listed
            ? `Connected; ${models.length} models available / 连接成功，可用模型 ${models.length} 个`
            : `Connected, but ${model} is not in this key's model list / 连接成功，但列表里没有该模型`,
        };
      } catch (error) {
        return { ok: false, models: [], detail: error.message };
      }
    }
    if (preset.kind === "cli") cliChecks.delete(preset.cli);
    const status = await activeStatus();
    return {
      ok: status.state === "ready",
      models: [],
      detail: status.detail ?? (status.state === "ready" ? "Ready / 已就绪" : status.state),
    };
  }

  return {
    provider,
    view,
    update,
    test,
    agentModels: agentModelsFor,
    walletStatus,
    resumeWallet,
    tiersView,
    updateTiers,
    async stop() {
      await budget.stop();
      return view();
    },
    async resume() {
      await budget.resume();
      cliChecks.clear();
      return view();
    },
    clearCache: () => cache.clear(),
    // Writes suggestions for kept jobs on the Dify notes workflow. jobs: [{id, title, company,
    // description}]; returns {notes: [{id, fit, gap}], failed, tokens}.
    async writeNotes({ resume, role, jobs }) {
      await ready();
      const preset = findPreset(settings.provider);
      const key = await secrets.get(NOTES_KEY);
      if (preset?.kind !== "dify" || !key || !baseUrlFor(preset))
        throw new AiCallError(
          "ai_auth_failed",
          "Choose the Dify connection and add the notes workflow key / 请选择 Dify 连接并填写建议工作流密钥",
        );
      return createDifyNotes({
        run: connectDify(baseUrlFor(preset), key, fetchImpl),
        workspace: "career-radar-app",
      })({ resume, role, jobs });
    },
  };
}
