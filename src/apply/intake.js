// Which jobs go into the application list: the 投递清单 (automatically when "自动填写申请" is on,
// or with 全部加入) and 已收藏 (全部加入). Pure: the server passes the reviewed jobs and the
// helper's applications. See agent-notes/prd-apply-sources.zh.md.
import { getDomain } from "tldts";
import { collapsedByPreference } from "../../public/job-visibility.js";

export const SOURCES = Object.freeze(["shortlist", "saved"]);
const PROGRESSED = new Set(["applied", "interview", "offer", "rejected"]);
const UNAVAILABLE = new Set(["expired", "possibly_removed"]);
const text = (value) => (typeof value === "string" ? value.trim() : "");

// Why a job is not taken into the application list, or null.
export function intakeBlocked(job, preferences = {}) {
  if (PROGRESSED.has(job.status)) return "progressed";
  if (collapsedByPreference(job, preferences)) return "excluded_company";
  if (UNAVAILABLE.has(job.availability)) return "unavailable";
  if (!text(job.company) || !(text(job.url) || text(job.link))) return "incomplete";
  return null;
}

export const inSource = (job, source) =>
  source === "shortlist"
    ? job.shortlist?.listed === true
    : source === "saved"
      ? job.status === "saved"
      : false;

// The jobs a source would add now, in the source's order. A job with any application, even
// one the person withdrew, is not added again from a source.
export function sourceJobs(
  jobs,
  source,
  { applications = [], workspaceId = "default", preferences = {} } = {},
) {
  if (!SOURCES.includes(source)) throw new RangeError("Unknown source / 未知的职位来源");
  const present = new Set(
    applications.filter((app) => app.workspaceId === workspaceId).map((app) => app.jobId),
  );
  const picked = (jobs ?? []).filter(
    (job) => inSource(job, source) && !present.has(job.id) && !intakeBlocked(job, preferences),
  );
  if (source === "shortlist")
    picked.sort((a, b) => (a.shortlist?.rank ?? Infinity) - (b.shortlist?.rank ?? Infinity));
  return picked;
}

// What "自动填写申请" does after a search: add the 投递清单's new jobs, and take back the ones
// it added itself (auto) that left the 投递清单 (or became unusable) before anything was filled.
// The runner keeps any of them that has started by then.
const NOT_STARTED = new Set(["queued", "resolving_entry", "needs_login"]);
export function autoIntakePlan({
  jobs = [],
  applications = [],
  workspaceId = "default",
  preferences = {},
} = {}) {
  const add = sourceJobs(jobs, "shortlist", { applications, workspaceId, preferences }).map(
    (job) => job.id,
  );
  const byId = new Map(jobs.map((job) => [job.id, job]));
  const drop = applications
    .filter((app) => {
      if (app.workspaceId !== workspaceId || app.auto !== true || !NOT_STARTED.has(app.state))
        return false;
      if (app.answers?.length) return false;
      const job = byId.get(app.jobId);
      if (!job) return true;
      if (intakeBlocked(job, preferences)) return true;
      // A job the person saved stays, even after it left the 投递清单.
      return !inSource(job, "shortlist") && !inSource(job, "saved");
    })
    .map((app) => app.id);
  return { add, drop };
}

// The site a host belongs to, by the public suffix list (www.linkedin.com and sg.linkedin.com
// are both linkedin.com; example.com.sg keeps its three labels). Only the registry part of the
// list counts, so tenants of a shared host (acme.github.io) are one site: a send held after a
// press is then the press's own site rather than another's. An IP address or a single-label
// host (localhost) is its own site.
export function siteOf(host) {
  const name = String(host ?? "")
    .toLowerCase()
    .replace(/\.$/u, "");
  // The host comes from a URL the browser already parsed: a label tldts would call invalid
  // (x-.acme.com) still belongs to acme.com.
  return getDomain(name, { allowPrivateDomains: false, validateHostname: false }) ?? name;
}

// The sites a search plan reads.
export function searchSites(searchPlan = []) {
  const sites = new Set();
  for (const task of searchPlan ?? [])
    try {
      if (task?.searchUrl) sites.add(siteOf(new URL(task.searchUrl).hostname));
    } catch {
      // A task without a usable address reads no site.
    }
  return [...sites];
}
