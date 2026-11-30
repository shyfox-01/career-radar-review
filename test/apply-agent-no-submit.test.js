// No tool sends an application, and nothing a model says can send one: there is no such tool
// in any agent module, the tools the runner hands the agent have no way to it, and every
// name a model may try is refused with what the tools are.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import {
  ENTRY_TOOLS,
  FORM_TOOLS,
  TOOL_NAMES,
  createPageTools,
  toolSpecs,
} from "../src/apply/agent/tools.js";

const agentDir = new URL("../src/apply/agent/", import.meta.url);

test("no agent module names a way to send, and none of them imports the runner", async () => {
  for (const name of await readdir(agentDir)) {
    const source = await readFile(new URL(name, agentDir), "utf8");
    assert.doesNotMatch(source, /submit/iu, name);
    assert.doesNotMatch(source, /runner\.js/u, name);
  }
  assert.ok(Object.isFrozen(TOOL_NAMES));
  assert.deepEqual(
    toolSpecs().map((t) => t.name),
    [...FORM_TOOLS],
  );
  assert.deepEqual([...new Set([...FORM_TOOLS, ...ENTRY_TOOLS])].sort(), [...TOOL_NAMES].sort());
  assert.deepEqual(
    toolSpecs({ entry: true }).map((t) => t.name),
    [...ENTRY_TOOLS],
  );
});

test("the runner's context for the tools has no way to send either", async () => {
  const runner = await readFile(new URL("../src/apply/runner.js", import.meta.url), "utf8");
  const context = runner.slice(
    runner.indexOf("function agentContext("),
    runner.indexOf("function entryOutcome("),
  );
  assert.ok(context.length > 1000);
  assert.doesNotMatch(context, /submit/iu);
});

test("a tool a model makes up is refused and nothing is called", async () => {
  const touched = [];
  const handler = {
    get: (_t, name) => (name === "app" ? { fields: [] } : (...args) => touched.push(name) && null),
  };
  const ctx = new Proxy({}, handler);
  const tools = createPageTools(ctx);
  for (const name of [
    "submit",
    "submit_application",
    "click",
    "press",
    "send",
    "apply",
    "__proto__",
  ]) {
    const out = await tools.call(name, { button: 1 });
    assert.equal(out.isError, true);
    assert.match(out.text, /There is no tool/u);
  }
  assert.deepEqual(
    touched.filter((n) => !["log", "step"].includes(n)),
    [],
  );
});
