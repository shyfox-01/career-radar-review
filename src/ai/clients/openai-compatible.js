import { checkedBaseUrl, getJson, postJson } from "./http.js";

// OpenAI's chat completions format, which OpenAI, DeepSeek, OpenRouter, Google's Gemini
// endpoint, Alibaba Cloud's Qwen endpoint and local servers such as LM Studio all accept.
// The services differ in small ways; a preset states them instead of the code guessing.
export function createOpenAiCompatibleClient({
  baseUrl,
  apiKey,
  model,
  // OpenAI's reasoning models take max_completion_tokens and refuse a temperature.
  tokenParam = "max_tokens",
  temperature = 0,
  jsonMode = true,
  // Services that enforce a JSON schema take it in response_format; others only promise
  // some JSON object.
  schemaOutput = false,
  extraBody = {},
  // Opt in by preset: Gemini also has reasoning_effort, but keeps its existing level.
  supportsEffort = false,
  // A service whose model list is public (OpenRouter) checks the key at this path instead.
  keyCheckPath = null,
  fetchImpl = fetch,
  timeoutMs = 120_000,
}) {
  const root = checkedBaseUrl(baseUrl);
  const headers = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
  return Object.freeze({
    kind: "api",
    model,
    supportsEffort,
    async listModels({ signal } = {}) {
      if (keyCheckPath)
        await getJson(`${root}${keyCheckPath}`, { headers, fetchImpl, timeoutMs: 15_000, signal });
      const reply = await getJson(`${root}/models`, {
        headers,
        fetchImpl,
        timeoutMs: 15_000,
        signal,
      });
      return (Array.isArray(reply?.data) ? reply.data : [])
        .map((entry) => String(entry?.id ?? "").replace(/^models\//u, ""))
        .filter(Boolean)
        .sort();
    },
    async complete({ system, prompt, maxOutputTokens, schema, signal, effort }) {
      if (!model) throw new TypeError("Choose a model / 请填写模型名称");
      const body = {
        ...extraBody,
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: prompt },
        ],
        [tokenParam]: maxOutputTokens,
        ...(temperature === null ? {} : { temperature }),
        ...(jsonMode
          ? {
              response_format:
                schemaOutput && schema
                  ? {
                      type: "json_schema",
                      json_schema: { name: "screening", strict: true, schema },
                    }
                  : { type: "json_object" },
            }
          : {}),
      };
      if (supportsEffort) {
        if (effort !== undefined) {
          if (extraBody.reasoning_effort !== undefined) body.reasoning_effort = effort;
          if (extraBody.reasoning?.effort !== undefined)
            body.reasoning = { ...extraBody.reasoning, effort };
        }
        // Reasoning requests reject sampling parameters, including any from extraBody.
        // Change only this request so the next screening call keeps the preset defaults.
        const reasoning = body.reasoning_effort ?? body.reasoning?.effort;
        if (reasoning && reasoning !== "none") {
          delete body.temperature;
          delete body.top_p;
        }
      }
      const reply = await postJson(`${root}/chat/completions`, {
        headers,
        body,
        fetchImpl,
        timeoutMs,
        signal,
      });
      const usage = reply?.usage;
      return {
        text: String(reply?.choices?.[0]?.message?.content ?? ""),
        // Without a usage report the ledger keeps its estimate instead of recording nothing.
        usage: usage
          ? {
              inputTokens: Number(usage.prompt_tokens) || 0,
              outputTokens: Number(usage.completion_tokens) || 0,
            }
          : null,
        truncated: reply?.choices?.[0]?.finish_reason === "length",
      };
    },
  });
}
