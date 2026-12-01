import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { createStore, listJobs, screenBatch, simulateWorkflow } from "../src/screening.js";
import { readNotes, writeNotes } from "../src/notes.js";
import { demo } from "../src/sample.js";
import { checkNotes, notesWorkflow } from "../workflow/notes.js";

const scan = {
  workspace: demo.workspace_ref,
  revision: demo.input_revision,
  resume: demo.resume,
  role: demo.role,
};

// Runs the generated code nodes in graph order, as Dify would.
const runGraph = async (inputs) => {
  const values = { start: inputs };
  for (const { id, data } of notesWorkflow().workflow.graph.nodes.slice(1)) {
    const pick = (variables) =>
      Object.fromEntries(
        variables.map(({ variable, value_selector: [node, key] }) => [variable, values[node][key]]),
      );
    if (data.type === "end") return pick(data.outputs);
    values[id] = runInNewContext(`${data.code}\nmain`)(pick(data.variables));
  }
};

test("suggestions are written after the decision and never change it", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  const { jobs } = await screenBatch(db, demo, simulateWorkflow);
  const before = listJobs(db, demo.workspace_ref);
  let sent = [];
  const result = await writeNotes(db, scan, jobs, async (inputs) => {
    sent = JSON.parse(inputs.jobs_json);
    return runGraph(inputs);
  });
  assert.deepEqual(listJobs(db, demo.workspace_ref), before, "decisions are untouched");
  const kept = jobs.filter(({ status }) => status === "keep");
  assert.equal(sent.length, Math.min(kept.length, 6), "only kept jobs are sent");
  assert.equal(result.written, kept.length);
  const notes = readNotes(db, scan.workspace, scan.revision);
  assert.equal(notes.size, kept.length);
  for (const job of jobs.filter(({ status }) => status !== "keep"))
    assert.equal(notes.has(job.url), false);
  const again = await writeNotes(db, scan, jobs, runGraph);
  assert.equal(again.asked, 0, "existing notes are not rewritten");
});

test("a suggestion for an ID outside the request, or a long one, is dropped", () => {
  const jobs = JSON.stringify([{ id: "1" }, { id: "2" }]);
  const { notes_json } = checkNotes(jobs, {
    notes: [
      { id: "1", fit: "SQL 对上了职位要求的 SQL", gap: "" },
      { id: "9", fit: "made up", gap: "" },
      { id: "2", fit: "x".repeat(300), gap: "" },
      { id: "1", fit: "duplicate", gap: "" },
    ],
  });
  assert.deepEqual(JSON.parse(notes_json), [{ id: "1", fit: "SQL 对上了职位要求的 SQL", gap: "" }]);
  assert.deepEqual(JSON.parse(checkNotes(jobs, {}).notes_json), []);
});

test("a failed suggestion call leaves no notes and no changed decisions", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  const { jobs } = await screenBatch(db, demo, simulateWorkflow);
  const before = listJobs(db, demo.workspace_ref);
  const result = await writeNotes(db, scan, jobs, async () => {
    throw new Error("down");
  });
  assert.equal(result.written, 0);
  assert.equal(result.failed > 0, true);
  assert.deepEqual(listJobs(db, demo.workspace_ref), before);
});
