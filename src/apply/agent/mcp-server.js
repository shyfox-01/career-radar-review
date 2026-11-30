// A minimal MCP server over stdio (newline-delimited JSON-RPC 2.0) for the agent CLIs. It
// holds no tool logic: tools/list and tools/call go to the tool host (host.js) on 127.0.0.1,
// inside the app, next to the page driver. The host address comes from the command line and the
// session id from the file it names, so the CLI cannot pick another session and no process
// listing shows the id. Node built-ins only: this file is copied next to each session and run
// on its own.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const arg = (name) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? "";
const base = arg("url");
let session = "";
try {
  session = readFileSync(arg("session-file"), "utf8").trim();
} catch {
  // No session: the host answers every call with "This session has ended".
}

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

async function host(path, body = {}) {
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ session, ...body }),
  });
  return response.json();
}

const lines = createInterface({ input: process.stdin });
lines.on("line", async (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = message ?? {};
  try {
    if (method === "initialize")
      return reply(id, {
        protocolVersion: params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "career-radar-apply", version: "1.0.0" },
      });
    if (method === "ping") return reply(id, {});
    if (method === "tools/list") {
      const { tools = [] } = await host("/tools");
      return reply(id, { tools });
    }
    if (method === "tools/call") {
      const out = await host("/call", { tool: params?.name, args: params?.arguments ?? {} });
      return reply(id, {
        content: [{ type: "text", text: String(out.text ?? "") }],
        isError: out.isError === true,
      });
    }
    if (id !== undefined) fail(id, -32601, `Method not found: ${method}`);
  } catch (error) {
    if (id !== undefined) fail(id, -32603, String(error?.message ?? error));
  }
});
lines.on("close", () => process.exit(0));
