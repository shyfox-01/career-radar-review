import { EMPLOYMENT_TERMS, MARKETS, ROLE_FAMILIES } from "./regions.js";
import { applicantBlock, getMarketSources, getSourceById } from "../sources/catalog.js";
import { localizeRoleTerm, MAX_APPROVED_ROLES } from "./roles.js";
import { getTitleMatcher } from "./title-match.js";
import { jobSearchTypes } from "./job-type-view.js";
import { MARKET_LABELS } from "../../public/job-labels.js";
import { compactKey as normalizeIdentityPart } from "../../public/text-fold.js";
import { payText } from "../../public/job-visibility.js";

const MARKET_NAMES_ZH = MARKET_LABELS;

function requireNonemptyArray(value, name) {
  if (!Array.isArray(value) || value.length === 0) {
    const label = { markets: "目标地区", employmentTypes: "工作类型" }[name] ?? "选项";
    throw new TypeError(`${name} must be a non-empty array / 请至少选择一项${label}`);
  }
}

// `applicant` holds the person's preferences; sources they cannot apply through are left
// out of the plan. `chineseTitles` maps an English title the role list does not know to the
// Chinese title to search mainland boards with.
export function buildSearchPlan(criteria, { applicant = null, chineseTitles = null } = {}) {
  const { markets, roleFamilies, roleTitles, employmentTypes, selectedSourceIds } = criteria ?? {};
  requireNonemptyArray(markets, "markets");
  if (
    (!Array.isArray(roleTitles) || roleTitles.length === 0) &&
    (!Array.isArray(roleFamilies) || roleFamilies.length === 0)
  ) {
    throw new TypeError(
      "roleTitles or roleFamilies must be a non-empty array / 请至少确认一个岗位",
    );
  }
  requireNonemptyArray(employmentTypes, "employmentTypes");
  if (selectedSourceIds != null && !Array.isArray(selectedSourceIds)) {
    throw new TypeError("selectedSourceIds must be an array");
  }
  for (const sourceId of selectedSourceIds ?? []) {
    const source = getSourceById(sourceId);
    if (!source) throw new RangeError(`Unsupported source: ${sourceId}`);
    if (!markets.includes(source.market))
      throw new RangeError(`Source ${sourceId} does not belong to a selected market`);
  }

  const plan = [];
  const mainlandQueries = new Set();
  for (const market of markets) {
    const marketConfig = MARKETS[market];
    if (!marketConfig) throw new RangeError(`Unsupported market: ${market}`);
    const chosenSources = selectedSourceIds?.length
      ? selectedSourceIds.map(getSourceById).filter((source) => source.market === market)
      : getMarketSources(market).filter((source) => source.defaultEnabled);
    if (!chosenSources.length)
      throw new TypeError(
        `At least one source must be selected for ${market} / 请为${MARKET_NAMES_ZH[market]}至少勾选一个招聘渠道`,
      );
    const marketSources = chosenSources.filter((source) => !applicantBlock(source, applicant));
    if (!marketSources.length)
      throw new RangeError(
        `No selected source for ${market} accepts this applicant / 选中的${MARKET_NAMES_ZH[market]}渠道都不接受你的身份申请，请再选一个渠道`,
      );

    const roleEntries =
      Array.isArray(roleTitles) && roleTitles.length
        ? roleTitles
            .slice(0, MAX_APPROVED_ROLES)
            .map((title) => ({ roleFamily: "dynamic", roleTitle: title, terms: [title] }))
        : roleFamilies.map((roleFamily) => {
            const roleConfig = ROLE_FAMILIES[roleFamily];
            if (!roleConfig) throw new RangeError(`Unsupported role family: ${roleFamily}`);
            return { roleFamily, roleTitle: null, terms: roleConfig.terms[market] };
          });

    for (const roleEntry of roleEntries) {
      const { roleFamily, roleTitle } = roleEntry;

      for (const employmentType of employmentTypes) {
        const employmentTerm = EMPLOYMENT_TERMS[employmentType]?.[market];
        if (!employmentTerm) {
          throw new RangeError(`Unsupported employment type: ${employmentType}`);
        }

        for (const roleTerm of roleEntry.terms) {
          const query = `${localizeRoleTerm(roleTerm, market, chineseTitles)} ${employmentTerm}`;
          for (const provider of marketSources) {
            if (market === "CN") {
              const key = JSON.stringify([provider.id, query]);
              if (mainlandQueries.has(key)) continue;
              mainlandQueries.add(key);
            }
            plan.push({
              id: `${market}:${provider.id}:${roleFamily}:${employmentType}:${roleTerm}`,
              market,
              marketLabel: marketConfig.label,
              provider: provider.name,
              sourceId: provider.id,
              sourceType: provider.type,
              roleFamily,
              roleTitle,
              employmentType,
              query,
              access: provider.access,
              searchUrl: provider.searchUrl(query),
              sourceEvidence: provider.freshnessEvidence,
              status: "not_checked",
            });
          }
        }
      }
    }
  }
  return plan;
}

export function canonicalUrl(rawUrl) {
  if (!rawUrl) return null;
  try {
    const url = new URL(rawUrl);
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:utm_.+|ref|source|campaign|tracking)$/iu.test(key)) {
        url.searchParams.delete(key);
      }
    }
    url.searchParams.sort();
    return url.toString().replace(/\/$/u, "");
  } catch {
    return null;
  }
}

// The key duplicates share: the job's cleaned link, or its company, title and place.
export function jobIdentity(job) {
  return identity(job);
}

function identity(job) {
  const url = canonicalUrl(job.url);
  if (url) return `url:${url}`;
  return `sig:${[job.company, job.title, job.location].map(normalizeIdentityPart).join(":")}`;
}

function richness(job) {
  return [job.description, job.requirements, job.skills]
    .flatMap((value) => (Array.isArray(value) ? value : [value ?? ""]))
    .join(" ").length;
}

// Pay is merged on its own: the newest copy that shows readable pay wins, so a re-found job
// picks up pay it lacked or a changed range, and a copy without pay (or with digits in a
// site's private font) never erases pay already saved.
function mergedSalary(previous, job) {
  const salary =
    [job.salary, previous.salary].find((value) => payText(value)) ?? job.salary ?? previous.salary;
  return salary == null || salary === "" ? {} : { salary };
}

function latestTimestamp(left, right) {
  if (!left) return right;
  if (!right) return left;
  const leftTime = Date.parse(left);
  const rightTime = Date.parse(right);
  if (!Number.isFinite(leftTime)) return right;
  if (!Number.isFinite(rightTime)) return left;
  return rightTime > leftTime ? right : left;
}

function earlierTimestamp(left, right) {
  if (!left) return right;
  if (!right) return left;
  const leftTime = Date.parse(left);
  const rightTime = Date.parse(right);
  if (!Number.isFinite(leftTime)) return right;
  if (!Number.isFinite(rightTime)) return left;
  return rightTime < leftTime ? right : left;
}

export function deduplicateJobs(jobs) {
  if (!Array.isArray(jobs)) throw new TypeError("jobs must be an array");
  const byIdentity = new Map();

  for (const job of jobs) {
    const key = identity(job);
    const previous = byIdentity.get(key);
    if (!previous) {
      byIdentity.set(key, {
        ...job,
        postedTextAt: job.postedText ? (job.postedTextAt ?? job.lastSeenAt) : job.postedTextAt,
        targetEmploymentTypes: jobSearchTypes(job),
        url: canonicalUrl(job.url) ?? job.url,
        sources: job.source ? [job.source] : [],
        sourceTaskIds: [
          ...new Set([...(job.sourceTaskIds ?? []), job.sourceTaskId].filter(Boolean)),
        ],
      });
      continue;
    }

    const richer = richness(job) > richness(previous) ? job : previous;
    const postingCard = !job.postedText
      ? previous
      : !previous.postedText
        ? job
        : latestTimestamp(
              previous.postedTextAt ?? previous.lastSeenAt,
              job.postedTextAt ?? job.lastSeenAt,
            ) === (job.postedTextAt ?? job.lastSeenAt)
          ? job
          : previous;
    const tracked =
      previous.status && previous.status !== "new"
        ? previous
        : job.status && job.status !== "new"
          ? job
          : previous.status
            ? previous
            : job;
    byIdentity.set(key, {
      ...previous,
      ...richer,
      ...mergedSalary(previous, job),
      postedText: postingCard.postedText,
      postedTextAt: postingCard.postedTextAt ?? postingCard.lastSeenAt,
      targetEmploymentTypes: [...new Set([...jobSearchTypes(previous), ...jobSearchTypes(job)])],
      id: previous.id ?? richer.id,
      status: tracked.status ?? "new",
      statusUpdatedAt: tracked.statusUpdatedAt,
      everTracked: previous.everTracked || job.everTracked || (tracked.status ?? "new") !== "new",
      // Re-reading a richer card must not erase a paid judgment or an updated source deadline.
      ...(previous.selectedBy
        ? {
            selectedBy: previous.selectedBy,
            matchReasons: previous.matchReasons,
            missingRequirements: previous.missingRequirements,
            aiDropped: previous.aiDropped,
            dropReason: previous.dropReason,
          }
        : {}),
      expiresAt: job.expiresAt ?? previous.expiresAt,
      importedAt: earlierTimestamp(previous.importedAt, job.importedAt),
      firstSeenAt: earlierTimestamp(previous.firstSeenAt, job.firstSeenAt),
      lastSeenAt: latestTimestamp(previous.lastSeenAt, job.lastSeenAt),
      foundWith: { ...previous.foundWith, ...job.foundWith },
      url: canonicalUrl(richer.url) ?? richer.url ?? previous.url,
      sources: [...new Set([...previous.sources, job.source].filter(Boolean))],
      sourceTaskIds: [
        ...new Set(
          [
            ...(previous.sourceTaskIds ?? []),
            ...(job.sourceTaskIds ?? []),
            job.sourceTaskId,
          ].filter(Boolean),
        ),
      ],
    });
  }

  return [...byIdentity.values()];
}

function marketFromLocation(location = "") {
  const normalized = normalizeIdentityPart(location);
  if (/singapore|新加坡/u.test(normalized)) return "SG";
  if (/hongkong|香港/u.test(normalized)) return "HK";
  if (/china|中国|上海|深圳|北京|广州|杭州/u.test(normalized)) return "CN";
  return null;
}

export function assessJobPresentation(job, options = {}) {
  const task = options.task ?? options;
  const approvedRoles = options.approvedRoles?.length
    ? options.approvedRoles
    : [task?.roleTitle].filter(Boolean);
  const reviewReasons = [];
  if (!String(job?.title ?? "").trim() || !String(job?.url ?? "").trim())
    reviewReasons.push("critical_field_missing");
  const dataWarnings = [...new Set(job?.sourceFieldWarnings ?? [])];
  const company = String(job?.company ?? "").trim();
  const rawCompany = String(job?.rawCompany ?? "").trim();
  if (rawCompany && rawCompany !== company && !dataWarnings.length)
    dataWarnings.push(company ? "source_company_normalized" : "source_company_unresolved");
  const matcher = getTitleMatcher(approvedRoles);
  const match = matcher.match(job?.title);
  let fitLevel = "broad",
    fitReasons = ["limited_role_evidence"];
  if (match.named.length) {
    fitLevel = "strong";
    fitReasons = ["title_role_evidence"];
  } else if (match.family || match.keyword) {
    fitLevel = "adjacent";
    fitReasons = ["adjacent_role_evidence"];
  } else if (matcher.descriptionFits(job?.description)) {
    fitLevel = "adjacent";
    fitReasons = ["description_skill_evidence"];
  }
  return {
    reviewStatus: reviewReasons.length ? "needs_review" : "recommended",
    reviewReasons,
    fitLevel,
    fitReasons,
    dataWarnings,
  };
}

export function assessJobForReview(job, task) {
  const result = assessJobPresentation(job, task);
  return { status: result.reviewStatus, reasons: result.reviewReasons };
}

export function rankJob(job, profile) {
  const wantedSkills = new Set((profile.skills ?? []).map(normalizeIdentityPart));
  const matchedSkills = (job.skills ?? []).filter((skill) =>
    wantedSkills.has(normalizeIdentityPart(skill)),
  );
  const reasons = [];
  const flags = [];
  let score = 40 + Math.min(matchedSkills.length * 12, 36);

  if (matchedSkills.length > 0) {
    reasons.push(`${matchedSkills.length} matching skills`);
  }
  if ((profile.markets ?? []).includes(marketFromLocation(job.location))) {
    score += 10;
    reasons.push("target market");
  }
  if (job.verification === "source_checked") {
    score += 8;
    reasons.push("source checked");
  }

  if (job.postedAt && profile.now) {
    const ageDays = Math.floor((Date.parse(profile.now) - Date.parse(job.postedAt)) / 86_400_000);
    if (Number.isFinite(ageDays) && ageDays <= 7) {
      score += 8;
      reasons.push("recently posted");
    }
  }

  if (
    profile.preferredSchedule &&
    job.schedule &&
    normalizeIdentityPart(profile.preferredSchedule) !== normalizeIdentityPart(job.schedule)
  ) {
    score -= 10;
    flags.push("schedule_mismatch");
  }

  return {
    ...job,
    score: Math.max(0, Math.min(100, score)),
    excluded: false,
    reasons,
    flags,
  };
}
