import { getTitleMatcher } from "./title-match.js";
import { normalizeRoleTitle as normalize } from "./roles.js";
import { statedStart, postedAgeDays } from "./job-timing.js";
import { jobTypeView } from "./job-type-view.js";
import { canonicalUrl } from "./jobs.js";
import { earlyCareerWording } from "./early-career.js";
import { inferJobMarket } from "./job-market.js";
import { chinaCitiesIn, cityFits } from "./china-cities.js";
import { payFits } from "./salary.js";
import { companyKey } from "../../public/text-fold.js";
export { companyKey };

// What the list, the folds and the Excel export all read as a job's place: the market, and for
// a mainland job the cities its location names.
export function jobPlace(job, searchPlan = []) {
  const market = inferJobMarket(job, searchPlan);
  return market === "CN" ? { market, ...chinaCitiesIn(job.location) } : { market };
}

// City and pay settings only act for markets the person still has chosen; settings for a market
// they unticked stay saved (re-ticking brings them back) but fold nothing. With no saved choice
// every market counts as chosen.
const settingsApply = (profile, market) =>
  !Array.isArray(profile?.markets) || !profile.markets.length || profile.markets.includes(market);
const monthNumber = (value) =>
  value ? Number(String(value).slice(0, 4)) * 12 + Number(String(value).slice(5, 7)) - 1 : null;
const startNumber = (start) =>
  start && !start.yearOnly ? start.year * 12 + start.month - 1 : null;
const early =
  /\b(?:interns?|internships?|trainees?|graduates?|grads?|fresh|junior|entry[ -]level|management[ -]associates?|early[ -]careers?|campus)\b|应届|校招|校园招聘|管培|实习|见习|毕业生/iu;
const graduate =
  /\b(?:interns?|internships?|graduates?|grads?|management[ -](?:associates?|trainees?)|entry[ -]level|early[ -]careers?|campus)\b|应届|校招|校园招聘|管培|毕业生/iu;
export function buildShortlist(jobs, options = {}) {
  const { now = new Date() } = options ?? {};
  const approvedRoles = options?.approvedRoles ?? [],
    preferences = options?.preferences ?? {},
    searchPlan = options?.searchPlan ?? [],
    profile = options?.profile ?? {};
  const size = preferences.shortlistSize ?? 100,
    cap = preferences.companyCap ?? 3;
  const excluded = new Set((preferences.excludedCompanies ?? []).map(normalize));
  const preferred = new Set((preferences.preferredCompanies ?? []).map(normalize));
  const graduation = monthNumber(preferences.graduationDate),
    available = monthNumber(preferences.internshipAvailableFrom);
  const chosenCities = preferences.chinaCities ?? [],
    minimumPay = preferences.minMonthlyPay ?? {};
  const sharedRoles = approvedRoles.length ? approvedRoles : profile.roleTitles;
  const sharedMatcher = sharedRoles?.length ? getTitleMatcher(sharedRoles) : null;
  const rows = (jobs ?? []).map((job, index) => ({
    job,
    index,
    saved: job.status === "saved",
    shortlist: null,
    company: companyKey(job.company) || `job:${canonicalUrl(job.url) ?? job.id ?? index}`,
  }));
  const duplicateKey = (row) => row.company + ":" + normalize(row.job.title);
  const tracked = new Set(
    rows
      .filter(({ job }) =>
        ["saved", "applied", "interview", "offer", "rejected"].includes(job.status),
      )
      .map(duplicateKey),
  );
  const candidates = [];
  for (const row of rows) {
    const { job, saved } = row;
    if (
      !saved &&
      (job.aiDropped ||
        job.ruledOut ||
        job.reviewStatus === "needs_review" ||
        // Held by the screening workflow for the person to judge.
        job.aiHold ||
        ["expired", "possibly_removed"].includes(
          job.availability ?? job.freshness ?? job.freshnessStatus,
        ) ||
        ["applied", "interview", "offer", "rejected"].includes(job.status) ||
        excluded.has(normalize(job.company)))
    )
      continue;
    const task = searchPlan.find(
      (task) => task.id === job.sourceTaskId || job.sourceTaskIds?.includes(task.id),
    );
    const matcher =
      sharedMatcher ?? getTitleMatcher([task?.roleTitle ?? job.roleTitle].filter(Boolean));
    const match = matcher.match(job.title),
      named = match.named,
      family = !named.length && match.family;
    row.named = Boolean(named.length);
    row.age = postedAgeDays(job, now);
    const start = statedStart(job.title),
      startMonth = startNumber(start),
      intern = jobTypeView(job, searchPlan).type === "internship";
    row.start = start;
    row.intern = intern;
    let fold = null;
    if (!saved && tracked.has(duplicateKey(row))) fold = "tracked_copy";
    else if (!named.length && !family) fold = "not_named";
    else if (row.age !== null && row.age > 21) fold = "too_old";
    else if (
      start &&
      (start.yearOnly
        ? (available !== null && start.year < Math.floor(available / 12)) ||
          (intern && graduation !== null && start.year > Math.floor(graduation / 12))
        : (available !== null && startMonth < available) ||
          (intern && graduation !== null && startMonth > graduation))
    )
      fold = "timing";
    // Only a recognised city outside the chosen ones, or pay clearly below the minimum, folds;
    // an unread place or unstated pay never does.
    let detail = {};
    if (!fold) {
      const place = jobPlace(job, searchPlan);
      const placed = { ...job, market: place.market };
      const applies = settingsApply(profile, place.market);
      if (applies && !cityFits(placed, chosenCities)) {
        fold = "city";
        detail = { cities: place.cities ?? [] };
      } else if (applies && !payFits(placed, minimumPay)) {
        fold = "pay";
        detail = { market: placed.market, minimum: Number(minimumPay[placed.market]) };
      }
    }
    row.shortlist = { listed: false, fold, ...detail };
    row.points = 0;
    row.why = [];
    if (family) {
      row.why.push("same_family");
    } else {
      const target = intern ? available : graduation;
      if (
        startMonth !== null &&
        target !== null &&
        startMonth - target >= 0 &&
        startMonth - target <= 2
      ) {
        row.points += 3;
        row.why.push("start_fits");
      }
      if (early.test(earlyCareerWording(job.title))) {
        row.points += 2;
        row.why.push("early_title");
      }
      if (row.age !== null && row.age <= 7) {
        row.points += 2;
        row.why.push("fresh");
      } else if (row.age !== null && row.age <= 14) {
        row.points++;
        row.why.push("recent");
      }
      if (named.some((match) => match.specific)) {
        row.points += 2;
        row.why.push("specific");
      }
      if (named.length >= 2) {
        row.points++;
        row.why.push("several_roles");
      }
      if (preferred.has(normalize(job.company))) {
        row.points += 3;
        row.why.push("preferred_company");
      }
    }
    if (fold && !saved) continue;
    candidates.push(row);
  }
  // Duplicate freshness is independent of score; saved records always survive.
  const freshest = new Map();
  for (const row of candidates.filter((row) => !row.saved)) {
    const key = duplicateKey(row);
    const prior = freshest.get(key);
    if (!prior || (row.age ?? Infinity) < (prior.age ?? Infinity)) {
      if (prior) prior.shortlist = { listed: false, fold: "duplicate" };
      freshest.set(key, row);
    } else row.shortlist = { listed: false, fold: "duplicate" };
  }
  const passed = candidates.filter((row) => {
    if (row.saved) return true;
    if (row.shortlist.fold === "duplicate") return false;
    const { job, intern, start } = row;
    const policy = preferences.fullTimeBeforeGraduation ?? "graduate_only";
    if (
      graduation !== null &&
      Date.parse(preferences.graduationDate) > new Date(now).getTime() &&
      !intern &&
      policy !== "all" &&
      (policy === "none" ||
        !(
          graduate.test(earlyCareerWording(job.title)) ||
          (start && start.year >= Math.floor(graduation / 12)) ||
          (!start &&
            new RegExp(
              `(?<![\\p{L}\\p{N}])${Math.floor(graduation / 12)}(?![\\p{L}\\p{N}])`,
              "u",
            ).test(job.title))
        ))
    ) {
      row.shortlist = { listed: false, fold: "full_time_before_graduation" };
      return false;
    }
    return true;
  });
  passed.sort(
    (a, b) =>
      Number(b.saved) - Number(a.saved) ||
      Number(b.named) - Number(a.named) ||
      b.points - a.points ||
      (a.age ?? Infinity) - (b.age ?? Infinity) ||
      a.index - b.index,
  );
  const counts = new Map();
  const selected = new Set(passed.filter((row) => row.saved));
  for (const row of selected) counts.set(row.company, (counts.get(row.company) ?? 0) + 1);
  // Diversify and backfill named jobs before allowing family-only jobs to take places.
  for (const named of [true, false]) {
    const waiting = [];
    for (const row of passed.filter((row) => !row.saved && row.named === named)) {
      if (cap > 0 && (counts.get(row.company) ?? 0) >= cap) {
        waiting.push(row);
        row.shortlist = { listed: false, fold: "company_cap" };
      } else if (selected.size < size) {
        counts.set(row.company, (counts.get(row.company) ?? 0) + 1);
        selected.add(row);
      } else row.shortlist = { listed: false, fold: "beyond_size" };
    }
    for (const row of waiting) {
      if (selected.size >= size) break;
      selected.add(row);
      counts.set(row.company, (counts.get(row.company) ?? 0) + 1);
    }
  }
  let listed = 0;
  for (const row of passed) {
    if (selected.has(row))
      row.shortlist = { listed: true, rank: ++listed, points: row.points, why: row.why };
  }
  const folded = {};
  for (const { shortlist } of rows) {
    if (shortlist && !shortlist.listed) folded[shortlist.fold] = (folded[shortlist.fold] ?? 0) + 1;
  }
  return {
    jobs: rows.map((row) => ({
      ...row.job,
      shortlist: row.shortlist,
      shortlistPoints: row.points ?? 0,
    })),
    summary: {
      size,
      listed,
      candidates: passed.length,
      folded,
    },
  };
}
