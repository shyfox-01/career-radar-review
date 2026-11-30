import { checkedBaseUrl, getJson, postJson } from "./http.js";
import { AiCallError } from "../errors.js";

// Screening is a short yes/no judgement, so thinking is turned off where a model allows
// it and kept to the lowest effort where it does not (Anthropic's model notes).
const THINKING_OFF = new Set(["claude-haiku-5-5", "claude-sonnet-5", "claude-opus-5"]);
const THINKING_BETWEEN_TOOLS = new Set(["claude-sonnet-5-5"]);
const ALWAYS_THINKS = /^claude-(?:opus-5-5|fable|mythos)/u;
// Models that accept a JSON schema for the answer (output_config.format).
const SCHEMA_OUTPUT =
  /^claude-(?:fable|mythos|opus-5|opus-4-8|opus-4-5|opus-4-1|sonnet-5|haiku-5|haiku-4-5)/u;

export function claudeRequestOptions(model, schema) {
  const id = String(model ?? "").toLowerCase();
  const fields = {};
  const output = {};
  if (THINKING_OFF.has(id)) fields.thinking = { type: "disabled" };
  else if (THINKING_BETWEEN_TOOLS.has(id)) fields.thinking = { type: "between_tools" };
  else if (ALWAYS_THINKS.test(id)) output.effort = "low";
  if (schema && SCHEMA_OUTPUT.test(id)) output.format = { type: "json_schema", schema };
  if (Object.keys(output).length) fields.output_config = output;
  return fields;
}

// Anthropic's Messages API with the user's own key.
export function createAnthropicClient({
  apiKey,
  model,
  baseUrl = "https://api.anthropic.com/v1",
  fetchImpl = fetch,
  timeoutMs = 120_000,
}) {
  const root = checkedBaseUrl(baseUrl);
  const headers = { "x-api-key": apiKey ?? "", "anthropic-version": "2023-06-01" };
  return Object.freeze({
    kind: "api",
    model,
    async listModels({ signal } = {}) {
      const reply = await getJson(`${root}/models?limit=100`, {
        headers,
        fetchImpl,
        timeoutMs: 15_000,
        signal,
      });
      return (Array.isArray(reply?.data) ? reply.data : [])
        .map((entry) => String(entry?.id ?? ""))
        .filter(Boolean)
        .sort();
    },
    async complete({ system, prompt, maxOutputTokens, schema, signal }) {
      if (!model) throw new TypeError("Choose a model / 请填写模型名称");
      const reply = await postJson(`${root}/messages`, {
        headers,
        body: {
          model,
          max_tokens: maxOutputTokens,
          // The instructions are the same for every batch. Anthropic caches a prefix only
          // past a minimum length, so this takes effect once the instructions grow.
          system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
          messages: [{ role: "user", content: prompt }],
          ...claudeRequestOptions(model, schema),
        },
        fetchImpl,
        timeoutMs,
        signal,
      });
      const text = (reply?.content ?? [])
        .filter((part) => part?.type === "text")
        .map((part) => part.text)
        .join("");
      const usage = reply?.usage;
      const answer = {
        text,
        // Without a usage report the ledger keeps its estimate instead of recording nothing.
        usage: usage
          ? {
              inputTokens:
                (Number(usage.input_tokens) || 0) +
                (Number(usage.cache_creation_input_tokens) || 0) +
                (Number(usage.cache_read_input_tokens) || 0),
              outputTokens: Number(usage.output_tokens) || 0,
            }
          : null,
        truncated: reply?.stop_reason === "max_tokens",
      };
      if (reply?.stop_reason === "refusal")
        throw Object.assign(
          new AiCallError("ai_refused", "The model declined this request / 模型拒绝了这次请求"),
          { usage: answer.usage },
        );
      return answer;
    },
  });
}
