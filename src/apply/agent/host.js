// The tool host: a small HTTP server on 127.0.0.1, inside the process that holds the page
// driver, which the agent CLI's MCP server (mcp-server.js) forwards every tool call to. Each
// agent session is registered under a random id that only its own MCP server reads, from a file
// in the session's temporary folder (never on a command line, which any process can list), so a
// CLI can reach no other session; a finished session is removed at once. Only the MCP server's
// own requests are taken: a JSON POST with no Origin or Sec-Fetch-Site header, which a browser
// page always sends.
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

export const MCP_SERVER_FILE = fileURLToPath(new URL("./mcp-server.js", import.meta.url));
export const MCP_SERVER_NAME = "career";
const MAX_BODY = 256 * 1024;

export function createToolHost() {
  const sessions = new Map();
  let listening = null;
  const server = createServer(async (request, response) => {
    response.setHeader("content-type", "application/json");
    const send = (body, status = 200) => {
      response.statusCode = status;
      response.end(JSON.stringify(body));
    };
    try {
      if (request.headers.host?.split(":")[0] !== "127.0.0.1") return send({ error: "host" }, 403);
      if (request.headers.origin !== undefined || request.headers["sec-fetch-site"] !== undefined)
        return send({ error: "origin" }, 403);
      if (
        request.method !== "POST" ||
        !/^application\/json\b/iu.test(String(request.headers["content-type"] ?? ""))
      )
        return send({ error: "content_type" }, 415);
      let body = "";
      for await (const chunk of request) {
        body += chunk;
        if (body.length > MAX_BODY) return send({ error: "too_large" }, 413);
      }
      const input = body ? JSON.parse(body) : {};
      const tools = sessions.get(String(input.session ?? ""));
      if (!tools)
        return send({ text: "This session has ended. Stop calling tools.", isError: true });
      if (request.url === "/tools") return send({ tools: tools.specs() });
      if (request.url === "/call") {
        const out = await tools.call(String(input.tool ?? ""), input.args ?? {});
        return send({ text: String(out.text ?? ""), isError: out.isError === true });
      }
      return send({ error: "not_found" }, 404);
    } catch (error) {
      return send({
        text: `The tool host failed: ${String(error?.message ?? error).slice(0, 200)}`,
        isError: true,
      });
    }
  });
  server.unref?.();

  async function url() {
    listening ??= new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`));
    });
    return listening;
  }

  return {
    url,
    // Registers a page's tools; returns its id and a function that removes it.
    async open(tools) {
      const id = randomBytes(16).toString("hex");
      sessions.set(id, tools);
      return { id, url: await url(), close: () => sessions.delete(id) };
    },
    sessions: () => sessions.size,
    close: () =>
      new Promise((resolve) => {
        sessions.clear();
        if (!listening) return resolve();
        server.close(() => resolve());
      }),
  };
}

// The MCP server's own source, to be written next to an agent session: inside the packaged
// app the file sits in an archive that a separate process cannot run.
export const mcpServerSource = () => readFile(MCP_SERVER_FILE, "utf8");

// How a CLI starts the MCP server: this process's own runtime in Node mode (Electron or Node),
// the server file, the host address, and the file that holds the session id (written by the
// caller in the session's own temporary folder).
export function mcpLaunch({ file, url, sessionFile, execPath = process.execPath }) {
  return {
    command: execPath,
    args: [file, `--url=${url}`, `--session-file=${sessionFile}`],
    env: { ELECTRON_RUN_AS_NODE: "1" },
  };
}
