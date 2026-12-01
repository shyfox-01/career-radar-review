import { cardListing } from "./ai/screen.js";
import { AI_SEARCH_SOURCE_IDS } from "./ai/screening-provider.js";
import { assessJobPresentation, canonicalUrl, deduplicateJobs } from "./domain/jobs.js";
import { buildShortlist } from "./domain/shortlist.js";
import { namedRoles, sameFamilySpelling } from "./domain/title-match.js";
import { ruleVerdict, SCREENING_RULES } from "./ai/rules.js";
import { recordRoleSearch } from "./domain/search-history.js";
import { MAX_APPROVED_ROLES, normalizeRoleTitle } from "./domain/roles.js";
import { recordFullScanAbsence } from "./domain/job-freshness.js";
import { mergeScanProgress } from "./sources/checkpoint.js";
import { buildSourceQueue } from "./sources/queue.js";
import { SOURCE_CATALOG, applicantBlock, getSourceById } from "./sources/catalog.js";

const BATCH_LIMIT = 40;
// A source that has left the catalog. Plans saved before then may still hold its tasks;
// they are never run and never queued again.
const RETIRED_SOURCE_ID = "cn-24365";

const SCREENING_COUNTS = [
  "listings",
  "known",
  "ruled",
  "remembered",
  "screened",
  "kept",
  "failed",
  "calls",
  "inputTokens",
  "outputTokens",
  "truncated",
  "droppedCount",
  "unjudged",
  "retried",
  "reasked",
  "notSent",
  "notSentExcluded",
];
const MAX_DROPPED_SAVED = 200;

// Adds one batch's AI screening summary to the summary of the search it belongs to.
function addScreening(previous, next) {
  const sum = {};
  for (const key of SCREENING_COUNTS)
    sum[key] = (Number(previous?.[key]) || 0) + (Number(next[key]) || 0);
  const bySource = structuredClone(previous?.bySource ?? {});
  for (const [site, counts] of Object.entries(next.bySource ?? {})) {
    const total = (bySource[site] ??= { judged: 0, kept: 0 });
    total.judged += counts.judged;
    total.kept += counts.kept;
  }
  const titleFit = {
    judged: (previous?.titleFit?.judged ?? 0) + (next.titleFit?.judged ?? 0),
    dropped: (previous?.titleFit?.dropped ?? 0) + (next.titleFit?.dropped ?? 0),
  };
  return {
    ...sum,
    bySource,
    titleFit,
    alert: qualityAlert(titleFit),
    dropped: [...(previous?.dropped ?? []), ...(next.dropped ?? [])].slice(0, MAX_DROPPED_SAVED),
    selectedBy: next.selectedBy ?? previous?.selectedBy ?? null,
    updatedAt: new Date().toISOString(),
  };
}

// A model can answer every call and still judge badly. When it turns down many listings
// whose title plainly names the role searched for, the person is told to look. In a real
// search a model that had gone wrong dropped a third of such listings; working well, under
// a tenth.
const ALERT_MIN_DROPPED = 5;
const ALERT_SHARE = 0.2;
export function qualityAlert(titleFit) {
  const { judged = 0, dropped = 0 } = titleFit ?? {};
  if (dropped < ALERT_MIN_DROPPED || dropped / judged < ALERT_SHARE) return null;
  return { code: "title_fit_dropped", dropped, judged };
}

function jobsForTask(jobs, taskId) {
  return jobs.filter((job) => job.sourceTaskId === taskId || job.sourceTaskIds?.includes(taskId));
}

function resumedTask(task, prior) {
  return Boolean(
    prior &&
      !prior.complete &&
      (prior.pagesRead > 0 || (prior.nextUrl && prior.nextUrl !== task.searchUrl)),
  );
}

// Saved queues may predate this ordering, including tasks incorrectly marked as blocked.
function unreadTasksFirst(ids, workspace) {
  const laterPage = (id) => {
    const task = workspace.searchPlan.find((entry) => entry.id === id);
    const prior = workspace.sourceCheckpoints?.[id];
    return Number(
      Boolean(
        prior && prior.searchUrl === task?.searchUrl && !prior.complete && prior.pagesRead > 0,
      ),
    );
  };
  return [...ids].sort((a, b) => laterPage(a) - laterPage(b));
}

// A reader's listing the AI turned down stays in the list, marked so the interface can keep
// it collapsed; one it kept gets the AI's notes like a job the AI found itself.
function applyReaderVerdicts(current, verdicts) {
  if (!verdicts?.length) return;
  const byUrl = new Map(verdicts.map((verdict) => [canonicalUrl(verdict.url), verdict]));
  current.jobs = current.jobs.map((job) => {
    const verdict = byUrl.get(canonicalUrl(job.url));
    if (!verdict) return job;
    const next = { ...job, selectedBy: verdict.selectedBy };
    delete next.dropReason;
    delete next.aiHold;
    // Kept, but held for the person to judge, with why.
    if (verdict.keep && verdict.hold) next.aiHold = verdict.hold;
    if (verdict.keep) {
      next.matchReasons = verdict.matchReasons;
      next.missingRequirements = verdict.missingRequirements;
      delete next.aiDropped;
    } else {
      next.aiDropped = true;
      // Set when a fixed rule, not the model, left the job out.
      if (verdict.reason) next.dropReason = verdict.reason;
    }
    return next;
  });
}

// One discovery run for one workspace: pick the batch, read the sources that have a
// reader, give the tasks the AI can search to the AI connection, have it judge what the
// readers read, then record what happened and what is left. Jobs are saved as they
// arrive, so a pause or failure keeps them.
export function createDiscovery({ store, sourceSessionController, localModel, normalizeJobs }) {
  function saveJobs(current, jobs, run) {
    const observed = normalizeJobs(
      jobs,
      current.preferences,
      current.searchPlan,
      current.approvedRoles,
      current.profile,
    ).map((job) => {
      const ids = new Set([job.sourceTaskId, ...(job.sourceTaskIds ?? [])]);
      return {
        ...job,
        foundWith: {
          ...job.foundWith,
          ...Object.fromEntries(
            current.searchPlan
              .filter((task) => ids.has(task.id) && task.searchUrl)
              .map((task) => [task.id, task.searchUrl]),
          ),
        },
      };
    });
    for (const job of observed) run.seenUrls.add(canonicalUrl(job.url));
    current.jobs = deduplicateJobs([...current.jobs, ...observed]);
    // A sighting anywhere in this batch defeats another query's absence, in either order.
    for (const job of current.jobs)
      if (run.seenUrls.has(canonicalUrl(job.url))) {
        delete job.lastAbsentFromFullScanAt;
        delete job.lastAbsentFromFullScanSearch;
      }
  }

  // Which tasks run now. An automatic continuation skips sources and tasks that stopped
  // for a login or a failure, unless the source the user just signed in to is now readable.
  async function selectBatch(workspace, { automatic, resumeSource }) {
    const roleKeys = [
      ...new Set(
        workspace.searchPlan
          .filter((task) => task.roleTitle)
          .map((task) => normalizeRoleTitle(task.roleTitle)),
      ),
    ];
    const allowedRoles = new Set(roleKeys.slice(0, MAX_APPROVED_ROLES));
    const capped = roleKeys.length > MAX_APPROVED_ROLES;
    let queue = workspace.searchQueue ?? buildSourceQueue(workspace.searchPlan);
    const blockedSources = new Set(
      automatic ? (workspace.searchContinuation?.blockedSourceIds ?? []) : [],
    );
    const blockedTasks = new Set(
      automatic ? (workspace.searchContinuation?.blockedTaskIds ?? []) : [],
    );
    const blockedSourceReasons = automatic
      ? { ...workspace.searchContinuation?.blockedSourceReasons }
      : {};
    for (const sourceId of blockedSources) {
      blockedSourceReasons[sourceId] ??=
        workspace.searchPlan
          .filter((task) => task.sourceId === sourceId)
          .map((task) => workspace.sourceCheckpoints?.[task.id]?.stopReason)
          .find(
            (reason) =>
              reason && !["not_started", "page_limit", "scroll_limit", "running"].includes(reason),
          ) ?? "source_blocked";
    }
    if (automatic && resumeSource && blockedSources.has(resumeSource)) {
      const connection = (await sourceSessionController.list()).find(
        (candidate) => candidate.sourceId === resumeSource,
      );
      if (
        connection?.extraction === "ready" &&
        ["signed_in", "not_required"].includes(connection.authentication) &&
        !connection.lastFailure
      ) {
        blockedSources.delete(resumeSource);
        delete blockedSourceReasons[resumeSource];
        for (const task of workspace.searchPlan) {
          const stopReason = workspace.sourceCheckpoints?.[task.id]?.stopReason;
          if (
            task.sourceId === resumeSource &&
            [
              "sign_in_required",
              "challenge_required",
              "authentication_unknown",
              "not_started",
            ].includes(stopReason)
          ) {
            blockedTasks.delete(task.id);
          }
        }
      }
    }
    if (!queue.executeIds.length && !automatic) queue = buildSourceQueue(workspace.searchPlan);
    // A click of Search brings back tasks skipped for an earlier status that now allows them;
    // they go first, as their source would have in a new plan.
    if (!automatic) {
      const queued = new Set([...queue.executeIds, ...queue.queuedIds]);
      const restored = workspace.searchPlan
        .filter(
          (task) =>
            !queued.has(task.id) &&
            workspace.sourceCheckpoints?.[task.id]?.stopReason === "applicant_not_eligible" &&
            !applicantBlock(getSourceById(task.sourceId), workspace.preferences),
        )
        .map((task) => task.id);
      if (restored.length) queue = { ...queue, executeIds: [...restored, ...queue.executeIds] };
    }
    // A task on a source the person cannot apply through leaves the queue here, before any
    // reader or AI call. Plans made before the status was set, or saved directly, still
    // hold such tasks; rebuilding the plan after a change of status brings them back.
    const skippedTasks = [];
    const allRemainingIds = [...queue.executeIds, ...queue.queuedIds].filter((id) => {
      const task = workspace.searchPlan.find((entry) => entry.id === id);
      if (!task || task.sourceId === RETIRED_SOURCE_ID) return false;
      if (task.roleTitle && !allowedRoles.has(normalizeRoleTitle(task.roleTitle))) return false;
      const block = applicantBlock(getSourceById(task.sourceId), workspace.preferences);
      if (block) skippedTasks.push({ taskId: id, sourceId: task.sourceId, ...block });
      return !block;
    });
    const runnableIds = unreadTasksFirst(allRemainingIds, workspace).filter((id) => {
      const task = workspace.searchPlan.find((entry) => entry.id === id);
      return !blockedSources.has(task.sourceId) && !blockedTasks.has(id);
    });
    queue = {
      ...queue,
      executeIds: runnableIds.slice(0, BATCH_LIMIT),
      queuedIds: runnableIds.slice(BATCH_LIMIT),
    };
    const activePlan = queue.executeIds
      .map((id) => workspace.searchPlan.find((entry) => entry.id === id))
      .filter((entry) => entry && entry.sourceId !== RETIRED_SOURCE_ID);
    return {
      queue,
      allRemainingIds,
      activeIds: new Set(queue.executeIds),
      activePlan,
      blockedSources,
      blockedTasks,
      blockedSourceReasons,
      skippedTasks,
      capped,
    };
  }

  // A task that finished last time starts over, keeping its last coverage for comparison;
  // an unfinished one resumes where it stopped.
  function startCheckpoints(current, activePlan, priorCheckpoints) {
    current.sourceCheckpoints ??= {};
    for (const task of activePlan) {
      const prior = priorCheckpoints[task.id];
      current.sourceCheckpoints[task.id] = {
        ...(prior?.complete
          ? {
              previousCoverage: {
                complete: true,
                pagesRead: prior.pagesRead,
                uniqueJobs: prior.uniqueJobs,
              },
            }
          : (prior ?? {})),
        pagesRead: prior?.complete ? 0 : (prior?.pagesRead ?? 0),
        uniqueJobs: prior?.complete ? 0 : (prior?.uniqueJobs ?? 0),
        complete: false,
        nextUrl: prior?.complete ? task.searchUrl : (prior?.nextUrl ?? task.searchUrl),
        stopReason: "running",
        searchUrl: task.searchUrl,
        attemptStartedAt: new Date().toISOString(),
      };
    }
    return current;
  }

  async function readSources(run, activePlan, priorCheckpoints) {
    const readerTasks = activePlan.filter((entry) => {
      const source = SOURCE_CATALOG.find((candidate) => candidate.id === entry.sourceId);
      return Boolean(source?.adapterId);
    });
    const result = { jobs: [], completedTaskIds: [], failedTasks: [], unsupportedTaskIds: [] };
    if (!readerTasks.length) return result;
    try {
      return await sourceSessionController.discover(
        readerTasks.map((task) => ({
          ...task,
          previousPagesRead: priorCheckpoints[task.id]?.complete
            ? 0
            : Math.max(
                0,
                (priorCheckpoints[task.id]?.pagesRead ?? 0) -
                  (priorCheckpoints[task.id]?.lastPageIncomplete ? 1 : 0),
              ),
          resumeUrl: priorCheckpoints[task.id]?.complete
            ? undefined
            : priorCheckpoints[task.id]?.nextUrl,
        })),
        {
          shouldStop: () => run.control.cancelled,
          onProgress: async (task, progress) => {
            run.workspace = await store.updateWorkspace(run.workspaceId, async (current) => {
              saveJobs(current, progress.jobs, run);
              const scan = {
                ...mergeScanProgress(priorCheckpoints[task.id], progress.scan),
                uniqueJobs: jobsForTask(current.jobs, task.id).length,
              };
              current.sourceCheckpoints = {
                ...current.sourceCheckpoints,
                [task.id]: { ...current.sourceCheckpoints?.[task.id], ...scan },
              };
              current.scanProgress = {
                taskId: task.id,
                sourceId: task.sourceId,
                ...scan,
                updatedAt: new Date().toISOString(),
              };
              if (progress.scan.stopReason !== "running") {
                recordRoleSearch(current, task, {
                  jobs: progress.jobs,
                  outcome: progress.scan.stopReason,
                  resumed: resumedTask(task, priorCheckpoints[task.id]),
                });
                recordFullScanAbsence(current, task, progress.jobs, progress.scan, {
                  resumed: resumedTask(task, priorCheckpoints[task.id]),
                  seenInRun: run.seenUrls,
                });
                run.recordedTasks.add(task.id);
              }
              return current;
            });
          },
        },
      );
    } catch (error) {
      if (error.code === "desktop_required") {
        result.unsupportedTaskIds = readerTasks.map((task) => task.id);
      } else {
        result.failedTasks = readerTasks.map((task) => ({
          taskId: task.id,
          sourceId: task.sourceId,
          code: "source_run_failed",
          message: "Source search interrupted; saved pages retained / 搜索中断，已保存已读页面",
        }));
      }
      return result;
    }
  }

  // The AI connection's state, read at most once per batch and only when there is AI work
  // to do. Ollama is started first when it is installed but not running.
  function aiStatusOnce() {
    let status = null;
    return () =>
      (status ??= (async () => {
        if (!localModel) throw new TypeError("No AI connection is set up / 未设置 AI 连接");
        let current = await localModel.status();
        if (current.state === "missing" && (await localModel.ensureRunning?.()))
          current = await localModel.status();
        return current;
      })());
  }

  // The AI connection may report tasks it has no source search for, and tasks that
  // failed on their own, instead of failing the whole batch.
  async function screenWithLocalModel(run, plan, aiStatus) {
    const outcome = {
      jobs: [],
      failure: null,
      unsupported: new Set(),
      failedTasks: [],
      scans: new Map(),
      completed: new Set(),
      screening: null,
    };
    if (!plan.length || run.control.cancelled) return outcome;
    try {
      const status = await aiStatus();
      if (status.state !== "ready") {
        const detail = status.detail ? `（${status.detail}）` : "";
        throw new TypeError(
          status.mode === "local"
            ? `Local model unavailable; AI tasks wait until Ollama is running / 本地模型不可用，AI 任务等 Ollama 运行后再搜索${detail}`
            : `AI connection not ready; AI tasks wait in the queue / AI 连接未就绪，AI 任务在队列中等待${detail}`,
        );
      }
      const result = await localModel.discover(
        {
          redactedResume: run.workspace.resume.redactedPreview,
          plan,
          // An automatic follow-up batch belongs to the same search as the click that
          // started it, so it shares that search's usage allowance.
          continuation: run.automatic,
          // Listings already saved keep their notes instead of being judged again.
          knownJobs: run.workspace.jobs.map(
            ({ url, matchReasons, missingRequirements, selectedBy, aiDropped, dropReason }) => ({
              url,
              matchReasons,
              missingRequirements,
              selectedBy,
              aiDropped,
              dropReason,
            }),
          ),
          incremental: {
            scanSince: run.workspace.lastDiscoveryAt ?? null,
            overlapHours: 48,
            knownJobCount: run.workspace.jobs.length,
          },
        },
        {
          shouldStop: () => run.control.cancelled,
          // Saved as each task finishes, so the job list and progress line move during a
          // long local-model run and a pause keeps what was already found.
          onTaskDone: async (task, progress) => {
            run.workspace = await store.updateWorkspace(run.workspaceId, async (current) => {
              saveJobs(current, progress.jobs, run);
              const taskOutcome =
                progress.outcome ?? (run.control.cancelled ? "cancelled" : "finished");
              recordRoleSearch(current, task, {
                jobs: progress.jobs,
                jobCount: progress.jobCount ?? progress.jobs.length,
                outcome: taskOutcome,
              });
              if (taskOutcome === "finished") outcome.completed.add(task.id);
              run.recordedTasks.add(task.id);
              current.scanProgress = {
                taskId: task.id,
                sourceId: task.sourceId,
                pagesRead: progress.pagesRead,
                uniqueJobs: jobsForTask(current.jobs, task.id).length,
                stopReason: "running",
                updatedAt: new Date().toISOString(),
              };
              return current;
            });
          },
        },
      );
      outcome.jobs = result.jobs;
      outcome.unsupported = new Set(result.unsupportedTaskIds ?? []);
      outcome.failedTasks = result.failedTasks ?? [];
      outcome.scans = new Map((result.scans ?? []).map((scan) => [scan.taskId, scan]));
      for (const id of result.completedTaskIds ?? []) outcome.completed.add(id);
      outcome.screening = result.screening ?? null;
    } catch (error) {
      outcome.failure = {
        code: "provider_search_failed",
        message: error.message ?? "AI search unavailable / AI 搜索暂不可用",
      };
    }
    return outcome;
  }

  // The listings the site readers read in this batch, judged by the AI connection from the
  // text of the readers' own result cards; nothing is fetched again. A job judged before
  // keeps its verdict. Without a ready connection the jobs stay as the readers saved them,
  // and any left unjudged (a stop, the usage limit) are judged when a reader finds them again.
  async function screenReaderJobs(run, jobs, aiStatus) {
    if (!jobs.length || run.control.cancelled || typeof localModel?.screen !== "function")
      return null;
    const uniqueJobs = deduplicateJobs(jobs);
    let notSent = 0,
      notSentExcluded = 0,
      ordered = [],
      known = 0;
    try {
      const workspace = run.workspace;
      const searchPlan = workspace.searchPlan ?? [];
      const selectedRoles = workspace.approvedRoles?.length
        ? workspace.approvedRoles
        : workspace.profile?.roleTitles;
      const tasksFor = (job) =>
        searchPlan.filter(
          (task) => task.id === job.sourceTaskId || job.sourceTaskIds?.includes(task.id),
        );
      const reviewed = deduplicateJobs([...workspace.jobs, ...uniqueJobs]).map((job) => ({
        ...job,
        ...assessJobPresentation(job, {
          approvedRoles: selectedRoles?.length
            ? selectedRoles
            : tasksFor(job)
                .map((task) => task.roleTitle)
                .filter(Boolean),
        }),
        ruledOut: ruleVerdict(job, SCREENING_RULES),
      }));
      const { jobs: ranked } = buildShortlist(reviewed, {
        ...workspace,
        now: new Date().toISOString(),
      });
      const byUrl = new Map(ranked.map((job) => [canonicalUrl(job.url), job]));
      const excluded = new Set(
        (workspace.preferences?.excludedCompanies ?? []).map(normalizeRoleTitle),
      );
      ordered = uniqueJobs
        .flatMap((job, index) => {
          if (excluded.has(normalizeRoleTitle(job.company))) {
            notSentExcluded++;
            return [];
          }
          const tasks = tasksFor(job);
          const roles = selectedRoles?.length
            ? selectedRoles
            : tasks.map((task) => task.roleTitle).filter(Boolean);
          const named = namedRoles(job.title, roles).length > 0;
          const family = !named && sameFamilySpelling(job.title, roles);
          if (!named && !family) {
            notSent += 1;
            return [];
          }
          const shortlist = byUrl.get(canonicalUrl(job.url))?.shortlist;
          return [
            {
              job,
              tasks,
              index,
              group: shortlist?.listed ? 0 : family ? 2 : 1,
              rank: shortlist?.rank ?? Infinity,
            },
          ];
        })
        .sort(
          (a, b) => a.group - b.group || (a.group === 0 ? a.rank - b.rank : 0) || a.index - b.index,
        );
      known = ordered.filter(({ job }) => byUrl.get(canonicalUrl(job.url))?.selectedBy).length;
      const status = await aiStatus();
      if (status.state !== "ready" || !status.capabilities?.screensListings) return null;
      if (!ordered.length)
        return {
          verdicts: [],
          stopped: null,
          screening: {
            listings: uniqueJobs.length,
            notSent,
            notSentExcluded,
            known: 0,
            unjudged: 0,
            dropped: [],
          },
        };
      const result = await localModel.screen(
        {
          redactedResume: run.workspace.resume.redactedPreview,
          listings: ordered.map(({ job, tasks }) => ({
            listing: cardListing(job),
            sourceName: job.source,
            task: tasks[0],
            tasks,
          })),
          knownJobs: run.workspace.jobs
            .filter((job) => job.selectedBy)
            .map(
              ({ url, matchReasons, missingRequirements, selectedBy, aiDropped, dropReason }) => ({
                url,
                matchReasons,
                missingRequirements,
                selectedBy,
                aiDropped,
                dropReason,
              }),
            ),
        },
        { shouldStop: () => run.control.cancelled },
      );
      return {
        verdicts: result.verdicts ?? [],
        stopped: result.stopped ?? null,
        // A listing the AI turned down here is still in the list, collapsed.
        screening: {
          ...result.screening,
          listings: uniqueJobs.length,
          notSent,
          notSentExcluded,
          dropped: (result.screening?.dropped ?? []).map((entry) => ({
            ...entry,
            collapsed: true,
          })),
        },
      };
    } catch (error) {
      return {
        verdicts: [],
        screening: {
          listings: uniqueJobs.length,
          notSent,
          notSentExcluded,
          known,
          unjudged: ordered.length - known,
          dropped: [],
        },
        stopped: {
          code: error.code ?? "ai_failed",
          message: error.message ?? "AI screening failed / AI 筛选失败",
        },
      };
    }
  }

  function modelStopReason(run, model, taskId, failed) {
    if (run.control.cancelled) return "cancelled";
    if (model.failure) return "provider_search_failed";
    if (model.unsupported.has(taskId)) return "provider_source_unsupported";
    if (failed) return failed.code;
    return "provider_results_unverified";
  }

  // Everything a run learned goes into one save: the jobs, how each task stopped, which
  // sources and tasks an automatic continuation should skip, and the next batch.
  function recordOutcome(current, run, batch, readers, modelPlan, model, unsearchable, readerAi) {
    const { blockedSources, blockedTasks, blockedSourceReasons } = batch;
    const cancelled = run.control.cancelled;
    saveJobs(current, [...readers.jobs, ...model.jobs], run);
    if (batch.capped)
      current.searchPlanNotice =
        "Only the first 12 roles are used / 每次搜索最多 12 个岗位，已有工作区仅使用前 12 个";
    applyReaderVerdicts(current, readerAi?.verdicts);
    // Controllers may return a scan without streaming it through onProgress.
    for (const scan of readers.scans ?? []) {
      if (run.recordedTasks.has(scan.taskId)) continue;
      current.sourceCheckpoints[scan.taskId] = {
        ...current.sourceCheckpoints[scan.taskId],
        ...mergeScanProgress(run.priorCheckpoints[scan.taskId], scan),
      };
    }
    // Some controllers only return a terminal result; errors must also retain the attempted role.
    const ended = new Set([
      ...readers.completedTaskIds,
      ...readers.failedTasks.map((entry) => entry.taskId),
      ...(readers.pendingTasks ?? []).map((entry) => entry.taskId),
      ...(readers.scans ?? []).map((entry) => entry.taskId),
      ...model.completed,
      ...model.scans.keys(),
      ...model.failedTasks.map((entry) => entry.taskId),
    ]);
    for (const task of batch.activePlan) {
      if (!ended.has(task.id) || run.recordedTasks.has(task.id)) continue;
      const jobs = jobsForTask([...readers.jobs, ...model.jobs], task.id);
      const failure = [...readers.failedTasks, ...model.failedTasks].find(
        (entry) => entry.taskId === task.id,
      );
      const pending = readers.pendingTasks?.find((entry) => entry.taskId === task.id);
      const readerScan = readers.scans?.find((entry) => entry.taskId === task.id);
      const isModel = modelPlan.some((entry) => entry.id === task.id);
      const scan = isModel ? model.scans.get(task.id) : readerScan;
      const outcome =
        failure?.code ??
        scan?.stopReason ??
        (pending
          ? "not_started"
          : isModel
            ? model.completed.has(task.id)
              ? "finished"
              : cancelled
                ? "cancelled"
                : "incomplete"
            : readers.completedTaskIds.includes(task.id)
              ? "finished"
              : "not_started");
      const resumed = !isModel && resumedTask(task, run.priorCheckpoints[task.id]);
      recordRoleSearch(current, task, { jobs, outcome, resumed });
      if (readerScan)
        recordFullScanAbsence(current, task, jobs, readerScan, {
          resumed,
          seenInRun: run.seenUrls,
        });
    }
    const notSearched = [...model.unsupported, ...unsearchable];
    current.lastSourceAdapterRun = {
      completedTaskIds: readers.completedTaskIds,
      failedTasks: readers.failedTasks,
      unsupportedTaskIds: readers.unsupportedTaskIds,
      pendingTasks: readers.pendingTasks ?? [],
      scans: readers.scans ?? [],
      ...(model.failure ? { providerFailure: model.failure } : {}),
      ...(notSearched.length ? { providerUnsupportedTaskIds: notSearched } : {}),
      ...(model.failedTasks.length ? { providerFailedTasks: model.failedTasks } : {}),
      ...(readerAi?.stopped ? { readerScreeningFailure: readerAi.stopped } : {}),
      ...(batch.skippedTasks.length ? { skippedTasks: batch.skippedTasks } : {}),
    };
    for (const skipped of batch.skippedTasks) {
      current.sourceCheckpoints ??= {};
      current.sourceCheckpoints[skipped.taskId] = {
        ...current.sourceCheckpoints[skipped.taskId],
        complete: false,
        stopReason: skipped.code,
      };
    }
    // One click of Search, including its automatic follow-up batches, is one summary.
    if (!run.automatic) current.lastAiScreening = null;
    for (const screening of [model.screening, readerAi?.screening])
      if (screening) current.lastAiScreening = addScreening(current.lastAiScreening, screening);
    const modelFailed = new Map(model.failedTasks.map((failure) => [failure.taskId, failure]));
    const executedIds = new Set([
      ...readers.completedTaskIds,
      ...(!cancelled && !model.failure
        ? modelPlan
            .map((entry) => entry.id)
            .filter((id) => !model.unsupported.has(id) && !modelFailed.has(id))
        : []),
    ]);
    current.lastExecutedTaskIds = batch.queue.executeIds.filter((id) => executedIds.has(id));

    const pendingTasks = readers.pendingTasks ?? [];
    const unstartedIds = new Set(
      pendingTasks
        .filter(
          (task) =>
            task.code === "not_started" ||
            (!run.recordedTasks.has(task.taskId) &&
              !readers.scans?.some((scan) => scan.taskId === task.taskId)),
        )
        .map((task) => task.taskId),
    );
    for (const id of unstartedIds) {
      const original = run.originalCheckpoints[id];
      current.sourceCheckpoints[id] = {
        ...original,
        stopReason: original?.stopReason === "results_stopped" ? "results_stopped" : "not_started",
      };
      blockedTasks.delete(id);
    }
    // A page or scroll limit is a pause, not a problem; anything else blocks the source.
    for (const failure of [
      ...readers.failedTasks,
      ...pendingTasks.filter(
        (task) =>
          !unstartedIds.has(task.taskId) && !["page_limit", "scroll_limit"].includes(task.code),
      ),
    ]) {
      current.sourceCheckpoints[failure.taskId] = {
        ...current.sourceCheckpoints[failure.taskId],
        complete: false,
        stopReason: failure.code,
      };
      blockedTasks.add(failure.taskId);
      const sourceId =
        failure.sourceId ?? current.searchPlan.find((task) => task.id === failure.taskId)?.sourceId;
      if (sourceId) {
        blockedSources.add(sourceId);
        blockedSourceReasons[sourceId] = failure.code;
      }
    }
    for (const task of modelPlan) {
      const failed = modelFailed.get(task.id);
      current.sourceCheckpoints[task.id] = {
        ...current.sourceCheckpoints[task.id],
        complete: false,
        uniqueJobs: jobsForTask(current.jobs, task.id).length,
        pagesRead:
          model.scans.get(task.id)?.pagesRead ?? current.sourceCheckpoints[task.id]?.pagesRead ?? 0,
        stopReason: modelStopReason(run, model, task.id, failed),
      };
      if (model.failure || failed || model.unsupported.has(task.id)) blockedTasks.add(task.id);
    }
    // Nothing can run these, so they are not queued again whatever the AI connection's state.
    for (const taskId of unsearchable) {
      current.sourceCheckpoints[taskId] = {
        ...current.sourceCheckpoints[taskId],
        complete: false,
        uniqueJobs: jobsForTask(current.jobs, taskId).length,
        stopReason: "provider_source_unsupported",
      };
      blockedTasks.add(taskId);
    }
    const lastProgress = current.scanProgress;
    if (
      lastProgress?.stopReason === "running" &&
      modelPlan.some((task) => task.id === lastProgress.taskId)
    ) {
      current.scanProgress = {
        ...lastProgress,
        stopReason:
          current.sourceCheckpoints[lastProgress.taskId]?.stopReason ??
          "provider_results_unverified",
      };
    }

    const remainingIds = unreadTasksFirst(
      [
        ...new Set([
          ...pendingTasks.filter((task) => task.code === "scroll_limit").map((task) => task.taskId),
          ...batch.allRemainingIds.filter((id) => !batch.activeIds.has(id)),
          ...batch.queue.queuedIds.filter((id) => !id.includes(`:${RETIRED_SOURCE_ID}:`)),
          ...pendingTasks.filter((task) => task.code === "page_limit").map((task) => task.taskId),
          ...readers.failedTasks.map((failure) => failure.taskId),
          ...pendingTasks.filter((task) => task.code !== "page_limit").map((task) => task.taskId),
          ...(cancelled || model.failure ? modelPlan.map((entry) => entry.id) : []),
          ...modelFailed.keys(),
        ]),
      ],
      current,
    );
    const automaticIds = remainingIds.filter((id) => {
      const task = current.searchPlan.find((entry) => entry.id === id);
      return task && !blockedTasks.has(id) && !blockedSources.has(task.sourceId);
    });
    current.searchContinuation = {
      automaticAvailable: !cancelled && automaticIds.length > 0,
      remainingCount: remainingIds.length,
      blockedSourceIds: [...blockedSources],
      blockedSourceReasons,
      blockedTaskIds: [...blockedTasks],
    };
    current.searchQueue = remainingIds.length
      ? {
          executeIds: remainingIds.slice(0, BATCH_LIMIT),
          queuedIds: remainingIds.slice(BATCH_LIMIT),
          total: remainingIds.length,
          limit: BATCH_LIMIT,
        }
      : { executeIds: [], queuedIds: [], total: 0, limit: BATCH_LIMIT };
    if (!remainingIds.length) {
      current.lastDiscoveryAt = new Date().toISOString();
      if (current.searchMode === "update") current.searchMode = "search";
    }
    return current;
  }

  return async function runDiscovery(workspaceId, { automatic, resumeSource, control }) {
    const run = {
      workspaceId,
      control,
      automatic: Boolean(automatic),
      workspace: null,
      recordedTasks: new Set(),
      seenUrls: new Set(),
    };
    run.workspace = await store.runExclusive(workspaceId, () => store.loadWorkspace(workspaceId));
    if (!run.workspace.resume?.redactedPreview) {
      throw new TypeError("Import and approve a resume preview first");
    }
    if (!run.workspace.searchPlan?.length) {
      throw new TypeError("Generate a search plan first");
    }
    // A click of Search, as opposed to a batch it continues on its own, starts a new
    // usage allowance, whether or not this first batch has any AI work.
    if (!automatic) await localModel?.beginSearch?.();
    const batch = await selectBatch(run.workspace, { automatic, resumeSource });
    // A selected task may never reach its reader; only an actual attempt replaces its checkpoint.
    run.originalCheckpoints = structuredClone(run.workspace.sourceCheckpoints ?? {});
    // Task ids can survive a query change. Unknown or different query checkpoints cannot resume it.
    const priorCheckpoints = Object.fromEntries(
      batch.activePlan.flatMap((task) => {
        const prior = run.workspace.sourceCheckpoints?.[task.id];
        return prior && prior.searchUrl === task.searchUrl && prior.stopReason !== "results_stopped"
          ? [[task.id, structuredClone(prior)]]
          : [];
      }),
    );
    run.priorCheckpoints = priorCheckpoints;
    run.workspace = await store.updateWorkspace(workspaceId, (current) =>
      startCheckpoints(current, batch.activePlan, priorCheckpoints),
    );
    const readers = await readSources(run, batch.activePlan, priorCheckpoints);
    const handled = new Set([
      ...readers.completedTaskIds,
      ...readers.failedTasks.map((failure) => failure.taskId),
      ...(readers.pendingTasks ?? []).map((task) => task.taskId),
    ]);
    const remaining = batch.activePlan.filter((entry) => !handled.has(entry.id));
    // A task without a reader goes to the AI connection only on a source it can search;
    // anything else has nothing to run it, so the connection is not asked.
    const searchable = new Set([
      ...AI_SEARCH_SOURCE_IDS,
      ...((await localModel?.capabilities?.())?.sourceIds ?? []),
    ]);
    const modelPlan = remaining.filter((entry) => searchable.has(entry.sourceId));
    const unsearchable = remaining
      .filter((entry) => !searchable.has(entry.sourceId))
      .map((entry) => entry.id);
    const aiStatus = aiStatusOnce();
    const model = await screenWithLocalModel(run, modelPlan, aiStatus);
    const readerAi = await screenReaderJobs(run, readers.jobs, aiStatus);
    run.workspace = await store.updateWorkspace(workspaceId, async (current) =>
      recordOutcome(current, run, batch, readers, modelPlan, model, unsearchable, readerAi),
    );
    return run.workspace;
  };
}
