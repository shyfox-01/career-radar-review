// Turns one applicant of test/fixtures/apply/holdout/applicants.json into what the app keeps for
// a person who approved those facts: answer-bank facts for what the app has a question for,
// the person's templates for short approved answers, and a resume text holding everything
// (facts the bank has no question for, and the longer approved answers). Used only by the
// holdout exam (scripts/holdout-exam.mjs); nothing here is tuned to the exam pages.
import { COMMON_QUESTIONS } from "../src/apply/common-questions.js";
import { emptyAnswerBank, putFact } from "../src/apply/answer-bank.js";
import { confirmTemplate, confirmType, emptyQuestionTypes } from "../src/apply/question-types.js";

const AT = "2026-11-01T00:00:00.000Z";
const EXAM_DAY = "2026-11-22";

const money = (text) => {
  const numbers = String(text ?? "")
    .replace(/,/gu, "")
    .match(/\d+(?:\.\d+)?/gu);
  return numbers ? Number(numbers[0]) : null;
};

export function buildLibrary(person) {
  const f = person.facts;
  let bank = emptyAnswerBank();
  const put = (commonId, value, section = "applicant", repeatIndex = null, extra = {}) => {
    if (value === null || value === undefined || value === "") return;
    const common = COMMON_QUESTIONS.find((c) => c.id === commonId);
    const key = `${section}:${repeatIndex ?? "self"}:${commonId}`;
    bank = putFact(
      bank,
      {
        id: `user:${key}`,
        commonId,
        kind: common.kind,
        valueType: common.valueType,
        value,
        scope: "global",
        sectionCategory: section,
        repeatIndex,
        market: extra.market ?? null,
        source: extra.source ?? "resume-confirmed",
        phrasings: common.phrasings,
      },
      { at: AT },
    );
  };
  put("full_name", f.name.legal);
  put("legal_name", f.name.legal);
  put("first_name", f.name.given);
  put("last_name", f.name.family);
  put("middle_name", f.name.middle ?? null);
  put("preferred_name", f.name.preferredFirst);
  put("chinese_name", f.name.chinese ?? null);
  put("birth_date", f.dateOfBirth ?? null);
  put("email", f.contact.email);
  put("phone", f.contact.phone);
  put("phone_country_code", "+65");
  put("address", f.address.line);
  put("city", f.address.city);
  put("postal_code", f.address.postalCode);
  put("country", f.address.country);
  put("nationality", f.nationality.replace(/\s*\(.*\)$/u, ""), "applicant", null, {
    source: "user",
  });
  const sg = { market: "SG", source: "user" };
  if (
    /citizen: may work in Singapore/iu.test(f.workRights) ||
    /^Singapore citizen/iu.test(f.workRights)
  ) {
    put("residency", "Citizen", "applicant", null, sg);
    put("needs_sponsorship", false, "applicant", null, sg);
    put("work_authorized", true, "applicant", null, sg);
  } else if (/Permanent Resident/iu.test(f.workRights)) {
    put("residency", "Permanent resident", "applicant", null, sg);
    put("needs_sponsorship", false, "applicant", null, sg);
    put("work_authorized", true, "applicant", null, sg);
  } else if (/S Pass/iu.test(f.workRights)) {
    put("work_pass", "S Pass", "applicant", null, sg);
    put("needs_sponsorship", true, "applicant", null, sg);
  }
  put(
    "skills",
    f.skills.map((s) => String(s)),
  );
  put(
    "languages",
    f.languages.map((l) => l.language),
  );
  if (f.drivingLicence !== undefined)
    put("driving_license", !/^none$/iu.test(String(f.drivingLicence)));
  if (f.links?.linkedin) put("linkedin", f.links.linkedin, "applicant", null, { source: "user" });
  if (f.links?.portfolio)
    put("portfolio", f.links.portfolio, "applicant", null, { source: "user" });
  const certs = [
    ...(f.registrations ?? []).map((r) => `${r.type} (${r.body})`),
    ...(f.certifications ?? []).map((c) => c.name),
  ];
  if (certs.length) put("certifications", certs);
  const snb = (f.registrations ?? []).find((r) => r.number);
  if (snb) put("professional_license", snb.number, "applicant", null, { source: "user" });
  (f.education ?? []).forEach((e, i) => {
    put("school", e.school, "education", i);
    put("degree", e.qualification, "education", i);
    if (e.field) put("major", e.field, "education", i);
    if (e.start) put("education_start", e.start, "education", i);
    if (e.end)
      put(
        e.end > EXAM_DAY.slice(0, 7) ? "expected_graduation" : "graduation",
        e.end,
        "education",
        i,
      );
  });
  (f.experience ?? []).forEach((x, i) => {
    put("employer", x.employer, "employment", i);
    put("job_title", x.title, "employment", i);
    put("employment_start", x.start, "employment", i);
    if (x.end) put("employment_end", x.end, "employment", i);
  });
  const current = (f.experience ?? []).find((x) => !x.end && x.monthlyBasicSalary);
  if (current) {
    const amount = money(current.monthlyBasicSalary);
    if (amount) put("current_salary", { currency: "SGD", monthlyAmount: amount });
  }
  const pref = f.preferences ?? {};
  if (pref.willingToRelocate)
    put("relocation", !/^no\b/iu.test(pref.willingToRelocate), "applicant", null, {
      source: "user",
    });
  if (pref.travel)
    put("travel", !/^no\b/iu.test(pref.travel), "applicant", null, { source: "user" });
  if (pref.shiftWork && !/not discussed|not approved/iu.test(pref.shiftWork))
    put("shifts", /^yes\b/iu.test(pref.shiftWork), "applicant", null, { source: "user" });

  // Approved answers: the notice period and start date are the bank's own questions; the
  // rest are the person's templates when they fit on one short line, else they stay in the
  // resume text below (the only place the app keeps a long approved answer for any company).
  let types = emptyQuestionTypes();
  const long = [];
  for (const { question, answer } of person.approvedAnswers ?? []) {
    if (/notice period/iu.test(question)) {
      put("notice_period", answer, "applicant", null, { source: "user" });
      const start = answer.match(
        /from (\d{1,2}) (January|February|March|April|May|June|July|August|September|October|November|December) (\d{4})/u,
      );
      if (start) {
        const month = new Date(`${start[2]} 1, 2000`).getMonth() + 1;
        put(
          "start_date",
          `${start[3]}-${String(month).padStart(2, "0")}-${start[1].padStart(2, "0")}`,
          "applicant",
          null,
          { source: "user" },
        );
      }
    }
    if (answer.length <= 120 && !/[\r\n]/u.test(answer)) {
      const made = confirmType(
        types,
        { about: question, aboutZh: question, form: "short_text" },
        { at: AT, question },
      );
      types = confirmTemplate(made.data, { typeId: made.type.id, answer, at: AT, bank, now: AT });
    } else long.push({ question, answer });
  }
  return { bank, types, resume: resumeText(person), long };
}

function resumeText(person) {
  const f = person.facts;
  const lines = [];
  const add = (...l) => lines.push(...l);
  add(f.name.legal, `Preferred name: ${f.name.preferredFull}`);
  if (f.name.chinese) add(`Chinese name: ${f.name.chinese}`);
  if (f.name.note) add(f.name.note);
  add(`${f.contact.email} | ${f.contact.phone} (${f.contact.phoneType})`);
  add(`Address: ${f.address.line}, ${f.address.country} ${f.address.postalCode}`);
  add(`Gender: ${f.gender}`);
  if (f.dateOfBirth) add(`Date of birth: ${f.dateOfBirth}`);
  add(`Nationality: ${f.nationality}`, `Work rights: ${f.workRights}`);
  add(`Currently employed: ${f.currentlyEmployed ? "Yes" : "No"}`);
  if (f.links?.linkedin) add(`LinkedIn: ${f.links.linkedin}`);
  if (f.links?.portfolio) add(`Portfolio: ${f.links.portfolio}`);
  add("", "SUMMARY", person.summary, "", "EXPERIENCE");
  for (const x of f.experience ?? []) {
    add(
      `${x.title}, ${x.employer}, ${x.location} (${x.start} - ${x.end ?? "present"})${x.type ? `, ${x.type}` : ""}`,
    );
    if (x.monthlyBasicSalary) add(`  Monthly basic salary: ${x.monthlyBasicSalary}`);
    for (const d of x.details ?? []) add(`  - ${d}`);
  }
  add("", "EDUCATION");
  for (const e of f.education ?? [])
    add(
      `${e.qualification}, ${e.school}, ${e.country} (${e.start ?? "?"} - ${e.end ?? "?"}); ${e.level}${e.field ? `, ${e.field}` : ""}${e.mode ? `, ${e.mode}` : ""}; ${e.status}${e.result ? `; ${e.result}` : ""}`,
    );
  if (f.registrations?.length) {
    add("", "PROFESSIONAL REGISTRATION");
    for (const r of f.registrations)
      add(
        `${r.type}, ${r.body}${r.number ? `, registration no. ${r.number}` : ""}${r.practisingCertificateValidUntil ? `, practising certificate valid until ${r.practisingCertificateValidUntil}` : ""}${r.since ? `, since ${r.since}` : ""}`,
      );
  }
  if (f.certifications?.length) {
    add("", "CERTIFICATIONS");
    for (const c of f.certifications)
      add(
        `${c.name}${c.validUntil ? `, valid until ${c.validUntil}` : ""}${c.year ? ` (${c.year})` : ""}`,
      );
  }
  if (f.clinicalAreas?.length) add("", "CLINICAL AREAS", f.clinicalAreas.join(", "));
  if (f.leadership?.length) add("", "LEADERSHIP", ...f.leadership);
  if (f.volunteering?.length) add("", "VOLUNTEERING", ...f.volunteering);
  add("", "SKILLS", ...f.skills.map((s) => `- ${s}`));
  add("", "LANGUAGES");
  for (const l of f.languages) add(`${l.language}: spoken ${l.spoken}, written ${l.written}`);
  if (f.drivingLicence !== undefined) add("", `Driving licence: ${f.drivingLicence}`);
  if (f.immunisation)
    add("", "IMMUNISATION", ...Object.entries(f.immunisation).map(([k, v]) => `${k}: ${v}`));
  add("", "REFEREES");
  if (!f.referees?.length) add("None listed");
  for (const r of f.referees ?? []) add(`${r.name}, ${r.relationship}, ${r.email}, ${r.phone}`);
  if (f.preferences) {
    add("", "PREFERENCES");
    for (const [k, v] of Object.entries(f.preferences))
      add(`${k}: ${Array.isArray(v) ? v.join(", ") : v}`);
  }
  add("", "ANSWERS I HAVE APPROVED");
  for (const { question, answer } of person.approvedAnswers ?? [])
    add(`Q: ${question}`, `A: ${answer}`);
  return `${lines.join("\n")}\n`;
}
