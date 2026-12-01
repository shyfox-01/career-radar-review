import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import {
  compressDescription,
  connectDify,
  createStore,
  estimateTokens,
  fitBatch,
  promptTokens,
  screenBatch,
  simulateWorkflow,
  workflowInputs,
} from "../src/screening.js";
import { demo } from "../src/sample.js";
import { workflow } from "../workflow/build.js";
import { finalize, prepare } from "../workflow/logic.js";

test("ten cards produce nine original records and repeated runs preserve prior judgments", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  let asked = 0;
  const run = (inputs) => {
    asked += JSON.parse(inputs.cards_json).length;
    assert.equal(inputs.cards_json.includes("example.test"), false);
    return simulateWorkflow(inputs);
  };
  const { jobs } = await screenBatch(db, demo, run);
  assert.equal(jobs.length, 9);
  assert.deepEqual(
    jobs.map(({ id }) => id),
    demo.cards.filter(({ id }) => id !== "sg-05").map(({ id }) => id),
  );
  assert.equal(jobs.find(({ id }) => id === "sg-03").reason, "规则：标题是高级岗位");
  assert.equal(jobs.find(({ id }) => id === "sg-04").reason, "模型筛选");
  assert.equal(jobs.find(({ id }) => id === "sg-07").status, "pending");
  assert.equal(jobs[0].url, demo.cards[0].url);
  assert.equal(jobs[0].title, demo.cards[0].title);
  assert.deepEqual((await screenBatch(db, demo, run)).jobs, jobs);
  assert.equal(asked, 9);
});

test("model errors preserve pending jobs and a retry fills the existing records", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  const failure = await screenBatch(db, demo, async () => {
    throw new Error("Workflow down");
  });
  assert.equal(failure.workflowError, true);
  assert.equal(failure.jobs.filter(({ status }) => status === "pending").length, 7);
  const recovered = await screenBatch(db, demo, simulateWorkflow);
  assert.equal(recovered.jobs.length, 9);
  assert.equal(recovered.jobs.filter(({ status }) => status === "pending").length, 1);
});

test("generated code nodes run in Dify graph order and reject missing model decisions", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  const run = (inputs) => {
    const values = { start: inputs };
    for (const { id, data } of workflow().workflow.graph.nodes.slice(1)) {
      const pick = (variables) =>
        Object.fromEntries(
          variables.map(({ variable, value_selector: [node, key] }) => [
            variable,
            values[node][key],
          ]),
        );
      if (data.type === "end") return pick(data.outputs);
      const main = runInNewContext(`${data.code}\nmain`);
      values[id] = main(pick(data.variables));
    }
  };
  const result = await screenBatch(db, demo, run, "failure");
  assert.equal(result.workflowError, false);
  assert.equal(result.modelUnanswered, 6);
  assert.equal(result.jobs.filter(({ status }) => status === "pending").length, 7);
});

test("a Dify run whose model step fell back is reported, not counted as a clean run", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  // Dify reports "succeeded" while the LLM node returned its default value ({}).
  const run = async (inputs) => {
    const { candidates_json, fixed_json } = prepare(inputs.cards_json);
    return { ...inputs, ...finalize(candidates_json, fixed_json, {}) };
  };
  const result = await screenBatch(db, demo, run);
  assert.equal(result.workflowError, false);
  assert.equal(result.modelUnanswered, 6);
  const clean = await screenBatch(createStore(":memory:"), demo, simulateWorkflow);
  assert.equal(clean.modelUnanswered, 0);
});

test("descriptions keep requirements and duties and drop boilerplate", () => {
  const text = [
    "About us: we are a leading regional retailer with 40 stores.",
    "Benefits: annual leave, medical insurance and staff discounts.",
    "Responsibilities: build weekly sales dashboards in Tableau.",
    "Requirements: SQL and Python; a degree in statistics or a related field.",
    "Interested applicants please send your resume to hr@example.test.",
    "EA Licence No 12C3456, Registration No R1234567.",
  ].join("\n");
  const kept = compressDescription(text, 140);
  assert.match(kept, /Responsibilities: build weekly sales dashboards/u);
  assert.match(kept, /Requirements: SQL and Python/u);
  assert.doesNotMatch(kept, /Benefits|hr@example|Licence|About us/u);
  assert.equal(kept.length <= 140, true);
  assert.equal(compressDescription(""), "");
});

test("a long or Chinese resume means fewer cards per call, not shorter descriptions", () => {
  const cards = Array.from({ length: 12 }, (_, index) => ({
    url: `https://jobs.test/${index}`,
    title: "Data Analyst",
    company: "Example",
    description: "Requirements: SQL, Python and dashboards. ".repeat(40),
    sourceId: "sg-mcf",
  }));
  assert.equal(fitBatch("Statistics student. SQL, Python.", cards), 12);
  const chinese = "统计学本科，熟悉 SQL、Python 和 Tableau，做过销售看板和用户分析。".repeat(110);
  const fewer = fitBatch(chinese, cards);
  assert.equal(fewer >= 1 && fewer < 12, true);
  const inputs = workflowInputs({ ...demo, resume: chinese }, cards.slice(0, fewer), "normal");
  const sent = JSON.parse(inputs.cards_json);
  const tokens =
    estimateTokens(inputs.resume) +
    sent.reduce(
      (sum, card) => sum + estimateTokens(card.title + card.company + card.description) + 20,
      0,
    );
  assert.equal(tokens <= promptTokens, true);
  assert.equal(sent[0].description.length > 600, true, "descriptions stay full length");
});

test("a fixed batch that cannot fit still shrinks descriptions to stay in the window", () => {
  const cards = Array.from({ length: 12 }, (_, index) => ({
    url: `https://jobs.test/${index}`,
    title: "Data Analyst",
    company: "Example",
    description: "Requirements: SQL. ".repeat(100),
    sourceId: "sg-mcf",
  }));
  const resume = "统计学本科，熟悉 SQL。".repeat(330);
  const sent = JSON.parse(workflowInputs({ ...demo, resume }, cards, "normal").cards_json);
  assert.equal(sent[0].description.length < 700, true);
  assert.equal(sent[0].description.length >= 160, true);
});

test("Dify client sends the expected request and refuses failed runs", async () => {
  let called = false;
  const client = connectDify("http://127.0.0.1/v1", "fixture-key", async (url, options) => {
    called = true;
    assert.equal(url.pathname, "/v1/workflows/run");
    assert.equal(options.headers.Authorization, "Bearer fixture-key");
    assert.equal(options.redirect, "error");
    assert.deepEqual(JSON.parse(options.body), {
      inputs: { workspace_ref: "demo" },
      response_mode: "blocking",
      user: "career-radar-demo",
    });
    return Response.json({ data: { status: "failed", outputs: {} } });
  });
  await assert.rejects(client({ workspace_ref: "demo" }), /workflow failed/u);
  assert.equal(called, true);
});

test("unexpected output identifiers cannot write model-supplied job facts", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  const result = await screenBatch(db, demo, async (inputs) => {
    const output = await simulateWorkflow(inputs);
    const decisions = JSON.parse(output.decisions_json);
    decisions[0] = { id: "made-up", status: "keep", title: "Made-up position", reason: "模型筛选" };
    return { ...output, decisions_json: JSON.stringify(decisions) };
  });
  assert.equal(result.workflowError, true);
  assert.equal(result.jobs.length, 9);
  assert.equal(
    result.jobs.some(({ id }) => id === "made-up"),
    false,
  );
  assert.equal(result.jobs.find(({ id }) => id === "sg-01").status, "pending");
});
