import { canonicalUrl } from "./jobs.js";

const DAY = 86_400_000;

// A resumed tail, a date window, or a page cap cannot prove absence from the whole query.
export function recordFullScanAbsence(
  workspace,
  task,
  jobs,
  scan,
  {
    resumed = false,
    incremental = false,
    seenInRun = new Set(),
    at = new Date().toISOString(),
  } = {},
) {
  if (
    resumed ||
    incremental ||
    scan?.incremental ||
    scan?.scanSince ||
    !scan?.complete ||
    scan.stopReason !== "last_page" ||
    scan.lastPageIncomplete
  )
    return;
  const seen = new Set(jobs.map((job) => canonicalUrl(job.url)).filter(Boolean));
  for (const job of workspace.jobs ?? []) {
    if (job.sourceTaskId !== task.id && !job.sourceTaskIds?.includes(task.id)) continue;
    if (seen.has(canonicalUrl(job.url)) || seenInRun.has(canonicalUrl(job.url))) {
      delete job.lastAbsentFromFullScanAt;
      delete job.lastAbsentFromFullScanSearch;
    } else if (task.searchUrl && job.foundWith?.[task.id] === task.searchUrl) {
      job.lastAbsentFromFullScanAt = at;
      job.lastAbsentFromFullScanSearch = { taskId: task.id, searchUrl: task.searchUrl };
    }
  }
}

function deadline(value) {
  if (typeof value !== "string") return NaN;
  // A date without a time is inclusive. UTC-12 avoids closing it early in any site's zone.
  if (/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    const time = Date.parse(`${value}T00:00:00Z`);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
      ? time + 36 * 3_600_000
      : NaN;
  }
  if (!/T.*(?:Z|[+-]\d{2}:?\d{2})$/u.test(value)) return NaN;
  return Date.parse(value);
}

export function jobAvailability(job, now = Date.now()) {
  if (now > deadline(job.expiresAt)) return "expired";
  const first = Date.parse(job.firstSeenAt),
    last = Date.parse(job.lastSeenAt);
  const absent = Date.parse(job.lastAbsentFromFullScanAt);
  const evidence = job.lastAbsentFromFullScanSearch;
  // Old timestamps alone also describe listings intentionally skipped by incremental reads.
  if (
    first <= last &&
    now - first > 30 * DAY &&
    now - last > 14 * DAY &&
    evidence?.searchUrl &&
    job.foundWith?.[evidence.taskId] === evidence.searchUrl &&
    absent > last &&
    absent <= now
  )
    return "possibly_removed";
  return null;
}

export function checkJobFreshness(workspace, now = Date.now()) {
  return {
    ...workspace,
    jobs: (Array.isArray(workspace.jobs) ? workspace.jobs : []).map((job) => ({
      ...job,
      availability: jobAvailability(job, now),
    })),
  };
}
