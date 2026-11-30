import { parseArgs } from "node:util";
import { createOllamaProvider } from "../src/providers/ollama.js";
import { findPreset } from "../src/ai/presets.js";
import { createClaudeCliClient, createCodexCliClient, findCli } from "../src/ai/clients/cli.js";

export function evalOptions(args, extra = {}, defaultRuns = 1) {
  const { values } = parseArgs({
    args,
    options: {
      connection: { type: "string", default: "ollama" },
      model: { type: "string" },
      effort: { type: "string" },
      runs: { type: "string", default: String(defaultRuns) },
      ...extra,
    },
  });
  if (!["ollama", "codex-cli", "claude-cli"].includes(values.connection))
    throw new Error("--connection must be ollama, codex-cli or claude-cli");
  const runs = Number(values.runs);
  if (!Number.isSafeInteger(runs) || runs < 1) throw new Error("--runs must be a positive integer");
  if (values.model !== undefined && !values.model.trim())
    throw new Error("--model must not be empty");
  const effort = values.effort ?? (values.connection === "ollama" ? "off" : "low");
  if (!/^[a-z][a-z0-9_-]{0,31}$/u.test(effort)) throw new Error("Invalid --effort level");
  if (values.connection === "ollama" && effort !== "off")
    throw new Error("Ollama eval uses thinking off; --effort applies to the CLIs");
  return { ...values, runs, effort };
}

export async function evalConnection(
  options,
  {
    locate = findCli,
    codex = createCodexCliClient,
    claude = createClaudeCliClient,
    ollama = createOllamaProvider,
  } = {},
) {
  const preset = findPreset(options.connection);
  let client;
  if (options.connection === "ollama") {
    client = await ollama({ model: options.model }).completionClient();
  } else {
    const file = await locate(preset.cli);
    if (!file) throw new Error(`${preset.name} was not found; install it and sign in first`);
    const settings = { file, model: options.model ?? preset.model };
    client =
      options.connection === "codex-cli"
        ? codex({ ...settings, reasoningEffort: options.effort })
        : claude({ ...settings, effort: options.effort });
  }
  return {
    client,
    connection: options.connection,
    model: client.model,
    effort: options.effort,
    batchSize: preset.batchSize,
    overheadTokens: preset.overheadTokens ?? 0,
    metered: options.connection !== "ollama",
  };
}

export function resultFolderName({ connection, model, effort }, prefix = "", now = new Date()) {
  const safe = (value) => String(value).replace(/[^A-Za-z0-9._-]/gu, "_");
  return `${prefix}${now.toISOString().replace(/[:.]/gu, "-")}-${safe(connection)}-${safe(model)}-${safe(effort)}`;
}
