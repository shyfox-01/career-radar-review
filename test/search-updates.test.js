import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import {
  recordRoleSearch,
  selectUpdateRoles,
  updateReminder,
} from "../src/domain/search-history.js";
import { jobAvailability, recordFullScanAbsence } from "../src/domain/job-freshness.js";
import { buildSearchPlan, deduplicateJobs } from "../src/domain/jobs.js";
import { collapsedByAvailability, visibleJob } from "../public/job-visibility.js";
import { createCareerRadarServer } from "../src/server.js";
import { createScreeningProvider } from "../src/ai/screening-provider.js";
import { createAiBudget } from "../src/ai/budget.js";

const now = Date.parse("2026-11-07T12:00:00Z");
const day = 86_400_000;
const at = (days) => new Date(now - days * day).toISOString();
const task = {
  id: "data",
  roleTitle: "Data Analyst",
  sourceId: "sg-linkedin",
  searchUrl: "https://example.test/search?q=data",
};
const oldJob = () => ({
  id: "old",
  title: "Data Analyst",
  company: "Example",
  url: "https://example.test/old",
  sourceTaskId: task.id,
  foundWith: { [task.id]: task.searchUrl },
  firstSeenAt: at(31),
  lastSeenAt: at(15),
  status: "new",
});
const fullScan = { complete: true, stopReason: "last_page", pagesRead: 2 };

test("history retains first date, latest task and site counts, and deduplicates saved vacancies", () => {
  const workspace = { jobs: [oldJob()] };
  recordRoleSearch(workspace, task, { jobCount: 3, at: at(7) });
  recordRoleSearch(workspace, { ...task, roleTitle: " DATA ANALYST " }, { jobCount: 2, at: at(3) });
  recordRoleSearch(workspace, { ...task, id: "data-fulltime" }, { jobCount: 4, at: at(0) });
  assert.equal(Object.keys(workspace.roleSearchHistory).length, 1);
  const entry = workspace.roleSearchHistory["data analyst"];
  assert.equal(entry.firstSearchedAt, at(7));
  assert.equal(entry.lastSearchedAt, at(0));
  assert.equal(entry.sources[task.sourceId].jobCount, 6);
  assert.equal(entry.sources[task.sourceId].lastSearchedAt, at(0));
  assert.equal(entry.jobCount, 1);
});

test("a search stopped by sign-in or an error does not count as an update", () => {
  const workspace = { jobs: [] };
  recordRoleSearch(workspace, task, { jobCount: 5, at: at(10), outcome: "last_page" });
  recordRoleSearch(workspace, task, { jobCount: 0, at: at(1), outcome: "sign_in_required" });
  const entry = workspace.roleSearchHistory["data analyst"];
  assert.equal(entry.lastSearchedAt, at(10));
  assert.equal(entry.lastAttemptAt, at(1));
  assert.equal(entry.lastOutcome, "sign_in_required");
  assert.equal(entry.sources[task.sourceId].jobCount, 5);
  assert.equal(entry.sources[task.sourceId].lastSearchedAt, at(10));
  assert.deepEqual(updateReminder(workspace, Date.parse(at(0))), { days: 3, count: 1 });

  // A role that has only ever failed is the first one an update retries.
  const failedOnly = { jobs: [] };
  recordRoleSearch(
    failedOnly,
    { ...task, roleTitle: "Nurse" },
    { at: at(0), outcome: "page_read_failed" },
  );
  recordRoleSearch(failedOnly, task, { jobCount: 2, at: at(5), outcome: "page_limit" });
  assert.equal(failedOnly.roleSearchHistory.nurse.lastSearchedAt, undefined);
  assert.deepEqual(selectUpdateRoles(failedOnly), ["Nurse", "Data Analyst"]);
});

test("updates select the oldest twelve across prior batches with deterministic ties", () => {
  const workspace = {
    roleSearchHistory: Object.fromEntries(
      Array.from({ length: 16 }, (_, i) => [
        `role${i}`,
        { title: `Role ${i}`, lastSearchedAt: at(i) },
      ]),
    ),
  };
  assert.deepEqual(
    selectUpdateRoles(workspace),
    Array.from({ length: 12 }, (_, i) => `Role ${15 - i}`),
  );
  assert.deepEqual(selectUpdateRoles({}), []);
  assert.deepEqual(
    selectUpdateRoles({
      roleSearchHistory: {
        b: { title: "B", lastSearchedAt: at(2) },
        a: { title: "A", lastSearchedAt: at(2) },
      },
    }),
    ["A", "B"],
  );
});

test("custom role names cannot collide with object prototypes in persisted history", () => {
  const workspace = {};
  for (const title of ["__proto__", "constructor"])
    recordRoleSearch(workspace, { ...task, roleTitle: title });
  assert.equal(Object.keys(workspace.roleSearchHistory).length, 2);
  assert.equal(
    JSON.parse(JSON.stringify(workspace)).roleSearchHistory.__proto__.title,
    "__proto__",
  );
  assert.equal(Object.prototype.title, undefined);
});

test("reminders default to three days, are strict at the boundary, support seven and off", () => {
  const workspace = {
    roleSearchHistory: {
      a: { title: "A", lastSearchedAt: at(3) },
      b: { title: "B", lastSearchedAt: at(8) },
    },
  };
  assert.deepEqual(updateReminder(workspace, now), { days: 3, count: 1 });
  assert.equal(updateReminder({ ...workspace, updateReminderDays: 7 }, now).count, 1);
  assert.equal(updateReminder({ ...workspace, updateReminderDays: 0 }, now).count, 0);
  assert.equal(updateReminder({}, now).count, 0);
});

test("deadlines use explicit source dates conservatively and ignore invalid or ambiguous dates", () => {
  assert.equal(jobAvailability({ expiresAt: "2026-11-07T11:00:00Z" }, now), "expired");
  assert.equal(jobAvailability({ expiresAt: "2026-11-07T12:00:00Z" }, now), null);
  assert.equal(jobAvailability({ expiresAt: "2026-11-06" }, now), null);
  assert.equal(jobAvailability({ expiresAt: "2026-11-05" }, now), "expired");
  for (const expiresAt of [null, "yesterday", "2026-02-30", "2026-11-06T00:00:00"])
    assert.equal(jobAvailability({ expiresAt }, now), null);
});

test("old timestamps need a later complete scan of the same task before possible removal", () => {
  const workspace = { jobs: [oldJob()] };
  assert.equal(jobAvailability(workspace.jobs[0], now), null);
  recordFullScanAbsence(workspace, { ...task, id: "other" }, [], fullScan, { at: at(1) });
  assert.equal(jobAvailability(workspace.jobs[0], now), null);
  recordFullScanAbsence(workspace, task, [], fullScan, { at: at(1) });
  assert.equal(jobAvailability(workspace.jobs[0], now), "possibly_removed");
  assert.equal(jobAvailability({ ...workspace.jobs[0], firstSeenAt: at(30) }, now), null);
  assert.equal(jobAvailability({ ...workspace.jobs[0], lastSeenAt: at(14) }, now), null);
  assert.equal(jobAvailability({ ...workspace.jobs[0], lastSeenAt: at(0) }, now), null);
  recordFullScanAbsence(workspace, task, [oldJob()], fullScan, { at: at(0) });
  assert.equal(jobAvailability(workspace.jobs[0], now), null);
});

test("incremental, resumed, capped, blocked and incomplete scans never establish absence", () => {
  for (const [scan, options] of [
    [fullScan, { incremental: true }],
    [{ ...fullScan, scanSince: at(3) }, {}],
    [{ ...fullScan, incremental: { scanSince: at(3) } }, {}],
    [fullScan, { resumed: true }],
    [{ ...fullScan, lastPageIncomplete: true }, {}],
    [{ complete: false, stopReason: "page_limit" }, {}],
    [{ complete: false, stopReason: "sign_in_required" }, {}],
    [{ complete: true }, {}],
  ]) {
    const workspace = { jobs: [oldJob()] };
    recordFullScanAbsence(workspace, task, [], scan, { ...options, at: at(0) });
    assert.equal(jobAvailability(workspace.jobs[0], now), null);
  }
});

test("untracked new and viewed unavailable jobs collapse; tracked jobs keep their tags", () => {
  for (const availability of ["expired", "possibly_removed"]) {
    const job = { ...oldJob(), availability };
    assert.equal(collapsedByAvailability(job), true);
    assert.equal(visibleJob(job), false);
    assert.equal(visibleJob({ ...job, aiDropped: true }, { showUnavailable: true }), true);
    assert.equal(collapsedByAvailability({ ...job, status: "viewed" }), true);
    assert.equal(visibleJob({ ...job, status: "viewed" }), false);
    for (const status of ["saved", "applied", "interview", "offer", "rejected"]) {
      assert.equal(collapsedByAvailability({ ...job, status }), false);
      assert.equal(
        visibleJob({ ...job, status, aiDropped: true, reviewStatus: "needs_review" }),
        true,
      );
    }
    assert.equal(visibleJob({ ...job, status: "new", everTracked: true }), true);
  }
});

test("deduplication retains paid judgments and tracking while refreshing observation and expiry", () => {
  const job = {
    ...oldJob(),
    selectedBy: "fake:model",
    aiDropped: true,
    matchReasons: ["old verdict"],
    everTracked: true,
    expiresAt: at(3),
  };
  const [merged] = deduplicateJobs([
    job,
    { ...oldJob(), description: "richer card", lastSeenAt: at(0), expiresAt: at(-3) },
  ]);
  assert.equal(merged.aiDropped, true);
  assert.deepEqual(merged.matchReasons, ["old verdict"]);
  assert.equal(merged.everTracked, true);
  assert.equal(merged.lastSeenAt, at(0));
  assert.equal(merged.expiresAt, at(-3));
});

const criteria = {
  markets: ["SG"],
  employmentTypes: ["internship"],
  selectedSourceIds: ["sg-linkedin"],
  roleTitles: ["Data Analyst"],
};

async function serverFixture(t, options = {}) {
  const root = await mkdtemp(path.resolve(".career-radar-data", "updates-"));
  const server = createCareerRadarServer({ dataRoot: root, ...options });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}/api/workspaces/test`;
  return async (route = "", method = "GET", body) => {
    const response = await fetch(`${origin}${route}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
}
const fakeProvider = (extra = {}) => ({
  id: "fake",
  name: "Fake",
  detect: async () => ({ installed: true, authenticated: true }),
  status: async () => ({ state: "ready", capabilities: { suggestsRoles: true } }),
  capabilities: async () => ({ discovery: true }),
  discover: async () => ({ jobs: [] }),
  ...extra,
});

for (const oldStopReason of ["page_limit", "results_stopped"])
  test(`R4 update plans restart ${oldStopReason} checkpoints while automatic batches continue new pages`, async (t) => {
    let page = 0;
    const controller = {
      list: async () => [],
      discover: async ([current], options) => {
        page++;
        assert.equal(current.resumeUrl, page === 1 ? undefined : `${current.searchUrl}&page=2`);
        const scan =
          page === 1
            ? {
                complete: false,
                stopReason: "page_limit",
                pagesRead: 1,
                nextUrl: `${current.searchUrl}&page=2`,
              }
            : fullScan;
        await options.onProgress(current, { jobs: [], scan });
        return {
          jobs: [],
          completedTaskIds: page === 1 ? [] : [current.id],
          failedTasks: [],
          unsupportedTaskIds: [],
          pendingTasks: page === 1 ? [{ taskId: current.id, code: "page_limit" }] : [],
          scans: [{ taskId: current.id, ...scan }],
        };
      },
    };
    const call = await serverFixture(t, {
      sourceSessionController: controller,
      localModelProvider: fakeProvider(),
    });
    const [planned] = buildSearchPlan(criteria);
    await call("", "PUT", {
      resume: { redactedPreview: "Synthetic" },
      approvedRoles: ["Data Analyst"],
      roleSearchHistory: {
        "data analyst": { title: "Data Analyst", lastSearchedAt: at(10), tasks: {}, sources: {} },
      },
      sourceCheckpoints: {
        [planned.id]: {
          searchUrl: planned.searchUrl,
          complete: false,
          pagesRead: 5,
          stopReason: oldStopReason,
          nextUrl: `${planned.searchUrl}&page=6`,
        },
      },
    });
    assert.equal((await call("/update-plan", "POST", criteria)).status, 200);
    const first = await call("/discover", "POST");
    assert.equal(first.status, 200);
    const stamp = first.body.roleSearchHistory["data analyst"].lastSearchedAt;
    assert.notEqual(stamp, at(10));
    const second = await call("/discover?automatic=1", "POST");
    assert.equal(second.status, 200);
    assert.equal(second.body.roleSearchHistory["data analyst"].lastSearchedAt, stamp);
    assert.equal(second.body.searchMode, "search");
  });

test("R5 completed updates return to ordinary search mode", async (t) => {
  const call = await serverFixture(t, {
    sourceSessionController: {
      list: async () => [],
      discover: async (tasks) => ({
        jobs: [],
        completedTaskIds: tasks.map((task) => task.id),
        failedTasks: [],
        unsupportedTaskIds: [],
      }),
    },
    localModelProvider: fakeProvider(),
  });
  await call("", "PUT", {
    resume: { redactedPreview: "Synthetic" },
    approvedRoles: ["New Role"],
    roleSearchHistory: { old: { title: "Old Role" } },
  });
  await call("/update-plan", "POST", criteria);
  const result = await call("/discover", "POST");
  assert.equal(result.status, 200);
  assert.equal(result.body.searchMode, "search");
  assert.deepEqual(result.body.approvedRoles, ["New Role"]);
});

test("R10 confirming new roles exits update mode and the next normal plan searches those roles", async (t) => {
  const ran = [];
  const call = await serverFixture(t, {
    sourceSessionController: {
      list: async () => [],
      discover: async (tasks) => {
        ran.push(...tasks.map((task) => task.roleTitle));
        return {
          jobs: [],
          completedTaskIds: tasks.map((task) => task.id),
          failedTasks: [],
          unsupportedTaskIds: [],
        };
      },
    },
    localModelProvider: fakeProvider(),
  });
  await call("", "PUT", {
    resume: { redactedPreview: "Synthetic" },
    approvedRoles: ["Old Role"],
    roleSearchHistory: { old: { title: "Old Role" } },
  });
  await call("/update-plan", "POST", criteria);
  assert.equal(
    (await call("/approved-roles", "PUT", { titles: ["OLD ROLE"] })).body.searchMode,
    "update",
  );
  const approved = await call("/approved-roles", "PUT", { titles: ["New Role"] });
  assert.equal(approved.body.searchMode, "search");
  const plan = await call("/search-plan", "POST", criteria);
  assert.deepEqual(plan.body.profile.roleTitles, ["New Role"]);
  await call("/discover", "POST");
  assert.deepEqual(ran, ["New Role"]);
});

test("API rejects thirteen approved roles and truncates old workspaces with a bilingual notice", async (t) => {
  const call = await serverFixture(t, { localModelProvider: fakeProvider() });
  const titles = Array.from({ length: 15 }, (_, i) => `Role ${i}`);
  assert.equal((await call("/approved-roles", "PUT", { titles: titles.slice(0, 12) })).status, 200);
  const rejected = await call("/approved-roles", "PUT", { titles });
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error, /12.*\/.*12/u);
  await call("", "PUT", { approvedRoles: titles });
  const { body } = await call("/search-plan", "POST", criteria);
  assert.equal(body.searchPlan.length, 12);
  assert.deepEqual(body.profile.roleTitles, titles.slice(0, 12));
  assert.match(body.searchPlanNotice, /first 12.*\/.*前 12/u);
  assert.equal(buildSearchPlan({ ...criteria, roleTitles: titles }).length, 12);
});

test("both generation and refresh exclude searched roles even after resetting suggestion history", async (t) => {
  const prompts = [];
  const call = await serverFixture(t, {
    localModelProvider: fakeProvider({
      suggestRoles: async (input) => {
        prompts.push(input);
        return { roles: [{ title: "Data Analyst" }, { title: "New Role" }] };
      },
    }),
  });
  const history = Object.fromEntries(
    Array.from({ length: 305 }, (_, i) => [
      `old${i}`,
      { title: `Old ${i}`, lastSearchedAt: at(4) },
    ]),
  );
  history.data = { title: " DATA ANALYST ", lastSearchedAt: at(5) };
  await call("", "PUT", {
    roleSearchHistory: history,
    resume: { redactedPreview: "Data Analyst SQL Python dashboards" },
    roleSuggestions: [{ title: "Data Analyst", selected: true }],
    roleSuggestionInfo: { stale: true },
  });
  for (const refresh of [false, true, false]) {
    const { body } = await call("/role-suggestions", "POST", {
      useAi: true,
      refresh,
      keep: ["Data Analyst"],
    });
    assert.ok(body.roleSuggestions.every((role) => role.title.toLowerCase() !== "data analyst"));
    assert.ok(body.roleSuggestionInfo.shown.includes("data analyst"));
    assert.ok(prompts.at(-1).alreadySuggested.includes("data analyst"));
    assert.ok(prompts.at(-1).alreadySuggested.includes("old 304"));
  }
});

test("manual update plan uses history and currently selected sources; settings and opening call no AI", async (t) => {
  let calls = 0;
  const call = await serverFixture(t, {
    localModelProvider: fakeProvider({
      discover: async () => {
        calls++;
        return { jobs: [] };
      },
    }),
  });
  await call("", "PUT", {
    approvedRoles: ["Unrelated"],
    jobs: [{ ...oldJob(), status: "saved", expiresAt: "2000-01-01" }],
    roleSearchHistory: Object.fromEntries(
      Array.from({ length: 15 }, (_, i) => [
        `r${i}`,
        { title: `Role ${i}`, lastSearchedAt: new Date(Date.now() - (i + 1) * day).toISOString() },
      ]),
    ),
  });
  const plan = await call("/update-plan", "POST", {
    ...criteria,
    selectedSourceIds: ["sg-jobstreet"],
  });
  assert.equal(plan.status, 200);
  assert.equal(plan.body.searchPlan.length, 12);
  assert.equal(plan.body.searchPlan[0].roleTitle, "Role 14");
  assert.ok(plan.body.searchPlan.every((item) => item.sourceId === "sg-jobstreet"));
  const opened = (await call()).body;
  assert.equal(opened.jobs[0].availability, "expired");
  const reset = await call("/jobs/old/status", "PATCH", { status: "new" });
  assert.equal(reset.body.jobs[0].everTracked, true);
  assert.ok(opened.updateReminder.count > 0);
  assert.equal((await call("/update-settings", "PUT", { days: 0 })).body.updateReminder.count, 0);
  assert.equal((await call("/update-settings", "PUT", { days: 2 })).status, 400);
  assert.equal(
    (await call("/update-plan", "POST", { ...criteria, selectedSourceIds: [] })).status,
    400,
  );
  assert.equal(calls, 0);
});

test("reader terminal callbacks persist history before the next task and full scans check freshness", async (t) => {
  let call;
  const controller = {
    list: async () => [],
    discover: async (tasks, options) => {
      for (const current of tasks) {
        await options.onProgress(current, { jobs: [], scan: fullScan });
        const saved = (await call()).body;
        assert.equal(
          saved.roleSearchHistory[current.roleTitle.toLowerCase()].sources[current.sourceId]
            .jobCount,
          0,
        );
      }
      return {
        jobs: [],
        completedTaskIds: tasks.map((item) => item.id),
        failedTasks: [],
        unsupportedTaskIds: [],
      };
    },
  };
  call = await serverFixture(t, {
    localModelProvider: fakeProvider(),
    sourceSessionController: controller,
  });
  const plan = buildSearchPlan(criteria);
  await call("", "PUT", {
    searchPlan: plan,
    resume: { redactedPreview: "Synthetic" },
    jobs: [
      {
        ...oldJob(),
        sourceTaskId: plan[0].id,
        foundWith: { [plan[0].id]: plan[0].searchUrl },
        firstSeenAt: new Date(Date.now() - 40 * day).toISOString(),
        lastSeenAt: new Date(Date.now() - 20 * day).toISOString(),
      },
    ],
  });
  const response = await call("/discover", "POST");
  assert.equal(response.status, 200);
  assert.equal(response.body.jobs[0].availability, "possibly_removed");
  assert.ok(response.body.roleSearchHistory["data analyst"].firstSearchedAt);
});

test("AI task callbacks persist history and retain incremental parameters", async (t) => {
  let call;
  const provider = fakeProvider({
    discover: async (input, options) => {
      assert.equal(input.incremental.scanSince, at(3));
      assert.equal(input.incremental.overlapHours, 48);
      await options.onTaskDone(input.plan[0], { jobs: [], pagesRead: 1, jobCount: 4 });
      assert.equal(
        (await call()).body.roleSearchHistory["data analyst"].sources["sg-mcf"].jobCount,
        4,
      );
      return { jobs: [], scans: [{ taskId: input.plan[0].id, pagesRead: 1 }] };
    },
  });
  call = await serverFixture(t, { localModelProvider: provider });
  const plan = buildSearchPlan(
    { ...criteria, selectedSourceIds: ["sg-mcf"] },
    { applicant: { singaporeResidency: "citizen" } },
  );
  await call("", "PUT", {
    searchPlan: plan,
    preferences: { singaporeResidency: "citizen" },
    resume: { redactedPreview: "Synthetic" },
    lastDiscoveryAt: at(3),
    jobs: [],
  });
  assert.equal((await call("/discover", "POST")).status, 200);
});

test("previously rejected jobs retain their judgment without another model call", async () => {
  let ledger = {};
  let calls = 0;
  const budget = createAiBudget({
    repository: {
      load: async () => ledger,
      save: async (next) => {
        ledger = next;
      },
    },
  });
  const provider = createScreeningProvider({
    id: "fake",
    name: "Fake",
    getClient: async () => ({
      model: "model",
      complete: async () => {
        calls++;
        throw new Error("must not screen");
      },
    }),
    checkStatus: async () => ({ installed: true, authenticated: true }),
    budget,
    searchTools: [],
  });
  const job = oldJob();
  const result = await provider.screen({
    redactedResume: "Synthetic",
    listings: [{ listing: { ...job, skills: [], categories: [], description: "" }, task }],
    knownJobs: [{ ...job, aiDropped: true, selectedBy: "fake:model" }],
  });
  assert.equal(calls, 0);
  assert.equal(result.screening.known, 1);
  assert.deepEqual(result.verdicts, []);
});
