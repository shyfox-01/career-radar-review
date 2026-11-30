import test from "node:test";
import assert from "node:assert/strict";

import { createAiBudget } from "../src/ai/budget.js";
import { ruleVerdict } from "../src/ai/rules.js";
import { cardListing } from "../src/ai/screen.js";
import { createScreeningProvider } from "../src/ai/screening-provider.js";

function memoryRepository() {
  let value = {};
  return {
    async load() {
      return structuredClone(value);
    },
    async save(next) {
      value = structuredClone(next);
    },
  };
}

// Keeps every listing it is shown and records each prompt.
function keepAllClient() {
  const prompts = [];
  return {
    prompts,
    client: {
      kind: "api",
      model: "fake-model",
      async complete({ prompt }) {
        prompts.push(prompt);
        const keep = [...prompt.matchAll(/^(J\d+) \|/gmu)].map((match) => ({
          ref: match[1],
          why: ["SQL in both"],
          gaps: [],
        }));
        return { text: JSON.stringify({ keep }), usage: { inputTokens: 500, outputTokens: 50 } };
      },
    },
  };
}

test("a senior title is left out, unless the post is an internship or traineeship", () => {
  const rule = (title) => ruleVerdict({ title })?.rule ?? null;
  for (const title of [
    "Senior Data Analyst",
    "Sr. Analyst",
    "Team Lead, Analytics",
    "Head of Data",
    "Assistant Digital Marketing Manager",
    "Vice President, Risk",
    "AVP, Product Support Analyst",
  ])
    assert.equal(rule(title), "senior_title", title);
  for (const title of [
    "Data Analyst",
    "Product Manager Intern",
    "Management Trainee",
    "Lead Generation Executive",
    "Graduate Engineer, Senior Team",
  ])
    assert.equal(rule(title), null, title);
  assert.match(ruleVerdict({ title: "Senior Data Analyst" }).reason, /规则：标题是高级岗位/u);
});

test("the experience rule uses only the minimum a listing states, and is off by default", () => {
  const listing = (years) => ({ title: "Data Analyst", minimumYearsExperience: years });
  assert.equal(ruleVerdict(listing(8)), null, "off unless a threshold is given");
  assert.equal(ruleVerdict(listing(3), { minimumYears: 3 }).rule, "minimum_years");
  assert.match(ruleVerdict(listing(4), { minimumYears: 3 }).reason, /规则：要求 4 年以上经验/u);
  assert.equal(ruleVerdict(listing(2), { minimumYears: 3 }), null);
  assert.equal(ruleVerdict({ title: "Data Analyst" }, { minimumYears: 3 }), null);
});

test("a listing a rule settles never reaches the model and is listed with its reason", async () => {
  const model = keepAllClient();
  const stored = new Map();
  const screening = createScreeningProvider({
    id: "openai",
    name: "OpenAI API",
    mode: "api",
    getClient: async () => model.client,
    checkStatus: async () => ({ installed: true, authenticated: true, model: "fake-model" }),
    budget: createAiBudget({ repository: memoryRepository() }),
    cache: {
      get: async (resumeId, key) => stored.get(key) ?? null,
      putMany: async (resumeId, decisions) => {
        for (const [key, decision] of decisions) stored.set(key, decision);
      },
    },
    searchTools: [],
    rules: { minimumYears: 3 },
  });
  const card = (n, title, extra = {}) => ({
    listing: {
      ...cardListing({ title, company: `Company ${n}`, url: `https://example.test/job/${n}` }),
      ...extra,
    },
  });
  const result = await screening.screen({
    redactedResume: "SQL",
    listings: [
      card(1, "Data Analyst Intern"),
      card(2, "Senior Data Analyst"),
      card(3, "Data Analyst", { minimumYearsExperience: 5 }),
    ],
  });
  assert.equal(model.prompts.length, 1);
  assert.match(model.prompts[0], /Data Analyst Intern/u);
  assert.equal(model.prompts[0].includes("Senior Data Analyst"), false);
  assert.equal(model.prompts[0].includes("Company 3"), false);
  assert.deepEqual(
    result.verdicts.map((verdict) => [verdict.url, verdict.keep, verdict.reason ?? null]),
    [
      ["https://example.test/job/1", true, null],
      [
        "https://example.test/job/2",
        false,
        "Rule: the title is a senior post / 规则：标题是高级岗位",
      ],
      [
        "https://example.test/job/3",
        false,
        "Rule: asks for 5+ years of experience / 规则：要求 5 年以上经验",
      ],
    ],
  );
  assert.equal(result.verdicts[1].selectedBy, "rules");
  assert.equal(result.screening.ruled, 2);
  assert.deepEqual(
    result.screening.dropped.map((entry) => entry.reason),
    [
      "Rule: the title is a senior post / 规则：标题是高级岗位",
      "Rule: asks for 5+ years of experience / 规则：要求 5 年以上经验",
    ],
  );
  assert.equal(stored.size, 1, "only the model's verdict is remembered");
});

test("with the experience rule on, the model is told to judge the field and not the years", async () => {
  const systems = [];
  const client = {
    kind: "api",
    model: "fake-model",
    async complete({ system }) {
      systems.push(system);
      return { text: '{"keep":[]}', usage: { inputTokens: 10, outputTokens: 2 } };
    },
  };
  const provider = (rules) =>
    createScreeningProvider({
      id: "openai",
      name: "OpenAI API",
      mode: "api",
      getClient: async () => client,
      checkStatus: async () => ({ installed: true, authenticated: true, model: "fake-model" }),
      budget: createAiBudget({ repository: memoryRepository() }),
      searchTools: [],
      rules,
    });
  const listings = [
    { listing: { title: "Data Analyst", company: "A", url: "https://example.test/1" } },
  ];
  await provider({ minimumYears: 3 }).screen({ redactedResume: "SQL", listings });
  await provider(null).screen({ redactedResume: "SQL", listings });
  assert.match(systems[0], /Do not leave a listing out for the years of experience/u);
  assert.match(systems[1], /several more years of experience than the resume shows/u);
});
