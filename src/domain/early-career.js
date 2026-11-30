// Words such as graduate, intern, student or campus mark a job meant for students and new
// graduates. The same words also name departments ("Graduate Studies", "Student Affairs"),
// programme offices, and the people who recruit or look after those students ("Graduate
// Recruitment Manager", "Campus Recruiter", "Internship Coordinator"). Such a phrase says
// what the job deals with, not who it is for, so it is taken out of the title before the
// title's early-career wording is read.
//
// "Campus Recruitment" on its own is the hiring round for graduates, like 校园招聘
// ("SG Campus Recruitment - Data Analyst", "Management Trainee (Campus Recruitment)"), so it
// still counts; it names the recruiting team only next to a staff title ("Campus
// Recruitment Manager", "Head of Campus Recruitment", "Manager, Graduate Recruitment").

const STAFF =
  "(?:manager|lead|leader|head|director|co-?ordinator|specialist|partner|advis[eo]r|consultant|officer|administrator|supervisor)";
const PROGRAMME = "(?:program(?:me)?s?[\\s-]+)";
const TOPIC =
  "(?:recruit(?:ment|ing)|talent(?:[\\s-]+acquisition)?|hiring|relations|outreach|engagement|attraction|acquisition)";
// What follows graduate, campus, early careers or intern(ship) when the phrase names the
// staff who recruit or run the programme, or their team or office.
const STAFF_PHRASE = `(?:${PROGRAMME}?${STAFF}|${TOPIC}[\\s-]+(?:${STAFF}|executive|team|office)|recruiters?|${PROGRAMME}?office|team)`;
// What follows graduate when it names a school, a course or the office that runs them.
const GRADUATE_DEPARTMENT = `(?:stud(?:y|ies)|schools?|college|admissions?|education|affairs|diploma|certificate|${STAFF_PHRASE})`;
// What follows student when it names a university service.
const STUDENT_DEPARTMENT =
  "(?:affairs|services|life|development|recruitment|admissions?|experience|success|support|care|welfare|engagement|records|matters|activities|counsell?(?:ing|ors?)|counselors?|housing|residences?|union)";
const EARLY = "(?:campus|graduates?|early[ -]careers?|intern(?:ship)?s?)";

const NOT_ABOUT_THE_JOB = new RegExp(
  [
    "\\bpost[ -]?graduates?\\b",
    `\\bgraduates?(?=[\\s-]+${GRADUATE_DEPARTMENT}\\b)`,
    `\\bstudents?(?=[\\s-]+${STUDENT_DEPARTMENT}\\b)`,
    `\\b(?:campus|early[ -]careers?|intern(?:ship)?s?)(?=[\\s-]+${STAFF_PHRASE}\\b)`,
    // A staff title before the phrase: "Head of Campus Recruitment", "Manager, Graduate
    // Recruitment", "Executive, Early Careers Recruitment".
    `(?<=\\b(?:${STAFF}|executive)\\b[\\s,–—-]+(?:of[\\s-]+|for[\\s-]+)?)${EARLY}(?=[\\s-]+${TOPIC}\\b)`,
  ].join("|"),
  "giu",
);

// The title with those phrases taken out, for the early-career and graduate checks only.
export function earlyCareerWording(title) {
  return String(title ?? "").replace(NOT_ABOUT_THE_JOB, " ");
}
