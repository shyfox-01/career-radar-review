export const trackedJob = (job) =>
  ["saved", "applied", "interview", "offer", "rejected"].includes(job.status) ||
  job.everTracked === true;

export const collapsedByAvailability = (job) =>
  ["expired", "possibly_removed"].includes(job.availability) && !trackedJob(job);

export function visibleJob(
  job,
  { showReview = false, showDropped = false, showUnavailable = false, preferences = {} } = {},
) {
  if (trackedJob(job)) return true;
  return (
    (showReview || job.reviewStatus !== "needs_review") &&
    (showDropped ||
      (!job.ruledOut &&
        !collapsedByPreference(job, preferences) &&
        (!job.aiDropped || (showUnavailable && collapsedByAvailability(job))))) &&
    (showUnavailable || !collapsedByAvailability(job))
  );
}

export const matchesFit = (job, fit = "all") => fit === "all" || job.fitLevel === fit;
export const matchesType = (job, type = "all") =>
  type === "all" || (job.displayType ?? "unknown") === type;

// Facet counts apply the other selection so each button describes the next view.
export function filterJobs(jobs, { fit = "all", type = "all", status = null } = {}) {
  const base = jobs.filter((job) => !status || (job.status ?? "new") === status);
  const fitCounts = Object.fromEntries(
    ["all", "strong", "adjacent", "broad"].map((level) => [
      level,
      base.filter((job) => matchesType(job, type) && matchesFit(job, level)).length,
    ]),
  );
  const typeCounts = Object.fromEntries(
    ["all", "internship", "full_time", "part_time", "unknown"].map((value) => [
      value,
      base.filter((job) => matchesFit(job, fit) && matchesType(job, value)).length,
    ]),
  );
  return {
    jobs: base.filter((job) => matchesFit(job, fit) && matchesType(job, type)),
    fitCounts,
    typeCounts,
  };
}

export const showTypeFilter = (type, count, selected) =>
  !["part_time", "unknown"].includes(type) || count > 0 || type === selected;
export const normalizeCompany = (name) =>
  String(name ?? "")
    .normalize("NFKC")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
export const companyKey = (name) =>
  normalizeCompany(name)
    .replace(/\b(?:pte|ltd|limited|inc|llc|co|corporation|group|singapore|sg)\b/gu, "")
    .replace(/[^\p{L}\p{N}]/gu, "");
export const collapsedByPreference = (job, preferences = {}) =>
  !trackedJob(job) &&
  (preferences.excludedCompanies ?? []).some(
    (name) => normalizeCompany(name) === normalizeCompany(job.company),
  );
export const filterCompany = (jobs, company) =>
  company ? jobs.filter((job) => companyKey(job.company) === companyKey(company)) : jobs;
export function jobsForMode(jobs, mode = "shortlist") {
  const order = { strong: 0, adjacent: 1, broad: 2 };
  return mode === "shortlist"
    ? jobs
        .filter((job) => job.shortlist?.listed)
        .toSorted((a, b) => a.shortlist.rank - b.shortlist.rank)
    : jobs.toSorted(
        (a, b) =>
          (order[a.fitLevel] ?? 9) - (order[b.fitLevel] ?? 9) ||
          (b.shortlistPoints ?? 0) - (a.shortlistPoints ?? 0) ||
          (a.shortlistEvidence?.ageDays ?? Infinity) - (b.shortlistEvidence?.ageDays ?? Infinity),
      );
}
export function shortlistSummaryText(summary, labels = {}) {
  if (!summary) return "";
  // Largest first, so the reason that hides most jobs is read first.
  const folds = Object.entries(summary.folded ?? {})
    .filter(([, n]) => n > 0)
    .toSorted(([, a], [, b]) => b - a)
    .map(([code, n]) => `${labels[code] ?? "其他"} ${n.toLocaleString("zh-CN")}`);
  return (
    `投递清单 ${summary.listed.toLocaleString("zh-CN")} / 候选 ${summary.candidates.toLocaleString("zh-CN")}` +
    (folds.length ? ` · 收起：${folds.join(" · ")}` : "")
  );
}
// Why the shortlist has few matches after the confirmed roles changed, and what to do.
export function roleChangeText(change, searchLabel = "开始搜索") {
  if (!change) return "";
  const n = (value) => Number(value).toLocaleString("zh-CN");
  const example = change.previousRoles?.[0] ? `（如 ${change.previousRoles[0]}）` : "";
  const found =
    change.stale === change.counted
      ? `已保存的 ${n(change.counted)} 个职位都是按以前的岗位搜到的${example}`
      : `已保存的 ${n(change.counted)} 个职位里，有 ${n(change.stale)} 个是按以前的岗位搜到的${example}`;
  return `清单按当前 ${n(change.current)} 个目标岗位排序。${found}，匹配的不多。点「${searchLabel}」按当前岗位搜索，或到「方向」页改回以前的岗位。`;
}

// The start a title states ("Jan - Jun 2027"); the reason line and the details use the same words.
export function statedStartText(start) {
  if (!start?.year) return "";
  return start.yearOnly
    ? `写明 ${start.year} 年开始`
    : `写明 ${start.year} 年 ${start.month} 月开始`;
}

export function shortlistWhyText(job, labels = {}) {
  const why = job.shortlist?.why ?? [];
  if (why.includes("same_family")) return labels.same_family ?? "";
  const evidence = job.shortlistEvidence ?? {};
  const parts = [];
  if (evidence.roles?.length) parts.push(`标题写明 ${evidence.roles.join("、")}`);
  if (evidence.ageDays !== null && evidence.ageDays !== undefined)
    parts.push(`${evidence.ageDays} 天前发布`);
  if (evidence.start) parts.push(statedStartText(evidence.start));
  parts.push(
    ...why
      .filter(
        (code) =>
          !(["specific", "several_roles"].includes(code) && evidence.roles?.length) &&
          !(["fresh", "recent"].includes(code) && evidence.ageDays != null) &&
          !(code === "start_fits" && evidence.start),
      )
      .map((code) => labels[code] ?? code),
  );
  return parts.join(" · ");
}

export const PAY_CURRENCY = { CN: "人民币", SG: "新元", HK: "港币" };

// A mainland job shows its city; elsewhere the site's own place text stays as it was.
export function placeText({ market, location, cities = [], anywhere = false } = {}) {
  const text = String(location ?? "").trim();
  if (market !== "CN") return text;
  if (cities.length) return cities.join("、");
  return anywhere || !text ? text : "城市未识别";
}

// Digits drawn in a site's private font cannot be shown, so that pay counts as unstated.
// Pay the site hides from visitors ("**-**元") or draws in its own font shows nothing; 面议
// stays, since it says something.
export const payText = (salary) => {
  const text = String(salary ?? "").trim();
  if (/[\uE000-\uF8FF]/u.test(text)) return "";
  return /\d|面议|negotiable/iu.test(text) ? text : "";
};

export function monthlyPayText(amount, market) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) return "";
  if (market === "CN")
    return value >= 10000
      ? `${Number((value / 10000).toFixed(2))} 万`
      : `${value.toLocaleString("zh-CN")} 元`;
  return `${value.toLocaleString("zh-CN")} ${PAY_CURRENCY[market] ?? ""}`.trim();
}

// The reason a job was folded for the city or pay the person chose.
export function placePayFoldText(job) {
  const shortlist = job?.shortlist ?? {};
  if (shortlist.fold === "city")
    return `城市不在你选的范围（${(shortlist.cities ?? []).join("、")}）`;
  if (shortlist.fold === "pay") {
    const pay = payText(job.salary);
    const minimum = monthlyPayText(shortlist.minimum, shortlist.market);
    return `${pay ? `工资 ${pay}，` : "工资"}明显低于你的最低月薪${minimum ? ` ${minimum}` : ""}`;
  }
  return "";
}
