import { MAX_APPROVED_ROLES, normalizeRoleTitle } from "./roles.js";
import { canonicalUrl } from "./jobs.js";

const DAY = 86_400_000;

// A reader that reached the end of its pages, or stopped at the page limit, has searched the
// site. A sign-in prompt, a challenge or a broken page has not, so it must not make the role
// look freshly updated and drop it from the next update or reminder.
// results_stopped records an attempt only; it cannot refresh the earlier search date.
const SEARCH_DONE = new Set(["finished", "last_page", "page_limit", "scroll_limit"]);

export function searchedRoles(workspace) {
  return Object.values(workspace.roleSearchHistory ?? {}).filter((entry) => entry.title);
}

// A role whose searches have only failed so far counts as never updated.
const lastSearched = (entry) => Date.parse(entry.lastSearchedAt) || 0;

export function selectUpdateRoles(workspace) {
  return searchedRoles(workspace)
    .sort((a, b) => lastSearched(a) - lastSearched(b) || a.title.localeCompare(b.title))
    .slice(0, MAX_APPROVED_ROLES)
    .map((entry) => entry.title);
}

export function updateReminder(workspace, now = Date.now()) {
  const days = workspace.updateReminderDays ?? 3;
  const count =
    days === 0
      ? 0
      : searchedRoles(workspace).filter((entry) => now - lastSearched(entry) > days * DAY).length;
  return { days, count };
}

// The role a search task looked for. Its id ends with the role title
// ("SG:sg-linkedin:dynamic:full_time:Marketing Executive"); the search history keeps the
// title as the person confirmed it.
function taskRoles(workspace) {
  const roles = new Map();
  for (const entry of searchedRoles(workspace))
    for (const id of Object.keys(entry.tasks ?? {})) roles.set(id, entry.title);
  for (const task of workspace.searchPlan ?? [])
    if (task?.id && task.roleTitle) roles.set(task.id, task.roleTitle);
  return (id) => {
    if (roles.has(id)) return roles.get(id);
    const parts = String(id).split(":");
    return parts.length >= 5 ? parts.slice(4).join(":").trim() || null : null;
  };
}

// When most saved jobs were found with roles the person no longer confirms, the shortlist,
// which ranks by the confirmed roles, has few matches; the jobs page says why. Jobs without
// a search record (imported from a file or added by hand) are not counted. Null when there
// is nothing to say.
export function roleChangeSummary(workspace) {
  const confirmed = new Set(
    (workspace.approvedRoles ?? []).map(normalizeRoleTitle).filter(Boolean),
  );
  if (!confirmed.size) return null;
  const roleOf = taskRoles(workspace);
  let counted = 0;
  let stale = 0;
  const previous = new Map();
  for (const job of workspace.jobs ?? []) {
    const found = job?.foundWith;
    const ids = Array.isArray(found)
      ? found.map((value) => (typeof value === "string" ? value : value?.taskId))
      : Object.keys(found ?? {});
    const roles = new Map();
    for (const id of ids) {
      const title = id ? roleOf(id) : null;
      const key = title ? normalizeRoleTitle(title) : "";
      if (key && !roles.has(key)) roles.set(key, title);
    }
    if (!roles.size) continue;
    counted += 1;
    if ([...roles.keys()].some((key) => confirmed.has(key))) continue;
    stale += 1;
    for (const [key, title] of roles) {
      const entry = previous.get(key) ?? { title, jobs: 0 };
      entry.jobs += 1;
      previous.set(key, entry);
    }
  }
  if (!counted || stale * 2 <= counted) return null;
  return {
    stale,
    counted,
    current: confirmed.size,
    previousRoles: [...previous.values()]
      .sort((a, b) => b.jobs - a.jobs || a.title.localeCompare(b.title))
      .slice(0, 3)
      .map((entry) => entry.title),
  };
}

// Task-local totals survive switching role batches; the job list remains the deduplicated ledger.
export function recordRoleSearch(
  workspace,
  task,
  {
    jobs = [],
    jobCount = jobs.length,
    outcome = "finished",
    resumed = false,
    at = new Date().toISOString(),
  } = {},
) {
  if (!task.roleTitle) return;
  const key = normalizeRoleTitle(task.roleTitle);
  workspace.roleSearchHistory ??= {};
  // Custom titles are user data, including names such as "constructor" or "__proto__".
  if (!Object.hasOwn(workspace.roleSearchHistory, key))
    Object.defineProperty(workspace.roleSearchHistory, key, {
      value: { title: task.roleTitle, sources: {}, tasks: {} },
      enumerable: true,
      writable: true,
      configurable: true,
    });
  const entry = workspace.roleSearchHistory[key];
  entry.zh ??= workspace.roleSuggestions?.find(
    (role) => normalizeRoleTitle(role.title) === key,
  )?.zh;
  const searched = !resumed && SEARCH_DONE.has(outcome);
  entry.tasks ??= {};
  entry.sources ??= {};
  const previous = entry.tasks[task.id];
  entry.lastAttemptAt = at;
  entry.lastOutcome = outcome;
  if (searched) {
    entry.firstSearchedAt ??= at;
    entry.lastSearchedAt = at;
  }
  entry.tasks[task.id] = {
    sourceId: task.sourceId,
    lastAttemptAt: at,
    lastSearchedAt: searched ? at : previous?.lastSearchedAt,
    // Partial cards remain useful, but cannot make an interrupted search look current.
    jobCount: searched ? jobCount : Math.max(jobCount, previous?.jobCount ?? 0),
    outcome,
    resumed,
  };
  const siteTasks = Object.values(entry.tasks).filter((item) => item.sourceId === task.sourceId);
  const siteSearched = siteTasks
    .map((item) => item.lastSearchedAt)
    .filter(Boolean)
    .sort()
    .at(-1);
  entry.sources[task.sourceId] = {
    lastSearchedAt: siteSearched,
    lastAttemptAt: at,
    jobCount: siteTasks.reduce((sum, item) => sum + item.jobCount, 0),
    outcome,
  };
  // The headline counts saved vacancies once, even when several sites or work types found them.
  const ids = new Set(Object.keys(entry.tasks));
  entry.jobCount = new Set(
    (workspace.jobs ?? [])
      .filter((job) => ids.has(job.sourceTaskId) || job.sourceTaskIds?.some((id) => ids.has(id)))
      .map((job) => canonicalUrl(job.url) ?? job.id),
  ).size;
}
