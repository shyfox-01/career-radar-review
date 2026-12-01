import test from "node:test";
import assert from "node:assert/strict";
import { runChannelAgent } from "../src/channel-agent.js";
import { checkAction } from "../workflow/agent.js";

const job = {
  url: "https://www.mycareersfuture.gov.sg/job/x/data-analyst-0123456789abcdef0123456789abcdef",
  title: "Data Analyst",
  company: "Acme Analytics Pte Ltd",
  hiringCompany: "",
  description: "SQL dashboards",
};
const clock = () => 0;
// The planner plays back a fixed list of actions.
const script = (actions) => {
  let i = 0;
  return async () => ({
    action: actions[i++] ?? { action: "finish", verdict: "mcf_only" },
    tokens: 100,
  });
};
const page = (url) => ({
  finalUrl: url,
  applyLinks: [],
  heading: "Data Analyst",
  text: "SQL dashboards",
});

test("the agent finds a channel only after opening it and passing the checks", async () => {
  const result = await runChannelAgent(job, {
    plan: script([
      { action: "web_search", query: "Acme Analytics Data Analyst careers" },
      { action: "finish", verdict: "found", result: 1 },
      { action: "open_result", result: 1 },
      { action: "finish", verdict: "found", result: 1 },
    ]),
    webSearch: async () => ({
      status: "ok",
      results: [
        { title: "Data Analyst", url: "https://careers.acme.test/jobs/1" },
        { title: "Data Analyst at Acme", url: "https://sg.jooble.org/jdp/9" },
        { title: "Data Analyst", url: "https://www.mycareersfuture.gov.sg/job/y" },
      ],
    }),
    readPage: async (url) => page(url),
    confirm: async () => ({ verdict: "same", tokens: 50 }),
    clock,
  });
  assert.equal(result.state, "found");
  assert.equal(result.channel.url, "https://careers.acme.test/jobs/1");
  // The aggregator and MCF results were never offered.
  assert.equal(result.evidence.steps[0].observation.results.length, 1);
  assert.equal(result.evidence.steps[0].observation.removed, 2);
  // Claiming a find before opening the page was refused.
  assert.equal(
    result.evidence.steps[1].observation.rejected,
    "Open the result before choosing it.",
  );
  assert.equal(result.tokens, 450);
});

test("a page that leads back to MCF is refused even if the agent picks it", async () => {
  const result = await runChannelAgent(job, {
    plan: script([
      { action: "web_search", query: "q" },
      { action: "open_result", result: 1 },
      { action: "finish", verdict: "found", result: 1 },
      { action: "finish", verdict: "mcf_only" },
    ]),
    webSearch: async () => ({
      status: "ok",
      results: [{ title: "Data Analyst", url: "https://careers.acme.test/1" }],
    }),
    readPage: async (url) => ({
      ...page(url),
      applyLinks: ["https://www.mycareersfuture.gov.sg/job/z"],
    }),
    confirm: async () => ({ verdict: "same", tokens: 0 }),
    clock,
  });
  assert.equal(result.state, "mcf_only");
  assert.equal(result.evidence.rejected[0].why, "That page leads back to MCF.");
});

test("the agent cannot open links that did not come from a list, and stops at the step limit", async () => {
  const result = await runChannelAgent(job, {
    plan: script(Array.from({ length: 20 }, () => ({ action: "open_result", result: 3 }))),
    readPage: async (url) => page(url),
    confirm: async () => ({ verdict: "same", tokens: 0 }),
    clock,
  });
  assert.equal(result.state, "incomplete");
  assert.equal(result.evidence.steps.length, 8);
  assert.equal(result.evidence.steps[0].observation.error, "No such result in the latest list.");
});

test("a malformed model answer ends the search instead of doing something else", () => {
  assert.deepEqual(JSON.parse(checkAction({ action: "delete_everything" }).action_json), {
    action: "abort",
    invalid: true,
  });
  // Empty or nested fields are read, not rejected.
  assert.equal(
    JSON.parse(
      checkAction({ action: "board_search", args: { site: "jobstreet", query: "q" }, verdict: "" })
        .action_json,
    ).site,
    "jobstreet",
  );
  assert.equal(
    JSON.parse(checkAction({ action: "board_search", site: "monster", query: "x" }).action_json)
      .site,
    "",
  );
});

test("a planner failure ends as not finished, never as MCF only", async () => {
  const result = await runChannelAgent(job, {
    plan: async () => ({ action: { action: "abort" }, tokens: 0 }),
    clock,
  });
  assert.equal(result.state, "incomplete");
});
