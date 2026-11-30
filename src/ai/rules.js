// Rules that settle a listing before the model sees it. They are fixed checks on what the
// listing itself states, cost nothing, and give the same answer every time. A listing a
// rule leaves out is listed with the rule's reason beside the model's own drops, so the
// person can add it back by hand.

import { earlyCareerWording } from "../domain/early-career.js";

const SENIOR_TITLE =
  /\b(?:senior|sr\.?|manager|head|director|principal|a?vp|vice president|chief|lead)\b(?!\s+generation)/iu;
// An internship or trainee post can carry a senior word ("Product Manager Intern"). A
// department or recruiting phrase ("Manager, Student Affairs", "Graduate Recruitment
// Manager") does not make the post an early-career one.
const EARLY_TITLE = /\b(?:intern|internship|trainee|graduate|student)\b/iu;

// The rules every AI connection runs before its model: null runs none, {} only the title
// rule, and `minimumYears` adds the experience rule. Three years left out about half the
// listings the screening eval labels unsuitable; it also leaves out a few the person would
// have kept, which the job page lists with the rule's reason so they can be added back.
export const SCREENING_RULES = Object.freeze({ minimumYears: 3 });

// `minimumYears` is the experience a listing may ask for before it is left out; null turns
// that rule off. A listing that states no minimum is never left out for it.
export function ruleVerdict(listing, { minimumYears = null } = {}) {
  const title = String(listing?.title ?? "");
  if (SENIOR_TITLE.test(title) && !EARLY_TITLE.test(earlyCareerWording(title)))
    return {
      rule: "senior_title",
      reason: "Rule: the title is a senior post / 规则：标题是高级岗位",
    };
  const years = listing?.minimumYearsExperience;
  if (Number.isFinite(minimumYears) && Number.isFinite(years) && years >= minimumYears)
    return {
      rule: "minimum_years",
      reason: `Rule: asks for ${years}+ years of experience / 规则：要求 ${years} 年以上经验`,
    };
  return null;
}
