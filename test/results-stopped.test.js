import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createDiscovery } from "../src/discovery.js";
import { createElectronSourceSessionController } from "../src/desktop/source-sessions.js";
import { createLinkedInAdapter } from "../src/sources/adapters/linkedin.js";
import { createPortalAdapter } from "../src/sources/adapters/portal.js";
import { SourceAdapterError } from "../src/sources/adapters/contract.js";
import { getSourceById } from "../src/sources/catalog.js";
import { recordRoleSearch } from "../src/domain/search-history.js";

const sourceId = "sg-linkedin";
const oldDate = "2026-11-01T00:00:00.000Z";
const task = (n) => ({
  id: `task-${n}`,
  sourceId,
  roleTitle: `Role ${Math.floor(n / 2)}`,
  searchUrl: `https://www.linkedin.com/jobs/search/?keywords=role${n}`,
});
const checkpoint = (t, pagesRead = 20, stopReason = "page_limit") => ({
  searchUrl: t.searchUrl,
  pagesRead,
  uniqueJobs: pagesRead ? 500 : 0,
  nextUrl: pagesRead ? `${t.searchUrl}&start=500` : t.searchUrl,
  complete: false,
  stopReason,
});
const capability = (authentication = "signed_in", reason = "job_results_not_ready") => ({
  authentication,
  extraction: "unknown",
  reason,
});
const unreadable = (t, authentication = "signed_in", code = "job_results_not_ready") => ({
  jobs: [],
  scan: {
    pagesRead: 0,
    uniqueJobs: 0,
    complete: false,
    nextUrl: t.resumeUrl ?? t.searchUrl,
    stopReason: code,
  },
  capability: capability(authentication, code),
});
const ready = (t) => ({
  jobs: [
    {
      id: t.id,
      title: t.roleTitle,
      company: "Example",
      url: `https://www.linkedin.com/jobs/view/${t.id}`,
      sourceTaskId: t.id,
    },
  ],
  scan: { pagesRead: 1, uniqueJobs: 1, complete: true, nextUrl: null, stopReason: "last_page" },
  capability: { authentication: "signed_in", extraction: "ready", reason: null },
});

// The real session scheduler runs against fake windows and a fake reader; no Electron or sites.
function sessionFixture(read) {
  let records = {};
  class FakeWindow {
    constructor() {
      this.webContents = {
        on() {},
        setWindowOpenHandler() {},
        getURL: () => "https://www.linkedin.com/jobs/",
      };
    }
    on() {}
    async loadURL() {}
    isDestroyed() {
      return false;
    }
    destroy() {}
  }
  const controller = createElectronSourceSessionController({
    BrowserWindow: FakeWindow,
    session: { fromPartition: () => ({}) },
    shell: { openExternal: async () => {} },
    metadataRepository: {
      load: async () => records,
      save: async (next) => {
        records = next;
      },
    },
    adapterRegistry: { get: () => ({ id: "fake", discover: read }) },
  });
  return controller;
}

function discoveryFixture(plan, controller, extra = {}) {
  let saved = {
    resume: { redactedPreview: "Synthetic candidate" },
    preferences: {},
    jobs: [],
    searchPlan: plan,
    searchQueue: { executeIds: plan.map((t) => t.id), queuedIds: [], limit: 40 },
    ...extra,
  };
  const store = {
    runExclusive: async (_id, fn) => fn(),
    loadWorkspace: async () => structuredClone(saved),
    updateWorkspace: async (_id, fn) => {
      saved = await fn(structuredClone(saved));
      return structuredClone(saved);
    },
  };
  const discover = createDiscovery({
    store,
    sourceSessionController: controller,
    normalizeJobs: (jobs) => jobs,
  });
  return {
    run: (options = {}) => discover("synthetic", { control: { cancelled: false }, ...options }),
  };
}

test("legacy 24-task block recovers untouched searches first and finishes unavailable continuations", async () => {
  const plan = Array.from({ length: 24 }, (_, n) => task(n));
  const calls = [];
  const controller = sessionFixture(async ({ task: t, onProgress }) => {
    calls.push(t);
    const result = t.resumeUrl?.includes("start=500") ? unreadable(t) : ready(t);
    await onProgress(result);
    if (!result.scan.pagesRead)
      throw new SourceAdapterError(result.scan.stopReason, "unreadable", result);
    return result;
  });
  const oldJobs = ready(plan[0]).jobs;
  const history = { jobs: oldJobs };
  recordRoleSearch(history, plan[0], {
    jobs: oldJobs,
    jobCount: 500,
    outcome: "page_limit",
    at: oldDate,
  });
  const fixture = discoveryFixture(plan, controller, {
    jobs: oldJobs,
    roleSearchHistory: history.roleSearchHistory,
    sourceCheckpoints: Object.fromEntries(
      plan.map((t, n) => [t.id, checkpoint(t, n < 18 ? 20 : 0, "job_results_not_ready")]),
    ),
    searchContinuation: { blockedSourceIds: [sourceId], blockedTaskIds: plan.map((t) => t.id) },
  });
  try {
    const result = await fixture.run();
    assert.deepEqual(
      calls.slice(0, 6).map((t) => t.id),
      plan.slice(18).map((t) => t.id),
    );
    assert.equal(calls.length, 24);
    assert.equal(result.jobs.length, 7);
    assert.equal(result.lastSourceAdapterRun.failedTasks.length, 0);
    assert.deepEqual(result.searchContinuation.blockedSourceIds, []);
    assert.deepEqual(result.searchContinuation.blockedTaskIds, []);
    assert.equal(result.searchQueue.total, 0);
    const stopped = result.sourceCheckpoints[plan[0].id];
    assert.equal(stopped.stopReason, "results_stopped");
    assert.equal(stopped.nextUrl, null);
    assert.equal(stopped.pagesRead, 20);
    assert.equal(stopped.complete, false);
    assert.equal(result.roleSearchHistory["role 0"].lastSearchedAt, oldDate);
    assert.equal(result.roleSearchHistory["role 0"].tasks[plan[0].id].lastSearchedAt, oldDate);
    assert.equal(result.roleSearchHistory["role 0"].tasks[plan[0].id].outcome, "results_stopped");
    assert.ok(result.roleSearchHistory["role 0"].lastAttemptAt > oldDate);
  } finally {
    controller.shutdown();
  }
});

test("an unfinished first page remains blocked and queued on retry", async () => {
  const first = task(0);
  let received;
  const controller = sessionFixture(async ({ task: t, onProgress }) => {
    received = t;
    const result = unreadable(t);
    await onProgress(result);
    return result;
  });
  try {
    const result = await discoveryFixture([first], controller, {
      sourceCheckpoints: {
        [first.id]: {
          ...checkpoint(first, 1, "page_incomplete"),
          lastPageIncomplete: true,
          nextUrl: first.searchUrl,
        },
      },
    }).run();
    assert.equal(received.previousPagesRead, 0);
    assert.equal(result.sourceCheckpoints[first.id].stopReason, "job_results_not_ready");
    assert.deepEqual(result.searchContinuation.blockedSourceIds, [sourceId]);
    assert.ok(result.searchQueue.executeIds.includes(first.id));
  } finally {
    controller.shutdown();
  }
});

for (const mode of ["returned", "thrown"]) {
  test(`a resume URL pointing to the first page cannot finish as results_stopped (${mode})`, async () => {
    const first = { ...task(0), resumeUrl: task(0).searchUrl, previousPagesRead: 1 };
    const controller = sessionFixture(async ({ task: t }) => {
      const result = unreadable(t);
      if (mode === "thrown")
        throw new SourceAdapterError("job_results_not_ready", "unreadable", result);
      return result;
    });
    try {
      const result = await controller.discover([first, task(1)]);
      assert.deepEqual(result.completedTaskIds, []);
      assert.equal(
        (mode === "thrown" ? result.failedTasks : result.pendingTasks)[0].code,
        "job_results_not_ready",
      );
      assert.equal(result.pendingTasks.at(-1).code, "not_started");
    } finally {
      controller.shutdown();
    }
  });

  for (const [authentication, expected] of [
    ["signed_out", "sign_in_required"],
    ["challenge", "challenge_required"],
  ]) {
    test(`controller reports ${expected} for unreadable results (${mode})`, async () => {
      const controller = sessionFixture(async ({ task: t }) => {
        const result = unreadable(t, authentication);
        if (mode === "thrown")
          throw new SourceAdapterError("job_results_not_ready", "unreadable", result);
        return result;
      });
      try {
        const result = await controller.discover([task(0), task(1)]);
        assert.equal(
          (mode === "thrown" ? result.failedTasks : result.pendingTasks)[0].code,
          expected,
        );
        assert.equal(result.pendingTasks.at(-1).code, "not_started");
      } finally {
        controller.shutdown();
      }
    });
  }
}

for (const nextUrl of [null, `${task(1).searchUrl}&start=500`]) {
  for (const stoppedBy of ["source", "user"]) {
    test(`an unstarted results_stopped task preserves its marker and restarts at page one (${nextUrl}, ${stoppedBy})`, async () => {
      const plan = [task(0), task(1)];
      let firstRun = true;
      const calls = [];
      const control = { cancelled: false };
      const controller = sessionFixture(async ({ task: t, onProgress }) => {
        calls.push(t);
        const result = firstRun && stoppedBy === "source" ? unreadable(t) : ready(t);
        await onProgress(result);
        if (firstRun && stoppedBy === "user") control.cancelled = true;
        return result;
      });
      const fixture = discoveryFixture(plan, controller, {
        sourceCheckpoints: {
          [plan[1].id]: { ...checkpoint(plan[1], 20, "results_stopped"), nextUrl },
        },
      });
      try {
        const paused = await fixture.run({ control });
        assert.equal(paused.sourceCheckpoints[plan[1].id].stopReason, "results_stopped");
        assert.ok(!calls.some((t) => t.id === plan[1].id));
        firstRun = false;
        await fixture.run();
        const restarted = calls.find((t) => t.id === plan[1].id);
        assert.ok(restarted);
        assert.equal(restarted.previousPagesRead, 0);
        assert.equal(restarted.resumeUrl, undefined);
      } finally {
        controller.shutdown();
      }
    });
  }
}

test("fresh unreadable search blocks only the source; unstarted checkpoints retain their own progress", async () => {
  const plan = [task(0), task(1), task(2), task(3)];
  const calls = [];
  const controller = sessionFixture(async ({ task: t, onProgress }) => {
    calls.push(t.id);
    const result = unreadable(t);
    await onProgress(result);
    throw new SourceAdapterError("job_results_not_ready", "unreadable", result);
  });
  const prior = checkpoint(plan[2]);
  const oldQuery = { ...checkpoint(plan[3]), searchUrl: `${plan[3].searchUrl}&old-query=1` };
  const fixture = discoveryFixture(plan, controller, {
    sourceCheckpoints: { [plan[2].id]: prior, [plan[3].id]: oldQuery },
  });
  try {
    const result = await fixture.run();
    assert.deepEqual(calls, [plan[0].id]);
    assert.deepEqual(result.searchContinuation.blockedTaskIds, [plan[0].id]);
    assert.equal(result.searchContinuation.blockedSourceReasons[sourceId], "job_results_not_ready");
    assert.equal(result.sourceCheckpoints[plan[1].id].stopReason, "not_started");
    assert.deepEqual(result.sourceCheckpoints[plan[2].id], { ...prior, stopReason: "not_started" });
    assert.deepEqual(result.sourceCheckpoints[plan[3].id], {
      ...oldQuery,
      stopReason: "not_started",
    });
    assert.ok(result.lastSourceAdapterRun.pendingTasks.every((t) => t.code === "not_started"));
    await fixture.run({ automatic: true });
    assert.deepEqual(calls, [plan[0].id]);
  } finally {
    controller.shutdown();
  }
});

for (const mode of ["returned", "thrown"]) {
  test(`only signed-in zero-page continuations become results_stopped (${mode})`, async () => {
    for (const [authentication, code, pagesRead, previousPagesRead, terminal] of [
      ["signed_in", "job_results_not_ready", 0, 20, true],
      ["signed_out", "job_results_not_ready", 0, 20, false],
      ["challenge", "job_results_not_ready", 0, 20, false],
      ["unknown", "job_results_not_ready", 0, 20, false],
      ["signed_in", "job_results_not_ready", 0, 0, false],
      ["signed_in", "job_results_not_ready", 1, 20, false],
      ["signed_in", "page_read_failed", 0, 20, false],
    ]) {
      const first = { ...task(0), resumeUrl: `${task(0).searchUrl}&start=500`, previousPagesRead };
      const calls = [];
      const controller = sessionFixture(async ({ task: t }) => {
        calls.push(t.id);
        if (t.id !== first.id) return ready(t);
        const result = unreadable(t, authentication, code);
        result.scan.pagesRead = pagesRead;
        if (mode === "thrown") throw new SourceAdapterError(code, "unreadable", result);
        return result;
      });
      try {
        const result = await controller.discover([first, task(1)]);
        assert.equal(calls.length, terminal ? 2 : 1);
        if (terminal) {
          assert.equal(result.scans[0].stopReason, "results_stopped");
          assert.equal(result.scans[0].complete, false);
          assert.equal(result.failedTasks.length, 0);
          assert.deepEqual(result.completedTaskIds, [first.id, task(1).id]);
        } else assert.equal(result.pendingTasks.at(-1).code, "not_started");
      } finally {
        controller.shutdown();
      }
    }
  });
}

test("saved and newly recorded queues put untouched searches before page and scroll continuations", async () => {
  const plan = Array.from({ length: 42 }, (_, n) => ({ ...task(n), roleTitle: "Analyst" }));
  const calls = [];
  const controller = {
    discover: async (tasks, { onProgress }) => {
      calls.push(...tasks.map((t) => t.id));
      const pendingTasks = [],
        scans = [];
      for (const t of tasks) {
        const scan = { ...checkpoint(t, 1, "page_limit"), nextUrl: `${t.searchUrl}&start=25` };
        await onProgress(t, { jobs: [], scan });
        pendingTasks.push({ taskId: t.id, sourceId, code: "page_limit" });
        scans.push({ taskId: t.id, ...scan });
      }
      return {
        jobs: [],
        completedTaskIds: [],
        failedTasks: [],
        unsupportedTaskIds: [],
        pendingTasks,
        scans,
      };
    },
  };
  const saved = discoveryFixture(plan, controller, {
    sourceCheckpoints: {
      [plan[0].id]: checkpoint(plan[0]),
      [plan[1].id]: checkpoint(plan[1], 1, "scroll_limit"),
    },
  });
  await saved.run();
  assert.equal(calls[0], "task-2");
  assert.ok(!calls.includes("task-0"));
  calls.length = 0;
  const fresh = discoveryFixture(plan, controller);
  const result = await fresh.run();
  assert.deepEqual(result.searchQueue.executeIds.slice(0, 2), ["task-40", "task-41"]);
});

for (const code of ["sign_in_required", "challenge_required", "authentication_unknown"]) {
  test(`automatic continuation clears ${code} task blocks after readable login`, async () => {
    const plan = [task(0), task(1)];
    let calls = [];
    const controller = {
      list: async () => [
        { sourceId, authentication: "signed_in", extraction: "ready", lastFailure: null },
      ],
      discover: async (tasks) => {
        calls = tasks.map((t) => t.id);
        return { jobs: [], completedTaskIds: calls, failedTasks: [], unsupportedTaskIds: [] };
      },
    };
    const result = await discoveryFixture(plan, controller, {
      sourceCheckpoints: {
        [plan[0].id]: checkpoint(plan[0], 0, code),
        [plan[1].id]: checkpoint(plan[1], 0, "not_started"),
      },
      searchContinuation: {
        blockedSourceIds: [sourceId],
        blockedSourceReasons: { [sourceId]: code },
        blockedTaskIds: [plan[0].id],
      },
    }).run({ automatic: true, resumeSource: sourceId });
    assert.deepEqual(
      calls,
      plan.map((t) => t.id),
    );
    assert.deepEqual(result.searchContinuation.blockedSourceIds, []);
    assert.deepEqual(result.searchContinuation.blockedTaskIds, []);
    assert.deepEqual(result.searchContinuation.blockedSourceReasons, {});
  });
}

test("signed-in empty LinkedIn and portal errors explain missing results without requesting login", async () => {
  for (const [adapter, id, snapshot] of [
    [
      createLinkedInAdapter({ pause: async () => {} }),
      sourceId,
      { url: task(0).searchUrl, markers: { authenticated: 1, searchSurface: 1 }, cards: [] },
    ],
    [
      createPortalAdapter("sg-jobstreet", { pause: async () => {} }),
      "sg-jobstreet",
      { authenticated: true, cards: [] },
    ],
  ]) {
    await assert.rejects(
      adapter.discover({
        source: getSourceById(id),
        task: { ...task(0), sourceId: id },
        driver: {
          navigate: async () => {},
          waitForReady: async () => {},
          snapshot: async () => snapshot,
        },
      }),
      (error) => {
        assert.equal(error.code, "job_results_not_ready");
        assert.equal(error.details.capability.authentication, "signed_in");
        assert.equal(error.details.scan.pagesRead, 0);
        assert.match(error.message, /已登录.*(?:结果|职位)/u);
        assert.doesNotMatch(error.message, /sign in to|请.*登录|需要登录/iu);
        return true;
      },
    );
  }
});

const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
function appFunction(name) {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  return app.slice(start, app.indexOf("\n}", start) + 2);
}
function appContext(workspace, connections = []) {
  const elements = new Map();
  const context = {
    workspace,
    sourceConnections: connections,
    sourceName: () => "LinkedIn",
    sourceNames: (ids) => ids,
    planStale: () => false,
    renderAiScreening() {},
    zh: (s) => s.split(" / ").at(-1),
    byId: (id) => {
      if (!elements.has(id)) elements.set(id, {});
      return elements.get(id);
    },
  };
  const labels = app.slice(
    app.indexOf("const STOP_REASONS ="),
    app.indexOf("\n};", app.indexOf("const STOP_REASONS =")) + 3,
  );
  vm.runInNewContext(
    `${labels}\n${appFunction("renderSearchDiagnostics")}\nrenderSearchDiagnostics();`,
    context,
  );
  return context.byId("search-diagnostics");
}

// `fresh` is what the server reports when the wait reloads the connections; by default the
// cached list is already current.
async function loginWaitSources(current, connections = [], fresh = connections) {
  const start = app.indexOf("waitForAccess: async (current) => {");
  const end = app.indexOf("\n      maxBatches:", start);
  const callback = app
    .slice(start + "waitForAccess: ".length, end)
    .trim()
    .replace(/,$/u, "");
  let waited = [];
  const sandbox = {
    sourceConnections: connections,
    loadSourceConnections: async () => {
      sandbox.sourceConnections = fresh;
    },
    loginRetried: new Set(),
    scanPauseRequested: false,
    waitForReadableSource: async ({ sourceIds }) => {
      waited = Array.from(sourceIds);
      return false;
    },
  };
  const wait = vm.runInNewContext(`(${callback})`, sandbox);
  await wait(current);
  return waited;
}

test("auto-continue judges sign-in from freshly loaded connections, not the cached list", async () => {
  const current = {
    searchPlan: [task(0)],
    sourceCheckpoints: { [task(0).id]: checkpoint(task(0), 0, "job_results_not_ready") },
    searchContinuation: {
      blockedSourceIds: [sourceId],
      blockedSourceReasons: { [sourceId]: "job_results_not_ready" },
      blockedTaskIds: [task(0).id],
    },
  };
  const signedIn = [{ sourceId, authentication: "signed_in" }];
  const signedOut = [{ sourceId, authentication: "signed_out" }];
  assert.deepEqual(await loginWaitSources(current, signedOut, signedIn), []);
  assert.deepEqual(await loginWaitSources(current, signedIn, signedOut), [sourceId]);
});

test("auto-continue uses the current source block instead of an old login checkpoint", async () => {
  const current = {
    searchPlan: [task(0), task(1)],
    sourceCheckpoints: {
      [task(0).id]: checkpoint(task(0), 20, "sign_in_required"),
      [task(1).id]: checkpoint(task(1), 0, "job_results_not_ready"),
    },
    searchContinuation: {
      blockedSourceIds: [sourceId],
      blockedSourceReasons: { [sourceId]: "job_results_not_ready" },
      blockedTaskIds: [task(1).id],
    },
  };
  assert.deepEqual(
    await loginWaitSources(current, [{ sourceId, authentication: "signed_in" }]),
    [],
  );
  current.searchContinuation.blockedSourceReasons = {};
  current.searchContinuation.blockedTaskIds = [task(0).id];
  assert.deepEqual(await loginWaitSources(current), []);
  for (const code of ["sign_in_required", "challenge_required", "authentication_unknown"]) {
    current.searchContinuation.blockedSourceReasons = { [sourceId]: code };
    current.searchContinuation.blockedTaskIds = [];
    current.sourceCheckpoints = {};
    assert.deepEqual(await loginWaitSources(current), [sourceId]);
  }
});

test("legacy auto-continue only uses checkpoints of blocked tasks", async () => {
  const current = {
    searchPlan: [task(0), task(1)],
    sourceCheckpoints: {
      [task(0).id]: checkpoint(task(0), 20, "sign_in_required"),
      [task(1).id]: checkpoint(task(1), 0, "job_results_not_ready"),
    },
    searchContinuation: { blockedSourceIds: [sourceId], blockedTaskIds: [task(1).id] },
  };
  assert.deepEqual(await loginWaitSources(current), []);
  current.searchContinuation.blockedTaskIds = [task(0).id];
  assert.deepEqual(await loginWaitSources(current), [sourceId]);
});

for (const authentication of ["signed_out", "challenge"]) {
  test(`current ${authentication} connection overrides missing-result reasons in diagnostics and auto-continue`, async () => {
    const current = {
      searchPlan: [task(0)],
      sourceCheckpoints: { [task(0).id]: checkpoint(task(0), 0, "job_results_not_ready") },
      searchContinuation: {
        blockedSourceIds: [sourceId],
        blockedSourceReasons: { [sourceId]: "job_results_not_ready" },
        blockedTaskIds: [task(0).id],
      },
    };
    const connections = [{ sourceId, authentication }];
    const box = appContext(current, connections);
    assert.match(box.textContent, /需登录或完成验证/u);
    assert.doesNotMatch(box.textContent, /暂未显示搜索结果/u);
    assert.deepEqual(await loginWaitSources(current, connections), [sourceId]);
  });
}

test("legacy diagnostics ignore completed tasks and normal terminal checkpoint reasons", () => {
  for (const reason of [
    "last_page",
    "results_stopped",
    "finished",
    "cancelled",
    "not_started",
    "page_limit",
    "scroll_limit",
    "running",
  ]) {
    const current = {
      searchPlan: [task(0), task(1)],
      sourceCheckpoints: {
        [task(0).id]: { ...checkpoint(task(0), 1, "last_page"), complete: true },
        [task(1).id]: checkpoint(task(1), 1, reason),
      },
      searchContinuation: { blockedSourceIds: [sourceId], blockedTaskIds: [task(1).id] },
    };
    assert.match(appContext(current).textContent, /暂时无法搜索/u, reason);
    current.sourceCheckpoints[task(1).id].stopReason = "job_results_not_ready";
    assert.match(appContext(current).textContent, /暂未显示搜索结果/u);
    current.searchContinuation.blockedTaskIds = [];
    assert.match(appContext(current).textContent, /暂时无法搜索/u);
  }
});

test("paused diagnostics use labels or matching Chinese messages and never expose internal codes", () => {
  for (const code of [
    "page_load_timeout",
    "ERR_TIMED_OUT",
    "page_read_failed",
    "adapter_failed",
    "region_filter_not_applied",
    "pagination_not_advanced",
    "resume_limit",
  ]) {
    const current = {
      searchContinuation: {
        blockedSourceIds: [sourceId],
        blockedSourceReasons: { [sourceId]: code },
      },
    };
    assert.match(appContext(current).textContent, /暂时无法搜索/u);
    assert.ok(!appContext(current).textContent.includes(code));
    current.lastSourceAdapterRun = {
      failedTasks: [
        { sourceId: "other", code, message: "Wrong / 错误来源" },
        { sourceId, code: "other_error", message: "Wrong / 错误原因" },
        { sourceId, code, message: "Reading failed / 页面暂时无法打开" },
      ],
    };
    const fromTask = appContext(current).textContent;
    assert.match(fromTask, /页面暂时无法打开/u);
    assert.doesNotMatch(fromTask, /Reading failed|错误来源|错误原因/u);
    delete current.lastSourceAdapterRun;
    const connections = [
      { sourceId, lastFailure: { code, message: "Reading failed / 页面暂时无法打开" } },
    ];
    assert.match(appContext(current, connections).textContent, /页面暂时无法打开/u);
    connections[0].lastFailure.message = `Read failed: ${code}`;
    assert.match(appContext(current, connections).textContent, /暂时无法搜索/u);
    assert.ok(!appContext(current, connections).textContent.includes(code));
  }
  const labeled = appContext({
    searchContinuation: {
      blockedSourceIds: [sourceId],
      blockedSourceReasons: { [sourceId]: "pagination_loop" },
    },
    lastSourceAdapterRun: {
      failedTasks: [{ sourceId, code: "pagination_loop", message: "Other / 不应采用" }],
    },
  }).textContent;
  assert.match(labeled, /页面重复/u);
  assert.doesNotMatch(labeled, /不应采用|pagination_loop/u);
});

test("diagnostics distinguish legacy signed-in empty pages, authentication and other failures", () => {
  for (const legacy of [false, true]) {
    const workspace = {
      searchPlan: [task(0)],
      sourceCheckpoints: { [task(0).id]: checkpoint(task(0), 20, "job_results_not_ready") },
      searchContinuation: {
        blockedSourceIds: [sourceId],
        ...(legacy ? {} : { blockedSourceReasons: { [sourceId]: "job_results_not_ready" } }),
      },
    };
    const box = appContext(workspace, [
      {
        sourceId,
        authentication: "signed_in",
        lastFailure: {
          code: "job_results_not_ready",
          message: "Sign in to the source window or retry reading",
        },
      },
    ]);
    assert.match(box.textContent, /LinkedIn 已登录.*暂未显示搜索结果/u);
    assert.doesNotMatch(box.textContent, /需要登录|请.*登录/u);
  }
  for (const code of [
    "sign_in_required",
    "challenge_required",
    "authentication_unknown",
    "page_read_failed",
  ]) {
    const box = appContext({
      searchContinuation: {
        blockedSourceIds: [sourceId],
        blockedSourceReasons: { [sourceId]: code },
      },
    });
    if (code === "page_read_failed") assert.doesNotMatch(box.textContent, /需要登录/u);
    else assert.match(box.textContent, /需登录或完成验证/u);
  }
});

test("source badge and saved failure note never repeat legacy login advice for a signed-in empty page", () => {
  const h = (_tag, attrs = {}, ...children) => ({
    ...attrs,
    children,
    append(child) {
      this.children.push(child);
    },
  });
  const context = {
    sourceConnections: [
      {
        sourceId,
        state: "needs_repair",
        authentication: "signed_in",
        extraction: "unknown",
        lastFailure: {
          code: "job_results_not_ready",
          message: "Sign in to the source window or retry reading",
        },
      },
    ],
    h,
    zh: (s) => s,
    actionButton: (text) => ({ text }),
    sourceConnectionLabel: () => "需要登录",
    connectSource() {},
  };
  const box = vm.runInNewContext(
    `${appFunction("createSourceConnection")}\ncreateSourceConnection({ id: "sg-linkedin" });`,
    context,
  );
  const rendered = JSON.stringify(box);
  assert.match(rendered, /已登录.*网站暂未显示职位/u);
  assert.doesNotMatch(rendered, /Sign in|请.*登录|需要登录|"text":"登录"/u);
});

test("an unreadable page after progress blocks this round without contaminating following tasks", async () => {
  const plan = [task(0), task(1)];
  const controller = sessionFixture(async ({ task: t, onProgress }) => {
    const result = unreadable(t);
    result.scan.pagesRead = 7;
    result.jobs = ready(t).jobs;
    await onProgress(result);
    return result;
  });
  try {
    const result = await discoveryFixture(plan, controller).run();
    assert.equal(result.jobs.length, 1);
    assert.equal(result.sourceCheckpoints[plan[0].id].stopReason, "job_results_not_ready");
    assert.equal(result.sourceCheckpoints[plan[0].id].pagesRead, 7);
    assert.equal(result.sourceCheckpoints[plan[1].id].stopReason, "not_started");
    assert.deepEqual(result.searchContinuation.blockedTaskIds, [plan[0].id]);
    assert.equal(result.searchContinuation.blockedSourceReasons[sourceId], "job_results_not_ready");
    assert.equal(result.searchQueue.executeIds[0], plan[1].id);
  } finally {
    controller.shutdown();
  }
});
