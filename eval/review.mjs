// A local page for answering review sheets: whether two saved jobs are the same vacancy,
// whether the model's reasons hold up. Each sheet is eval/data/review/<name>.json; answers
// go to <name>.answers.json beside it after every click.
//
//   node eval/review.mjs              # then open http://127.0.0.1:4322/?sheet=<name>
//
// It listens on this computer only. The sheets hold listings and resumes, so they stay in
// eval/data, outside git.
import { createServer } from "node:http";
import { readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { EVAL_DIR, REVIEW_DIR } from "./dataset.js";
const PORT = Number(process.env.EVAL_REVIEW_PORT ?? 4322);
const NAME = /^[a-z0-9-]{1,60}$/u;

const sheetFile = (name) => path.join(REVIEW_DIR, `${name}.json`);
const answersFile = (name) => path.join(REVIEW_DIR, `${name}.answers.json`);

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" && fallback !== undefined) return fallback;
    throw error;
  }
}

function send(response, status, body, type = "application/json; charset=utf-8") {
  response.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  response.end(typeof body === "string" ? body : JSON.stringify(body));
}

async function readBody(request) {
  let text = "";
  for await (const chunk of request) {
    text += chunk;
    if (text.length > 100_000) throw new Error("Request too large");
  }
  return JSON.parse(text || "{}");
}

// One answer at a time, written to a temporary file first, so a crash never leaves half a
// file and two quick clicks never overwrite each other.
let queue = Promise.resolve();
function saveAnswer(name, id, values) {
  queue = queue.then(async () => {
    const sheet = await readJson(sheetFile(name));
    const item = sheet.items.find((entry) => entry.id === id);
    if (!item) throw new Error(`Unknown item ${id}`);
    const answers = await readJson(answersFile(name), {});
    const allowed = new Map(
      sheet.questions.map((question) => [
        question.key,
        new Set(question.options.map((option) => option.value)),
      ]),
    );
    const next = { ...answers[id] };
    for (const [key, value] of Object.entries(values ?? {})) {
      if (key === "note") next.note = String(value ?? "").slice(0, 500);
      else if (allowed.has(key) && (value === null || allowed.get(key).has(value)))
        next[key] = value;
      else throw new Error(`Unknown answer ${key}=${value}`);
    }
    next.answeredAt = new Date().toISOString();
    answers[id] = next;
    const temporary = `${answersFile(name)}.tmp`;
    await writeFile(temporary, JSON.stringify(answers, null, 2));
    await rename(temporary, answersFile(name));
    return next;
  });
  return queue;
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);
    if (request.method === "GET" && url.pathname === "/")
      return send(
        response,
        200,
        await readFile(path.join(EVAL_DIR, "review.html"), "utf8"),
        "text/html; charset=utf-8",
      );
    if (request.method === "GET" && url.pathname === "/api/sheets") {
      const files = await readdir(REVIEW_DIR).catch(() => []);
      return send(
        response,
        200,
        files
          .filter((file) => file.endsWith(".json") && !file.endsWith(".answers.json"))
          .map((file) => file.slice(0, -5)),
      );
    }
    if (request.method === "GET" && url.pathname === "/api/sheet") {
      const name = url.searchParams.get("name") ?? "";
      if (!NAME.test(name)) throw new Error("Bad sheet name");
      return send(response, 200, {
        sheet: await readJson(sheetFile(name)),
        answers: await readJson(answersFile(name), {}),
      });
    }
    if (request.method === "POST" && url.pathname === "/api/answer") {
      const body = await readBody(request);
      if (!NAME.test(body.name ?? "")) throw new Error("Bad sheet name");
      return send(response, 200, await saveAnswer(body.name, body.id, body.values));
    }
    send(response, 404, { error: "Not found" });
  } catch (error) {
    send(response, 400, { error: error.message });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`REVIEW_READY http://127.0.0.1:${PORT}`);
});
