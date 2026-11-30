import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAiManager } from "../src/ai/manager.js";
import { createModelChooser } from "../src/apply/choices.js";
import { createOllamaClient } from "../src/providers/local/ollama.js";
import { canSelfApply, parkedText, TODO_GROUPS } from "../public/apply-view.js";

async function root(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "career-radar-choice-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// A stand-in for the local model provider: one JSON answer per call, every call recorded.
function fakeOllama(reply = '{"choice": 2}') {
  const calls = [];
  return {
    calls,
    provider: {
      id: "ollama",
      name: "Ollama",
      async status() {
        return { installed: true, authenticated: true, compatible: true, model: "test-model" };
      },
      async completionClient() {
        return {
          kind: "local",
          model: "test-model",
          async complete(input) {
            calls.push(input);
            return { text: reply, usage: { inputTokens: 10, outputTokens: 3 } };
          },
        };
      },
    },
  };
}

test("the model layer asks the person's local model once, briefly, through the AI connection", async (t) => {
  const ollama = fakeOllama();
  const manager = createAiManager({
    dataRoot: await root(t),
    ollama: ollama.provider,
    env: { CAREER_RADAR_OLLAMA_MODEL: "qwen-test" },
    locateCli: async () => null,
  });
  const chooser = createModelChooser({
    ask: (input) => manager.provider.chooseOne(input),
    identity: () => manager.provider.choiceIdentity(),
  });
  const answer = await chooser.entry({
    host: "jobs.example.test",
    controls: [{ text: "Sign in" }, { text: "Apply now" }],
  });
  assert.deepEqual(answer, { ok: true, text: "Apply now", index: 2 });
  assert.equal(ollama.calls.length, 1);
  assert.ok(ollama.calls[0].maxOutputTokens <= 64);
  assert.ok(ollama.calls[0].timeoutMs > 0 && ollama.calls[0].timeoutMs <= 60_000);
  assert.deepEqual(ollama.calls[0].schema.required, ["choice"]);
  assert.equal(await chooser.identity(), "ollama:qwen-test");
});

test("another AI connection is not asked: the layer is skipped and the model change is seen", async (t) => {
  const ollama = fakeOllama();
  const manager = createAiManager({
    dataRoot: await root(t),
    ollama: ollama.provider,
    env: {},
    locateCli: async () => null,
    fetchImpl: async () => {
      throw new Error("no network in tests");
    },
  });
  const before = await manager.provider.choiceIdentity();
  await manager.update({ provider: "openai", apiKey: "sk-test-not-used" });
  const chooser = createModelChooser({
    ask: (input) => manager.provider.chooseOne(input),
    identity: () => manager.provider.choiceIdentity(),
  });
  assert.deepEqual(await chooser.field({ question: "Mobile", type: "tel", options: [] }), {
    ok: false,
    code: "model_unavailable",
  });
  assert.equal(ollama.calls.length, 0);
  assert.notEqual(await chooser.identity(), before);
});

test("the local client passes a short timeout to the Ollama call", async () => {
  let aborted = null;
  const client = createOllamaClient({
    baseUrl: "http://127.0.0.1:11434",
    fetchImpl: (_url, init) =>
      new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => {
          aborted = Date.now();
          reject(Object.assign(new Error("timeout"), { name: "TimeoutError" }));
        });
      }),
  });
  const started = Date.now();
  await assert.rejects(
    client.chat({ model: "m", messages: [], timeoutMs: 30 }),
    (error) => error.code === "local_model_timeout",
  );
  assert.ok(aborted - started < 2_000);
});

test("an Ollama HTTP error is no model to ask right now, not the model's own cannot-decide", async () => {
  for (const [status, error] of [
    [500, "model requires more system memory than is available"],
    [503, "server busy"],
    [404, 'model "qwen3.5:9b" not found, try pulling it first'],
  ]) {
    const client = createOllamaClient({
      baseUrl: "http://127.0.0.1:11434",
      fetchImpl: async () => new Response(JSON.stringify({ error }), { status }),
    });
    await assert.rejects(
      client.chat({ model: "m", messages: [] }),
      (e) => e.code === "local_model_failed" && e.status === status,
    );
    const chooser = createModelChooser({
      ask: async () => (await client.chat({ model: "m", messages: [] })).message.content,
    });
    for (const answer of [
      await chooser.field({ question: "Mobile", type: "tel", options: [] }),
      await chooser.entry({ host: "jobs.example.test", controls: [{ text: "Apply now" }] }),
      await chooser.option({ value: "Singapore", options: ["Singapore", "Malaysia"] }),
    ])
      assert.deepEqual(answer, { ok: false, code: "model_unavailable" }, String(status));
  }
});

test("the 申请 page groups stopped applications and offers 自己去投 for them", () => {
  // Short labels, and the real reason when the AI could not run, never "a stronger model".
  assert.ok(TODO_GROUPS.some(([type, label]) => type === "parked" && label === "已暂停"));
  assert.equal(canSelfApply({ state: "waiting_answers", reason: "needs_stronger_model" }), true);
  assert.match(
    parkedText({ kind: "entry", modelState: "unavailable" }),
    /未找到申请入口.*AI 无响应/u,
  );
  assert.match(
    parkedText({ kind: "entry", modelState: "unavailable", error: "本机模型没有运行" }),
    /本机模型没有运行/u,
  );
  assert.doesNotMatch(parkedText({ kind: "fields", modelState: "unavailable" }), /更强的模型/u);
  assert.match(parkedText({ kind: "fields", questions: ["A", "B", "C"] }), /3 项无法识别/u);
  assert.match(parkedText({ kind: "no_forward" }), /未找到下一步按钮/u);
  for (const kind of ["entry", "fields", "option", "no_progress", "no_forward"])
    assert.doesNotMatch(parkedText({ kind }), /[a-z]+_[a-z]+|undefined/u);
});
