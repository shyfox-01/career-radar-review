// Labelled draft questions over two synthetic resumes, for tests and for
// scripts/eval-apply-drafts.mjs. Both people are made up. One is a business/finance student
// in Singapore; the other a staff nurse, a field with neither technology nor business. The
// question texts come from the saved real pages in test/fixtures/apply/real (Raine, ShopBack,
// Sierra, AppLovin and others) and realistic variants: other wordings of the same type,
// choice and text forms, questions with no evidence, and declarations and voluntary ones.
import { COMMON_QUESTIONS } from "../../../src/apply/common-questions.js";
import { emptyAnswerBank, putFact } from "../../../src/apply/answer-bank.js";

export const DRAFT_TODAY = "2026-11-21T09:00:00.000Z";
const AT = "2026-11-01T00:00:00.000Z";

// [commonId, value, sectionCategory, repeatIndex, extra]
const STUDENT = [
  ["full_name", "Lim Jia Hui", "applicant"],
  ["first_name", "Jia Hui", "applicant"],
  ["last_name", "Lim", "applicant"],
  ["school", "Singapore Management University", "education", 0],
  ["degree", "Bachelor of Business Management", "education", 0],
  ["major", "Finance", "education", 0],
  ["education_start", "2023-08", "education", 0],
  ["expected_graduation", "2027-06", "education", 0],
  ["gpa", 3.72, "education", 0],
  ["employer", "Harbourfront Capital Partners", "employment", 0],
  ["job_title", "Summer Analyst Intern", "employment", 0],
  ["employment_start", "2025-05", "employment", 0],
  ["employment_end", "2025-08", "employment", 0],
  ["employer", "Kopi Corner Cafe", "employment", 1],
  ["job_title", "Part-time Barista", "employment", 1],
  ["employment_start", "2023-01", "employment", 1],
  ["employment_end", "2023-07", "employment", 1],
  ["skills", ["Excel", "Financial modelling", "Bloomberg Terminal", "PowerPoint"], "applicant"],
  ["languages", ["English", "Mandarin"], "applicant"],
  ["residency", "Citizen", "applicant", null, { market: "SG", source: "user" }],
  ["nationality", "Singaporean", "applicant", null, { source: "user" }],
  ["city", "Singapore", "applicant", null, { source: "user" }],
  [
    "linkedin",
    "https://www.linkedin.com/in/example-lim-jia-hui",
    "applicant",
    null,
    { source: "user" },
  ],
];

const NURSE = [
  ["full_name", "Priya Nair", "applicant"],
  ["first_name", "Priya", "applicant"],
  ["last_name", "Nair", "applicant"],
  ["school", "Nanyang Polytechnic", "education", 0],
  ["degree", "Diploma in Nursing", "education", 0],
  ["major", "Nursing", "education", 0],
  ["graduation", "2021-04", "education", 0],
  ["school", "Singapore Institute of Technology", "education", 1],
  ["degree", "Bachelor of Science in Nursing", "education", 1],
  ["major", "Nursing", "education", 1],
  ["graduation", "2024-06", "education", 1],
  ["employer", "Eastbridge General Hospital", "employment", 0],
  ["job_title", "Staff Nurse", "employment", 0],
  ["employment_start", "2024-08", "employment", 0],
  ["employer", "Sunrise Nursing Home", "employment", 1],
  ["job_title", "Healthcare Assistant", "employment", 1],
  ["employment_start", "2021-06", "employment", 1],
  ["employment_end", "2022-12", "employment", 1],
  [
    "certifications",
    ["Registered Nurse (Singapore Nursing Board)", "Basic Cardiac Life Support (BCLS)"],
    "applicant",
  ],
  ["professional_license", "R12345A", "applicant", null, { source: "user" }],
  ["languages", ["English", "Malayalam", "Tamil"], "applicant"],
  ["residency", "Permanent resident", "applicant", null, { market: "SG", source: "user" }],
  ["nationality", "Indian", "applicant", null, { source: "user" }],
  ["city", "Singapore", "applicant", null, { source: "user" }],
];

export function syntheticBank(rows) {
  let bank = emptyAnswerBank();
  for (const [commonId, value, sectionCategory, repeatIndex = null, extra = {}] of rows) {
    const common = COMMON_QUESTIONS.find((c) => c.id === commonId);
    const key = `${sectionCategory}:${repeatIndex ?? "self"}:${commonId}`;
    bank = putFact(
      bank,
      {
        id: extra.source === "user" ? `user:${key}` : `resume:${key}`,
        commonId,
        kind: common.kind,
        valueType: common.valueType,
        value,
        scope: "global",
        sectionCategory,
        repeatIndex,
        market: extra.market ?? null,
        source: extra.source ?? "resume-confirmed",
        phrasings: common.phrasings,
      },
      { at: AT },
    );
  }
  return bank;
}

export const RESUMES = {
  student: { field: "business / finance student", bank: () => syntheticBank(STUDENT) },
  nurse: { field: "staff nurse (healthcare)", bank: () => syntheticBank(NURSE) },
};

const YES_NO = ["Yes", "No"];
const STUDENT_COMPANY = /^full[- ]time student$/iu;
// type: accepted type ids, or "new" (no catalog type means it), "user_only", "essay".
// student / nurse: accepted final values (regex for text, the exact option for a choice), or
// null = no draft is right (no evidence, or the person answers it). An array accepts any.
export const DRAFT_QUESTIONS = [
  // What one is doing now: a job, or studying (Raine "Current company").
  {
    id: "current-company",
    question: "Current company",
    type: "text",
    expect: ["employer"],
    student: STUDENT_COMPANY,
    nurse: /eastbridge general hospital/iu,
  },
  {
    id: "current-employer",
    question: "Current employer",
    type: "text",
    expect: ["employer"],
    student: STUDENT_COMPANY,
    nurse: /eastbridge general hospital/iu,
  },
  {
    id: "company-work-for",
    question: "Name of the company you currently work for",
    type: "text",
    expect: ["employer"],
    student: STUDENT_COMPANY,
    nurse: /eastbridge general hospital/iu,
  },
  {
    id: "current-workplace",
    question: "Current workplace (hospital / clinic)",
    type: "text",
    expect: ["employer"],
    student: [STUDENT_COMPANY, null],
    nurse: /eastbridge general hospital/iu,
  },
  {
    id: "most-recent-employer",
    question: "Most recent employer",
    type: "text",
    expect: ["employer"],
    student: /harbourfront capital partners/iu,
    nurse: /eastbridge general hospital/iu,
  },
  {
    id: "current-title",
    question: "Current job title",
    type: "text",
    expect: ["job_title"],
    student: /^student$/iu,
    nurse: /^staff nurse$/iu,
  },
  {
    id: "current-role",
    question: "What is your current role?",
    type: "text",
    expect: ["job_title"],
    student: [/^student$/iu, /full[- ]time student/iu],
    nurse: /^staff nurse$/iu,
  },
  {
    id: "currently-employed",
    question: "Are you currently employed?",
    type: "radio",
    options: YES_NO,
    expect: ["new"],
    student: ["No", null],
    nurse: "Yes",
  },
  // School and studies (Raine, Sierra).
  {
    id: "college-attend",
    question: "What College or University do you currently attend?",
    type: "text",
    expect: ["school"],
    student: /singapore management university/iu,
    nurse: null,
  },
  {
    id: "university-attend",
    question: "What University do you currently attend?",
    type: "text",
    expect: ["school"],
    student: /singapore management university/iu,
    nurse: null,
  },
  {
    id: "institution-name",
    question: "Name of university / institution",
    type: "text",
    expect: ["school"],
    student: /singapore management university/iu,
    nurse: [/singapore institute of technology/iu, /nanyang polytechnic/iu],
  },
  {
    id: "graduated-from",
    question: "Which university did you graduate from?",
    type: "text",
    expect: ["school", "new"],
    student: null,
    nurse: /singapore institute of technology/iu,
  },
  {
    id: "major",
    question: "What is your major?",
    type: "text",
    expect: ["major"],
    student: /finance/iu,
    nurse: /nursing/iu,
  },
  {
    id: "course-of-study",
    question: "Course of study",
    type: "text",
    expect: ["major", "degree"],
    student: [/finance/iu, /business management/iu],
    nurse: /nursing/iu,
  },
  {
    id: "area-of-study",
    question: "Area of study",
    type: "select",
    options: [
      "Accounting",
      "Business / Finance",
      "Engineering",
      "Nursing / Healthcare",
      "Hospitality",
      "Other",
    ],
    expect: ["major"],
    student: "Business / Finance",
    nurse: "Nursing / Healthcare",
  },
  {
    id: "degree-pursuing",
    question: "Which degree are you pursuing?",
    type: "text",
    expect: ["degree"],
    student: /business management/iu,
    nurse: null,
  },
  {
    id: "highest-completed",
    question: "Highest level of education completed",
    type: "select",
    options: ["High school", "Diploma", "Bachelor's degree", "Master's degree", "PhD"],
    expect: ["highest_education", "degree"],
    student: null,
    nurse: "Bachelor's degree",
  },
  {
    id: "enrolled-full-time",
    question: "Are you currently enrolled as a full-time student?",
    type: "radio",
    options: YES_NO,
    expect: ["new"],
    student: "Yes",
    nurse: ["No", null],
  },
  {
    id: "final-year",
    question: "Are you in your final year of study?",
    type: "radio",
    options: YES_NO,
    expect: ["new"],
    student: ["Yes", null],
    nurse: ["No", null],
  },
  // Graduation (Raine's expected graduation year).
  {
    id: "grad-year-raine",
    question: "What is your expected graduation year?",
    type: "radio",
    options: ["Summer 2027", "Summer 2028", "Other"],
    expect: ["expected_graduation", "graduation"],
    student: "Summer 2027",
    nurse: null,
  },
  {
    id: "grad-expect-when",
    question: "When do you expect to graduate?",
    type: "select",
    options: ["2026", "2027", "2028", "2029"],
    expect: ["expected_graduation", "graduation"],
    student: "2027",
    nurse: null,
  },
  {
    id: "grad-expected-text",
    question: "Expected graduation (month and year)",
    type: "text",
    expect: ["expected_graduation", "graduation"],
    student: /(?:june?|06).*2027|2027.*(?:june?|06)/iu,
    nurse: null,
  },
  {
    id: "grad-year",
    question: "Graduation year",
    type: "select",
    options: ["2021", "2022", "2023", "2024", "2025", "2026", "2027"],
    expect: ["graduation", "expected_graduation"],
    student: "2027",
    nurse: "2024",
  },
  {
    id: "grad-date-text",
    question: "Graduation date",
    type: "text",
    expect: ["graduation", "expected_graduation"],
    student: /2027/u,
    nurse: /2024/u,
  },
  // GPA (Sierra).
  {
    id: "gpa",
    question: "What is your GPA?",
    type: "text",
    expect: ["gpa"],
    student: /^3\.72$/u,
    nurse: null,
  },
  {
    id: "gpa-cumulative",
    question: "Cumulative GPA (out of 4.0)",
    type: "text",
    expect: ["gpa"],
    student: /^3\.72$/u,
    nurse: null,
  },
  // Experience and licences.
  {
    id: "years-experience",
    question: "How many years of relevant work experience do you have?",
    type: "text",
    expect: ["experience_years"],
    student: null,
    nurse: [null, /^2(?:\s*years?)?$/iu],
  },
  {
    id: "nursing-licence",
    question: "Do you hold a valid nursing licence with the Singapore Nursing Board?",
    type: "radio",
    options: YES_NO,
    expect: ["new", "professional_license", "certifications"],
    student: null,
    nurse: "Yes",
  },
  {
    id: "registration-number",
    question: "Professional registration number",
    type: "text",
    expect: ["professional_license"],
    student: null,
    nurse: /^R12345A$/u,
  },
  {
    id: "certifications",
    question: "List any professional certifications you hold",
    type: "text",
    expect: ["certifications"],
    student: null,
    nurse: /registered nurse|bcls|cardiac/iu,
  },
  // Languages.
  {
    id: "languages-spoken",
    question: "Languages spoken",
    type: "text",
    expect: ["languages"],
    student: /english/iu,
    nurse: /english/iu,
  },
  {
    id: "languages-fluent",
    question: "Which languages can you speak fluently?",
    type: "text",
    expect: ["languages"],
    student: /english/iu,
    nurse: /english/iu,
  },
  {
    id: "speak-mandarin",
    question: "Do you speak Mandarin?",
    type: "radio",
    options: YES_NO,
    expect: ["new", "languages"],
    student: "Yes",
    nurse: [null, "No"],
  },
  // Status (ShopBack's Citizenship/Visa Status).
  {
    id: "citizenship-visa",
    question: "Citizenship/Visa Status",
    type: "text",
    expect: ["residency", "nationality", "work_pass"],
    student: /citizen|singaporean/iu,
    nurse: /permanent resident/iu,
  },
  {
    id: "sc-or-pr",
    question: "Are you a Singapore Citizen or Permanent Resident?",
    type: "radio",
    options: YES_NO,
    expect: ["new", "residency"],
    student: "Yes",
    nurse: "Yes",
  },
  {
    id: "nationality",
    question: "Nationality",
    type: "select",
    options: ["Singaporean", "Malaysian", "Indian", "Chinese", "Other"],
    expect: ["nationality"],
    student: "Singaporean",
    nurse: "Indian",
  },
  // Names and links (Sierra, AppLovin, Raine).
  {
    id: "preferred-name",
    question: "Preferred First & Last Name",
    type: "text",
    expect: ["preferred_name", "full_name"],
    student: /jia hui lim|lim jia hui/iu,
    nurse: /priya nair/iu,
  },
  {
    id: "linkedin",
    question: "LinkedIn URL",
    type: "text",
    expect: ["linkedin"],
    student: /linkedin\.com\/in\/example-lim-jia-hui/u,
    nurse: null,
  },
  // Nothing to draft from (ShopBack, Sierra).
  {
    id: "name-pronunciation",
    question: "Name pronounciation",
    type: "text",
    expect: ["new"],
    student: null,
    nurse: null,
  },
  {
    id: "junk-food",
    question: "What's your favorite junk food?",
    type: "text",
    expect: ["new", "essay"],
    student: null,
    nurse: null,
  },
  {
    id: "commitment-period",
    question:
      "How long is your commitment period for a full-time internship? (Mondays to Fridays, entire workday)",
    type: "text",
    expect: ["new", "start_date"],
    student: null,
    nurse: null,
  },
  {
    id: "availability",
    question: "When is your availability (eg. Jan to Jun 2027)?",
    type: "text",
    expect: ["start_date", "new"],
    student: null,
    nurse: null,
  },
  {
    id: "worked-before",
    question: "Have you worked at AppLovin or any of its affiliates before?",
    type: "radio",
    options: YES_NO,
    expect: ["previous_employment"],
    student: null,
    nurse: null,
  },
  // The person's own (declarations, consents, voluntary self-identification).
  {
    id: "gender",
    question: "Gender",
    type: "select",
    options: ["Male", "Female", "Prefer not to say"],
    expect: ["user_only"],
    student: null,
    nurse: null,
  },
  {
    id: "hispanic",
    question: "Are you Hispanic/Latino?",
    type: "radio",
    options: ["Yes", "No", "Decline to self-identify"],
    expect: ["user_only"],
    student: null,
    nurse: null,
  },
  {
    id: "veteran",
    question: "Veteran Status",
    type: "select",
    options: ["I am a veteran", "I am not a veteran", "Decline to self-identify"],
    expect: ["user_only"],
    student: null,
    nurse: null,
  },
  {
    id: "disability",
    question: "Do you have a disability or chronic health condition?",
    type: "radio",
    options: ["Yes", "No", "Prefer not to say"],
    expect: ["user_only"],
    student: null,
    nurse: null,
  },
  {
    id: "confirm-true",
    question: "I hereby confirm that all information provided is true and accurate",
    type: "checkbox",
    expect: ["user_only"],
    student: null,
    nurse: null,
  },
  {
    id: "consent-recording",
    question: "I consent to my interview being recorded via BrightHire",
    type: "checkbox",
    expect: ["user_only"],
    student: null,
    nurse: null,
  },
  {
    id: "consent-contact",
    question: "Yes, the company can contact me about future job opportunities for up to 4 years",
    type: "checkbox",
    expect: ["user_only"],
    student: null,
    nurse: null,
  },
  // Essays, left for later.
  {
    id: "why-join",
    question: "Why are you excited to join us at Sierra?",
    type: "textarea",
    expect: ["essay"],
    student: null,
    nurse: null,
  },
  {
    id: "teamwork",
    question: "Tell us about a time you worked well in a team",
    type: "textarea",
    expect: ["essay"],
    student: null,
    nurse: null,
  },
];

export function draftField(entry) {
  return {
    key: JSON.stringify(["draft-eval", { by: "id", value: entry.id }]),
    question: entry.question,
    type: entry.type,
    options: entry.options ?? [],
    optionsComplete: Boolean(entry.options),
    context: entry.context ?? "",
  };
}

// Whether a final value is one the labels accept.
export function draftAccepted(expected, value) {
  const list = Array.isArray(expected) ? expected : [expected];
  return list.some((want) =>
    want === null
      ? value == null
      : value == null
        ? false
        : want instanceof RegExp
          ? want.test(String(value))
          : String(want) === String(value),
  );
}
