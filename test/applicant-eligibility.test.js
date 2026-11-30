import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";

import { buildSearchPlan } from "../src/domain/jobs.js";
import { SINGAPORE_RESIDENCY, normalizeCareerPreferences } from "../src/domain/profile.js";
import { createMyCareersFutureSearch } from "../src/providers/local/mycareersfuture.js";
import { createOllamaProvider } from "../src/providers/ollama.js";
import { createCareerRadarServer } from "../src/server.js";
import { SOURCE_CATALOG, applicantBlock, getSourceById } from "../src/sources/catalog.js";

const mcf = getSourceById("sg-mcf");
const criteria = {
  markets: ["SG"],
  roleTitles: ["Data Analyst"],
  employmentTypes: ["internship"],
  selectedSourceIds: ["sg-mcf", "sg-jobstreet"],
};

test("Singapore status is one of four answers, or not given", () => {
  assert.deepEqual(SINGAPORE_RESIDENCY, ["citizen", "pr", "pass", "none"]);
  for (const status of SINGAPORE_RESIDENCY)
    assert.equal(
      normalizeCareerPreferences({ singaporeResidency: status }).singaporeResidency,
      status,
    );
  assert.equal(normalizeCareerPreferences({}).singaporeResidency, null);
  assert.equal(normalizeCareerPreferences({ singaporeResidency: "" }).singaporeResidency, null);
  assert.throws(
    () => normalizeCareerPreferences({ singaporeResidency: "Student Pass" }),
    /singaporeResidency/u,
  );
});

test("MyCareersFuture takes applications only from citizens and permanent residents", () => {
  assert.deepEqual(mcf.applicants.singaporeResidency, ["citizen", "pr"]);
  assert.match(mcf.applicants.reason, / \/ MyCareersFuture 只接受新加坡公民和永久居民申请$/u);
  assert.match(mcf.applicants.evidence, /\d{4}-\d{2}-\d{2}/u);
  assert.ok(Object.isFrozen(mcf.applicants.singaporeResidency));
  // No other source has a rule until one is recorded from the site's own terms.
  assert.deepEqual(
    SOURCE_CATALOG.filter((source) => source.applicants).map((source) => source.id),
    ["sg-mcf"],
  );

  assert.equal(applicantBlock(mcf, { singaporeResidency: "citizen" }), null);
  assert.equal(applicantBlock(mcf, { singaporeResidency: "pr" }), null);
  for (const status of ["pass", "none"])
    assert.deepEqual(applicantBlock(mcf, { singaporeResidency: status }), {
      code: "applicant_not_eligible",
      message: mcf.applicants.reason,
    });
  // A status not given yet does not skip anything; the interface asks for it first.
  assert.equal(applicantBlock(mcf, {}), null);
  assert.equal(applicantBlock(mcf, undefined), null);
  assert.equal(applicantBlock(getSourceById("sg-jobstreet"), { singaporeResidency: "none" }), null);
});

test("a search plan leaves out sources the applicant cannot apply through", () => {
  const sources = (plan) => [...new Set(plan.map((task) => task.sourceId))].sort();
  assert.deepEqual(sources(buildSearchPlan(criteria)), ["sg-jobstreet", "sg-mcf"]);
  assert.deepEqual(
    sources(buildSearchPlan(criteria, { applicant: { singaporeResidency: "pr" } })),
    ["sg-jobstreet", "sg-mcf"],
  );
  assert.deepEqual(
    sources(buildSearchPlan(criteria, { applicant: { singaporeResidency: "pass" } })),
    ["sg-jobstreet"],
  );
  assert.throws(
    () =>
      buildSearchPlan(
        { ...criteria, selectedSourceIds: ["sg-mcf"] },
        { applicant: { singaporeResidency: "none" } },
      ),
    (error) =>
      error instanceof RangeError &&
      / \/ 选中的新加坡渠道都不接受你的身份申请/u.test(error.message),
  );
});

function mcfRecord(n) {
  const uuid = n.toString(16).padStart(32, "0");
  return {
    uuid,
    title: `Data Analyst ${n}`,
    description: "<p>Use SQL and Python.</p>",
    postedCompany: { name: `Synthetic Company ${n}` },
    address: { isOverseas: false, districts: [{ location: "D01 Raffles Place" }] },
    employmentTypes: [{ employmentType: "Internship/Attachment" }],
    positionLevels: [{ position: "Fresh/entry level" }],
    minimumYearsExperience: 0,
    skills: [{ skill: "SQL" }],
    status: { jobStatus: "Open" },
    metadata: {
      newPostingDate: "2026-10-10",
      expiryDate: "2026-11-09",
      jobDetailsUrl: `https://www.mycareersfuture.gov.sg/job/information-technology/data-analyst-${uuid}`,
    },
  };
}

// Counts every request that would reach MyCareersFuture.
function fakeMcf() {
  const calls = [];
  const listing = mcfRecord(1);
  const search = createMyCareersFutureSearch({
    fetchImpl: async (url, init = {}) => {
      calls.push(String(url));
      const { description, minimumYearsExperience, ...summary } = listing;
      return init.method === "POST"
        ? { ok: true, status: 200, json: async () => ({ results: [summary], total: 1 }) }
        : { ok: true, status: 200, json: async () => listing };
    },
  });
  return { search, calls };
}

// The app with a fake MyCareersFuture and a fake local model. A signed-out reader leaves
// every page-read task failed and queued, as a site that asks for a sign-in does.
async function startApp({ signedOut = false } = {}) {
  const root = await mkdtemp(path.resolve(".career-radar-data", "applicant-"));
  const site = fakeMcf();
  const requests = [];
  const client = {
    listModels: async () => [
      { name: "qwen3.5:9b", size: 6e9, capabilities: ["completion", "tools"] },
    ],
    chat: async (request) => {
      requests.push(request);
      return {
        message: { content: JSON.stringify({ keep: [{ ref: "J1", why: ["SQL"], gaps: [] }] }) },
      };
    },
  };
  const server = createCareerRadarServer({
    dataRoot: root,
    localModelProvider: createOllamaProvider({ client, searchTools: [site.search] }),
    searchTools: [site.search],
    sourceSessionController: {
      list: async () => [],
      discover: async (tasks) => ({
        jobs: [],
        completedTaskIds: signedOut ? [] : tasks.map((task) => task.id),
        failedTasks: signedOut
          ? tasks.map((task) => ({
              taskId: task.id,
              sourceId: task.sourceId,
              code: "sign_in_required",
              message: "Sign in / 需要登录",
            }))
          : [],
        unsupportedTaskIds: [],
      }),
    },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const call = async (suffix, method = "GET", body) => {
    const response = await fetch(`${origin}/api/workspaces/sg${suffix}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  await call("", "PUT", { jobs: [], resume: { redactedPreview: "Synthetic SQL candidate" } });
  return {
    call,
    site,
    requests,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await rm(root, { recursive: true, force: true });
    },
  };
}

test("an applicant MyCareersFuture does not accept costs no search and no AI call", async () => {
  const { call, site, requests, close } = await startApp();
  try {
    // The plan, made before the status was known, holds MyCareersFuture tasks.
    const planned = await call("/search-plan", "POST", criteria);
    assert.equal(planned.status, 200);
    const mcfTasks = planned.body.searchPlan.filter((task) => task.sourceId === "sg-mcf");
    assert.equal(mcfTasks.length, 1);

    // A student pass holder: the saved plan's MyCareersFuture task leaves the queue unrun.
    assert.equal((await call("/preferences", "PUT", { singaporeResidency: "pass" })).status, 200);
    const skipped = (await call("/discover", "POST")).body;
    assert.deepEqual(site.calls, []);
    assert.equal(requests.length, 0);
    assert.equal(skipped.sourceCheckpoints[mcfTasks[0].id].stopReason, "applicant_not_eligible");
    assert.deepEqual(skipped.lastSourceAdapterRun.skippedTasks, [
      {
        taskId: mcfTasks[0].id,
        sourceId: "sg-mcf",
        code: "applicant_not_eligible",
        message: getSourceById("sg-mcf").applicants.reason,
      },
    ]);
    assert.deepEqual(skipped.lastSourceAdapterRun.completedTaskIds, [
      planned.body.searchPlan.find((task) => task.sourceId === "sg-jobstreet").id,
    ]);
    assert.equal(skipped.searchQueue.total, 0);
    assert.deepEqual(skipped.searchContinuation.blockedSourceIds, []);

    // A new plan for the same person no longer holds MyCareersFuture at all.
    const replanned = await call("/search-plan", "POST", criteria);
    assert.deepEqual(
      [...new Set(replanned.body.searchPlan.map((task) => task.sourceId))],
      ["sg-jobstreet"],
    );

    // A permanent resident gets the source back once the plan is made again.
    await call("/preferences", "PUT", { singaporeResidency: "pr" });
    await call("/search-plan", "POST", criteria);
    const searched = (await call("/discover", "POST")).body;
    assert.ok(site.calls.length > 0);
    assert.equal(requests.length, 1);
    assert.equal(searched.lastSourceAdapterRun.skippedTasks, undefined);
    assert.deepEqual(
      searched.jobs.map((job) => job.title),
      ["Data Analyst 1"],
    );
  } finally {
    await close();
  }
});

test("a corrected status brings skipped tasks back while other tasks are still queued", async () => {
  const { call, site, requests, close } = await startApp({ signedOut: true });
  try {
    await call("/preferences", "PUT", { singaporeResidency: "pr" });
    const planned = (await call("/search-plan", "POST", criteria)).body;
    const mcfTask = planned.searchPlan.find((task) => task.sourceId === "sg-mcf");
    const readerTask = planned.searchPlan.find((task) => task.sourceId === "sg-jobstreet");

    // Picked "pass" by mistake: MyCareersFuture is skipped and the signed-out site stays queued.
    await call("/preferences", "PUT", { singaporeResidency: "pass" });
    const skipped = (await call("/discover", "POST")).body;
    assert.deepEqual(skipped.searchQueue.executeIds, [readerTask.id]);
    assert.equal(skipped.sourceCheckpoints[mcfTask.id].stopReason, "applicant_not_eligible");

    // Back to permanent resident: the next click of Search runs MyCareersFuture again.
    await call("/preferences", "PUT", { singaporeResidency: "pr" });
    const searched = (await call("/discover", "POST")).body;
    assert.ok(site.calls.length > 0);
    assert.equal(requests.length, 1);
    assert.equal(searched.sourceCheckpoints[mcfTask.id].stopReason, "provider_results_unverified");
    assert.deepEqual(searched.lastExecutedTaskIds, [mcfTask.id]);
    assert.deepEqual(searched.searchQueue.executeIds, [readerTask.id]);
  } finally {
    await close();
  }
});
