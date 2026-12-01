import { createServer } from "node:http";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  assessJobPresentation,
  buildSearchPlan,
  deduplicateJobs,
  jobIdentity,
} from "./domain/jobs.js";
import { jobTypeView } from "./domain/job-type-view.js";
import { buildShortlist, jobPlace } from "./domain/shortlist.js";
import { namedRoles } from "./domain/title-match.js";
import { postedAgeDays, statedStart } from "./domain/job-timing.js";
import { ruleVerdict, SCREENING_RULES } from "./ai/rules.js";
import { decodeCsvBytes, jobsToCsv } from "./domain/csv.js";
import { jobsToXlsx } from "./domain/xlsx.js";
import { exportDisposition } from "./domain/export-filename.js";
import { readJobsXlsx, mergeXlsxJobs } from "./domain/xlsx-import.js";
import { inferJobMarket } from "./domain/job-market.js";
import { localCalendarDate } from "./domain/job-timing.js";
import { auditRowsToCsv, importJobsWithAudit } from "./domain/import-audit.js";
import { createSerial } from "../public/serial.js";
import {
  SOURCES,
  autoIntakePlan,
  inSource,
  intakeBlocked,
  searchSites,
  sourceJobs,
} from "./apply/intake.js";
import {
  changeCompanyPreference,
  hasCareerPreferences,
  normalizeCareerPreferences,
  rolePreferencesChanged,
} from "./domain/profile.js";
import {
  chineseTitlesFrom,
  mergeRoleSuggestions,
  MAX_SHOWN_ROLES,
  MAX_APPROVED_ROLES,
  normalizeApprovedRoles,
  normalizeRoleTitle,
  refreshRoleSuggestions,
  suggestRoles,
} from "./domain/roles.js";
import { roleChangeSummary, searchedRoles, selectUpdateRoles } from "./domain/search-history.js";
import { evaluateTimeline } from "./domain/timeline.js";
import { buildSourceQueue } from "./sources/queue.js";
import { createDiscovery } from "./discovery.js";
import { upsertCompanyWatchlist } from "./companies/watchlist.js";
import { SOURCE_CATALOG } from "./sources/catalog.js";
import { createUnavailableSourceSessionController, getLoginSource } from "./sources/connections.js";
import { createOllamaProvider } from "./providers/ollama.js";
import { createAiManager } from "./ai/manager.js";
import { launchOllama } from "./providers/local/launch.js";
import { validateProviderContract } from "./providers/provider.js";
import { redactResume } from "./domain/privacy.js";
import { extractResume } from "./resume/extract.js";
import { ALLOWED_JOB_STATUSES, WorkspaceStore } from "./store/workspace-store.js";
import { createJsonFileRepository } from "./store/json-file.js";
import { createUnavailableApplyController, routeApply } from "./apply/controller.js";
import { createDemoApplyController, demoAppResponse } from "./apply/demo.js";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.dirname(MODULE_DIR);
const PUBLIC_ROOT = path.join(PROJECT_ROOT, "public");
const BODY_LIMIT = 10 * 1024 * 1024;

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(body);
}

function hasSessionCookie(request, accessToken) {
  if (!accessToken) return true;
  const rawCookie = request.headers.cookie ?? "";
  const value = rawCookie
    .split(";")
    .map((part) => part.trim().split("="))
    .find(([name]) => name === "career_radar_session")?.[1];
  if (!value) return false;
  let supplied;
  try {
    supplied = Buffer.from(decodeURIComponent(value));
  } catch {
    return false;
  }
  const expected = Buffer.from(accessToken);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw new RangeError("Request body is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(request) {
  const body = await readBody(request);
  try {
    return body.length ? JSON.parse(body.toString("utf8")) : {};
  } catch {
    throw new TypeError("Request body must be valid JSON");
  }
}

// Only plain on/off values are accepted: applyHelper (申请助手) and autoApply (自动填写申请, on
// the search page). A save may name one of them; the other keeps its value.
const FEATURE_KEYS = ["applyHelper", "autoApply"];
function parseFeatures(body, current = {}) {
  const keys = body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body) : [];
  if (
    !keys.length ||
    keys.some((key) => !FEATURE_KEYS.includes(key) || typeof body[key] !== "boolean")
  )
    throw new TypeError("Invalid features / 实验功能设置无效");
  return featureView({ ...current, ...body });
}
// autoApply is written only while on, so files and answers from before it stay as they were.
function featureView(value) {
  return {
    applyHelper: value?.applyHelper === true,
    ...(value?.autoApply === true ? { autoApply: true } : {}),
  };
}

function workspaceIdFrom(pathname) {
  return pathname.split("/")[3];
}

function importFilename(raw, fallback) {
  let name = String(Array.isArray(raw) ? raw[0] : raw || fallback);
  try {
    name = decodeURIComponent(name);
  } catch {}
  return path.basename(name);
}

function normalizeImportedJobs(
  jobs,
  preferences = {},
  searchPlan = [],
  approvedRoles = [],
  profile = {},
) {
  if (!Array.isArray(jobs)) throw new TypeError("jobs must be an array");
  preferences ??= {};
  searchPlan ??= [];
  approvedRoles ??= [];
  profile ??= {};
  const now = new Date().toISOString();
  const normalized = jobs.map((job) => {
    if (!job || typeof job.title !== "string" || typeof job.company !== "string") {
      throw new TypeError("Each job needs a title and company");
    }
    const status = job.status ?? "new";
    if (!ALLOWED_JOB_STATUSES.includes(status)) {
      throw new TypeError(`Unsupported job status: ${status}`);
    }
    const task = searchPlan.find(
      (entry) => entry.id === job.sourceTaskId || (job.sourceTaskIds ?? []).includes(entry.id),
    );
    const roles = approvedRoles.length ? approvedRoles : profile.roleTitles;
    const presentation = assessJobPresentation(job, { approvedRoles: roles, task });
    return {
      ...job,
      market: inferJobMarket(job, searchPlan),
      id: typeof job.id === "string" ? job.id : randomUUID(),
      status,
      verification: job.verification ?? "ai_unverified",
      importedAt: job.importedAt ?? now,
      firstSeenAt: job.firstSeenAt ?? now,
      lastSeenAt: job.lastSeenAt ?? now,
      ...(job.postedText ? { postedTextAt: job.postedTextAt ?? job.lastSeenAt ?? now } : {}),
      timeline: evaluateTimeline(job, preferences),
      ...presentation,
      ruledOut: ruleVerdict(job, SCREENING_RULES),
    };
  });
  return buildShortlist(normalized, { approvedRoles, preferences, searchPlan, profile, now }).jobs;
}

// The saved jobs an imported table names (each table row merged into one saved job), for
// 导入表格 on the 申请 page.
function importedIds(jobs, keys) {
  return jobs.filter((job) => keys.has(jobIdentity(job))).map((job) => job.id);
}

const ROW_FIELDS = { title: "职位名称", company: "公司", url: "链接" };
function unusableCsvRows({ auditRows = [], noLinkRows = [] }) {
  const rows = [
    ...auditRows
      .filter((row) => row.action === "quarantined")
      .map((row) => ({
        row: row.rowNumber,
        missing: row.reasonCode === "missing_core_identity" ? ROW_FIELDS[row.field] : null,
      })),
    ...noLinkRows.map((row) => ({ row, missing: "链接" })),
  ];
  return rows.sort((a, b) => a.row - b.row);
}

function withJobReviews(workspace) {
  const searchPlan = workspace.searchPlan ?? [];
  const now = new Date().toISOString();
  const approvedRoles = workspace.approvedRoles?.length
    ? workspace.approvedRoles
    : workspace.profile?.roleTitles;
  const reviewed = (workspace.jobs ?? []).map((job) => {
    const task = searchPlan.find(
      (entry) => entry.id === job.sourceTaskId || (job.sourceTaskIds ?? []).includes(entry.id),
    );
    const { type, basis } = jobTypeView(job, searchPlan);
    return {
      ...job,
      ...assessJobPresentation(job, { approvedRoles, task }),
      displayType: type,
      typeBasis: basis,
      ruledOut: ruleVerdict(job, SCREENING_RULES),
      shortlistEvidence: {
        roles: namedRoles(
          job.title,
          approvedRoles?.length ? approvedRoles : [task?.roleTitle].filter(Boolean),
        ).map(({ role }) => role.title ?? role),
        ageDays: postedAgeDays(job, now),
        start: statedStart(job.title),
        place: jobPlace(job, searchPlan),
      },
    };
  });
  const { jobs, summary } = buildShortlist(reviewed, { ...workspace, searchPlan, now });
  return {
    ...workspace,
    jobs,
    shortlistSummary: { ...summary, roleChange: roleChangeSummary(workspace) },
  };
}

function exportTimestamp() {
  const date = new Date();
  return `${localCalendarDate(date)}T${[date.getHours(), date.getMinutes(), date.getSeconds()].map((n) => String(n).padStart(2, "0")).join("-")}-${String(date.getMilliseconds()).padStart(3, "0")}`;
}

function laterTimestamp(left, right) {
  if (!left) return right;
  if (!right) return left;
  return Date.parse(right) > Date.parse(left) ? right : left;
}

async function serveStatic(pathname, response) {
  const requested = pathname === "/" ? "index.html" : pathname.slice(1);
  if (!/^[a-zA-Z0-9._/-]+$/u.test(requested) || requested.includes("..")) {
    return false;
  }
  const filename = path.join(PUBLIC_ROOT, requested);
  try {
    const info = await stat(filename);
    if (!info.isFile()) return false;
    const extension = path.extname(filename);
    const type =
      extension === ".html"
        ? "text/html; charset=utf-8"
        : extension === ".css"
          ? "text/css; charset=utf-8"
          : extension === ".js"
            ? "text/javascript; charset=utf-8"
            : "application/octet-stream";
    const body = await readFile(filename);
    response.writeHead(200, {
      "content-type": type,
      "content-length": body.length,
      "x-content-type-options": "nosniff",
    });
    response.end(body);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

export function createCareerRadarServer({
  dataRoot = process.env.CAREER_RADAR_DATA_DIR ?? path.join(PROJECT_ROOT, ".career-radar-data"),
  accessToken,
  // The local model offered among the AI connections. Without any AI connection, source
  // readers and the job ledger work as usual and AI tasks wait in the queue.
  localModelProvider = createOllamaProvider({ startServer: () => launchOllama() }),
  // Seals API keys before they are saved; without it keys stay in memory only.
  aiCipher = null,
  // A deployment can leave out signing in with a ChatGPT or Claude plan.
  allowPlanCli = true,
  // The source searches AI screening reads from; undefined uses the built-in ones.
  searchTools,
  sourceSessionController = createUnavailableSourceSessionController(),
  applyController = createUnavailableApplyController(),
  applyDemo = process.env.CAREER_RADAR_APPLY_DEMO === "1",
  // Told when an application-helper wallet pauses, so the desktop can show a notification.
  onWalletPaused = null,
} = {}) {
  if (applyDemo) {
    const controller = createDemoApplyController();
    return createServer(async (request, response) => {
      try {
        if (!hasSessionCookie(request, accessToken))
          return sendJson(response, 401, { error: "Local session authorization required" });
        const pathname = new URL(request.url, "http://127.0.0.1").pathname;
        // The demo exists to show the application helper, so it is always on there.
        if (pathname === "/api/features") return sendJson(response, 200, { applyHelper: true });
        if (pathname.startsWith("/api/apply/"))
          return sendJson(
            response,
            200,
            (await routeApply({
              method: request.method,
              pathname,
              readJson: () => readJson(request),
              controller,
            })) ?? { ok: false, message: "未找到接口" },
          );
        if (pathname.startsWith("/api/"))
          return sendJson(response, 200, demoAppResponse(pathname, request.method));
        if (request.method === "GET" && (await serveStatic(pathname, response))) return;
        sendJson(response, 404, { error: "未找到页面" });
      } catch {
        sendJson(response, 400, { error: "演示操作未完成，请重新打开预览" });
      }
    });
  }
  const store = new WorkspaceStore({ root: dataRoot });
  const activeDiscovery = new Map();
  const ai = createAiManager({
    dataRoot,
    ollama: localModelProvider ? validateProviderContract(localModelProvider) : null,
    cipher: aiCipher,
    allowPlanCli,
    searchTools,
    onWalletPaused,
  });
  const localModel = ai.provider;
  applyController.bind?.({ store, localModel });
  // Experimental features the person turns on, kept apart from the career details, which are
  // replaced whole on every save. The application helper is off until they turn it on.
  const featureFile = createJsonFileRepository(path.join(dataRoot, "features.json"));
  let features = null;
  // A damaged settings file reads as everything off, and the next save replaces it.
  // Read once: callers that arrive together share the one read.
  let featuresLoading = null;
  async function currentFeatures() {
    if (features) return features;
    featuresLoading ??= (async () => {
      let saved = {};
      try {
        saved = await featureFile.load();
      } catch (error) {
        console.error("Reading features.json failed:", error?.message ?? error);
      }
      features ??= featureView(saved);
      return features;
    })();
    return featuresLoading;
  }
  // ---- Jobs into the application list (agent-notes/prd-apply-sources.zh.md) ----
  async function intakeInputs(workspaceId = "default") {
    const workspace = withJobReviews(await store.loadWorkspace(workspaceId));
    const state = await applyController.state();
    return {
      workspace,
      state,
      options: {
        applications: state?.applications ?? [],
        workspaceId,
        preferences: workspace.preferences ?? {},
      },
    };
  }
  async function sourceCounts(workspaceId = "default") {
    const { workspace, options } = await intakeInputs(workspaceId);
    return Object.fromEntries(
      SOURCES.map((source) => [source, sourceJobs(workspace.jobs, source, options).length]),
    );
  }
  // 全部加入 for 投递清单 or 已收藏, or the jobs an imported table named (source "import" with
  // ids). The intake rules apply; jobs the person removed before come back only with readd,
  // and are otherwise named in removedBefore so the page can ask.
  async function addFromSource(
    { source, ids: picked, readd = false } = {},
    workspaceId = "default",
  ) {
    if (![...SOURCES, "import"].includes(source))
      throw new TypeError("Unknown source / 未知的职位来源");
    const { workspace, options } = await intakeInputs(workspaceId);
    let jobs;
    if (source === "import") {
      const wanted = new Set(Array.isArray(picked) ? picked : []);
      jobs = workspace.jobs.filter((job) => wanted.has(job.id));
    } else {
      jobs = workspace.jobs.filter((job) => inSource(job, source));
      if (source === "shortlist")
        jobs.sort((a, b) => (a.shortlist?.rank ?? Infinity) - (b.shortlist?.rank ?? Infinity));
    }
    const mine = options.applications.filter((app) => app.workspaceId === workspaceId);
    const active = new Set(mine.filter((app) => app.state !== "withdrawn").map((app) => app.jobId));
    const removed = new Set(
      mine.filter((app) => app.state === "withdrawn").map((app) => app.jobId),
    );
    const blocked = {};
    const ids = [];
    const removedBefore = [];
    for (const job of jobs) {
      if (active.has(job.id)) continue;
      const why = intakeBlocked(job, options.preferences);
      if (why) {
        blocked[why] = (blocked[why] ?? 0) + 1;
        continue;
      }
      if (removed.has(job.id) && !readd) removedBefore.push(job.id);
      else ids.push(job.id);
    }
    let result = { ok: true, added: 0, skipped: 0 };
    if (ids.length) {
      result = await applyController.queue({
        ids,
        workspaceId,
        origin: source,
        readd,
        skipInvalid: true,
      });
      if ((await currentFeatures()).autoApply) await applyController.autoRun?.();
    }
    return { ...result, blocked, removedBefore };
  }
  // "自动填写申请": after a search, when the switch is turned on, and at start-up. Never throws:
  // a failure leaves the list as it was, and the next search tries again.
  const autoSyncs = createSerial();
  function syncAutoApply(workspaceId = "default", { resume = false } = {}) {
    return autoSyncs(async () => {
      const current = await currentFeatures();
      if (!current.applyHelper || !current.autoApply) return;
      const { workspace, state, options } = await intakeInputs(workspaceId);
      if (!state?.resume) return;
      const { add, drop } = autoIntakePlan({ jobs: workspace.jobs, ...options });
      if (drop.length) await applyController.drop?.(drop);
      if (add.length)
        await applyController.queue({
          ids: add,
          workspaceId,
          origin: "shortlist",
          auto: true,
          skipInvalid: true,
        });
      await applyController.autoRun?.({ resume });
    }).catch((error) =>
      console.error("Automatic application intake failed:", error?.message ?? error),
    );
  }
  void syncAutoApply();
  // The AI connection's state. A local model that is installed but not running is started
  // first, as a search does.
  async function aiReadyStatus() {
    let status = await localModel.status();
    if (status.state === "missing" && (await localModel.ensureRunning?.()))
      status = await localModel.status();
    return status;
  }
  const runDiscovery = createDiscovery({
    store,
    sourceSessionController,
    localModel,
    normalizeJobs: normalizeImportedJobs,
  });

  const handleRequest = async (request, response) => {
    try {
      const url = new URL(request.url, "http://127.0.0.1");
      const { pathname } = url;

      if (!hasSessionCookie(request, accessToken)) {
        return sendJson(response, 401, { error: "Local session authorization required" });
      }

      if (pathname === "/api/features" && request.method === "GET") {
        return sendJson(response, 200, await currentFeatures());
      }
      if (pathname === "/api/features" && request.method === "PUT") {
        const before = await currentFeatures();
        const next = parseFeatures(await readJson(request), before);
        await featureFile.save(next);
        features = next;
        const autoBefore = before.applyHelper && before.autoApply;
        const autoNow = next.applyHelper && next.autoApply;
        // Turned on: the person's go-ahead, so filling starts even after an earlier 暂停.
        if (autoNow && !autoBefore) void syncAutoApply("default", { resume: true });
        // Turning the helper off, or 自动填写申请 off, stops filling after the current page; the
        // answers and applications stay on disk. This is not the person's 暂停 (held across
        // restarts), so turning either back on starts again.
        if ((before.applyHelper && !next.applyHelper) || (autoBefore && !autoNow)) {
          try {
            await applyController.pause?.({ byPerson: false });
          } catch (error) {
            console.error("Pausing the application helper failed:", error?.message ?? error);
          }
        }
        return sendJson(response, 200, next);
      }

      if (pathname.startsWith("/api/apply/")) {
        if (!(await currentFeatures()).applyHelper)
          return sendJson(response, 409, {
            ok: false,
            code: "apply_disabled",
            message:
              "申请助手未开启，可在「简历」页底部的「实验功能」中开启 / The application helper is off.",
          });
        // 从搜索结果添加: how many jobs each source would add, and 全部加入 for one source.
        if (request.method === "GET" && pathname === "/api/apply/sources")
          return sendJson(response, 200, await sourceCounts());
        if (request.method === "POST" && pathname === "/api/apply/add")
          return sendJson(response, 200, await addFromSource(await readJson(request)));
        const result = await routeApply({
          method: request.method,
          pathname,
          readJson: () => readJson(request),
          controller: applyController,
        });
        return sendJson(
          response,
          result === null ? 404 : 200,
          result ?? { error: "Not found / 未找到接口" },
        );
      }

      if (request.method === "GET" && pathname === "/api/health") {
        return sendJson(response, 200, { ok: true, service: "career-radar" });
      }
      if (request.method === "GET" && pathname === "/api/ai") {
        return sendJson(response, 200, await ai.view());
      }
      if (request.method === "PUT" && pathname === "/api/ai/settings") {
        const view = await ai.update(await readJson(request));
        // Applications stopped for the model go on when the model choice changed.
        Promise.resolve()
          .then(() => applyController.aiChanged?.())
          .catch(() => {});
        return sendJson(response, 200, view);
      }
      if (request.method === "POST" && pathname === "/api/ai/test") {
        return sendJson(response, 200, await ai.test());
      }
      if (request.method === "POST" && pathname === "/api/ai/stop") {
        return sendJson(response, 200, await ai.stop());
      }
      if (request.method === "POST" && pathname === "/api/ai/resume") {
        return sendJson(response, 200, await ai.resume());
      }
      // The application helper's usage ring, its floor and ceiling settings, and the pause
      // banner's buttons.
      if (request.method === "GET" && pathname === "/api/ai/wallet-status") {
        return sendJson(response, 200, await ai.walletStatus());
      }
      if (request.method === "GET" && pathname === "/api/ai/tiers") {
        return sendJson(response, 200, await ai.tiersView());
      }
      if (request.method === "PUT" && pathname === "/api/ai/tiers") {
        const view = await ai.updateTiers(await readJson(request));
        Promise.resolve()
          .then(() => applyController.aiChanged?.())
          .catch(() => {});
        return sendJson(response, 200, view);
      }
      const walletResume = /^\/api\/ai\/wallets\/([A-Za-z0-9:%-]{1,80})\/resume$/u.exec(pathname);
      if (request.method === "POST" && walletResume) {
        const body = await readJson(request);
        const view = await ai.resumeWallet(decodeURIComponent(walletResume[1]), {
          mode: body?.mode,
        });
        // Applications paused for this wallet go on.
        Promise.resolve()
          .then(() => applyController.aiChanged?.())
          .catch(() => {});
        return sendJson(response, 200, view);
      }
      if (request.method === "GET" && pathname === "/api/local-model") {
        let status = await localModel.status();
        // The interface asks for this when it opens: start Ollama if it is installed but not
        // running, then start loading the model.
        if (status.state === "missing" && (await localModel.ensureRunning?.()))
          status = await localModel.status();
        if (status.state === "ready") localModel.prepare?.().catch(() => {});
        return sendJson(response, 200, status);
      }
      if (request.method === "GET" && pathname === "/api/sources") {
        return sendJson(
          response,
          200,
          SOURCE_CATALOG.map(({ searchUrl, ...source }) => ({
            ...source,
            exampleUrl: searchUrl("AI Engineer"),
          })),
        );
      }
      if (request.method === "GET" && pathname === "/api/source-connections") {
        return sendJson(response, 200, await sourceSessionController.list());
      }
      const sourceConnectionMatch = pathname.match(
        /^\/api\/source-connections\/([^/]+)(?:\/(connect|confirm|probe|open))?$/u,
      );
      if (sourceConnectionMatch) {
        const [, sourceId, action] = sourceConnectionMatch;
        const source = getLoginSource(sourceId);
        if (request.method === "POST" && action === "connect") {
          return sendJson(response, 200, await sourceSessionController.connect(source));
        }
        if (request.method === "POST" && action === "confirm") {
          return sendJson(response, 200, await sourceSessionController.confirm(source.id));
        }
        if (request.method === "POST" && action === "probe") {
          return sendJson(response, 200, await sourceSessionController.probe(source.id));
        }
        if (request.method === "POST" && action === "open") {
          const body = await readJson(request);
          return sendJson(
            response,
            200,
            await sourceSessionController.open(source, body.url || source.evidenceUrl),
          );
        }
        if (request.method === "DELETE" && !action) {
          return sendJson(response, 200, await sourceSessionController.disconnect(source.id));
        }
      }

      const workspaceMatch = pathname.match(/^\/api\/workspaces\/([^/]+)$/u);
      if (workspaceMatch && request.method === "GET") {
        return sendJson(
          response,
          200,
          withJobReviews(await store.loadWorkspace(workspaceMatch[1])),
        );
      }
      if (workspaceMatch && request.method === "PUT") {
        const body = await readJson(request);
        return sendJson(
          response,
          200,
          withJobReviews(await store.saveWorkspace(workspaceMatch[1], body)),
        );
      }

      if (request.method === "PUT" && /^\/api\/workspaces\/[^/]+\/preferences$/u.test(pathname)) {
        const workspaceId = workspaceIdFrom(pathname);
        const workspace = await store.loadWorkspace(workspaceId);
        const preferences = normalizeCareerPreferences(await readJson(request), {
          previous: workspace.preferences,
        });
        if (
          workspace.roleSuggestionInfo &&
          rolePreferencesChanged(workspace.preferences, preferences)
        )
          workspace.roleSuggestionInfo.stale = true;
        workspace.preferences = preferences;
        return sendJson(
          response,
          200,
          withJobReviews(await store.saveWorkspace(workspaceId, workspace)),
        );
      }

      if (
        request.method === "POST" &&
        /^\/api\/workspaces\/[^/]+\/company-preference$/u.test(pathname)
      ) {
        const workspaceId = workspaceIdFrom(pathname);
        const body = await readJson(request);
        const workspace = await store.updateWorkspace(workspaceId, (current) => {
          current.preferences = changeCompanyPreference(current.preferences, body);
          return current;
        });
        return sendJson(response, 200, withJobReviews(workspace));
      }

      if (request.method === "POST" && /^\/api\/workspaces\/[^/]+\/companies$/u.test(pathname)) {
        const workspaceId = workspaceIdFrom(pathname);
        const workspace = await store.loadWorkspace(workspaceId);
        workspace.companyWatchlist = upsertCompanyWatchlist(
          workspace.companyWatchlist ?? [],
          await readJson(request),
        );
        return sendJson(
          response,
          200,
          withJobReviews(await store.saveWorkspace(workspaceId, workspace)),
        );
      }

      if (request.method === "GET" && /^\/api\/workspaces\/[^/]+\/companies$/u.test(pathname)) {
        const workspace = await store.loadWorkspace(workspaceIdFrom(pathname));
        return sendJson(response, 200, workspace.companyWatchlist ?? []);
      }

      const companyMatch = pathname.match(/^\/api\/workspaces\/([^/]+)\/companies\/([^/]+)$/u);
      if (companyMatch && request.method === "PUT") {
        const workspace = await store.loadWorkspace(companyMatch[1]);
        const previous = (workspace.companyWatchlist ?? []).find(
          (company) => company.id === companyMatch[2],
        );
        if (!previous) throw new RangeError("Company not found");
        const remaining = workspace.companyWatchlist.filter(
          (company) => company.id !== companyMatch[2],
        );
        workspace.companyWatchlist = upsertCompanyWatchlist(remaining, {
          ...previous,
          ...(await readJson(request)),
        });
        return sendJson(
          response,
          200,
          withJobReviews(await store.saveWorkspace(companyMatch[1], workspace)),
        );
      }
      if (companyMatch && request.method === "DELETE") {
        const workspace = await store.loadWorkspace(companyMatch[1]);
        const previousLength = (workspace.companyWatchlist ?? []).length;
        workspace.companyWatchlist = (workspace.companyWatchlist ?? []).filter(
          (company) => company.id !== companyMatch[2],
        );
        if (workspace.companyWatchlist.length === previousLength)
          throw new RangeError("Company not found");
        return sendJson(
          response,
          200,
          withJobReviews(await store.saveWorkspace(companyMatch[1], workspace)),
        );
      }

      if (
        request.method === "POST" &&
        /^\/api\/workspaces\/[^/]+\/role-suggestions$/u.test(pathname)
      ) {
        const workspaceId = workspaceIdFrom(pathname);
        const body = await readJson(request);
        const workspace = await store.loadWorkspace(workspaceId);
        const resumeText = workspace.resume?.redactedPreview ?? "";
        const preferences = workspace.preferences ?? {};
        if (!resumeText.trim() && !hasCareerPreferences(preferences))
          throw new TypeError(
            "Upload a resume or save career preferences first / 请先上传简历，或至少保存一项求职补充资料",
          );
        const refreshing = body.refresh === true && !workspace.roleSuggestionInfo?.stale;
        const searched = searchedRoles(workspace).map((entry) => normalizeRoleTitle(entry.title));
        const previous = (workspace.roleSuggestions ?? []).filter(
          (role) => !searched.includes(normalizeRoleTitle(role.title)),
        );
        const priorShown = refreshing
          ? [
              ...new Set(
                [
                  ...(workspace.roleSuggestionInfo?.shown ?? []),
                  ...previous.map((role) => role.title),
                ]
                  .map(normalizeRoleTitle)
                  .filter((title) => title && !searched.includes(title)),
              ),
            ].slice(0, MAX_SHOWN_ROLES)
          : [];
        const shown = [...new Set([...priorShown, ...searched])];
        const excluded = new Set(shown);
        const listed = suggestRoles({
          resumeText,
          preferences,
          postingSupport: body.postingSupport ?? {},
          exclude: shown,
        });
        // With an AI connection ready, the AI names roles from the redacted resume, in any
        // field. The fixed role list fills the remaining places, and is the whole answer when
        // the AI cannot help; the reason is shown.
        let fromAi = null;
        let detail = null;
        if (body.useAi === true || refreshing) {
          try {
            const status = await aiReadyStatus();
            if (status.state !== "ready")
              detail = status.detail ?? "The AI connection is not ready / AI 连接未就绪";
            else if (!status.capabilities?.suggestsRoles)
              detail = "This AI connection cannot suggest roles / 当前 AI 连接不能建议岗位";
            else
              fromAi = await localModel.suggestRoles({
                redactedResume: resumeText,
                preferences,
                alreadySuggested: shown,
              });
          } catch (error) {
            detail = error?.message ?? "AI role suggestion failed / AI 建议岗位失败";
          }
        }
        const candidates = mergeRoleSuggestions(
          (fromAi?.roles ?? []).filter((role) => !excluded.has(normalizeRoleTitle(role.title))),
          listed,
        ).slice(0, Math.max(0, MAX_SHOWN_ROLES - priorShown.length));
        const result = refreshing
          ? refreshRoleSuggestions(previous, candidates, body.keep, shown)
          : { suggestions: candidates, addedCount: candidates.length, exhausted: false };
        workspace.roleSuggestions = result.suggestions;
        workspace.roleSuggestionInfo = {
          by: fromAi ? "ai" : "list",
          model: fromAi?.model ?? null,
          detail,
          at: new Date().toISOString(),
          shown: [
            ...new Set([
              ...shown,
              ...result.suggestions.map((role) => normalizeRoleTitle(role.title)),
            ]),
          ],
          stale: false,
          refreshed: refreshing,
          addedCount: result.addedCount,
          exhausted: result.exhausted,
        };
        return sendJson(
          response,
          200,
          withJobReviews(await store.saveWorkspace(workspaceId, workspace)),
        );
      }

      if (
        request.method === "PUT" &&
        /^\/api\/workspaces\/[^/]+\/approved-roles$/u.test(pathname)
      ) {
        const workspaceId = workspaceIdFrom(pathname);
        const body = await readJson(request);
        const workspace = await store.loadWorkspace(workspaceId);
        const titles = normalizeApprovedRoles(body.titles);
        const previous = new Set((workspace.approvedRoles ?? []).map(normalizeRoleTitle));
        if (
          titles.length !== previous.size ||
          titles.some((title) => !previous.has(normalizeRoleTitle(title)))
        )
          workspace.searchMode = "search";
        workspace.approvedRoles = titles;
        const approved = new Set(
          workspace.approvedRoles.map((title) => title.toLocaleLowerCase("en")),
        );
        workspace.roleSuggestions = (workspace.roleSuggestions ?? []).map((role) => ({
          ...role,
          selected: approved.has(role.title.toLocaleLowerCase("en")),
        }));
        return sendJson(
          response,
          200,
          withJobReviews(await store.saveWorkspace(workspaceId, workspace)),
        );
      }

      if (
        request.method === "PUT" &&
        /^\/api\/workspaces\/[^/]+\/update-settings$/u.test(pathname)
      ) {
        const workspaceId = workspaceIdFrom(pathname);
        const { days } = await readJson(request);
        if (![0, 3, 7].includes(days))
          throw new RangeError(
            "Reminder must be off, 3 or 7 days / 更新提醒只能选择关闭、每 3 天或每 7 天",
          );
        const workspace = await store.loadWorkspace(workspaceId);
        workspace.updateReminderDays = days;
        return sendJson(
          response,
          200,
          withJobReviews(await store.saveWorkspace(workspaceId, workspace)),
        );
      }

      if (
        request.method === "POST" &&
        /^\/api\/workspaces\/[^/]+\/(search-plan|update-plan)$/u.test(pathname)
      ) {
        const workspaceId = workspaceIdFrom(pathname);
        const criteria = await readJson(request);
        const workspace = await store.loadWorkspace(workspaceId);
        const updating = pathname.endsWith("/update-plan");
        const titles = updating ? selectUpdateRoles(workspace) : workspace.approvedRoles;
        if (updating && !titles.length)
          throw new RangeError("No searched roles yet / 还没有已搜过的岗位");
        if (updating && !criteria.selectedSourceIds?.length)
          throw new RangeError("Select at least one source / 请至少选择一个网站");
        workspace.searchPlanNotice =
          (titles ?? criteria.roleTitles ?? []).length > MAX_APPROVED_ROLES
            ? "Only the first 12 roles are used / 每次搜索最多 12 个岗位，已有工作区仅使用前 12 个"
            : null;
        const approvedCriteria = titles?.length
          ? {
              ...criteria,
              roleFamilies: undefined,
              roleTitles: titles.slice(0, MAX_APPROVED_ROLES),
            }
          : criteria;
        if (approvedCriteria.roleTitles)
          approvedCriteria.roleTitles = approvedCriteria.roleTitles.slice(0, MAX_APPROVED_ROLES);
        workspace.searchMode = updating ? "update" : "search";
        workspace.profile = { ...workspace.profile, ...approvedCriteria };
        const roleScores = new Map(
          (workspace.roleSuggestions ?? []).map((role) => [role.title, role.score]),
        );
        const sourceOrder = new Map(
          (approvedCriteria.selectedSourceIds ?? []).map((id, index, values) => [
            id,
            values.length - index,
          ]),
        );
        workspace.searchPlan = buildSearchPlan(approvedCriteria, {
          applicant: workspace.preferences,
          chineseTitles: chineseTitlesFrom([
            ...searchedRoles(workspace),
            ...(workspace.roleSuggestions ?? []),
          ]),
        }).map((entry) => ({
          ...entry,
          roleScore: roleScores.get(entry.roleTitle) ?? 0,
          sourcePriority: sourceOrder.get(entry.sourceId) ?? 0,
          official: entry.sourceType === "government",
        }));
        workspace.searchQueue = buildSourceQueue(workspace.searchPlan);
        if (updating) {
          // An update revisits new results on page one; later batches may resume this new scan.
          for (const task of workspace.searchPlan) {
            if (workspace.sourceCheckpoints) delete workspace.sourceCheckpoints[task.id];
          }
        }
        return sendJson(
          response,
          200,
          withJobReviews(await store.saveWorkspace(workspaceId, workspace)),
        );
      }

      if (request.method === "POST" && /^\/api\/workspaces\/[^/]+\/resume$/u.test(pathname)) {
        const workspaceId = workspaceIdFrom(pathname);
        const filename = request.headers["x-filename"];
        const extracted = await extractResume({
          filename: Array.isArray(filename) ? filename[0] : filename,
          bytes: await readBody(request),
        });
        const redacted = redactResume(extracted.text);
        const workspace = await store.loadWorkspace(workspaceId);
        workspace.resume = {
          originalFilename: extracted.originalFilename,
          kind: extracted.kind,
          byteLength: extracted.byteLength,
          redactedPreview: redacted.text,
          redactionFindings: redacted.findings,
        };
        if (workspace.roleSuggestionInfo) workspace.roleSuggestionInfo.stale = true;
        // Suggestions were written for the previous resume.
        workspace.jobs = (workspace.jobs ?? []).map(({ aiNote, ...job }) => job);
        await store.saveWorkspace(workspaceId, workspace);
        return sendJson(response, 200, workspace.resume);
      }

      if (request.method === "POST" && /^\/api\/workspaces\/[^/]+\/import\.xlsx$/u.test(pathname)) {
        const workspaceId = workspaceIdFrom(pathname);
        const rawFilename = request.headers["x-filename"];
        const filename = importFilename(rawFilename, "previous.xlsx");
        const imported = await readJobsXlsx(await readBody(request));
        const workspace = await store.loadWorkspace(workspaceId);
        const adoptedRoles =
          !workspace.approvedRoles?.length && !workspace.profile?.roleTitles?.length
            ? imported.approvedRoles
            : [];
        if (adoptedRoles.length) workspace.approvedRoles = adoptedRoles;
        const importedKeys = new Set();
        const { jobs, summary, matchedIds } = mergeXlsxJobs(workspace.jobs, imported, (records) => {
          const normalized = normalizeImportedJobs(
            records,
            workspace.preferences,
            workspace.searchPlan,
            workspace.approvedRoles,
            workspace.profile,
          );
          for (const job of normalized) importedKeys.add(jobIdentity(job));
          return normalized;
        });
        workspace.jobs = jobs;
        summary.adoptedRoles = adoptedRoles;
        workspace.importHistory = [
          ...(workspace.importHistory ?? []),
          { filename, importedAt: new Date().toISOString(), ...summary },
        ].slice(-20);
        const saved = await store.saveWorkspace(workspaceId, workspace);
        return sendJson(response, 200, {
          workspace: withJobReviews(saved),
          summary,
          importedJobIds: [
            ...new Set([...matchedIds, ...importedIds(saved.jobs, importedKeys)]),
          ].filter((id) => saved.jobs.some((job) => job.id === id)),
        });
      }

      if (request.method === "POST" && /^\/api\/workspaces\/[^/]+\/import\.csv$/u.test(pathname)) {
        const workspaceId = workspaceIdFrom(pathname);
        const rawFilename = request.headers["x-filename"];
        const filename = importFilename(rawFilename, "previous.csv");
        const importResult = importJobsWithAudit(decodeCsvBytes(await readBody(request)));
        const snapshot = importResult.snapshot;
        const workspace = await store.loadWorkspace(workspaceId);
        const importedJobs = normalizeImportedJobs(
          snapshot.jobs,
          workspace.preferences,
          workspace.searchPlan,
          workspace.approvedRoles,
          workspace.profile,
        );
        const previousCount = workspace.jobs.length;
        workspace.jobs = deduplicateJobs([...workspace.jobs, ...importedJobs]);
        const added = workspace.jobs.length - previousCount;
        const summary = {
          ...importResult.summary,
          added,
          merged: importResult.summary.merged + Math.max(0, importedJobs.length - added),
          total: workspace.jobs.length,
        };
        workspace.latestImportAudit = {
          filename,
          createdAt: new Date().toISOString(),
          rows: importResult.auditRows,
          summary,
        };
        workspace.importHistory = [
          ...(workspace.importHistory ?? []),
          { filename, importedAt: workspace.latestImportAudit.createdAt, ...summary },
        ].slice(-20);
        workspace.lastDiscoveryAt = laterTimestamp(
          workspace.lastDiscoveryAt,
          snapshot.lastDiscoveryAt,
        );
        const saved = await store.saveWorkspace(workspaceId, workspace);
        return sendJson(response, 200, {
          workspace: withJobReviews(saved),
          summary,
          importedJobIds: importedIds(saved.jobs, new Set(importedJobs.map(jobIdentity))),
          // Rows that cannot become an application, by row number, for 导入表格.
          unusableRows: unusableCsvRows(importResult),
        });
      }

      if (request.method === "POST" && /^\/api\/workspaces\/[^/]+\/jobs$/u.test(pathname)) {
        const workspaceId = workspaceIdFrom(pathname);
        const body = await readJson(request);
        const workspace = await store.loadWorkspace(workspaceId);
        workspace.jobs = deduplicateJobs([
          ...workspace.jobs,
          ...normalizeImportedJobs(
            body.jobs,
            workspace.preferences,
            workspace.searchPlan,
            workspace.approvedRoles,
            workspace.profile,
          ),
        ]);
        return sendJson(
          response,
          200,
          withJobReviews(await store.saveWorkspace(workspaceId, workspace)),
        );
      }

      const statusMatch = pathname.match(/^\/api\/workspaces\/([^/]+)\/jobs\/([^/]+)\/status$/u);
      if (request.method === "PATCH" && statusMatch) {
        const body = await readJson(request);
        return sendJson(
          response,
          200,
          withJobReviews(
            await store.updateJobStatus(statusMatch[1], statusMatch[2], body.status, {
              onlyIfNew: body.onlyIfNew === true,
              expected: body.expected,
              restore: body.restore,
            }),
          ),
        );
      }

      // Suggestions after the decision, for the next 12 shortlisted jobs without one for this
      // resume. They are saved as aiNote beside the decision; nothing in screening, ranking or
      // the shortlist reads them, so writing them cannot change which jobs are kept.
      if (request.method === "POST" && /^\/api\/workspaces\/[^/]+\/ai-notes$/u.test(pathname)) {
        const workspaceId = workspaceIdFrom(pathname);
        if (activeDiscovery.has(workspaceId))
          throw new TypeError("Wait for the search to finish / 搜索结束后再写建议");
        const workspace = await store.loadWorkspace(workspaceId);
        const resume = workspace.resume?.redactedPreview;
        if (!resume) throw new RangeError("Upload a resume first / 请先上传简历");
        const resumeHash = createHash("sha256").update(resume).digest("hex");
        const next = withJobReviews(workspace)
          .jobs.filter((job) => job.shortlist?.listed && job.aiNote?.resume !== resumeHash)
          .sort((left, right) => left.shortlist.rank - right.shortlist.rank)
          .slice(0, 12);
        const result = next.length
          ? await ai.writeNotes({
              resume,
              role: (workspace.approvedRoles ?? []).join(", "),
              jobs: next.map(({ id, title, company, description, snippet }) => ({
                id,
                title,
                company,
                description,
                snippet,
              })),
            })
          : { notes: [], failed: 0 };
        // Written under the workspace lock against the latest copy: it may have changed while
        // the workflow ran, and a note for another resume is not saved.
        const written = new Map(result.notes.map((note) => [note.id, note]));
        const at = new Date().toISOString();
        const saved = await store.updateWorkspace(workspaceId, (latest) => {
          const current = latest.resume?.redactedPreview;
          if (!current || createHash("sha256").update(current).digest("hex") !== resumeHash) {
            written.clear();
            return latest;
          }
          latest.jobs = (latest.jobs ?? []).map((job) =>
            written.has(job.id)
              ? {
                  ...job,
                  aiNote: {
                    fit: written.get(job.id).fit,
                    gap: written.get(job.id).gap,
                    at,
                    resume: resumeHash,
                  },
                }
              : job,
          );
          return latest;
        });
        return sendJson(response, 200, {
          workspace: withJobReviews(saved),
          asked: next.length,
          written: written.size,
          failed: result.failed,
        });
      }

      if (request.method === "POST" && /^\/api\/workspaces\/[^/]+\/discover$/u.test(pathname)) {
        const workspaceId = workspaceIdFrom(pathname);
        if (activeDiscovery.has(workspaceId))
          throw new TypeError("A search is already running / 搜索正在进行");
        const control = { cancelled: false };
        activeDiscovery.set(workspaceId, control);
        // Applications on the sites this search reads wait until it ends.
        try {
          applyController.setSearchHosts?.(
            searchSites((await store.loadWorkspace(workspaceId)).searchPlan),
          );
        } catch {
          // Without the plan's sites, applications go on as before.
        }
        try {
          const workspace = await runDiscovery(workspaceId, {
            automatic: url.searchParams.get("automatic") === "1",
            resumeSource: url.searchParams.get("resumeSource"),
            control,
          });
          void syncAutoApply(workspaceId);
          return sendJson(response, 200, withJobReviews(workspace));
        } finally {
          activeDiscovery.delete(workspaceId);
          applyController.setSearchHosts?.([]);
        }
      }

      if (
        request.method === "POST" &&
        /^\/api\/workspaces\/[^/]+\/cancel-search$/u.test(pathname)
      ) {
        const control = activeDiscovery.get(workspaceIdFrom(pathname));
        if (control) control.cancelled = true;
        return sendJson(response, 200, { cancelled: Boolean(control) });
      }

      if (request.method === "GET" && /^\/api\/workspaces\/[^/]+\/export\.xlsx$/u.test(pathname)) {
        const workspace = withJobReviews(await store.loadWorkspace(workspaceIdFrom(pathname)));
        const now = new Date();
        const bytes = await jobsToXlsx(workspace, { now });
        response.writeHead(200, {
          "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "content-disposition": exportDisposition("xlsx", now),
          "x-content-type-options": "nosniff",
        });
        return response.end(bytes);
      }

      if (
        request.method === "GET" &&
        /^\/api\/workspaces\/[^/]+\/import-audit\.csv$/u.test(pathname)
      ) {
        const workspace = await store.loadWorkspace(workspaceIdFrom(pathname));
        if (!workspace.latestImportAudit) throw new RangeError("No import audit is available");
        const csv = auditRowsToCsv(workspace.latestImportAudit.rows);
        response.writeHead(200, {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="career-radar-import-audit-${exportTimestamp()}.csv"`,
          "x-content-type-options": "nosniff",
        });
        return response.end(`\uFEFF${csv}`);
      }

      if (request.method === "GET" && /^\/api\/workspaces\/[^/]+\/export\.csv$/u.test(pathname)) {
        const workspace = await store.loadWorkspace(workspaceIdFrom(pathname));
        const csv = jobsToCsv(workspace.jobs, {
          lastDiscoveryAt: workspace.lastDiscoveryAt,
        });
        response.writeHead(200, {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": exportDisposition("csv"),
          "x-content-type-options": "nosniff",
        });
        return response.end(`\uFEFF${csv}`);
      }

      if (request.method === "GET" && (await serveStatic(pathname, response))) {
        return;
      }
      sendJson(response, 404, { error: "Not found" });
    } catch (error) {
      const status = error instanceof TypeError || error instanceof RangeError ? 400 : 500;
      sendJson(response, status, { error: error.message || "Internal server error" });
    }
  };
  return createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const match = pathname.match(/^\/api\/workspaces\/([^/]+)(?:\/|$)/u);
    const mutation = match && ["POST", "PUT", "PATCH", "DELETE"].includes(request.method);
    // Discovery writes in page-sized transactions. Status and company edits, and suggestions
    // (which wait on the notes workflow first), have their own transaction; other endpoints
    // are serialized as a whole and cannot change the search configuration while a scan is
    // running.
    const independentlyLocked =
      /\/(discover|cancel-search|status|company-preference|ai-notes)$/u.test(pathname);
    if (!mutation || independentlyLocked) return handleRequest(request, response);
    try {
      return await store.runExclusive(match[1], () => {
        if (activeDiscovery.has(match[1]))
          return sendJson(response, 409, {
            error:
              "Pause the search before changing its inputs / 请先暂停搜索再修改输入；投递状态仍可编辑",
          });
        return handleRequest(request, response);
      });
    } catch (error) {
      return sendJson(response, 400, { error: error.message });
    }
  });
}

const isEntrypoint =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) {
  const host = process.env.HOST ?? "127.0.0.1";
  const port = Number.parseInt(process.env.PORT ?? "4317", 10);
  const server = createCareerRadarServer();
  server.listen(port, host, () => {
    process.stdout.write(`Career Radar is running at http://${host}:${port}\n`);
  });
}
