// The AI connections the settings offer. A preset states how a service differs (address,
// parameter names, how much to send per call) so the clients stay generic. Model names
// are suggestions: services rename models often, and the settings' test lists the ones
// the key can use. Screening is a short yes/no judgement, so each preset turns the
// model's thinking off, or to its lowest level where it cannot be turned off; thinking is
// billed as output. `replaces` lists earlier suggestions a service has retired, so a
// saved one follows the new suggestion.
export const AI_PRESETS = Object.freeze(
  [
    {
      id: "ollama",
      kind: "ollama",
      group: "local",
      name: "Ollama (this computer)",
      batchSize: 15,
      overheadTokens: 0,
      note: "Free and private; quality depends on the model you install / 免费，数据留在本地；效果取决于所装模型",
    },
    {
      id: "dify",
      kind: "dify",
      group: "workflow",
      name: "Dify workflow (self-hosted)",
      // The published screening workflow's API address, for example http://127.0.0.1:4329/v1.
      baseUrl: "",
      editableBaseUrl: true,
      batchSize: 12,
      overheadTokens: 0,
      note: "Screening runs on your own Dify workflow (rules, injection check, local model); the app key is the workflow's API key / 筛选在你自托管的 Dify 工作流上运行（规则、注入检查、本机模型）；密钥填该工作流的 API 密钥",
    },
    {
      id: "openai",
      kind: "openai",
      group: "api",
      name: "OpenAI API",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-6-luna",
      replaces: ["gpt-5-mini"],
      keyUrl: "https://platform.openai.com/api-keys",
      tokenParam: "max_completion_tokens",
      temperature: null,
      extraBody: { reasoning_effort: "none" },
      supportsEffort: true,
      schemaOutput: true,
    },
    {
      id: "anthropic",
      kind: "anthropic",
      group: "api",
      name: "Anthropic API (Claude)",
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-haiku-5-5",
      keyUrl: "https://console.anthropic.com/settings/keys",
    },
    {
      id: "gemini",
      kind: "openai",
      group: "api",
      name: "Google Gemini API",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "gemini-3.5-flash-lite",
      replaces: ["gemini-3.1-flash-lite", "gemini-flash-latest"],
      keyUrl: "https://aistudio.google.com/apikey",
      // Gemini 3 models cannot stop thinking; "minimal" is the lowest level. Google
      // advises against setting a temperature on them.
      temperature: null,
      extraBody: { reasoning_effort: "minimal" },
      maxOutputTokens: 4_000,
    },
    {
      id: "deepseek",
      kind: "openai",
      group: "api",
      name: "DeepSeek API",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-flash",
      replaces: ["deepseek-chat"],
      keyUrl: "https://platform.deepseek.com/api_keys",
      extraBody: { thinking: { type: "disabled" } },
    },
    {
      id: "qwen",
      kind: "openai",
      group: "api",
      name: "Alibaba Cloud Qwen API",
      baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
      model: "qwen3.7-plus",
      replaces: ["qwen-plus"],
      keyUrl: "https://modelstudio.console.alibabacloud.com/",
      extraBody: { enable_thinking: false },
    },
    {
      id: "openrouter",
      kind: "openai",
      group: "api",
      name: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "openai/gpt-6-luna",
      replaces: ["openai/gpt-5-mini"],
      keyUrl: "https://openrouter.ai/keys",
      keyCheckPath: "/key",
      temperature: null,
      extraBody: { reasoning: { effort: "none" } },
      supportsEffort: true,
      schemaOutput: true,
    },
    {
      id: "custom",
      kind: "openai",
      group: "api",
      name: "Other OpenAI-compatible service",
      baseUrl: "",
      model: "",
      editableBaseUrl: true,
      jsonMode: false,
      note: "Any service with an OpenAI-style /chat/completions, including LM Studio / 任意 OpenAI 兼容接口",
    },
    {
      id: "codex-cli",
      kind: "cli",
      cli: "codex",
      group: "plan",
      name: "Codex CLI (ChatGPT plan)",
      // Codex's own default is a far larger model; Luna is its model for short,
      // high-volume tasks and uses much less of the plan.
      model: "gpt-6-luna",
      // Codex sends about 24k tokens of its own agent instructions with every call, so
      // fewer, larger batches cost less per listing.
      batchSize: 60,
      overheadTokens: 25_000,
      // What the application helper's agent and stronger model may be set to (tiers.js):
      // Luna drives the pages, 6.1-Sol is the stronger model; Astra is offered but not a
      // default, since it uses much more of the plan. Only models a ChatGPT account can use
      // are offered: the gpt-6.2 models are refused for one (checked 2026-11-22).
      tierModels: [
        { model: "gpt-6-luna", efforts: ["low", "medium"] },
        { model: "gpt-6.1-sol", efforts: ["low", "medium", "high"] },
        { model: "gpt-6-astra", efforts: ["low", "medium", "high"] },
      ],
      note: "Uses your ChatGPT plan's Codex allowance; for your own use. Each call carries about 24k tokens of Codex's own instructions, so listings go 60 at a time / 使用你的 ChatGPT 会员额度，仅限个人使用。Codex 每次调用自带约 2.4 万 token 的系统说明，所以每次筛选 60 个职位",
    },
    {
      id: "claude-cli",
      kind: "cli",
      cli: "claude",
      group: "plan",
      name: "Claude Code CLI (Claude plan)",
      // The full name, since the short "haiku" can be pointed at another model.
      model: "claude-haiku-5-5",
      replaces: ["haiku"],
      batchSize: 40,
      overheadTokens: 2_000,
      // Haiku drives the pages; Sonnet is the stronger model.
      tierModels: [
        { model: "claude-haiku-5-5", efforts: ["low", "medium"] },
        { model: "claude-sonnet-5-5", efforts: ["low", "medium", "high"] },
        { model: "claude-opus-5-5", efforts: ["low", "medium", "high"] },
      ],
      note: "Uses your Claude plan's allowance; for your own use / 使用你的 Claude 会员额度，仅限个人使用",
    },
  ].map((preset) => Object.freeze(preset)),
);

export function findPreset(id) {
  return AI_PRESETS.find((preset) => preset.id === id) ?? null;
}

// What the settings page may see: no keys, nothing internal.
export function publicPreset(preset) {
  return {
    id: preset.id,
    kind: preset.kind,
    group: preset.group,
    name: preset.name,
    model: preset.model ?? "",
    baseUrl: preset.baseUrl ?? "",
    editableBaseUrl: Boolean(preset.editableBaseUrl),
    keyUrl: preset.keyUrl ?? null,
    note: preset.note ?? null,
    tierModels: (preset.tierModels ?? []).map((entry) => ({
      model: entry.model,
      efforts: [...entry.efforts],
    })),
  };
}
