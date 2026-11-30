import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";

import { createAiBudget } from "../src/ai/budget.js";
import { cardListing, compactListing } from "../src/ai/screen.js";
import { AI_SEARCH_SOURCE_IDS, createScreeningProvider } from "../src/ai/screening-provider.js";
import { qualityAlert } from "../src/discovery.js";
import { createCareerRadarServer } from "../src/server.js";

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

// What a JobStreet reader returns for one result card.
function readerJob(n, overrides = {}) {
  return {
    title: `Data Analyst Intern ${n}`,
    company: `Synthetic Company ${n}`,
    url: `https://sg.jobstreet.com/job/${8_000_000 + n}`,
    location: "Singapore",
    postedText: "2d ago",
    source: "JobStreet Singapore",
    sourceId: "sg-jobstreet",
    sourceTaskId: "js",
    market: "SG",
    verification: "source_checked",
    skills: [],
    description: `Build SQL dashboards for team ${n}.`,
    classification: "Information & Communication Technology",
    subClassification: "Database Development & Administration",
    sourceFieldWarnings: [],
    ...overrides,
  };
}

// A card the model turns down: nothing on it mentions data.
const barista = {
  title: "Barista",
  description: "Make coffee.",
  classification: "Hospitality & Tourism",
  subClassification: "Food & Beverage",
};

// Keeps every card whose line mentions "Data", writing reasons only when the instructions
// ask for them, and records each prompt and instruction.
function judgingClient(keeps = (line) => /Data/u.test(line)) {
  const prompts = [];
  const systems = [];
  return {
    prompts,
    systems,
    client: {
      kind: "api",
      model: "fake-model",
      async complete({ prompt, system }) {
        prompts.push(prompt);
        systems.push(system);
        const reasons = system.includes('"why"');
        const keep = [...prompt.matchAll(/^(J\d+) \|(.*)$/gmu)]
          .filter((match) => keeps(match[2]))
          .map((match) =>
            reasons
              ? { ref: match[1], why: ["SQL dashboards in both"], gaps: [] }
              : { ref: match[1] },
          );
        return { text: JSON.stringify({ keep }), usage: { inputTokens: 900, outputTokens: 60 } };
      },
    },
  };
}

function provider({ client, budget, searchTools = [] }) {
  return createScreeningProvider({
    id: "openai",
    name: "OpenAI API",
    mode: "api",
    getClient: async () => client,
    checkStatus: async () => ({ installed: true, authenticated: true, model: "fake-model" }),
    budget,
    searchTools,
  });
}

test("the model sees only what a reader's card showed", () => {
  const line = compactListing("J1", cardListing(readerJob(1)));
  assert.equal(
    line,
    "J1 | Data Analyst Intern 1 | Synthetic Company 1 | field: Information & Communication Technology / Database Development & Administration | Build SQL dashboards for team 1.",
  );
  // LinkedIn's card label only repeats the title, and Indeed has no text at all.
  const linkedIn = cardListing(
    readerJob(2, {
      description: "Data Analyst Intern 2 at Synthetic Company 2",
      classification: "",
      subClassification: "",
    }),
  );
  assert.equal(compactListing("J2", linkedIn), "J2 | Data Analyst Intern 2 | Synthetic Company 2");
  assert.equal(line.includes("https://"), false);
  assert.deepEqual(AI_SEARCH_SOURCE_IDS, ["sg-mcf"]);
});

test("reader listings are judged by link, skipping judged jobs and reusing verdicts", async () => {
  const model = judgingClient();
  const store = new Map();
  const cache = {
    get: async (resumeId, key) => store.get(`${resumeId}:${key}`) ?? null,
    putMany: async (resumeId, decisions) => {
      for (const [key, decision] of decisions) store.set(`${resumeId}:${key}`, decision);
    },
  };
  const screening = createScreeningProvider({
    id: "openai",
    name: "OpenAI API",
    mode: "api",
    getClient: async () => model.client,
    checkStatus: async () => ({ installed: true, authenticated: true, model: "fake-model" }),
    budget: createAiBudget({ repository: memoryRepository() }),
    cache,
    searchTools: [],
  });
  // The same card posted again under a new link is one vacancy.
  const repost = readerJob(1, { url: "https://sg.jobstreet.com/job/8000099" });
  const listings = [readerJob(1), readerJob(2, barista), readerJob(3), repost].map((job) => ({
    listing: cardListing(job),
    sourceName: job.source,
  }));
  const input = {
    redactedResume: "SQL and Tableau dashboards",
    listings,
    knownJobs: [{ url: readerJob(3).url, matchReasons: ["saved"], selectedBy: "openai:old" }],
  };
  const first = await screening.screen(input);
  assert.equal(model.prompts.length, 1);
  assert.equal(
    model.prompts[0].includes("Data Analyst Intern 3"),
    false,
    "a judged job is skipped",
  );
  assert.deepEqual(
    first.verdicts.map((verdict) => [verdict.url, verdict.keep, verdict.selectedBy]),
    [
      [readerJob(1).url, true, "openai:fake-model"],
      [repost.url, true, "openai:fake-model"],
      [readerJob(2).url, false, "openai:fake-model"],
    ],
  );
  assert.equal([...model.prompts[0].matchAll(/^J\d+ \|/gmu)].length, 2, "one line per vacancy");
  // A card is judged without written reasons.
  assert.doesNotMatch(model.systems[0], /"why"/u);
  assert.deepEqual(first.verdicts[0].matchReasons, []);
  assert.deepEqual(
    [first.screening.known, first.screening.screened, first.screening.droppedCount],
    [1, 2, 1],
  );
  assert.equal(first.stopped, null);

  const again = await screening.screen(input);
  assert.equal(model.prompts.length, 1, "remembered verdicts are not paid for again");
  assert.equal(again.screening.remembered, 2);
  assert.equal(again.verdicts.length, 3);
});

test("reader screening shares the search's allowance with the AI's own search", async () => {
  const model = judgingClient();
  const budget = createAiBudget({
    repository: memoryRepository(),
    limits: { perSearchCalls: 1 },
  });
  const search = {
    sourceId: "sg-mcf",
    name: "MyCareersFuture",
    search: async () => ({
      listings: [
        {
          ...cardListing(readerJob(9, { url: "https://www.mycareersfuture.gov.sg/job/x" })),
          positionLevels: [],
          skills: [],
          categories: [],
        },
      ],
    }),
  };
  const screening = provider({ client: model.client, budget, searchTools: [search] });
  screening.beginSearch();
  await screening.discover({
    redactedResume: "SQL",
    plan: [{ id: "mcf", sourceId: "sg-mcf", query: "data", employmentType: "internship" }],
  });
  const readers = await screening.screen({
    redactedResume: "SQL",
    listings: [{ listing: cardListing(readerJob(1)) }, { listing: cardListing(readerJob(2)) }],
  });
  assert.equal(model.prompts.length, 1);
  assert.equal(readers.stopped.code, "ai_limit_reached");
  assert.equal(readers.screening.unjudged, 2);
  assert.deepEqual(readers.verdicts, []);

  screening.beginSearch();
  const next = await screening.screen({
    redactedResume: "SQL",
    listings: [{ listing: cardListing(readerJob(1)) }],
  });
  assert.equal(next.stopped, null);
  assert.equal(next.verdicts.length, 1);
});

// A local model that answers in screening mode, and site readers that return fixed cards.
async function fixture(
  {
    ready = () => true,
    cards,
    plan,
    jobs = [],
    keeps,
    preferences = {},
    approvedRoles = [],
    complete,
    screenBatchSize,
    clientError,
  },
  run,
) {
  const root = await mkdtemp(path.resolve(".career-radar-data", "reader-screening-"));
  const model = judgingClient(keeps);
  if (complete) model.client.complete = complete(model);
  const calls = { status: 0, readers: [] };
  const ollama = {
    id: "ollama",
    name: "Fake local model",
    async detect() {
      return { installed: true };
    },
    async status() {
      calls.status += 1;
      return { installed: ready(), authenticated: ready(), compatible: true, model: "fake:1b" };
    },
    capabilities() {
      return { discovery: true };
    },
    async discover() {
      throw new Error("agent mode is not used");
    },
    async completionClient() {
      if (clientError?.()) throw new Error("Synthetic client construction failure");
      return model.client;
    },
  };
  if (screenBatchSize) {
    const configured = createScreeningProvider({
      id: "ollama",
      name: "Synthetic batch provider",
      mode: "api",
      metered: true,
      getClient: async () => model.client,
      checkStatus: async () => ({ installed: true, authenticated: true, model: "fake-model" }),
      budget: createAiBudget({ repository: memoryRepository(), limits: { perSearchCalls: 1 } }),
      batchSize: screenBatchSize,
      searchTools: [],
    });
    delete ollama.completionClient;
    Object.assign(ollama, configured);
  }
  const sourceSessionController = {
    list: async () => [],
    async discover(tasks, options) {
      calls.readers.push(tasks.map((task) => task.id));
      const found = cards();
      for (const task of tasks)
        await options.onProgress(task, {
          jobs: found,
          scan: { pagesRead: 1, complete: true, nextUrl: null, stopReason: "last_page" },
        });
      return {
        jobs: found,
        completedTaskIds: tasks.map((task) => task.id),
        failedTasks: [],
        unsupportedTaskIds: [],
        pendingTasks: [],
        scans: [],
      };
    },
  };
  const server = createCareerRadarServer({
    dataRoot: root,
    localModelProvider: ollama,
    sourceSessionController,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const api = async (suffix, method = "GET", body) => {
    const response = await fetch(`${origin}/api/workspaces/test${suffix}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  try {
    await api("", "PUT", {
      jobs,
      preferences,
      approvedRoles,
      resume: { redactedPreview: "SQL, Python and Tableau dashboards" },
      searchPlan: plan,
      searchQueue: { executeIds: plan.map((task) => task.id), queuedIds: [] },
    });
    await run({ api, model, calls });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
}

const jobStreetTask = {
  id: "js",
  market: "SG",
  sourceId: "sg-jobstreet",
  provider: "JobStreet Singapore",
  roleTitle: "Data Analyst",
  employmentType: "internship",
  query: "Data Analyst internship",
  searchUrl: "https://sg.jobstreet.com/Data-Analyst-internship-jobs",
};

test("reader AI receives all shortlist ranks first, other named titles next, unlisted family last", async () => {
  await fixture(
    {
      plan: [jobStreetTask],
      approvedRoles: ["Marketing Executive"],
      cards: () => [
        readerJob(1, { title: "Barista" }),
        readerJob(2, { title: "PR Intern" }),
        readerJob(3, { title: "Marketing Intern old", postedText: "4 weeks ago" }),
        readerJob(4, { title: "Marketing Intern recent", postedText: "10 days ago" }),
        readerJob(5, { title: "Marketing Intern fresh", postedText: "1 day ago" }),
      ],
    },
    async ({ api, model }) => {
      const result = await api("/discover", "POST");
      const prompt = model.prompts[0];
      const titles = [
        "Marketing Intern fresh",
        "Marketing Intern recent",
        "PR Intern",
        "Marketing Intern old",
      ];
      const positions = titles.map((title) => prompt.indexOf(title));
      assert.ok(positions.every((position) => position >= 0));
      assert.deepEqual(
        [...positions].sort((a, b) => a - b),
        positions,
      );
      assert.equal(prompt.includes("Barista"), false);
      assert.equal(result.lastAiScreening.notSent, 1);
      assert.equal(result.jobs.length, 5);
    },
  );
});

test("a stop part-way through candidate screening keeps all remaining candidates unjudged", async () => {
  await fixture(
    {
      plan: [jobStreetTask],
      cards: () => [
        readerJob(99, barista),
        ...Array.from({ length: 18 }, (_, i) => readerJob(i + 1)),
      ],
      complete:
        (model) =>
        async ({ prompt }) => {
          model.prompts.push(prompt);
          if (model.prompts.length > 1) {
            const error = new Error("Synthetic exhausted quota");
            error.code = "ai_quota_exhausted";
            throw error;
          }
          const keep = [...prompt.matchAll(/^(J\d+) \|/gmu)].map((match) => ({ ref: match[1] }));
          return { text: JSON.stringify({ keep }), usage: { inputTokens: 100, outputTokens: 10 } };
        },
    },
    async ({ api, model }) => {
      const result = await api("/discover", "POST");
      const candidates = result.jobs.filter((job) => job.title.startsWith("Data Analyst"));
      assert.equal(candidates.filter((job) => job.selectedBy).length, 15);
      assert.equal(candidates.filter((job) => !job.selectedBy && !job.aiDropped).length, 3);
      assert.equal(result.lastAiScreening.unjudged, 3);
      assert.equal(result.lastAiScreening.notSent, 1);
      assert.equal(result.jobs.find((job) => job.title === "Barista").selectedBy, undefined);
      const again = await api("/discover", "POST");
      assert.equal(again.lastAiScreening.known, 15);
      assert.equal(again.lastAiScreening.unjudged, 3);
      assert.equal(model.prompts.length, 2, "paused manager never calls the model again");
    },
  );
});

test("review18 candidates read after fifteen too-old cards receive the first limited batch", async () => {
  await fixture(
    {
      plan: [jobStreetTask],
      approvedRoles: ["Marketing Executive"],
      screenBatchSize: 3,
      keeps: () => true,
      cards: () => [
        ...Array.from({ length: 15 }, (_, i) =>
          readerJob(i, { title: `Marketing Intern old ${i}`, postedText: "6 weeks ago" }),
        ),
        readerJob(20, { title: "Marketing Intern new A" }),
        readerJob(21, { title: "Marketing Intern new B" }),
        readerJob(22, { title: "PR Intern" }),
      ],
    },
    async ({ api, model }) => {
      const result = await api("/discover", "POST");
      assert.equal(model.prompts.length, 1);
      assert.equal(result.jobs.filter((job) => job.shortlist?.listed).length, 3);
      assert.ok(result.jobs.filter((job) => job.shortlist?.listed).every((job) => job.selectedBy));
      assert.ok(
        result.jobs.filter((job) => / old /u.test(job.title)).every((job) => !job.selectedBy),
      );
      assert.equal(result.lastAiScreening.unjudged, 15);
    },
  );
});

test("review18 reader cards merge task ids and notSent counts canonical URLs", async () => {
  const other = { ...jobStreetTask, id: "js2", roleTitle: "Mechanical Engineer" };
  await fixture(
    {
      plan: [other, jobStreetTask],
      cards: () => [
        readerJob(1, { sourceTaskId: "js2" }),
        readerJob(2, { ...barista, sourceTaskId: "js2" }),
        readerJob(1, { url: readerJob(1).url + "?utm_source=other" }),
        readerJob(2, barista),
      ],
    },
    async ({ api, model }) => {
      const result = await api("/discover", "POST");
      assert.equal(result.lastAiScreening.listings, 2);
      assert.equal(result.lastAiScreening.notSent, 1);
      assert.equal(result.lastAiScreening.screened, 1);
      assert.equal(model.prompts.length, 1);
      assert.deepEqual(
        new Set(result.jobs.find((job) => job.title.includes("Data Analyst")).sourceTaskIds),
        new Set(["js", "js2"]),
      );
    },
  );
});

test("review18 excluded company URLs are not sent and have a separate count", async () => {
  await fixture(
    {
      plan: [jobStreetTask],
      preferences: { excludedCompanies: ["Agency X"] },
      cards: () => [
        readerJob(1),
        readerJob(2, { company: "Agency X" }),
        readerJob(2, { company: "Agency X" }),
        readerJob(3, barista),
      ],
    },
    async ({ api, model }) => {
      const result = await api("/discover", "POST");
      assert.equal(result.lastAiScreening.listings, 3);
      assert.equal(result.lastAiScreening.notSent, 1);
      assert.equal(result.lastAiScreening.notSentExcluded, 1);
      assert.equal(model.prompts[0].includes("Agency X"), false);
    },
  );
});

test("review18 client construction failure counts only eligible unknown URLs", async () => {
  await fixture(
    {
      plan: [jobStreetTask],
      jobs: [{ ...readerJob(1), selectedBy: "old:model" }],
      clientError: () => true,
      cards: () => [readerJob(1), readerJob(2), readerJob(2), readerJob(3, barista)],
    },
    async ({ api }) => {
      const result = await api("/discover", "POST");
      assert.equal(result.lastAiScreening.known, 1);
      assert.equal(result.lastAiScreening.unjudged, 1);
      assert.equal(result.lastAiScreening.notSent, 1);
      assert.equal(result.lastAiScreening.listings, 3);
    },
  );
});

test("review18 generic field hits do not trigger clearly fitting rejection warnings", async () => {
  const model = judgingClient(() => false);
  const screening = provider({
    client: model.client,
    budget: createAiBudget({ repository: memoryRepository() }),
  });
  const result = await screening.screen({
    redactedResume: "Customer accounts",
    listings: [
      ...Array.from({ length: 6 }, (_, i) => ({
        listing: cardListing(readerJob(i, { title: `Sales Helper ${i}` })),
        task: { roleTitle: "Sales Executive" },
      })),
      {
        listing: cardListing(readerJob(7, { title: "Sales Executive" })),
        task: { roleTitle: "Sales Executive" },
      },
    ],
  });
  assert.deepEqual(result.screening.titleFit, { judged: 1, dropped: 1 });
  assert.equal(qualityAlert(result.screening.titleFit), null);
});

test("a search judges matching reader titles and saves unrelated titles without spending AI", async () => {
  const judgedBefore = {
    ...readerJob(3),
    status: "new",
    matchReasons: ["saved before"],
    missingRequirements: [],
    selectedBy: "ollama:fake-model",
  };
  await fixture(
    {
      plan: [jobStreetTask],
      jobs: [judgedBefore, { ...readerJob(4), status: "new" }],
      cards: () => [readerJob(1), readerJob(2, barista), readerJob(3), readerJob(4)],
    },
    async ({ api, model }) => {
      const result = await api("/discover", "POST");
      assert.equal(model.prompts.length, 1);
      const prompt = model.prompts[0];
      assert.match(prompt, /field: Information & Communication Technology/u);
      assert.equal(prompt.includes("https://"), false, "links stay with the program");
      assert.equal(prompt.includes("Data Analyst Intern 3"), false, "a judged job is not resent");
      assert.match(prompt, /Data Analyst Intern 4/u, "an older unjudged job is judged once");

      const byTitle = new Map(result.jobs.map((job) => [job.title, job]));
      assert.equal(result.jobs.length, 4, "nothing is deleted");
      assert.deepEqual(byTitle.get("Data Analyst Intern 1").matchReasons, []);
      assert.equal(byTitle.get("Data Analyst Intern 1").selectedBy, "ollama:fake-model");
      assert.equal(byTitle.get("Data Analyst Intern 1").aiDropped, undefined);
      assert.equal(byTitle.get("Barista").aiDropped, undefined);
      assert.equal(byTitle.get("Barista").selectedBy, undefined);
      assert.equal(prompt.includes("Barista"), false);
      assert.deepEqual(byTitle.get("Data Analyst Intern 3").matchReasons, ["saved before"]);
      assert.equal(byTitle.get("Data Analyst Intern 4").selectedBy, "ollama:fake-model");
      assert.equal(byTitle.get("Data Analyst Intern 4").aiDropped, undefined);

      const summary = result.lastAiScreening;
      assert.deepEqual(
        [summary.listings, summary.known, summary.screened, summary.kept, summary.droppedCount],
        [4, 1, 2, 2, 0],
      );
      assert.equal(summary.notSent, 1);
      assert.deepEqual(summary.dropped, []);

      // The next search finds the same cards: every one is judged already.
      const again = await api("/discover", "POST");
      assert.equal(model.prompts.length, 1);
      assert.equal(again.jobs.find((job) => job.title === "Barista").selectedBy, undefined);
      assert.equal(again.lastAiScreening.notSent, 1);
    },
  );
});

test("without a ready AI the readers' jobs are saved as read and judged on a later search", async () => {
  let aiReady = false;
  await fixture(
    { plan: [jobStreetTask], ready: () => aiReady, cards: () => [readerJob(1)] },
    async ({ api, model }) => {
      const offline = await api("/discover", "POST");
      assert.equal(model.prompts.length, 0);
      assert.equal(offline.jobs.length, 1);
      assert.equal(offline.jobs[0].selectedBy, undefined);
      assert.equal(offline.lastAiScreening, null);
      assert.equal(offline.lastSourceAdapterRun.readerScreeningFailure, undefined);

      aiReady = true;
      const online = await api("/discover", "POST");
      assert.equal(model.prompts.length, 1);
      assert.equal(online.jobs[0].selectedBy, "ollama:fake-model");
    },
  );
});

test("a source with neither a reader nor an AI search is recorded as unsupported, not queued", async () => {
  const plan = ["sg-internsg", "sg-careersgov", "sg-jobscentral", "sg-grad"].map((sourceId) => ({
    ...jobStreetTask,
    id: sourceId,
    sourceId,
    searchUrl: "https://example.test/search",
  }));
  await fixture({ plan, ready: () => false, cards: () => [] }, async ({ api, model, calls }) => {
    const result = await api("/discover", "POST");
    assert.equal(model.prompts.length, 0);
    assert.deepEqual(calls.readers, [], "no reader is asked");
    assert.equal(calls.status, 0, "the AI connection is not asked either");
    for (const task of plan)
      assert.equal(result.sourceCheckpoints[task.id].stopReason, "provider_source_unsupported");
    assert.equal(result.lastSourceAdapterRun.providerFailure, undefined);
    assert.deepEqual(
      result.lastSourceAdapterRun.providerUnsupportedTaskIds,
      plan.map((task) => task.id),
    );
    assert.deepEqual(result.searchQueue.executeIds, []);
    assert.equal(result.searchContinuation.automaticAvailable, false);
  });
});

test("a reader's job a rule leaves out is collapsed with the rule's reason and never sent", async () => {
  await fixture(
    {
      plan: [jobStreetTask],
      cards: () => [readerJob(1), readerJob(5, { title: "Senior Data Analyst" })],
    },
    async ({ api, model }) => {
      const result = await api("/discover", "POST");
      assert.equal(model.prompts.length, 1);
      assert.equal(model.prompts[0].includes("Senior Data Analyst"), false);
      const senior = result.jobs.find((job) => job.title === "Senior Data Analyst");
      assert.equal(senior.aiDropped, true);
      assert.match(senior.dropReason, /规则：标题是高级岗位/u);
      assert.equal(senior.selectedBy, "rules");
      const summary = result.lastAiScreening;
      assert.equal(summary.ruled, 1);
      assert.deepEqual(
        summary.dropped.map((entry) => [entry.title, entry.collapsed, /规则/u.test(entry.reason)]),
        [["Senior Data Analyst", true, true]],
      );
    },
  );
});

test("the warning for a model that judges badly fires on a real bad run, not a good one", () => {
  // Counts from two real searches: before and after card screening was fixed.
  assert.deepEqual(qualityAlert({ judged: 82, dropped: 26 }), {
    code: "title_fit_dropped",
    dropped: 26,
    judged: 82,
  });
  assert.equal(qualityAlert({ judged: 84, dropped: 7 }), null);
  assert.equal(qualityAlert({ judged: 8, dropped: 4 }), null, "too few to judge");
  assert.equal(qualityAlert(undefined), null);
});

test("a search whose model turns down the jobs it was looking for says so", async () => {
  await fixture(
    {
      plan: [jobStreetTask],
      keeps: () => false,
      cards: () => [1, 2, 3, 4, 5, 6].map((n) => readerJob(n)).concat(readerJob(7, barista)),
    },
    async ({ api }) => {
      const result = await api("/discover", "POST");
      const summary = result.lastAiScreening;
      assert.deepEqual(summary.titleFit, { judged: 6, dropped: 6 });
      assert.deepEqual(summary.bySource, { "JobStreet Singapore": { judged: 6, kept: 0 } });
      assert.equal(summary.alert.code, "title_fit_dropped");
      assert.equal(summary.dropped.filter((entry) => entry.titleFits).length, 6);
      assert.equal(
        summary.dropped.some((entry) => entry.title === "Barista"),
        false,
      );
      assert.equal(summary.notSent, 1);
    },
  );
});
