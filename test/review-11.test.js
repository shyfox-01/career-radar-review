import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createDiscovery } from "../src/discovery.js";
import { recordRoleSearch, updateReminder } from "../src/domain/search-history.js";
import { recordFullScanAbsence, jobAvailability } from "../src/domain/job-freshness.js";
import { deduplicateJobs, buildSearchPlan } from "../src/domain/jobs.js";
import { createOllamaProvider } from "../src/providers/ollama.js";
import { createScreeningProvider } from "../src/ai/screening-provider.js";
import { createAiBudget } from "../src/ai/budget.js";
import { visibleJob } from "../public/job-visibility.js";

const day = 86_400_000;
const now = Date.parse("2026-11-07T12:00:00Z");
const at = (days) => new Date(now - days * day).toISOString();
const task = (title = "Data Analyst", sourceId = "sg-linkedin") => ({
  id: title,
  roleTitle: title,
  sourceId,
  market: "SG",
  employmentType: "full_time",
  query: title,
  searchUrl: `https://example.test/search?q=${encodeURIComponent(title)}`,
});
const fullScan = { complete: true, stopReason: "last_page", pagesRead: 1 };
const vacancy = (t = task()) => ({
  id: "old",
  title: "Data Analyst",
  company: "Example",
  url: "https://example.test/job/1",
  sourceTaskId: t.id,
  foundWith: { [t.id]: t.searchUrl },
  firstSeenAt: at(40),
  lastSeenAt: at(20),
  status: "new",
});
const readerResult = (extra = {}) => ({
  jobs: [],
  completedTaskIds: [],
  failedTasks: [],
  pendingTasks: [],
  unsupportedTaskIds: [],
  scans: [],
  ...extra,
});
function discoveryFixture({ plan = [task()], workspace = {}, discover, provider } = {}) {
  let saved = {
    resume: { redactedPreview: "Synthetic" },
    preferences: { singaporeResidency: "citizen" },
    searchPlan: plan,
    jobs: [],
    ...workspace,
  };
  const control = { cancelled: false };
  const store = {
    runExclusive: async (_id, callback) => callback(),
    loadWorkspace: async () => structuredClone(saved),
    updateWorkspace: async (_id, callback) => {
      saved = await callback(structuredClone(saved));
      return structuredClone(saved);
    },
  };
  const run = createDiscovery({
    store,
    sourceSessionController: {
      list: async () => [],
      discover: discover ?? (async () => readerResult()),
    },
    localModel: provider,
    normalizeJobs: (jobs) => jobs,
  });
  return { control, run: (options = {}) => run("test", { control, ...options }), get: () => saved };
}

test("R1 pending readers never started do not become searched, even with inherited limits", async () => {
  for (const code of [
    "sign_in_required",
    "cancelled",
    "scroll_limit",
    "pagination_unavailable",
    "pagination_loop",
  ]) {
    const a = task(),
      b = task("Nurse");
    const fixture = discoveryFixture({
      plan: [a, b],
      discover: async () =>
        readerResult({
          failedTasks: [{ taskId: a.id, code: "sign_in_required" }],
          pendingTasks: [{ taskId: b.id, sourceId: b.sourceId, code }],
        }),
    });
    const result = await fixture.run();
    assert.equal(result.roleSearchHistory.nurse.lastSearchedAt, undefined, code);
    assert.equal(updateReminder(result).count, 2);
  }
});

test("R2 AI cancellation survives both callback and scan-only fallback", async () => {
  for (const callback of [false, true]) {
    const t = task("Data Analyst", "sg-mcf");
    let fixture;
    fixture = discoveryFixture({
      plan: [t],
      provider: {
        status: async () => ({ state: "ready" }),
        discover: async (_input, options) => {
          fixture.control.cancelled = true;
          if (callback)
            await options.onTaskDone(t, { jobs: [vacancy(t)], pagesRead: 1, outcome: "cancelled" });
          return {
            jobs: [],
            completedTaskIds: [],
            scans: [{ taskId: t.id, pagesRead: 1, stopReason: "cancelled" }],
          };
        },
      },
    });
    const result = await fixture.run();
    assert.equal(result.roleSearchHistory["data analyst"].lastSearchedAt, undefined);
    assert.equal(result.roleSearchHistory["data analyst"].lastOutcome, "cancelled");
  }
});

test("R2 real Ollama and screening providers report paused tasks as cancelled", async () => {
  const t = task("Data Analyst", "sg-mcf");
  for (const mode of ["ollama", "screening", "screening-known"]) {
    let stopped = false;
    const search = {
      sourceId: t.sourceId,
      name: "Fake",
      search: async () => {
        stopped = true;
        return {
          listings: [
            {
              ...vacancy(t),
              description: "SQL",
              skills: [],
              categories: [],
              employmentTypes: [],
              positionLevels: [],
              minimumYearsExperience: null,
            },
          ],
        };
      },
    };
    let ledger = {};
    const provider =
      mode === "ollama"
        ? createOllamaProvider({
            model: "fake",
            client: {
              listModels: async () => [{ name: "fake", capabilities: ["tools"] }],
              chat: async () => {
                throw new Error("paused");
              },
            },
            searchTools: [search],
          })
        : createScreeningProvider({
            id: "fake",
            name: "Fake",
            getClient: async () => ({
              model: "fake",
              complete: async () => {
                throw new Error("paused");
              },
            }),
            checkStatus: async () => ({ installed: true, authenticated: true }),
            searchTools: [search],
            budget: createAiBudget({
              repository: {
                load: async () => ledger,
                save: async (value) => {
                  ledger = value;
                },
              },
            }),
          });
    const callbacks = [];
    const result = await provider.discover(
      {
        plan: [t],
        redactedResume: "SQL",
        knownJobs:
          mode === "screening-known"
            ? [{ ...vacancy(t), selectedBy: "fake:fake", matchReasons: ["SQL"] }]
            : [],
      },
      {
        shouldStop: () => stopped,
        onTaskDone: async (_task, progress) => callbacks.push(progress),
      },
    );
    assert.equal(result.scans[0]?.stopReason, "cancelled", `${mode}: ${JSON.stringify(result)}`);
    for (const progress of callbacks) assert.equal(progress.outcome, "cancelled", mode);
    if (mode !== "screening") assert.equal(callbacks.length, 1, mode);
    if (mode === "screening-known") assert.equal(callbacks[0].jobs.length, 1);
    assert.deepEqual(result.completedTaskIds, []);
  }
});

test("R3 partial jobs from blocked, broken and paused searches never refresh dates", () => {
  for (const outcome of [
    "sign_in_required",
    "challenge_required",
    "cancelled",
    "page_read_failed",
    "page_incomplete",
    "pagination_loop",
  ]) {
    const w = { jobs: [vacancy()] };
    recordRoleSearch(w, task(), { outcome: "last_page", at: at(10), jobCount: 1 });
    recordRoleSearch(w, task(), { outcome, at: at(0), jobCount: 3 });
    const h = w.roleSearchHistory["data analyst"];
    assert.equal(h.lastSearchedAt, at(10), outcome);
    assert.equal(h.tasks[task().id].lastSearchedAt, at(10));
    assert.equal(h.sources[task().sourceId].lastSearchedAt, at(10));
    assert.equal(h.sources[task().sourceId].jobCount, 3);
    assert.equal(h.jobCount, 1);
    const fresh = {};
    recordRoleSearch(fresh, task(), { outcome, jobCount: 3 });
    assert.equal(fresh.roleSearchHistory["data analyst"].firstSearchedAt, undefined);
  }
});

test("R1 R3 real reader limits and confirmed empty results still count as searched", async () => {
  for (const stopReason of ["last_page", "page_limit", "scroll_limit"]) {
    const t = task();
    const fixture = discoveryFixture({
      discover: async () =>
        readerResult({
          scans: [{ taskId: t.id, pagesRead: 1, stopReason }],
          ...(stopReason === "last_page"
            ? { completedTaskIds: [t.id] }
            : { pendingTasks: [{ taskId: t.id, code: stopReason }] }),
        }),
    });
    const result = await fixture.run();
    assert.ok(result.roleSearchHistory["data analyst"].lastSearchedAt, stopReason);
    assert.equal(result.roleSearchHistory["data analyst"].lastOutcome, stopReason);
  }
});

test("R4 resumed reader tails never refresh dates with or without terminal callbacks", async () => {
  const t = task();
  for (const callback of [false, true]) {
    const f = discoveryFixture({
      workspace: {
        sourceCheckpoints: {
          [t.id]: {
            searchUrl: t.searchUrl,
            complete: false,
            nextUrl: `${t.searchUrl}&page=5`,
            pagesRead: 4,
          },
        },
      },
      discover: async ([received], options) => {
        assert.equal(received.resumeUrl, `${t.searchUrl}&page=5`);
        if (callback) await options.onProgress(received, { jobs: [vacancy(t)], scan: fullScan });
        return readerResult({
          jobs: [vacancy(t)],
          completedTaskIds: [t.id],
          scans: [{ taskId: t.id, ...fullScan }],
        });
      },
    });
    const result = await f.run();
    assert.equal(result.roleSearchHistory["data analyst"].lastSearchedAt, undefined);
  }
});

test("R7 same-batch sightings defeat absence in either task order", async () => {
  for (const reverse of [false, true]) {
    const a = task(),
      b = task("Business Analyst");
    const job = {
      ...vacancy(a),
      sourceTaskIds: [a.id, b.id],
      foundWith: { [a.id]: a.searchUrl, [b.id]: b.searchUrl },
    };
    const ordered = reverse ? [b, a] : [a, b];
    const f = discoveryFixture({
      plan: ordered,
      workspace: {
        jobs: [job],
        searchQueue: { executeIds: ordered.map((t) => t.id), queuedIds: [] },
      },
      discover: async (tasks, options) => {
        for (const t of tasks)
          await options.onProgress(t, {
            jobs: t.id === a.id ? [{ ...job, lastSeenAt: at(0) }] : [],
            scan: fullScan,
          });
        return readerResult({
          jobs: [{ ...job, lastSeenAt: at(0) }],
          completedTaskIds: tasks.map((t) => t.id),
        });
      },
    });
    const result = await f.run();
    assert.equal(jobAvailability(result.jobs[0], Date.now() + 16 * day), null);
    assert.equal(result.jobs[0].lastAbsentFromFullScanAt, undefined);
  }
});

test("R8 absence requires the original search URL and never trusts legacy evidence", () => {
  const t = task();
  for (const foundWith of [undefined, { [t.id]: "https://example.test/different" }]) {
    const w = { jobs: [{ ...vacancy(t), foundWith }] };
    recordFullScanAbsence(w, t, [], fullScan, { at: at(1) });
    assert.equal(jobAvailability(w.jobs[0], now), null);
  }
  assert.equal(jobAvailability({ ...vacancy(t), lastAbsentFromFullScanAt: at(1) }, now), null);
  const w = { jobs: [vacancy(t)] };
  recordFullScanAbsence(w, t, [], fullScan, { at: at(1) });
  assert.equal(jobAvailability(w.jobs[0], now), "possibly_removed");
});

test("R8 changed-query checkpoints restart and discovery preserves search provenance on merge", async () => {
  const t = task();
  const other = task("Other");
  const f = discoveryFixture({
    workspace: {
      jobs: [vacancy(other)],
      sourceCheckpoints: {
        [t.id]: {
          searchUrl: "https://example.test/old",
          nextUrl: "https://example.test/old?page=5",
          pagesRead: 4,
          complete: false,
        },
      },
    },
    discover: async ([received], options) => {
      assert.equal(received.resumeUrl, undefined);
      const job = vacancy(t);
      delete job.foundWith;
      await options.onProgress(received, { jobs: [job], scan: fullScan });
      return readerResult({ jobs: [job], completedTaskIds: [t.id] });
    },
  });
  const result = await f.run();
  assert.equal(result.sourceCheckpoints[t.id].searchUrl, t.searchUrl);
  assert.equal(result.sourceCheckpoints[t.id].pagesRead, 1);
  assert.deepEqual(result.jobs[0].foundWith, { [other.id]: other.searchUrl, [t.id]: t.searchUrl });
  const merged = deduplicateJobs([vacancy(other), vacancy(t)])[0];
  assert.equal(merged.foundWith[other.id], other.searchUrl);
});

test("R12 saved eighteen-role plans execute at most twelve distinct roles", async () => {
  const plan = Array.from({ length: 18 }, (_, i) => task(`Role ${i}`));
  const ran = [];
  const f = discoveryFixture({
    plan,
    workspace: { searchQueue: { executeIds: plan.map((t) => t.id), queuedIds: [], total: 18 } },
    discover: async (tasks) => {
      ran.push(...tasks.map((t) => t.roleTitle));
      return readerResult({ completedTaskIds: tasks.map((t) => t.id) });
    },
  });
  const result = await f.run();
  assert.equal(new Set(ran).size, 12);
  assert.equal(result.searchQueue.total, 0);
  assert.match(result.searchPlanNotice, /first 12.*前 12/u);
});

const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
function appFunction(name) {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  return app.slice(
    app.slice(start - 6, start) === "async " ? start - 6 : start,
    app.indexOf("\n}", start) + 2,
  );
}
test("R9 unavailable toggle keeps status counts equal to the displayed list", () => {
  let listener,
    listed = [],
    count = 0;
  const checkbox = {
    checked: false,
    addEventListener: (_event, callback) => {
      listener = callback;
    },
  };
  const jobs = [{ ...vacancy(), availability: "expired" }];
  vm.runInNewContext(
    app.slice(
      app.indexOf('byId("show-unavailable").addEventListener'),
      app.indexOf('byId("criteria-form").addEventListener("change", () => renderUpdates())'),
    ),
    {
      byId: () => checkbox,
      renderJobs: () => {
        listed = jobs.filter((j) => visibleJob(j, { showUnavailable: checkbox.checked }));
      },
      renderNav: () => {
        count = jobs.filter((j) => visibleJob(j, { showUnavailable: checkbox.checked })).length;
      },
    },
  );
  for (const checked of [true, false]) {
    checkbox.checked = checked;
    listener();
    assert.equal(count, listed.length);
  }
});

test("R11 searched checked cards are refreshable and omitted from keep", async () => {
  const inputs = Array.from({ length: 12 }, (_, i) => ({
    value: `Role ${i}`,
    checked: true,
    closest: () => ({ classList: { remove() {}, add() {} }, append() {} }),
  }));
  const elements = new Map();
  const element = () => ({ querySelector: element, setAttribute() {}, classList: { toggle() {} } });
  const context = {
    workspace: {
      resume: { redactedPreview: "Synthetic" },
      roleSuggestions: inputs.map((i) => ({ title: i.value })),
      roleSearchHistory: Object.fromEntries(
        inputs.map((i) => [i.value.toLowerCase(), { title: i.value }]),
      ),
    },
    document: {
      querySelectorAll: (selector) => (selector.includes("suggestedRoles") ? inputs : []),
    },
    byId: (id) => {
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id);
    },
    roleKey: (title) => title.trim().toLowerCase(),
    roleRequest: null,
    toast() {},
    renderRoleSuggestions() {},
    h() {},
    API: "/test",
    requests: [],
    request: async (_url, options) => {
      context.requests.push(JSON.parse(options.body));
      return { roleSuggestions: [], roleSuggestionInfo: {} };
    },
  };
  // Include shared suggestion helpers, if the page defines them.
  const helpers = ["searchedRoleKeys", "refreshableRoleInputs"]
    .filter((name) => app.includes(`function ${name}(`))
    .map(appFunction)
    .join("\n");
  vm.runInNewContext(
    `${helpers}\n${appFunction("updateRoleButtons")}\n${appFunction("requestRoleSuggestions")}\nupdateRoleButtons();`,
    context,
  );
  assert.equal(elements.get("suggest-roles").hidden, false);
  await vm.runInNewContext("requestRoleSuggestions(true)", context);
  assert.equal(context.requests.length, 1);
  assert.equal(context.requests[0].keep.length, 0);
  context.workspace = {
    resume: { redactedPreview: "Synthetic" },
    roleSuggestions: inputs.map((input) => ({ title: input.value })),
    roleSearchHistory: { "role 0": { title: "Role 0" } },
  };
  vm.runInNewContext("updateRoleButtons()", context);
  assert.equal(elements.get("refresh-roles").disabled, false);
  await vm.runInNewContext("requestRoleSuggestions(true)", context);
  assert.deepEqual(
    context.requests[1].keep,
    inputs.slice(1).map((input) => input.value),
  );
});

test("R5 R10 normal search blocks a stale update plan after new roles are confirmed", async () => {
  const notices = [],
    views = [];
  const context = {
    workspace: {
      searchMode: "search",
      resume: { redactedPreview: "Synthetic" },
      approvedRoles: ["New Role"],
      profile: { roleTitles: ["Old Role"] },
      searchPlan: [task("Old Role")],
    },
    scanRunning: false,
    updatePreparing: false,
    sourceCatalog: [],
    byId: () => ({}),
    selected: () => [],
    sameSet: (a = [], b = []) => a.length === b.length && a.every((value) => b.includes(value)),
    toast: (text) => notices.push(text),
    go: (view) => views.push(view),
  };
  vm.runInNewContext(`${appFunction("planStale")}\n${appFunction("startSearch")}`, context);
  await vm.runInNewContext("startSearch()", context);
  assert.deepEqual(views, ["sources"]);
  assert.match(notices[0], /重新生成搜索路线/u);
});

test("R6 R13 update validation rejects missing work types and per-market sources in Chinese", async () => {
  const base = {
    markets: ["SG"],
    roleTitles: ["Data Analyst"],
    employmentTypes: ["internship"],
    selectedSourceIds: ["sg-linkedin"],
  };
  for (const [criteria, message] of [
    [{ ...base, employmentTypes: [] }, /工作类型/u],
    [{ ...base, markets: ["SG", "CN"] }, /中国大陆|每个目标地区/u],
  ]) {
    let serverError;
    assert.throws(
      () => buildSearchPlan(criteria),
      (error) => {
        serverError = error.message;
        return / \/ .*\p{Script=Han}/u.test(error.message);
      },
    );
    const toasts = [];
    const context = {
      scanRunning: false,
      updatePreparing: false,
      workspace: { resume: { redactedPreview: "Synthetic" } },
      currentUpdateCriteria: () => criteria,
      sourceCatalog: [{ id: "sg-linkedin", market: "SG" }],
      residency: () => "citizen",
      toast: (text) => toasts.push(text),
      renderUpdates() {},
      request: async () => {
        throw new Error("must not request invalid criteria");
      },
      CJK: /[㐀-鿿]/u,
    };
    const helpers = app.includes("function updateCriteriaError(")
      ? appFunction("updateCriteriaError")
      : "";
    vm.runInNewContext(`${helpers}\n${appFunction("zh")}\n${appFunction("startSearch")}`, context);
    await vm.runInNewContext("startSearch({updating:true})", context);
    assert.match(toasts[0], message);
    const localized = vm.runInNewContext(`zh(${JSON.stringify(serverError)})`, context);
    assert.match(localized, message);
    assert.doesNotMatch(localized, /At least|non-empty/);
  }
});
