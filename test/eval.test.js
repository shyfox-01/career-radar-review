import test from "node:test";
import assert from "node:assert/strict";

import {
  buildCases,
  checkApplicant,
  loadResumes,
  mergeDrafts,
  querySpec,
} from "../eval/dataset.js";
import { runVariant, seededOrder } from "../eval/harness.js";
import { scorePolicy, scoreRun, spread, steadyMistakes } from "../eval/score.js";

function listing(title) {
  return {
    title,
    company: `${title} Pte Ltd`,
    url: `https://example.test/${encodeURIComponent(title)}`,
    positionLevels: ["Entry Level"],
    minimumYearsExperience: 0,
    skills: ["SQL"],
    description: `Requirements: work as ${title}.`,
  };
}

const resumes = [
  { id: "data", text: "SQL and Python", queries: [querySpec("data analyst")] },
  { id: "marketing", text: "Social media", queries: [querySpec("marketing")] },
];
const listings = [
  { id: "a", foundBy: ["data analyst"], listing: listing("Data Analyst Intern") },
  { id: "b", foundBy: ["marketing"], listing: listing("Marketing Intern") },
  { id: "c", foundBy: ["full_time:data analyst"], listing: listing("Senior Data Lead") },
];
const labels = {
  "data:a": { label: "keep", confirmed: true },
  "data:b": { label: "drop", confirmed: true },
  "data:c": { draft: { label: "drop" } },
  "marketing:a": { label: "drop", confirmed: true },
  "marketing:b": { label: "keep", confirmed: true },
  "marketing:c": { label: "either", confirmed: true },
};

// A model that answers from the key, one that keeps nothing, and one that always fails.
function oracle(cases) {
  return {
    model: "oracle",
    calls: 0,
    async complete({ prompt }) {
      this.calls += 1;
      const resume = prompt.includes("SQL and Python") ? "data" : "marketing";
      const keep = [...prompt.matchAll(/^(J\d+) \| ([^|]+) \|/gmu)]
        .filter(([, , title]) => {
          const item = cases.find(
            (entry) => entry.resumeId === resume && entry.listing.title === title.trim(),
          );
          return item && item.label !== "drop";
        })
        .map(([, ref]) => ({ ref, why: ["matches"], gaps: [] }));
      return { text: JSON.stringify({ keep }), usage: { inputTokens: 100, outputTokens: 10 } };
    },
  };
}
const keepNothing = {
  model: "none",
  complete: async () => ({ text: '{"keep":[]}', usage: { inputTokens: 100, outputTokens: 2 } }),
};
const broken = {
  model: "broken",
  complete: async () => {
    throw Object.assign(new Error("down"), { code: "ai_unreachable" });
  },
};

test("eval cases use confirmed labels, or drafts when asked, and know their own searches", () => {
  const confirmed = buildCases({ resumes, listings, labels, confirmedOnly: true });
  assert.equal(confirmed.length, 6);
  assert.equal(confirmed.find((item) => item.id === "data:c").label, null);
  const drafts = buildCases({ resumes, listings, labels });
  assert.equal(drafts.find((item) => item.id === "data:c").label, "drop");
  assert.deepEqual(
    confirmed.filter((item) => item.own).map((item) => item.id),
    ["data:a", "marketing:b"],
  );
  assert.equal(
    querySpec({ query: "data analyst", employmentType: "full_time" }).key,
    "full_time:data analyst",
  );
});

test("drafts agree only when every reader gives the same label", () => {
  const merged = mergeDrafts(
    {},
    {
      readers: {
        A: { x: { label: "keep", confidence: "high" }, y: { label: "drop", confidence: "high" } },
        B: { x: { label: "keep", confidence: "high" }, y: { label: "either", confidence: "low" } },
      },
    },
  );
  assert.deepEqual(
    [merged.x.draft.agree, merged.x.draft.sure, merged.x.draft.label],
    [true, true, "keep"],
  );
  assert.deepEqual([merged.y.draft.agree, merged.y.draft.label], [false, null]);
});

test("scores count a failed judgement as an error, never as a drop", () => {
  const cases = buildCases({ resumes, listings, labels, confirmedOnly: true });
  const verdicts = new Map([
    ["data:a", { keep: false }],
    ["data:b", { keep: true }],
    ["marketing:a", { keep: false }],
    ["marketing:c", { keep: true }],
  ]);
  const score = scoreRun(cases, verdicts);
  assert.equal(score.errors, 1, "marketing:b was never judged");
  assert.equal(score.unlabeled, 1);
  assert.deepEqual([score.recall, score.specificity, score.eitherKeptRate], [0, 0.5, 1]);
  assert.equal(scorePolicy(cases, () => true).recall, 1);
  assert.equal(scorePolicy(cases, () => false).specificity, 1);
  assert.deepEqual(spread([0.5, 1, null]), { mean: 0.75, min: 0.5, max: 1, runs: 2 });
  assert.deepEqual(
    steadyMistakes(cases, [verdicts, verdicts]).map((mistake) => mistake.id),
    ["data:a", "data:b"],
  );
});

test("the eval runs the app's screening: a perfect model scores full marks, a silent one none", async () => {
  const cases = buildCases({ resumes, listings, labels }).filter((item) => item.label);
  const perfect = oracle(cases);
  const right = await runVariant({ client: perfect, cases, resumes, variant: "base" });
  const score = scoreRun(cases, right.verdicts);
  assert.deepEqual([score.recall, score.specificity, score.errors], [1, 1, 0]);
  assert.equal(perfect.calls, 2, "one call per resume");
  assert.equal(right.usage.calls, 2);

  const quiet = await runVariant({ client: keepNothing, cases, resumes, variant: "answerNone" });
  assert.deepEqual(
    [scoreRun(cases, quiet.verdicts).recall, scoreRun(cases, quiet.verdicts).specificity],
    [0, 1],
  );

  // The app's rules settle the senior listing without the model, so it is never an error.
  const ruled = cases.filter((item) => item.listing.title === "Senior Data Lead");
  assert.equal(ruled.length, 2);
  const failed = await runVariant({ client: broken, cases, resumes, variant: "base" });
  assert.deepEqual(
    [...failed.verdicts.values()].map((verdict) => [verdict.keep, verdict.rule]),
    [
      [false, "senior_title"],
      [false, "senior_title"],
    ],
  );
  assert.equal(failed.errors.length, cases.length - ruled.length);
  assert.equal(scoreRun(cases, failed.verdicts).errors, cases.length - ruled.length);
  const unruled = await runVariant({ client: broken, cases, resumes, variant: "noRules" });
  assert.equal(unruled.errors.length, cases.length);

  const prompts = [];
  await runVariant({
    client: keepNothing,
    cases,
    resumes,
    variant: "excerpt0",
    onCall: (call) => prompts.push(call.prompt),
  });
  assert.doesNotMatch(prompts.join("\n"), /Requirements:/u, "the excerpt is left out");
});

test("runs share one order per seed and differ between seeds", () => {
  const items = Array.from({ length: 20 }, (_, index) => index);
  assert.deepEqual(seededOrder(items, 1), seededOrder(items, 1));
  assert.notDeepEqual(seededOrder(items, 1), seededOrder(items, 2));
  assert.deepEqual(
    [...seededOrder(items, 3)].sort((a, b) => a - b),
    items,
  );
});

test("every sample resume can apply for the MyCareersFuture listings it is judged against", async () => {
  const { resumes } = await loadResumes();
  assert.deepEqual(
    resumes.map((resume) => [resume.id, resume.singaporeResidency]),
    [
      ["data", "citizen"],
      ["marketing", "pr"],
    ],
  );
  assert.throws(() => checkApplicant({ id: "x" }), /needs singaporeResidency/u);
  assert.throws(
    () => checkApplicant({ id: "x", singaporeResidency: "pass" }),
    /cannot apply for these listings/u,
  );
});
