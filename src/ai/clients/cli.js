import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { parseRateLimits } from "../codex-usage.js";
import { abortError, AiCallError, redactSecrets } from "../errors.js";

// The coding-agent CLIs a user may already be signed in to with a paid plan. The program
// runs them once per batch, with no tools, no project files and nothing saved, and reads
// one JSON answer back. Using a plan this way is for the plan owner's own use.

const OUTPUT_LIMIT = 4 * 1024 * 1024;
const SAFE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/u;
// A key in the environment would make the CLI bill that key instead of the plan, and the
// marker of a running Claude Code session would make a nested one refuse to start.
const DROPPED_ENV = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "CLAUDECODE",
];

export const CLI_PROGRAMS = Object.freeze({
  claude: Object.freeze({
    name: "Claude Code",
    // npm installs a .cmd shim beside the package; the real program is inside it.
    packaged: ["node_modules/@anthropic-ai/claude-code/bin/claude.exe"],
  }),
  codex: Object.freeze({
    name: "Codex",
    packaged: [
      "node_modules/@openai/codex/vendor/x86_64-pc-windows-msvc/codex/codex.exe",
      "node_modules/@openai/codex/vendor/aarch64-pc-windows-msvc/codex/codex.exe",
    ],
  }),
});

async function isFile(candidate, platform) {
  try {
    await access(candidate, platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// An app opened from the Dock or Start menu does not get the terminal's PATH, so the usual
// install folders are searched as well.
export function cliSearchDirectories({
  env = process.env,
  platform = process.platform,
  home = os.homedir(),
} = {}) {
  const join = platform === "win32" ? path.win32.join : path.posix.join;
  const fromPath = String(env.PATH ?? env.Path ?? "")
    .split(platform === "win32" ? ";" : ":")
    .map((entry) => entry.trim().replace(/^"(.*)"$/u, "$1"))
    .filter(Boolean);
  const usual =
    platform === "win32"
      ? [
          env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin"),
          join(home, ".local", "bin"),
          env.APPDATA && join(env.APPDATA, "npm"),
        ]
      : [
          join(home, ".local", "bin"),
          join(home, ".claude", "local"),
          "/opt/homebrew/bin",
          "/usr/local/bin",
          join(home, ".npm-global", "bin"),
        ];
  return [...new Set([...fromPath, ...usual.filter(Boolean)])];
}

export async function findCli(
  name,
  { env = process.env, platform = process.platform, home = os.homedir(), exists = isFile } = {},
) {
  const program = CLI_PROGRAMS[name];
  if (!program) return null;
  const join = platform === "win32" ? path.win32.join : path.posix.join;
  for (const directory of cliSearchDirectories({ env, platform, home })) {
    if (platform !== "win32") {
      if (await exists(join(directory, name), platform)) return join(directory, name);
      continue;
    }
    if (await exists(join(directory, `${name}.exe`), platform))
      return join(directory, `${name}.exe`);
    // A .cmd shim needs a shell to run, which would expose the arguments to cmd.exe's
    // parsing; the program it points to is run directly instead.
    if (await exists(join(directory, `${name}.cmd`), platform)) {
      for (const relative of program.packaged) {
        const candidate = join(directory, ...relative.split("/"));
        if (await exists(candidate, platform)) return candidate;
      }
    }
  }
  return null;
}

export function cliEnvironment(env = process.env, extra = {}) {
  const clean = { ...env };
  for (const key of DROPPED_ENV) delete clean[key];
  return { ...clean, ...extra };
}

export function runCli({ file, args, input = "", cwd, env, timeoutMs, signal, spawnImpl = spawn }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal));
    let child;
    try {
      child = spawnImpl(file, args, {
        cwd,
        env,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      return reject(
        new AiCallError("ai_cli_missing", "The CLI could not be started / 无法启动 CLI"),
      );
    }
    const out = [];
    const err = [];
    let outSize = 0;
    let errSize = 0;
    let settled = false;
    const kill = () => {
      try {
        child.kill();
      } catch {}
    };
    const finish = (settle) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      settle();
    };
    const timer = setTimeout(() => {
      kill();
      finish(() =>
        reject(new AiCallError("ai_timeout", "The CLI did not answer in time / CLI 响应超时")),
      );
    }, timeoutMs);
    const onAbort = () => {
      kill();
      finish(() => reject(abortError(signal)));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk) => {
      outSize += chunk.length;
      if (outSize > OUTPUT_LIMIT) {
        kill();
        finish(() =>
          reject(new AiCallError("ai_bad_output", "The CLI wrote too much output / CLI 输出过多")),
        );
        return;
      }
      out.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      if (errSize > 64_000) return;
      errSize += chunk.length;
      err.push(chunk);
    });
    child.on("error", (error) =>
      finish(() =>
        reject(
          new AiCallError(
            error?.code === "ENOENT" ? "ai_cli_missing" : "ai_unreachable",
            "The CLI could not be started / 无法启动 CLI",
          ),
        ),
      ),
    );
    child.on("close", (code) =>
      finish(() =>
        resolve({
          code,
          stdout: Buffer.concat(out).toString("utf8"),
          stderr: Buffer.concat(err).toString("utf8"),
        }),
      ),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

// An agent session: the CLI runs until it exits by itself, or until `until()` says the
// session is over and a grace period has passed (the CLI may still be writing its last
// message), or until the time limit. Output is kept like runCli's; nothing is rejected for
// the exit code, since a session cut off after it finished is still a finished session.
export function runAgentCli({
  file,
  args,
  input = "",
  cwd,
  env,
  timeoutMs,
  signal,
  until = () => false,
  graceMs = 20_000,
  spawnImpl = spawn,
}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal));
    let child;
    try {
      child = spawnImpl(file, args, {
        cwd,
        env,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      return reject(
        new AiCallError("ai_cli_missing", "The CLI could not be started / 无法启动 CLI"),
      );
    }
    const out = [];
    const err = [];
    let outSize = 0;
    let errSize = 0;
    let cut = null;
    let doneAt = null;
    const started = Date.now();
    const kill = (why) => {
      cut ??= why;
      try {
        child.kill();
      } catch {}
    };
    const timer = setInterval(() => {
      if (until() && doneAt === null) doneAt = Date.now();
      if (doneAt !== null && Date.now() - doneAt > graceMs) kill("after_finish");
      else if (Date.now() - started > timeoutMs) kill("time_limit");
    }, 250);
    timer.unref?.();
    // A time limit the caller set is a time limit here too, not a stop.
    const onAbort = () =>
      kill(signal?.reason?.name === "TimeoutError" ? "time_limit" : "cancelled");
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk) => {
      outSize += chunk.length;
      if (outSize > OUTPUT_LIMIT) return kill("too_much_output");
      out.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      if (errSize > 64_000) return;
      errSize += chunk.length;
      err.push(chunk);
    });
    let settled = false;
    const finish = (settle) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      signal?.removeEventListener("abort", onAbort);
      settle();
    };
    child.on("error", (error) =>
      finish(() =>
        reject(
          new AiCallError(
            error?.code === "ENOENT" ? "ai_cli_missing" : "ai_unreachable",
            "The CLI could not be started / 无法启动 CLI",
          ),
        ),
      ),
    );
    child.on("close", (code) =>
      finish(() =>
        resolve({
          code,
          cut,
          stdout: Buffer.concat(out).toString("utf8"),
          stderr: Buffer.concat(err).toString("utf8"),
        }),
      ),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

function checkedModel(model) {
  const text = String(model ?? "").trim();
  if (!SAFE_MODEL.test(text)) throw new TypeError("The model name is not valid / 模型名称无效");
  return text;
}

// The CLIs report a full plan, a sign-in problem and a crash as text. A plan limit stops
// the provider until the user resumes it, so a doubtful case is read as a limit.
export function cliFailure(text, code) {
  const detail = redactSecrets(
    String(text ?? "")
      .replace(/\s+/gu, " ")
      .trim(),
  );
  if (
    /not logged in|\/login|log ?in again|sign ?in again|unauthori[sz]ed|authenticat|invalid api key|\b401\b|\b403\b/iu.test(
      detail,
    )
  )
    return new AiCallError(
      "ai_auth_failed",
      `The CLI is not signed in; sign in from a terminal first / CLI 未登录，请先在终端登录${detail ? `: ${detail}` : ""}`,
    );
  if (
    /usage limit|limit reached|rate.?limit|quota|insufficient|credit balance|exceeded your|too many requests|\b429\b/iu.test(
      detail,
    )
  )
    return new AiCallError(
      "ai_quota_exhausted",
      `The plan's usage limit is reached / 会员额度已用完${detail ? `: ${detail}` : ""}`,
    );
  return new AiCallError(
    "ai_failed",
    `The CLI failed${code === null || code === undefined ? "" : ` (exit ${code})`} / CLI 调用失败${detail ? `: ${detail}` : ""}`,
  );
}

function parseJsonObject(text) {
  const trimmed = String(text ?? "").trim();
  try {
    return JSON.parse(trimmed);
  } catch {}
  const lines = trimmed.split(/\r?\n/u).reverse();
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {}
  }
  return null;
}

export function parseClaudeResult({ code, stdout, stderr }) {
  const result = parseJsonObject(stdout);
  if (!result || typeof result !== "object") throw cliFailure(`${stderr}\n${stdout}`, code);
  const reasons = [result.stop_reason, result.result?.stop_reason];
  const usage = result.usage ?? result.result?.usage;
  const answer = {
    text: String(
      typeof result.result === "object" ? (result.result?.text ?? "") : (result.result ?? ""),
    ),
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
    truncated: reasons.includes("max_tokens"),
  };
  // What the call cost in dollars, as the plan counts it; the application helper's Claude
  // wallet adds these up.
  const cost = Number(result.total_cost_usd ?? result.result?.total_cost_usd);
  if (Number.isFinite(cost) && cost >= 0) answer.costUsd = cost;
  // CLI versions may expose the model's stop reason on the envelope or nested result.
  if (reasons.includes("refusal"))
    throw Object.assign(
      new AiCallError("ai_refused", "The model declined this request / 模型拒绝了这次请求"),
      { usage: answer.usage },
    );
  if (!answer.truncated && (result.is_error || (result.subtype && result.subtype !== "success")))
    throw Object.assign(
      cliFailure(`${result.result ?? ""} ${result.subtype ?? ""} ${stderr}`, code),
      {
        usage: answer.usage,
      },
    );
  return answer;
}

export function parseCodexEvents({ code, stdout, stderr }) {
  let text = null;
  let usage = null;
  let failure = null;
  let rateLimits = null;
  for (const line of String(stdout ?? "").split(/\r?\n/u)) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    // A version of Codex that reports the plan's rate limits with the answer gives the
    // application helper a fresh weekly reading; only that part is kept.
    const limits = parseRateLimits(event?.rate_limits ?? event?.payload?.rate_limits);
    if (limits) rateLimits = limits;
    if (event?.type === "item.completed" && event.item?.type === "agent_message")
      text = String(event.item.text ?? "");
    else if (event?.type === "turn.completed") usage = event.usage ?? null;
    else if (event?.type === "turn.failed") failure = event.error?.message ?? "turn failed";
    else if (event?.type === "error") failure = event.message ?? "error";
  }
  if (failure && text === null) throw cliFailure(`${failure} ${stderr}`, code);
  if (text === null) throw cliFailure(stderr || "no answer", code);
  return {
    ...(rateLimits ? { rateLimits } : {}),
    text,
    usage: usage
      ? {
          inputTokens: Number(usage.input_tokens) || 0,
          outputTokens:
            (Number(usage.output_tokens) || 0) + (Number(usage.reasoning_output_tokens) || 0),
        }
      : null,
  };
}

// Codex's built-in tools and features an agent session turns off, so the model has only the
// app's MCP tools (checked 2026-11-22: no shell, file or web item in 64 sessions).
const CODEX_FEATURES_OFF = [
  "shell_tool",
  "unified_exec",
  "apps",
  "plugins",
  "multi_agent",
  "memories",
  "image_generation",
  "browser_use",
  "browser_use_external",
  "computer_use",
  "view_image",
  "goals",
  "skill_search",
  "tool_suggest",
  "sleep_tool",
  "in_app_browser",
  "hooks",
];

// A Claude session's report. A session that ran out of its own budget or turns still used
// what it reports; only a sign-in or plan problem is an error.
export function parseClaudeSession({ code, cut, stdout, stderr }) {
  const result = parseJsonObject(stdout);
  if (!result || typeof result !== "object") {
    if (cut === "after_finish")
      return { usage: null, costUsd: null, outcome: "cut_after_finish", cut };
    throw cliFailure(`${stderr}\n${stdout}`, code);
  }
  const usage = result.usage ?? {};
  const failed =
    result.is_error === true && !/^error_max_(?:budget|turns)/u.test(String(result.subtype ?? ""));
  if (failed) {
    const error = cliFailure(`${result.result ?? ""} ${result.subtype ?? ""} ${stderr}`, code);
    if (["ai_auth_failed", "ai_quota_exhausted"].includes(error.code)) throw error;
  }
  const cost = Number(result.total_cost_usd);
  return {
    usage: {
      inputTokens:
        (Number(usage.input_tokens) || 0) +
        (Number(usage.cache_creation_input_tokens) || 0) +
        (Number(usage.cache_read_input_tokens) || 0),
      outputTokens: Number(usage.output_tokens) || 0,
      cachedTokens: Number(usage.cache_read_input_tokens) || 0,
    },
    ...(Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {}),
    turns: Number(result.num_turns) || null,
    outcome: failed ? "failed" : String(result.subtype ?? "success"),
    cut,
  };
}

// A Codex session's report: tokens over its turns, the plan's rate limits when it sent them,
// and how many items were not the app's MCP tools (expected 0).
export function parseCodexSession({ code, cut, stdout, stderr }) {
  const usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
  let rateLimits = null;
  let failure = null;
  let turns = 0;
  let foreign = 0;
  for (const line of String(stdout ?? "").split(/\r?\n/u)) {
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const limits = parseRateLimits(event?.rate_limits ?? event?.payload?.rate_limits);
    if (limits) rateLimits = limits;
    if (event?.type === "turn.completed" && event.usage) {
      turns++;
      usage.inputTokens += Number(event.usage.input_tokens) || 0;
      usage.cachedTokens += Number(event.usage.cached_input_tokens) || 0;
      usage.outputTokens +=
        (Number(event.usage.output_tokens) || 0) +
        (Number(event.usage.reasoning_output_tokens) || 0);
    } else if (event?.type === "item.completed" && event.item) {
      if (!["mcp_tool_call", "agent_message", "reasoning"].includes(event.item.type)) foreign++;
    } else if (event?.type === "turn.failed") failure = event.error?.message ?? "turn failed";
    else if (event?.type === "error") failure = event.message ?? "error";
  }
  if (failure && !turns && cut !== "after_finish") throw cliFailure(`${failure} ${stderr}`, code);
  return {
    usage: turns ? usage : null,
    ...(rateLimits ? { rateLimits } : {}),
    turns,
    foreignItems: foreign,
    outcome: failure ? "failed" : "success",
    cut,
  };
}

async function withWorkdir(work) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "career-radar-ai-"));
  try {
    return await work(directory);
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

export function createClaudeCliClient({
  file,
  model = "haiku",
  effort = "low",
  env = process.env,
  spawnImpl = spawn,
  timeoutMs = 240_000,
  // A per-call fuse the CLI enforces itself, on top of the program's own limits.
  maxBudgetUsd = 0.5,
}) {
  return Object.freeze({
    kind: "cli",
    cli: "claude",
    model,
    // An agent session with only the app's MCP tools: no built-in tools, no other MCP server,
    // nothing saved. { usage, costUsd, turns, outcome, cut }.
    async agentSession({
      system,
      prompt,
      mcp,
      toolNames = [],
      timeoutMs: limit,
      signal,
      until,
      budgetUsd,
    }) {
      return withWorkdir(async (cwd) => {
        const config = path.join(cwd, "mcp.json");
        const server = { type: "stdio", command: mcp.command, args: mcp.args, env: mcp.env };
        await writeFile(config, JSON.stringify({ mcpServers: { [mcp.name]: server } }), "utf8");
        const fuse = Math.max(0.01, Math.min(maxBudgetUsd, Number(budgetUsd) || maxBudgetUsd));
        const args = [
          "-p",
          "--output-format",
          "json",
          "--mcp-config",
          config,
          "--strict-mcp-config",
          // No user, project or local settings (their hooks and plugins) and no CLAUDE.md;
          // --safe-mode would also drop the app's own MCP server.
          "--setting-sources=",
          "--tools",
          "",
          "--allowedTools",
          toolNames.map((name) => `mcp__${mcp.name}__${name}`).join(","),
          "--permission-mode",
          "dontAsk",
          "--no-session-persistence",
          "--disable-slash-commands",
          "--max-budget-usd",
          String(fuse),
          "--system-prompt",
          system,
          ...(model ? ["--model", checkedModel(model)] : []),
        ];
        const run = await runAgentCli({
          file,
          args,
          input: prompt,
          cwd,
          env: cliEnvironment(env, {
            CLAUDE_CODE_EFFORT_LEVEL: effort,
            CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
          }),
          timeoutMs: limit ?? timeoutMs,
          signal,
          until,
          spawnImpl,
        });
        return parseClaudeSession(run);
      });
    },
    async complete({ system, prompt, maxOutputTokens, signal }) {
      const args = [
        "-p",
        "--output-format",
        "json",
        "--tools",
        "",
        "--safe-mode",
        "--strict-mcp-config",
        "--no-session-persistence",
        "--disable-slash-commands",
        "--permission-mode",
        "dontAsk",
        "--max-budget-usd",
        String(maxBudgetUsd),
        "--system-prompt",
        system,
        ...(model ? ["--model", checkedModel(model)] : []),
      ];
      return withWorkdir(async (cwd) =>
        parseClaudeResult(
          await runCli({
            file,
            args,
            input: prompt,
            cwd,
            env: cliEnvironment(env, {
              CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxOutputTokens),
              // Claude Code cannot turn thinking off, so the app runs at the lowest effort;
              // the variable overrides any effort setting of the user's own. Evals pass
              // other levels to compare.
              CLAUDE_CODE_EFFORT_LEVEL: effort,
            }),
            timeoutMs,
            signal,
            spawnImpl,
          }),
        ),
      );
    },
  });
}

export function createCodexCliClient({
  file,
  model = "",
  reasoningEffort = "low",
  env = process.env,
  spawnImpl = spawn,
  timeoutMs = 300_000,
}) {
  return Object.freeze({
    kind: "cli",
    cli: "codex",
    model,
    // An agent session with only the app's MCP server: shell, apps, plugins, web search and
    // the other built-in tools off, nothing saved. { usage, rateLimits, outcome, cut }.
    async agentSession({ system, prompt, mcp, timeoutMs: limit, signal, until, effort }) {
      return withWorkdir(async (cwd) => {
        const server = `mcp_servers.${mcp.name}`;
        const vars = Object.entries(mcp.env ?? {})
          .map(([key, value]) => `${key}=${JSON.stringify(String(value))}`)
          .join(",");
        const args = [
          "exec",
          "--json",
          "--ephemeral",
          "--skip-git-repo-check",
          "--ignore-user-config",
          "--ignore-rules",
          "-s",
          "read-only",
          "-C",
          cwd,
          "-c",
          `model_reasoning_effort=${effort ?? reasoningEffort}`,
          "-c",
          "web_search=disabled",
          ...CODEX_FEATURES_OFF.flatMap((feature) => ["-c", `features.${feature}=false`]),
          "-c",
          `${server}.command=${JSON.stringify(mcp.command)}`,
          "-c",
          `${server}.args=${JSON.stringify(mcp.args)}`,
          ...(vars ? ["-c", `${server}.env={${vars}}`] : []),
          "-c",
          `${server}.default_tools_approval_mode="approve"`,
          "-c",
          `${server}.tool_timeout_sec=120`,
          ...(model ? ["-m", checkedModel(model)] : []),
          "-",
        ];
        const run = await runAgentCli({
          file,
          args,
          input: `${system}\n\n${prompt}`,
          cwd,
          env: cliEnvironment(env),
          timeoutMs: limit ?? timeoutMs,
          signal,
          until,
          spawnImpl,
        });
        return parseCodexSession(run);
      });
    },
    async complete({ system, prompt, schema, signal, effort }) {
      return withWorkdir(async (cwd) => {
        const args = [
          "exec",
          "--json",
          "--ephemeral",
          "--skip-git-repo-check",
          "--ignore-user-config",
          "--ignore-rules",
          "-s",
          "read-only",
          "-C",
          cwd,
          "-c",
          `model_reasoning_effort=${effort ?? reasoningEffort}`,
        ];
        if (schema) {
          const schemaFile = path.join(cwd, "answer-schema.json");
          await writeFile(schemaFile, JSON.stringify(schema), "utf8");
          args.push("--output-schema", schemaFile);
        }
        if (model) args.push("-m", checkedModel(model));
        args.push("-");
        return parseCodexEvents(
          await runCli({
            file,
            args,
            input: `${system}\n\n${prompt}`,
            cwd,
            env: cliEnvironment(env),
            timeoutMs,
            signal,
            spawnImpl,
          }),
        );
      });
    },
  });
}

// Sign-in checks read the CLI's local state; they send nothing to a model.
export async function cliSignInStatus(name, { file, env = process.env, spawnImpl = spawn } = {}) {
  const args = name === "claude" ? ["auth", "status", "--json"] : ["login", "status"];
  let run;
  try {
    run = await runCli({
      file,
      args,
      cwd: os.tmpdir(),
      env: cliEnvironment(env),
      timeoutMs: 20_000,
      spawnImpl,
    });
  } catch (error) {
    return { signedIn: false, plan: false, detail: error.message };
  }
  if (name === "claude") {
    const status = parseJsonObject(run.stdout);
    const signedIn = Boolean(status?.loggedIn);
    const plan = status?.authMethod === "claude.ai";
    return {
      signedIn,
      plan,
      detail: !signedIn
        ? "Not signed in; run claude and sign in / 未登录，请在终端运行 claude 登录"
        : plan
          ? `Signed in with a Claude plan${status.subscriptionType ? ` (${status.subscriptionType})` : ""} / 已用会员登录`
          : "Signed in with an API key, not a plan; calls are billed to that key / 当前用 API key 登录，按 key 计费",
    };
  }
  const text = `${run.stdout}\n${run.stderr}`;
  const signedIn = run.code === 0 && /logged in/iu.test(text) && !/not logged in/iu.test(text);
  const plan = /chatgpt/iu.test(text);
  return {
    signedIn,
    plan,
    detail: !signedIn
      ? "Not signed in; run codex login / 未登录，请在终端运行 codex login"
      : plan
        ? "Signed in with ChatGPT / 已用 ChatGPT 会员登录"
        : "Signed in with an API key, not a plan; calls are billed to that key / 当前用 API key 登录，按 key 计费",
  };
}
