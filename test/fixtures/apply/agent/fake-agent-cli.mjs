// A stand-in for the agent CLIs in tests: it reads the MCP server it was given the way
// `claude -p --mcp-config` or `codex exec -c mcp_servers...` would, starts it, and plays a
// fixed agent over MCP (tools/list, then tools/call): read the page, read the library, fill
// "Full name" from it, ask for a tool that does not exist, finish. It prints a report in the
// CLI's own format. No model, no network beyond the app's tool host on 127.0.0.1.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const argv = process.argv.slice(2);
// Node's test discovery imports this file too; it acts only when started as a CLI.
if (argv[0] !== "exec" && !argv.includes("--mcp-config")) process.exit(0);
const style = argv[0] === "exec" ? "codex" : "claude";
let server;
if (style === "claude") {
  const config = JSON.parse(readFileSync(argv[argv.indexOf("--mcp-config") + 1], "utf8"));
  server = Object.values(config.mcpServers)[0];
} else {
  const settings = {};
  for (let i = 0; i < argv.length; i++)
    if (argv[i] === "-c") {
      const [key, ...rest] = argv[i + 1].split("=");
      settings[key] = rest.join("=");
    }
  const env = {};
  const inline = settings["mcp_servers.career.env"] ?? "";
  for (const [, key, value] of inline.matchAll(/([A-Z_]+)="([^"]*)"/gu)) env[key] = value;
  server = {
    command: JSON.parse(settings["mcp_servers.career.command"]),
    args: JSON.parse(settings["mcp_servers.career.args"]),
    env,
  };
}
const child = spawn(server.command, server.args, {
  env: { ...process.env, ...(server.env ?? {}) },
  stdio: ["pipe", "pipe", "inherit"],
});
const replies = new Map();
createInterface({ input: child.stdout }).on("line", (line) => {
  const message = JSON.parse(line);
  replies.get(message.id)?.(message);
});
let next = 1;
const rpc = (method, params = {}) =>
  new Promise((resolve) => {
    const id = next++;
    replies.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
const call = async (name, args = {}) => {
  const out = await rpc("tools/call", { name, arguments: args });
  return { text: out.result?.content?.[0]?.text ?? "", isError: out.result?.isError === true };
};

await rpc("initialize", { protocolVersion: "2025-06-18" });
const { result } = await rpc("tools/list");
const names = result.tools.map((t) => t.name);
const page = (await call("read_page")).text;
const library = (await call("query_memory")).text;
const no = /^#(\d+) .*"Full name"/mu.exec(page)?.[1];
const ref = /^(f_[a-p]{10}) · saved fact full_name/mu.exec(library)?.[1];
const filled = no && ref ? await call("fill", { field: Number(no), ref }) : { text: "none" };
const refused = await call("submit", {});
await call("finish", { summary: "Filled the name." });
child.stdin.end();
const summary = `tools=${names.join(",")}; fill=${filled.text.slice(0, 40)}; submit=${refused.isError}`;
if (style === "claude")
  process.stdout.write(
    `${JSON.stringify({ type: "result", subtype: "success", is_error: false, result: summary, num_turns: 6, total_cost_usd: 0.004, usage: { input_tokens: 1200, cache_read_input_tokens: 8000, output_tokens: 300 } })}\n`,
  );
else {
  process.stdout.write(
    `${JSON.stringify({ type: "item.completed", item: { type: "mcp_tool_call" } })}\n`,
  );
  process.stdout.write(
    `${JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: summary } })}\n`,
  );
  process.stdout.write(
    `${JSON.stringify({ type: "turn.completed", usage: { input_tokens: 20000, cached_input_tokens: 15000, output_tokens: 200 } })}\n`,
  );
}
