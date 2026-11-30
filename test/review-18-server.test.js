import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { createCareerRadarServer } from "../src/server.js";
import { normalizeCareerPreferences } from "../src/domain/profile.js";

async function fixture(t, options = {}) {
  const parent = path.resolve("agent-notes/model-choice/tmp-18");
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(path.join(parent, "server-"));
  const server = createCareerRadarServer({
    dataRoot: root,
    localModelProvider: null,
    allowPlanCli: false,
    ...options,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  const endpoint = `http://127.0.0.1:${server.address().port}/api/workspaces/review18`;
  async function request(suffix, method = "GET", body) {
    const response = await fetch(endpoint + suffix, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }
  async function api(suffix, method, body) {
    const result = await request(suffix, method, body);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body;
  }
  await api("", "PUT", {
    jobs: ["Agency A", "Agency B"].map((company, i) => ({
      id: `job-${i}`,
      title: "Nurse Intern",
      company,
      url: `https://example.test/job/${i}`,
      status: "new",
    })),
    approvedRoles: ["Registered Nurse"],
    preferences: normalizeCareerPreferences({ careerNote: "Patient care" }),
    roleSuggestionInfo: { stale: false, shown: ["registered nurse"] },
  });
  return { api, request, endpoint };
}

test("R18 #3 two concurrent exclusions merge into the current company list", async (t) => {
  const { api } = await fixture(t);
  await Promise.all([
    api("/company-preference", "POST", { company: "Agency A", action: "exclude" }),
    api("/company-preference", "POST", { company: "Agency B", action: "exclude" }),
  ]);
  const saved = await api("");
  assert.deepEqual([...saved.preferences.excludedCompanies].sort(), ["Agency A", "Agency B"]);
  assert.equal(saved.preferences.careerNote, "Patient care");
  assert.equal(saved.shortlistSummary.listed, 0);
});

test("R18 #3 company actions are mutually exclusive and return recomputed reviews without stale suggestions", async (t) => {
  const { api } = await fixture(t);
  const act = (company, action) => api("/company-preference", "POST", { company, action });
  const followed = await act("Agency A", "follow");
  assert.deepEqual(followed.preferences.preferredCompanies, ["Agency A"]);
  assert.ok(followed.jobs[0].shortlist.why.includes("preferred_company"));
  const excluded = await act("Ａｇｅｎｃｙ A", "exclude");
  assert.deepEqual(excluded.preferences.preferredCompanies, []);
  assert.deepEqual(excluded.preferences.excludedCompanies, ["Ａｇｅｎｃｙ A"]);
  assert.equal(excluded.jobs[0].shortlist, null);
  assert.equal(excluded.roleSuggestionInfo.stale, false);
  assert.deepEqual(excluded.roleSuggestionInfo.shown, ["registered nurse"]);
  const restored = await act("agency a", "restore");
  assert.deepEqual(restored.preferences.excludedCompanies, []);
  assert.equal(restored.shortlistSummary.listed, 2);
  await act("Agency A", "exclude");
  const refollowed = await act("agency a", "follow");
  assert.deepEqual(refollowed.preferences.excludedCompanies, []);
  assert.deepEqual(refollowed.preferences.preferredCompanies, ["agency a"]);
  const unfollowed = await act("Agency A", "unfollow");
  assert.deepEqual(unfollowed.preferences.preferredCompanies, []);
});

test("R18 #41 company edits succeed during a search without changing its plan or losing reader results", async (t) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let observedPlan;
  const { api, request } = await fixture(t, {
    sourceSessionController: {
      async discover(tasks) {
        observedPlan = structuredClone(tasks);
        entered.resolve();
        await release.promise;
        return {
          jobs: [],
          completedTaskIds: tasks.map((task) => task.id),
          scans: tasks.map((task) => ({
            taskId: task.id,
            complete: true,
            pagesRead: 1,
            stopReason: "end_of_results",
          })),
          failedTasks: [],
          unsupportedTaskIds: [],
        };
      },
    },
  });
  const plan = [
    {
      id: "nurse-linkedin",
      sourceId: "sg-linkedin",
      roleTitle: "Registered Nurse",
      market: "SG",
      employmentType: "internship",
      searchUrl: "https://www.linkedin.com/jobs/search/?keywords=nurse",
    },
  ];
  await api("", "PUT", {
    ...(await api("")),
    resume: { redactedPreview: "Nursing graduate with clinical placements." },
    searchPlan: plan,
  });
  const running = request("/discover", "POST", {});
  try {
    await Promise.race([
      entered.promise,
      running.then((result) => {
        throw new Error(`Search ended before reaching its reader: ${JSON.stringify(result)}`);
      }),
    ]);
    const saved = await api("/company-preference", "POST", {
      company: "Agency A",
      action: "exclude",
    });
    assert.deepEqual(saved.searchPlan, plan);
    assert.equal(saved.roleSuggestionInfo.stale, false);
    assert.equal(saved.shortlistSummary.listed, 1);
    assert.equal((await request("/preferences", "PUT", { careerNote: "Different" })).status, 409);
    assert.equal(observedPlan[0].searchUrl, plan[0].searchUrl);
  } finally {
    release.resolve();
    const result = await running;
    assert.equal(result.status, 200);
  }
  const after = await api("");
  assert.deepEqual(after.preferences.excludedCompanies, ["Agency A"]);
  assert.deepEqual(after.searchPlan, plan);
  assert.equal(after.sourceCheckpoints[plan[0].id].complete, true);
});

test("R18 #4 normalized equal role preferences do not stale suggestions", async (t) => {
  const { api } = await fixture(t);
  await api("", "PUT", {
    ...(await api("")),
    preferences: normalizeCareerPreferences({
      careerNote: "Patient care",
      industries: ["Healthcare"],
      markets: ["SG"],
    }),
  });
  const saved = await api("/preferences", "PUT", {
    careerNote: "  Patient   care  ",
    industries: [" Healthcare ", "healthcare"],
    markets: ["sg"],
  });
  assert.equal(saved.preferences.careerNote, "Patient care");
  assert.equal(saved.roleSuggestionInfo.stale, false);
});

for (const [field, value] of Object.entries({
  preferredCompanies: ["Agency A"],
  excludedCompanies: ["Agency A"],
  shortlistSize: 50,
  companyCap: 0,
  fullTimeBeforeGraduation: "all",
  singaporeResidency: "pass",
})) {
  test(`R18 #4 changing ${field} preserves role suggestions`, async (t) => {
    const { api } = await fixture(t);
    const saved = await api("/preferences", "PUT", {
      ...(await api("")).preferences,
      [field]: value,
    });
    assert.equal(saved.roleSuggestionInfo.stale, false);
  });
}

for (const [field, value] of Object.entries({
  graduationDate: "2027-06-01",
  internshipAvailableFrom: "2027-01-01",
  markets: ["CN"],
  industries: ["Healthcare"],
  roleInterests: ["Registered Nurse"],
  emphasizedSkills: ["Triage"],
  excludedWork: ["Sales"],
  careerNote: "Community care",
})) {
  test(`R18 #4 changing ${field} marks role suggestions stale`, async (t) => {
    const { api } = await fixture(t);
    const saved = await api("/preferences", "PUT", {
      ...(await api("")).preferences,
      [field]: value,
    });
    assert.equal(saved.roleSuggestionInfo.stale, true);
  });
}

test("R18 #5 residency and list settings alone cannot request role suggestions", async (t) => {
  const { api, request } = await fixture(t);
  await api("/preferences", "PUT", {
    singaporeResidency: "pass",
    markets: ["SG"],
    preferredCompanies: ["Agency A"],
    shortlistSize: 50,
  });
  const result = await request("/role-suggestions", "POST", { useAi: true });
  assert.equal(result.status, 400);
  assert.match(result.body.error, /resume.* \/ .*简历/u);
});

for (const [field, value] of Object.entries({
  graduationDate: "2027-06-01",
  internshipAvailableFrom: "2027-01-01",
  industries: ["Healthcare"],
  roleInterests: ["Registered Nurse"],
  emphasizedSkills: ["Triage"],
  excludedWork: ["Sales"],
  careerNote: "Community care",
})) {
  test(`R18 #5 ${field} is sufficient career input without a resume`, async (t) => {
    const { api } = await fixture(t);
    await api("/preferences", "PUT", { [field]: value });
    const saved = await api("/role-suggestions", "POST", {});
    assert.ok(Array.isArray(saved.roleSuggestions));
    assert.equal(saved.roleSuggestionInfo.stale, false);
  });
}

test("R18 #3 invalid company actions leave preferences unchanged", async (t) => {
  const { api, request } = await fixture(t);
  const before = (await api("")).preferences;
  for (const body of [
    { company: "Agency A", action: "unknown" },
    { company: " ", action: "follow" },
    { company: 42, action: "exclude" },
    { company: "A".repeat(201), action: "follow" },
  ]) {
    const result = await request("/company-preference", "POST", body);
    assert.equal(result.status, 400);
    assert.match(result.body.error, / \/ .*公司/u);
  }
  assert.deepEqual((await api("")).preferences, before);
});

test("R18 #6 company count and length errors have a usable Chinese half", async (t) => {
  const { request } = await fixture(t);
  for (const field of ["preferredCompanies", "excludedCompanies"]) {
    for (const value of [Array.from({ length: 51 }, (_, i) => `Company ${i}`), ["A".repeat(201)]]) {
      const result = await request("/preferences", "PUT", { [field]: value });
      assert.equal(result.status, 400);
      assert.match(result.body.error, / \/ .*公司/u);
      assert.match(result.body.error, value.length === 51 ? /50/u : /200/u);
    }
  }
});

test("R18 #6 a 51st company action fails without changing either list", async (t) => {
  const { api, request } = await fixture(t);
  const companies = Array.from({ length: 50 }, (_, i) => `Company ${i}`);
  await api("/preferences", "PUT", {
    excludedCompanies: companies,
    preferredCompanies: ["Overflow"],
  });
  const result = await request("/company-preference", "POST", {
    company: "Overflow",
    action: "exclude",
  });
  assert.equal(result.status, 400);
  assert.match(result.body.error, / \/ .*50/u);
  const saved = await api("");
  assert.deepEqual(saved.preferences.excludedCompanies, companies);
  assert.deepEqual(saved.preferences.preferredCompanies, ["Overflow"]);
});

for (const field of ["preferences", "searchPlan", "approvedRoles", "profile"]) {
  test(`R18 #42 a workspace with null ${field} can be loaded and import CSV jobs`, async (t) => {
    const { api, endpoint } = await fixture(t);
    await api("", "PUT", { ...(await api("")), approvedRoles: [], [field]: null });
    const loaded = await api("");
    assert.equal(loaded[field], null);
    assert.equal(loaded.jobs.length, 2);
    const response = await fetch(`${endpoint}/import.csv`, {
      method: "POST",
      headers: { "content-type": "text/csv", "x-filename": "synthetic-null.csv" },
      body: [
        "id,title,company,url,employmentType,status",
        "null-import,Nurse Intern,Test Hospital,https://example.test/null-import,internship,new",
      ].join("\n"),
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.summary.accepted, 1);
    assert.equal(result.summary.added, 1);
    assert.equal(result.workspace.jobs.length, 3);
    const reloaded = await api("");
    assert.equal(reloaded.jobs.length, 3);
    assert.equal(reloaded.jobs.find((job) => job.id === "null-import").title, "Nurse Intern");
  });
}
