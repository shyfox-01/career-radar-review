import { readFileSync } from "node:fs";
import { foldName as normalize } from "../../public/text-fold.js";

// The roles suggested from a resume when no AI connection suggests them. The list is built
// from job-site samples and curated ISCO-08 supplements (scripts/build-role-catalog.mjs):
// each role has the title spellings employers use, keywords learned from its listings, and
// how many employers posted it. Keywords are matched as whole words, so a short one such as
// "ai" or "api" does not match inside "email" or "capital".
const ROLE_CATALOG = Object.freeze(
  JSON.parse(readFileSync(new URL("./role-catalog.json", import.meta.url), "utf8")).map((role) =>
    Object.freeze(role),
  ),
);

// How many roles are suggested at most.
export const MAX_ROLE_SUGGESTIONS = 12;
export const MAX_APPROVED_ROLES = 12;
export const MAX_SHOWN_ROLES = 300;

function uniqueNormalized(values) {
  const result = [];
  const seen = new Set();
  for (const value of Array.isArray(values) ? values : []) {
    const clean = normalize(value);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
  }
  return result;
}

const patterns = new Map();
// Whether `text` holds `term` as a whole word or phrase, plural included. Chinese has no
// spaces between words, so a Chinese term is found anywhere.
export function containsTerm(text, term) {
  const clean = normalize(term);
  if (!clean) return false;
  if (/\p{Script=Han}/u.test(clean)) return text.includes(clean);
  let pattern = patterns.get(clean);
  if (!pattern) {
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}s?(?![\\p{L}\\p{N}])`, "u");
    patterns.set(clean, pattern);
  }
  return pattern.test(text);
}

export function matchingTerms(haystack, terms, limit = 5) {
  const hits = [...new Set(terms.filter((term) => containsTerm(haystack, term)).map(normalize))];
  // Prefer the full phrase: its component words and plural variants are the same evidence.
  return hits
    .filter(
      (term) => !hits.some((other) => other.length > term.length && containsTerm(other, term)),
    )
    .slice(0, limit);
}

function supportFor(role, postingSupport) {
  const direct = Number(postingSupport?.[role.id]);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const byTitle = Number(postingSupport?.[role.title]);
  return Number.isFinite(byTitle) && byTitle > 0 ? byTitle : 0;
}

// A role is suggested only on evidence: the resume names it, or shows two of its keywords,
// or the person said they want it, emphasised one of its skills, or job postings support it.
// A single shared word such as "analytics" is not enough, so a resume from a field the list
// does not cover gets fewer suggestions instead of unrelated ones.
export function suggestRoles({
  resumeText = "",
  preferences = {},
  postingSupport = {},
  exclude = [],
} = {}) {
  const excludedTitles = new Set(uniqueNormalized(exclude));
  const resume = normalize(resumeText).slice(0, 60_000);
  const interests = uniqueNormalized(preferences.roleInterests).slice(0, 30);
  const skills = uniqueNormalized(preferences.emphasizedSkills).slice(0, 30);
  const industries = uniqueNormalized(preferences.industries).slice(0, 20);
  const exclusions = uniqueNormalized(preferences.excludedWork).slice(0, 20);
  const preferenceText = [...interests, ...skills, ...industries].join(" | ");
  const exclusionText = exclusions.join(" | ");

  // A veterinary nurse or video editor names a different occupation from a nurse or editor.
  // Mask only the longer title's occurrences: a separate nursing job remains evidence.
  const namedTitles = uniqueNormalized(
    ROLE_CATALOG.flatMap((role) => [role.title, role.zh, ...role.aliases]),
  ).filter((term) => containsTerm(resume, term));
  const titleEvidence = new Map();
  function hasTitleEvidence(term) {
    if (titleEvidence.has(term)) return titleEvidence.get(term);
    let text = resume;
    for (const longer of namedTitles) {
      if (longer.length <= term.length || !containsTerm(longer, term)) continue;
      text = /\p{Script=Han}/u.test(longer)
        ? text.replaceAll(longer, " ")
        : text.replace(new RegExp(patterns.get(longer).source, "gu"), " ");
    }
    const supported = containsTerm(text, term);
    titleEvidence.set(term, supported);
    return supported;
  }

  return (
    ROLE_CATALOG.map((role) => {
      const titleTerms = [role.title, ...(role.zh ? [role.zh] : []), ...role.aliases].map(
        normalize,
      );
      const allHits = matchingTerms(resume, [...titleTerms, ...role.keywords], Infinity).filter(
        (term) => !titleTerms.includes(term) || hasTitleEvidence(term),
      );
      const titleHits = allHits.filter((term) => titleTerms.includes(term)).slice(0, 5);
      const keywordHits = allHits.filter((term) => !titleTerms.includes(term)).slice(0, 8);
      const resumeHits = [...titleHits, ...keywordHits].slice(0, 5);
      const skillHits = matchingTerms(skills.join(" | "), role.keywords);
      const industryHits = matchingTerms(industries.join(" | "), role.keywords);
      const exactInterest = interests.find((item) => titleTerms.includes(item));
      const adjacentInterest = interests.find(
        (item) =>
          titleTerms.some((term) => containsTerm(term, item) || containsTerm(item, term)) ||
          role.keywords.some(
            (term) => containsTerm(normalize(term), item) || containsTerm(item, term),
          ),
      );
      const postingCount = supportFor(role, postingSupport);
      const excludedHits = matchingTerms(exclusionText, [...titleTerms, ...role.keywords], 3);
      const supported =
        titleHits.length > 0 ||
        keywordHits.length >= 2 ||
        Boolean(exactInterest || adjacentInterest) ||
        skillHits.length > 0 ||
        postingCount > 0;

      // The resume naming the role counts more than sharing one of its keywords.
      const resumeScore = Math.min(45, titleHits.length * 15 + keywordHits.length * 6);
      const preferenceScore = Math.min(
        25,
        (exactInterest ? 18 : adjacentInterest ? 12 : 0) +
          skillHits.length * 4 +
          industryHits.length * 2,
      );
      const postingScore = Math.min(20, Math.round(Math.log2(postingCount + 1) * 4));
      const marketPrior = preferenceText ? 6 : 10;
      const exclusionPenalty = Math.min(35, excludedHits.length * 15);
      const evidence = [];
      if (exactInterest || adjacentInterest)
        evidence.push(`Stated preference: ${exactInterest ?? adjacentInterest}`);
      if (resumeHits.length) evidence.push(`Resume evidence: ${resumeHits.join(", ")}`);
      if (skillHits.length) evidence.push(`Skill emphasis: ${skillHits.join(", ")}`);
      if (industryHits.length) evidence.push(`Industry alignment: ${industryHits.join(", ")}`);
      if (postingCount) evidence.push(`Posting sample support: ${postingCount}`);
      if (excludedHits.length)
        evidence.push(`Possible exclusion overlap: ${excludedHits.join(", ")}`);

      return {
        supported,
        employers: role.employers ?? 0,
        suggestion: {
          id: role.id,
          family: role.family,
          title: role.title,
          zh: role.zh,
          score: Math.max(
            0,
            Math.min(
              100,
              resumeScore + preferenceScore + postingScore + marketPrior - exclusionPenalty,
            ),
          ),
          evidence,
          source: "catalog",
          selected: false,
        },
      };
    })
      .filter((entry) => entry.supported)
      // Between equal matches, the role more employers post comes first.
      .sort(
        (left, right) =>
          right.suggestion.score - left.suggestion.score ||
          right.employers - left.employers ||
          left.suggestion.title.localeCompare(right.suggestion.title, "en"),
      )
      .map((entry) => entry.suggestion)
      .filter((role) => !excludedTitles.has(normalize(role.title)))
      .slice(0, MAX_ROLE_SUGGESTIONS)
  );
}

// The AI's roles come first, in its order, and the list's own evidence-backed roles fill the
// remaining places. A title both name is shown once, as the AI's. An AI role has no match
// score; its `score` only keeps the AI's order when the search plan is sorted.
export function mergeRoleSuggestions(aiRoles = [], catalogRoles = []) {
  const merged = [];
  const seen = new Set();
  for (const [index, item] of aiRoles.entries()) {
    const key = normalize(item.title);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push({
      id: `ai_${key.replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_|_$/gu, "")}`,
      family: "ai",
      title: item.title,
      zh: item.zh || null,
      score: Math.max(1, 100 - index),
      evidence: item.why ? [`AI: ${item.why}`] : [],
      source: "ai",
      selected: false,
    });
  }
  for (const item of catalogRoles) {
    if (merged.length >= MAX_ROLE_SUGGESTIONS) break;
    const key = normalize(item.title);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged.slice(0, MAX_ROLE_SUGGESTIONS);
}

// Fill the old slots first so checked cards keep their place whenever replacements exist.
// No new evidence means no replacement, rather than silently deleting the old choices.
export function refreshRoleSuggestions(previous = [], candidates = [], keep = [], exclude = []) {
  const kept = new Set(uniqueNormalized(keep));
  const current = previous.slice(0, MAX_ROLE_SUGGESTIONS).map((role) => ({
    ...role,
    selected: kept.has(normalize(role.title)),
    fresh: false,
  }));
  const seen = new Set([
    ...uniqueNormalized(exclude),
    ...current.map((role) => normalize(role.title)),
  ]);
  const capacity = MAX_ROLE_SUGGESTIONS - current.filter((role) => role.selected).length;
  const additions = [];
  for (const role of candidates) {
    if (additions.length >= capacity) break;
    const key = normalize(role.title);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    additions.push({ ...role, selected: false, fresh: true });
  }
  if (!additions.length) return { suggestions: current, addedCount: 0, exhausted: capacity > 0 };
  const queue = [...additions];
  const suggestions = current.flatMap((role) => {
    if (role.selected) return [role];
    return queue.length ? [queue.shift()] : [];
  });
  suggestions.push(...queue);
  return { suggestions, addedCount: additions.length, exhausted: false };
}

// Chinese titles to search mainland boards with, from suggestions that carry one.
export function chineseTitlesFrom(suggestions) {
  return new Map(
    (Array.isArray(suggestions) ? suggestions : [])
      .filter((item) => item?.title && item?.zh)
      .map((item) => [normalize(item.title), String(item.zh)]),
  );
}

export function normalizeApprovedRoles(input) {
  if (!Array.isArray(input)) throw new TypeError("Approved roles must be an array");
  const output = [];
  const seen = new Set();
  for (const value of input) {
    const title = String(value ?? "")
      .normalize("NFKC")
      .replace(/\s+/gu, " ")
      .trim();
    if (!title) continue;
    if (title.length > 80 || /[<>\u0000-\u001F\u007F]/u.test(title)) {
      throw new TypeError("Unsupported role title");
    }
    const key = title.toLocaleLowerCase("en");
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(title);
  }
  if (output.length > MAX_APPROVED_ROLES)
    throw new RangeError("Approved roles may contain at most 12 titles / 每次搜索最多 12 个岗位");
  return output;
}

// Mainland job boards index Chinese titles; an approved English title alone finds almost nothing there.
const CN_ROLE_TERMS = new Map(
  ROLE_CATALOG.flatMap((role) =>
    [role.title, ...role.aliases].map((name) => [normalize(name), role.zh]),
  ),
);

// `chineseTitles` maps other English titles to the Chinese ones to search with, such as the
// Chinese titles an AI gave with the roles it suggested.
export function localizeRoleTerm(term, market, chineseTitles = null) {
  if (market !== "CN") return term;
  const text = String(term ?? "").trim();
  // A title the user typed in Chinese, or one outside the catalog, is used exactly as written.
  if (!text || /\p{Script=Han}/u.test(text)) return text;
  return CN_ROLE_TERMS.get(normalize(text)) ?? chineseTitles?.get(normalize(text)) ?? text;
}

export { ROLE_CATALOG, normalize as normalizeRoleTitle };
