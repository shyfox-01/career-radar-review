// Other ways to apply for a MyCareersFuture job. MCF listings can be read by anyone, but
// applying needs Singpass, so citizens and PRs only. This finds the same job on a site that
// does not send the applicant back to MCF. Definitions: docs/mcf-other-channels.md.
import { createHash } from "node:crypto";
import { compressDescription } from "./screening.js";

export const MCF_SOURCE = "sg-mcf";
// Singapore sources searched for the same job, in order. Sources that need a sign-in report
// it and are skipped.
export const SEARCH_SOURCES = ["sg-jobstreet", "sg-indeed", "sg-efc", "sg-glints"];
export const BUDGET = Object.freeze({ searches: 4, details: 3, ms: 60_000 });

// Sites that copy listings from elsewhere. Applying there leads back to the original, so
// they are never offered as the employer's own page.
const aggregators =
  /(?:^|\.)(?:jooble\.org|workus\.org|foundit\.sg|nancie\.ai|salarypeak\.com|realanalystjobs\.com|jobrapido\.com|careerjet\.\w+|opentalent\.in|hirocareers\.com|adzuna\.\w+|glassdoor\.\w+|simplyhired\.\w+|talent\.com|whatjobs\.com|jora\.com|recruit\.net|jobsdb\.com|bebee\.com)$/iu;

// An employer's own posting lives on an applicant tracking system, a careers or jobs site,
// or a domain that carries the company's name. Only such results reach the model.
const trackingSystems =
  /(?:^|\.)(?:myworkdayjobs\.com|myworkdaysite\.com|greenhouse\.io|lever\.co|successfactors\.(?:com|eu)|smartrecruiters\.com|workable\.com|bamboohr\.com|icims\.com|taleo\.net|oraclecloud\.com|jobvite\.com|recruitee\.com|ashbyhq\.com|breezy\.hr|teamtailor\.com|zohorecruit\.\w+|personio\.\w+|pinpointhq\.com|recruiterbox\.com)$/iu;
const commonWords = new Set([
  "singapore",
  "group",
  "international",
  "technology",
  "technologies",
  "services",
  "solutions",
  "consulting",
  "consultants",
  "holdings",
  "global",
  "asia",
  "pacific",
  "trading",
  "engineering",
  "information",
  "financial",
  "limited",
  "private",
  "centre",
  "center",
  "national",
  "search",
  "associates",
]);

export function employerPage(value, names) {
  let host;
  try {
    host = new URL(value).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (isAggregator(value) || routesToMcf(value)) return false;
  if (trackingSystems.test(host) || /^(?:careers?|jobs?)\./u.test(host)) return true;
  const squashed = host.replace(/[^a-z0-9]/gu, "");
  return names
    .flatMap((name) => companyKey(name).split(" "))
    .some((word) => word.length >= 4 && !commonWords.has(word) && squashed.includes(word));
}

export function isAggregator(value) {
  try {
    return aggregators.test(new URL(value).hostname);
  } catch {
    return true;
  }
}

const mcfHost = /(?:^|\.)mycareersfuture\.gov\.sg$/iu;

export function routesToMcf(value) {
  try {
    return mcfHost.test(new URL(value).hostname);
  } catch {
    return false;
  }
}

// One address per page: no query string or fragment.
export function linkKey(value) {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.hostname.replace(/^www\./u, "")}${url.pathname.replace(/\/+$/u, "")}`;
  } catch {
    return String(value);
  }
}

const suffixes =
  /\b(?:pte|private|ltd|limited|llp|llc|inc|incorporated|co|corp|corporation|company|plc|bhd|sdn|singapore|sg|\(s\)|s)\b/gu;

export function companyKey(name = "") {
  return String(name)
    .toLowerCase()
    .replace(/\(s\)/gu, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(suffixes, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function sameCompany(names, candidate) {
  const other = companyKey(candidate);
  if (!other) return false;
  return names.map(companyKey).some((name) => {
    if (!name) return false;
    if (name === other) return true;
    const [short, long] = name.length <= other.length ? [name, other] : [other, name];
    return short.split(" ").length >= 2 && ` ${long} `.includes(` ${short} `);
  });
}

// Notes in brackets (reference numbers, contract length, location) say nothing about the role.
export function titleWords(title = "") {
  return new Set(
    String(title)
      .toLowerCase()
      .replace(/[([{（【][^)\]}）】]*[)\]}）】]/gu, " ")
      .replace(/[^\p{L}\p{N}+#]+/gu, " ")
      .split(" ")
      .filter(
        (word) =>
          word && !["and", "the", "of", "a", "an", "for", "to", "in", "at", "-"].includes(word),
      ),
  );
}

// Words inside brackets: the notes a poster adds to tell similar jobs apart (industry, team,
// pay). Reference numbers and contract terms are left out.
const generic = new Set([
  "contract",
  "months",
  "month",
  "year",
  "years",
  "ref",
  "no",
  "jd",
  "permanent",
  "urgent",
  "up",
  "to",
  "fresh",
  "grads",
  "welcome",
  "immediate",
]);
export function noteWords(title = "") {
  const notes = String(title).match(/[([{（【][^)\]}）】]*[)\]}）】]/gu) ?? [];
  return new Set(
    notes
      .join(" ")
      .toLowerCase()
      .replace(/[^\p{L}]+/gu, " ")
      .split(" ")
      .filter((word) => word.length > 1 && !generic.has(word)),
  );
}

// Both titles carry notes and the notes share nothing: two different jobs.
export function notesConflict(left, right) {
  const a = noteWords(left);
  const b = noteWords(right);
  return a.size > 0 && b.size > 0 && ![...a].some((word) => b.has(word));
}

export function titleScore(left, right) {
  const a = titleWords(left);
  const b = titleWords(right);
  if (!a.size || !b.size) return 0;
  const shared = [...a].filter((word) => b.has(word)).length;
  return shared / (a.size + b.size - shared);
}

export function companyNames(job) {
  return [job.company, job.hiringCompany].filter(Boolean);
}

// A recruiter often advertises several different jobs under one title, so for them a title
// match alone is not enough and the descriptions decide (model check).
const recruiter =
  /recruit|consult|staffing|talent|resourc|manpower|personnel|headhunt|persol|randstad|adecco|kelly services|hays|michael page|robert walters|sciente/iu;

export function postedByRecruiter(job) {
  return Boolean(job.hiringCompany) || recruiter.test(job.company ?? "");
}

// same: both company and title agree; unsure: company agrees and the title is close, or the
// title matches but a recruiter posted it; else different.
export function judge(job, candidate) {
  if (!sameCompany(companyNames(job), candidate.company)) return "different";
  if (notesConflict(job.title, candidate.title)) return "different";
  const score = titleScore(job.title, candidate.title);
  if (score >= 0.8) return postedByRecruiter(job) ? "unsure" : "same";
  return score >= 0.5 ? "unsure" : "different";
}

export async function findOtherChannel(
  job,
  {
    ledger = [],
    webSearch,
    pick,
    readPage,
    search,
    inspect,
    confirm,
    budget = BUDGET,
    clock = () => performance.now(),
  },
) {
  const started = clock();
  const seen = new Set([linkKey(job.url)]);
  const evidence = { searched: [], routedBack: [], rejected: [], skipped: [], web: null };
  let searches = 0;
  let details = 0;
  let tokens = 0;
  let incomplete = false;
  const outOfTime = () => clock() - started > budget.ms;

  // Returns the channel when this candidate is confirmed, else null.
  async function consider(candidate, via) {
    const key = linkKey(candidate.url);
    if (seen.has(key)) return null;
    seen.add(key);
    if (candidate.sourceId === MCF_SOURCE || routesToMcf(candidate.url)) {
      evidence.routedBack.push(candidate.url);
      return null;
    }
    let verdict = judge(job, candidate);
    if (verdict === "unsure" && confirm) {
      const answer = await confirm(job, candidate);
      tokens += answer.tokens ?? 0;
      verdict = answer.verdict === "same" ? "same" : "different";
    }
    if (verdict !== "same") {
      evidence.rejected.push({ url: candidate.url, verdict });
      return null;
    }
    // The candidate's own page decides whether applying goes back to MCF.
    if (inspect) {
      if (details >= budget.details || outOfTime()) {
        incomplete = true;
        return null;
      }
      details += 1;
      const page = await inspect(candidate.url);
      if (!page) {
        incomplete = true;
        evidence.skipped.push({ url: candidate.url, why: "detail_unreadable" });
        return null;
      }
      if (routesToMcf(page.finalUrl) || (page.applyLinks ?? []).some(routesToMcf)) {
        evidence.routedBack.push(candidate.url);
        return null;
      }
    }
    return {
      url: candidate.url,
      source: candidate.source ?? candidate.sourceId,
      sourceId: candidate.sourceId,
      title: candidate.title,
      company: candidate.company,
      via,
    };
  }

  // 1. Jobs already in the ledger from other Singapore sources.
  for (const candidate of ledger) {
    if (candidate.market && candidate.market !== "SG") continue;
    const channel = await consider(candidate, "ledger");
    if (channel) return done("found", channel);
  }
  // 2. The employer's own page: one web search by company and role. The model only picks
  // which result is the employer's posting of this job; code opens it, checks it does not
  // lead back to MCF, and the same-job check compares the page with the MCF description.
  if (webSearch && pick && readPage && confirm) {
    const company = job.hiringCompany || job.company;
    const web = await webSearch(`${company} ${job.title} careers Singapore`);
    searches += 1;
    const results = (web.results ?? [])
      .filter(({ url }) => employerPage(url, companyNames(job)) && !seen.has(linkKey(url)))
      .slice(0, 6);
    evidence.web = {
      status: web.status,
      results: web.results?.length ?? 0,
      offered: results.length,
    };
    if (web.status !== "ok") incomplete = true;
    if (results.length) {
      const choice = await pick(job, results);
      tokens += choice.tokens ?? 0;
      evidence.web.pick = choice.index;
      const chosen = results[choice.index - 1];
      if (chosen && details < budget.details) {
        details += 1;
        seen.add(linkKey(chosen.url));
        const page = await readPage(chosen.url);
        if (!page) {
          incomplete = true;
          evidence.skipped.push({ url: chosen.url, why: "page_unreadable" });
        } else if (routesToMcf(page.finalUrl) || (page.applyLinks ?? []).some(routesToMcf)) {
          evidence.routedBack.push(chosen.url);
        } else if (isAggregator(page.finalUrl)) {
          evidence.rejected.push({ url: page.finalUrl, verdict: "aggregator" });
        } else {
          const candidate = {
            url: page.finalUrl || chosen.url,
            title: page.heading || chosen.title,
            company,
            description: page.text,
          };
          if (notesConflict(job.title, candidate.title)) {
            evidence.rejected.push({ url: candidate.url, verdict: "different" });
          } else {
            const answer = await confirm(job, candidate);
            tokens += answer.tokens ?? 0;
            if (answer.verdict === "same")
              return done("found", {
                url: candidate.url,
                source: new URL(candidate.url).hostname.replace(/^www\./u, ""),
                sourceId: "web",
                title: candidate.title,
                company,
                via: "web",
              });
            evidence.rejected.push({ url: candidate.url, verdict: answer.verdict });
          }
        }
      }
    }
  }
  // 3. Job boards as the fallback: one search page per source, by role and company.
  const query = `${job.title} ${job.hiringCompany || job.company}`.replace(/\s+/gu, " ").trim();
  for (const sourceId of search ? SEARCH_SOURCES : []) {
    if (searches >= budget.searches + (webSearch ? 1 : 0) || outOfTime()) {
      incomplete = true;
      break;
    }
    searches += 1;
    const result = await search(sourceId, query);
    evidence.searched.push({ sourceId, status: result.status, cards: result.cards?.length ?? 0 });
    if (["login_required", "verification_required", "unreadable"].includes(result.status)) {
      incomplete = true;
      continue;
    }
    const ranked = (result.cards ?? [])
      .map((card) => ({ card, score: titleScore(job.title, card.title) }))
      .sort((left, right) => right.score - left.score);
    for (const { card } of ranked) {
      const channel = await consider(card, sourceId);
      if (channel) return done("found", channel);
    }
  }
  return done(incomplete ? "incomplete" : "mcf_only", null);

  function done(state, channel) {
    return { state, channel, evidence, tokens, searches, details, ms: clock() - started };
  }
}

// Asks the same-job workflow about one uncertain pair; anything but "same" is not a match.
export function confirmWith(run, workspace) {
  const side = ({ title, company, hiringCompany, description }) => ({
    title,
    company: [company, hiringCompany].filter(Boolean).join(" / "),
    description: compressDescription(description ?? "", 600),
  });
  return async (job, candidate) => {
    try {
      const output = await run({
        schema_version: "1",
        workspace_ref: workspace,
        pair_json: JSON.stringify({ a: side(job), b: side(candidate) }),
      });
      return { verdict: output.verdict, tokens: output.total_tokens ?? 0 };
    } catch {
      return { verdict: "unsure", tokens: 0 };
    }
  };
}

// Asks the employer-page workflow which search result, if any, is this job posted by the
// employer. Answers a result number (1-based) or 0.
export function pickWith(run, workspace) {
  return async (job, results) => {
    try {
      const output = await run({
        schema_version: "1",
        workspace_ref: workspace,
        job_json: JSON.stringify({
          title: job.title,
          company: [job.company, job.hiringCompany].filter(Boolean).join(" / "),
          description: compressDescription(job.description ?? "", 400),
        }),
        results_json: JSON.stringify(
          results.map(({ title, url, snippet }, index) => ({
            n: index + 1,
            title,
            url,
            snippet: (snippet ?? "").slice(0, 160),
          })),
        ),
      });
      return { index: Number(output.pick) || 0, tokens: output.total_tokens ?? 0 };
    } catch {
      return { index: 0, tokens: 0 };
    }
  };
}

// One row per MCF job, apart from the ledger: finding a channel never changes a decision.
export function createChannels(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS channels (
    workspace TEXT NOT NULL, url TEXT NOT NULL, state TEXT NOT NULL,
    channel_url TEXT, channel_source TEXT, channel_title TEXT,
    evidence TEXT NOT NULL, tokens INTEGER NOT NULL, ms REAL NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY (workspace, url)
  )`);
}

export function readChannels(db, workspace) {
  createChannels(db);
  return new Map(
    db
      .prepare("SELECT * FROM channels WHERE workspace=?")
      .all(workspace)
      .map((row) => [row.url, row]),
  );
}

export function saveChannel(db, workspace, url, result) {
  createChannels(db);
  db.prepare(
    `INSERT INTO channels (workspace,url,state,channel_url,channel_source,channel_title,
      evidence,tokens,ms,at) VALUES (?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(workspace,url) DO UPDATE SET state=excluded.state, channel_url=excluded.channel_url,
      channel_source=excluded.channel_source, channel_title=excluded.channel_title,
      evidence=excluded.evidence, tokens=excluded.tokens, ms=excluded.ms, at=excluded.at`,
  ).run(
    workspace,
    url,
    result.state,
    result.channel?.url ?? null,
    result.channel?.source ?? null,
    result.channel?.title ?? null,
    JSON.stringify({ ...result.evidence, searches: result.searches, details: result.details }),
    result.tokens,
    result.ms,
    new Date().toISOString(),
  );
}

export const channelId = (url) => createHash("sha256").update(url).digest("hex").slice(0, 16);
