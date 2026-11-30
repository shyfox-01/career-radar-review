// Acceptance checks for 0.11.0, written from the requirement document
// (agent-notes/prd-0.11.0.zh.md, section 3) before the code that satisfies them.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { ruleVerdict } from "../src/ai/rules.js";
import { compactResume } from "../src/ai/screen.js";
import { buildShortlist } from "../src/domain/shortlist.js";
import { createCareerRadarServer } from "../src/server.js";
import { scopeText } from "../public/apply-view.js";
import { roleChangeText, statedStartText } from "../public/job-visibility.js";
import { temporaryRoot } from "./apply-fixtures.js";

const now = "2026-11-13";

// ---------- AC-5: department names and recruiting jobs are not graduate intakes ----------

const fullTimeJob = (title, index = 0) => ({
  id: `job-${index}`,
  title,
  company: `Company ${index}`,
  status: "new",
  employmentType: "full_time",
});
const listOne = (title, { roles = ["Marketing Executive"], preferences = {} } = {}) =>
  buildShortlist([fullTimeJob(title)], { approvedRoles: roles, preferences, now }).jobs[0];

// Each names the approved role, so only the graduate wording decides the outcome.
const NOT_INTAKE = [
  "Marketing Executive, Graduate Studies",
  "Marketing Executive, Graduate Studies Office",
  "Marketing Executive (Graduate Admissions)",
  "Marketing Executive, Graduate School of Business",
  "Marketing Executive, Postgraduate Programmes",
  "Marketing Executive, Post-Graduate Programme",
  "Marketing Executive, Early Careers Recruitment",
  "Marketing Executive, Early Careers Team",
  "Marketing Executive, Campus Recruitment Team",
  "Marketing Executive (Internship Programme Office)",
];
// "Campus Recruitment" alone is the graduate hiring round, as 校园招聘 is.
const INTAKE = [
  "Graduate Marketing Executive",
  "Marketing Executive (Fresh Graduates Welcome)",
  "Marketing Executive – Graduate Programme 2027",
  "Marketing Executive, Management Associate Programme",
  "Marketing Executive (Campus Hire 2027)",
  "Marketing Executive, Early Careers Programme",
  "SG Campus Recruitment - Marketing Executive",
  "Marketing Executive (Campus Recruitment)",
  "Marketing Executive (Graduate Recruitment 2027)",
];

for (const title of NOT_INTAKE) {
  test(`AC-5 a full-time "${title}" before graduation stays out of the shortlist`, () => {
    const job = listOne(title, { preferences: { graduationDate: "2027-06-30" } });
    assert.equal(job.shortlist.listed, false);
    assert.equal(job.shortlist.fold, "full_time_before_graduation");
  });
  test(`AC-5 "${title}" earns no early-career point`, () => {
    const job = listOne(title);
    assert.equal(job.shortlist.listed, true);
    assert.ok(!job.shortlist.why.includes("early_title"), job.shortlist.why.join(","));
  });
}

for (const title of INTAKE) {
  test(`AC-5 a full-time "${title}" before graduation is still listed`, () => {
    const job = listOne(title, { preferences: { graduationDate: "2027-06-30" } });
    assert.equal(job.shortlist.listed, true, job.shortlist.fold);
    assert.ok(job.shortlist.why.includes("early_title"));
  });
}

for (const title of ["护士（应届毕业生）", "2027届校园招聘 护士"])
  test(`AC-5 Chinese graduate wording "${title}" still counts`, () => {
    const job = listOne(title, {
      roles: ["Registered Nurse"],
      preferences: { graduationDate: "2027-06-30" },
    });
    assert.equal(job.shortlist.listed, true, job.shortlist.fold);
    assert.ok(job.shortlist.why.includes("early_title"));
  });

const SENIOR_DEPARTMENT_TITLES = [
  "Senior Executive, Graduate Studies",
  "Manager, Graduate Studies Office",
  "Senior Officer, Graduate Admissions",
  "Senior Manager, Postgraduate Programmes",
  "Manager, Student Affairs",
  "Senior Executive, Student Services",
  "Graduate Recruitment Manager",
  "Head of Campus Recruitment",
  "Manager, Graduate Recruitment",
  "Campus Recruitment Lead",
  "Early Careers Lead",
  "Internship Programme Manager",
];
for (const title of SENIOR_DEPARTMENT_TITLES)
  test(`AC-5 "${title}" is still left out as a senior post`, () => {
    assert.equal(ruleVerdict({ title })?.rule, "senior_title");
  });

for (const title of [
  "Product Manager Intern",
  "Marketing Intern (Senior Year Students)",
  "Graduate Trainee, Head Office",
  "HR Intern (Campus Recruitment)",
])
  test(`AC-5 the early-career post "${title}" is not left out as senior`, () => {
    assert.equal(ruleVerdict({ title }), null);
  });

test("AC-5 an internship whose topic is campus recruitment still counts as an internship", () => {
  const [job] = buildShortlist(
    [{ id: "a", title: "HR Intern (Campus Recruitment)", company: "A", status: "new" }],
    { approvedRoles: ["HR Executive"], now },
  ).jobs;
  assert.equal(job.shortlist.listed, true, job.shortlist.fold);
  assert.ok(job.shortlist.why.includes("early_title"));
});

// ---------- AC-17: the resume the AI sees keeps skills and every entry heading ----------

const clean = (line) =>
  line
    .replace(/^[\s•●▪◦·*\-–—]+/u, "")
    .replace(/\s+/gu, " ")
    .trim();
const bullet = (text) => `• ${text}`;

// What the AI saw before: lines in order until the limit.
function firstLinesUntilFull(text, limit = 4_000) {
  const lines = [];
  const seen = new Set();
  for (const raw of text.split(/\r?\n/u)) {
    const line = clean(raw);
    if (!line || seen.has(line.toLocaleLowerCase("en"))) continue;
    seen.add(line.toLocaleLowerCase("en"));
    lines.push(line);
  }
  const kept = [];
  let size = 0;
  for (const line of lines) {
    if (size + line.length + 1 > limit) break;
    kept.push(line);
    size += line.length + 1;
  }
  return kept.join("\n");
}

function assertSelection(text, { headings, whole, titles, pairs = [] }) {
  assert.ok(text.length > 4_000, `fixture is only ${text.length} characters`);
  const sent = compactResume(text);
  assert.ok(sent.length <= 4_000, `sent ${sent.length} characters`);
  const lines = sent.split("\n");
  for (const line of [...headings, ...whole, ...titles])
    assert.ok(lines.includes(clean(line)), `missing: ${clean(line)}`);
  // The original order is kept.
  const source = text.split(/\r?\n/u).map(clean);
  let last = -1;
  for (const line of lines) {
    const index = source.indexOf(line, last + 1);
    assert.ok(index > last, `out of order: ${line}`);
    last = index;
  }
  // A wrapped point is sent whole or not at all.
  for (const [start, rest] of pairs)
    assert.equal(lines.includes(clean(start)), lines.includes(clean(rest)), `split: ${rest}`);
  return lines;
}

const MARKETING_TITLES = [
  "Sample Retail Group – Marketing Intern\tMay 2025 – Aug 2025",
  "Northwind Travel – Digital Marketing Intern\tDec 2024 – Feb 2025",
  "Contoso Media – Content Assistant (Part-time)\tSep 2023 – Apr 2024",
  "Brand Repositioning Case Study – Team Lead\tJan 2025 – Apr 2025",
  "Survey on Gen-Z Travel Preferences – Researcher\tAug 2024 – Nov 2024",
  "Communication Society – Publicity Director\tAug 2023 – Jul 2024",
  "Orientation Week – Logistics Coordinator\tJun 2023 – Aug 2023",
];
const MARKETING_SKILLS = [
  "Marketing: social media marketing, content strategy, copywriting, campaign planning",
  "Tools: Google Analytics, Meta Business Suite, Canva, Adobe Photoshop, Excel, SPSS",
  "Languages: English (fluent), Mandarin (native), Malay (basic)",
  "Certifications: Google Ads Search Certification (2025), HubSpot Content Marketing (2024)",
];
const WRAPPED_START =
  "• Tracked campaign performance with Google Analytics and Meta Business Suite and prepared weekly";
const WRAPPED_REST = "performance summaries for the marketing lead and the regional brand team";
const WRAPPED_START_2 =
  "• Built a shortlist of 40 creators for the influencer programme, drafted briefs and tracked deliverables with";
const WRAPPED_REST_2 = "Brand Partnerships and the legal team before each campaign went live";
const marketingPoints = (place) => [
  bullet(
    `Planned and scheduled weekly social media content for ${place} across Instagram, TikTok and LinkedIn, growing followers by 35% in three months`,
  ),
  bullet(
    `Wrote campaign copy and product descriptions for ${place} seasonal promotions and coordinated reviews with the design team`,
  ),
  bullet(
    `Organised two events for ${place}, handled supplier quotations and prepared post-event reports with attendance and sales figures`,
  ),
  bullet(
    `Maintained the ${place} content calendar and asset library, and kept brand guidelines consistent across channels and markets`,
  ),
  bullet(
    `Drafted the monthly ${place} newsletter, tested two subject lines each issue and reported open and click rates to the team`,
  ),
];
const MARKETING = [
  "Alex Example",
  "Tel: [REDACTED PHONE] | Email: [REDACTED EMAIL]",
  "EDUCATION",
  "Example University – B.A. in Communication Studies\tClass of 2027",
  "GPA 3.7 / 4.0, Dean's List (2024, 2025)",
  "WORK & INTERNSHIP EXPERIENCE",
  MARKETING_TITLES[0],
  ...marketingPoints("the retail group"),
  WRAPPED_START,
  WRAPPED_REST,
  MARKETING_TITLES[1],
  ...marketingPoints("the travel agency"),
  WRAPPED_START_2,
  WRAPPED_REST_2,
  MARKETING_TITLES[2],
  ...marketingPoints("the media company"),
  "PROJECT EXPERIENCE",
  MARKETING_TITLES[3],
  ...marketingPoints("the case study").slice(0, 3),
  MARKETING_TITLES[4],
  ...marketingPoints("the survey project").slice(0, 3),
  "CAMPUS EXPERIENCE",
  MARKETING_TITLES[5],
  ...marketingPoints("the society").slice(0, 2),
  MARKETING_TITLES[6],
  ...marketingPoints("orientation week").slice(0, 2),
  "CORE COMPETENCIES",
  ...MARKETING_SKILLS,
].join("\n");

test("AC-17 an English marketing resume keeps skills, education and every entry heading", () => {
  const lines = assertSelection(MARKETING, {
    headings: [
      "EDUCATION",
      "WORK & INTERNSHIP EXPERIENCE",
      "PROJECT EXPERIENCE",
      "CAMPUS EXPERIENCE",
      "CORE COMPETENCIES",
    ],
    whole: [
      ...MARKETING_SKILLS,
      "Example University – B.A. in Communication Studies\tClass of 2027",
      "GPA 3.7 / 4.0, Dean's List (2024, 2025)",
    ],
    titles: MARKETING_TITLES,
    pairs: [
      [WRAPPED_START, WRAPPED_REST],
      [WRAPPED_START_2, WRAPPED_REST_2],
    ],
  });
  // Descriptions fill the remaining room, so some are sent.
  assert.ok(lines.some((line) => line.startsWith("Planned and scheduled")));
});

const chinesePoints = (place, count) =>
  Array.from({ length: count }, (_, index) =>
    bullet(
      `在${place}负责第${index + 1}类日常工作：整理原始凭证和审计底稿，核对往来款项与银行流水，按时完成月末结账、编制分析报告并提交给主管复核`,
    ),
  );
const CHINESE_TITLES = [
  "示例会计师事务所 审计助理实习生 2025.07 - 2025.09",
  "示例科技有限公司 财务实习生 2025.01 - 2025.03",
  "示例集团 出纳实习生 2024.07 - 2024.08",
  "企业成本核算优化项目 成员 2024.10 - 2024.12",
  "学院学生会 财务部部长 2023.10 - 2024.09",
];
const CHINESE_SKILLS = [
  "财务软件：用友 U8、金蝶 K3、SAP FICO（基础）",
  "办公软件：Excel（数据透视表、VLOOKUP）、PowerPoint",
  "语言能力：英语 CET-6，普通话（母语）",
];
const CHINESE_CERTIFICATES = ["初级会计职称（2024）", "ACCA 已通过 F1-F4"];
const CHINESE = [
  "李示例",
  "电话：[REDACTED PHONE] | 邮箱：[REDACTED EMAIL]",
  "教育背景",
  "示例大学 会计学 本科 2023.09 - 2027.06",
  "GPA 3.6/4.0，主修课程：中级财务会计、成本会计、审计学、税法、财务管理",
  "实习经历",
  CHINESE_TITLES[0],
  ...chinesePoints("事务所", 14),
  CHINESE_TITLES[1],
  ...chinesePoints("科技公司", 14),
  CHINESE_TITLES[2],
  ...chinesePoints("集团", 12),
  "项目经历",
  CHINESE_TITLES[3],
  ...chinesePoints("项目组", 10),
  "校园经历",
  CHINESE_TITLES[4],
  ...chinesePoints("学生会", 10),
  "专业技能",
  ...CHINESE_SKILLS,
  "证书",
  ...CHINESE_CERTIFICATES,
].join("\n");

test("AC-17 a Chinese accounting resume keeps skills, certificates and every entry heading", () => {
  assertSelection(CHINESE, {
    headings: ["教育背景", "实习经历", "项目经历", "校园经历", "专业技能", "证书"],
    whole: [
      ...CHINESE_SKILLS,
      ...CHINESE_CERTIFICATES,
      "示例大学 会计学 本科 2023.09 - 2027.06",
      "GPA 3.6/4.0，主修课程：中级财务会计、成本会计、审计学、税法、财务管理",
    ],
    titles: CHINESE_TITLES,
  });
});

const nursingPoints = (ward) =>
  [
    `Monitored and recorded vital signs for up to eight patients per shift on the ${ward}, escalating abnormal readings to the nurse in charge`,
    `Assisted with medication rounds on the ${ward} under supervision, checking patient identity, allergies and the medication chart each time`,
    `Performed wound dressings and catheter care on the ${ward} following infection control procedures and documented care in the electronic record`,
    `Educated patients and families on the ${ward} about discharge plans, medication schedules and follow-up appointments in English and Mandarin`,
    `Supported admissions and transfers on the ${ward} by completing nursing assessments, fall-risk screening and handover notes for the next shift`,
  ].map(bullet);
const NURSING_TITLES = [
  "Example General Hospital – Medical Ward Placement\tJan 2025 – Apr 2025",
  "Example Community Hospital – Rehabilitation Ward Placement\tAug 2024 – Nov 2024",
  "Example Nursing Home – Geriatric Care Placement\tJan 2024 – Mar 2024",
  "Example Polyclinic – Community Nursing Placement\tSep 2023 – Nov 2023",
  "Example Clinic – Patient Care Assistant (Part-time)\tJun 2023 – Dec 2023",
];
const NURSING_LICENCES = [
  "Registered Nurse (provisional), Example Nursing Board, 2026",
  "Basic Cardiac Life Support (BCLS) and AED, valid to 2027",
];
const NURSING_SKILLS = [
  "Clinical: vital signs, medication administration, wound care, infection control, patient education",
  "Systems: electronic medical records, bed management system",
  "Languages: English, Mandarin, Malay (conversational)",
];
const NURSING = [
  "Jordan Example",
  "[REDACTED PHONE] | [REDACTED EMAIL]",
  "Education",
  "Example Institute of Nursing – Bachelor of Science (Nursing)\t2022 – 2026",
  "Clinical Placements",
  NURSING_TITLES[0],
  ...nursingPoints("medical ward"),
  NURSING_TITLES[1],
  ...nursingPoints("rehabilitation ward"),
  NURSING_TITLES[2],
  ...nursingPoints("nursing home"),
  NURSING_TITLES[3],
  ...nursingPoints("polyclinic"),
  "Work Experience",
  NURSING_TITLES[4],
  ...nursingPoints("clinic").slice(0, 4),
  "Licences & Certifications",
  ...NURSING_LICENCES,
  "Skills",
  ...NURSING_SKILLS,
].join("\n");

test("AC-17 an English nursing resume keeps licences, skills and every placement heading", () => {
  assertSelection(NURSING, {
    headings: ["Education", "Clinical Placements", "Work Experience", "Licences & Certifications"],
    whole: [
      ...NURSING_LICENCES,
      ...NURSING_SKILLS,
      "Example Institute of Nursing – Bachelor of Science (Nursing)\t2022 – 2026",
    ],
    titles: NURSING_TITLES,
  });
});

test("AC-17 a resume without headings is cut in its own order, as before", () => {
  const text = Array.from(
    { length: 60 },
    (_, index) =>
      `Sentence ${index + 1} describes the candidate's work on project number ${index + 1} in plain prose without any section heading at all.`,
  ).join("\n");
  assert.ok(text.length > 4_000);
  assert.equal(compactResume(text), firstLinesUntilFull(text));
});

test("AC-17 a short resume is sent whole with repeated lines once", () => {
  const text = [
    "EDUCATION",
    "Example University – B.Sc. Accounting\t2023 – 2027",
    "SKILLS",
    "Excel, Xero",
    "Excel, Xero",
  ].join("\n");
  assert.equal(
    compactResume(text),
    [
      "EDUCATION",
      "Example University – B.Sc. Accounting 2023 – 2027",
      "SKILLS",
      "Excel, Xero",
    ].join("\n"),
  );
});

test("AC-17 a very long resume stays within the limit and keeps its skills section whole", () => {
  const skills = [
    "Programming: Python, SQL, R",
    "Tools: Tableau, Power BI, Excel",
    "Languages: English, Mandarin",
    "Certifications: AWS Cloud Practitioner",
    "Methods: A/B testing, regression, forecasting",
  ];
  const text = [
    "EXPERIENCE",
    ...Array.from({ length: 40 }, (_, index) => [
      `Example Company ${index + 1} – Analyst Intern\tJan ${2000 + index} – Jun ${2000 + index}`,
      bullet(`Built weekly reports for team ${index + 1} and automated the data refresh with SQL`),
      bullet(`Presented findings on churn for region ${index + 1} to the regional manager`),
      bullet(`Cleaned and joined datasets number ${index + 1} from three systems for analysis`),
    ]).flat(),
    "SKILLS",
    ...skills,
  ].join("\n");
  const sent = compactResume(text);
  assert.ok(sent.length <= 4_000, `sent ${sent.length}`);
  const lines = sent.split("\n");
  for (const line of ["EXPERIENCE", "SKILLS", ...skills]) assert.ok(lines.includes(line), line);
});

// ---------- HTTP helpers ----------

async function serve(t, options = {}, root) {
  const dataRoot = root ?? (await temporaryRoot(t));
  const server = createCareerRadarServer({ dataRoot, localModelProvider: null, ...options });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const close = () =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    });
  t.after(close);
  const call = async (path, method = "GET", body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body !== undefined
        ? { body: typeof body === "string" ? body : JSON.stringify(body) }
        : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  return { call, close, dataRoot };
}

// ---------- AC-18: the shortlist says when jobs came from roles no longer confirmed ----------

const task = (role, type = "full_time") => `SG:sg-linkedin:dynamic:${type}:${role}`;
const foundWith = (...roles) =>
  Object.fromEntries(roles.map((role) => [task(role), `https://example.test/search/${role}`]));
const searchedJob = (index, roles) => ({
  id: `j${index}`,
  title: `Role ${index}`,
  company: `Company ${index}`,
  url: `https://example.test/jobs/${index}`,
  status: "new",
  foundWith: foundWith(...roles),
});
const history = (...roles) =>
  Object.fromEntries(
    roles.map((role) => [
      role.toLocaleLowerCase("en"),
      { title: role, sources: {}, tasks: { [task(role)]: {} } },
    ]),
  );

test("AC-18 jobs found with earlier roles are counted, and imported or manual jobs are not", async (t) => {
  const { call } = await serve(t);
  const jobs = [
    searchedJob(1, ["Marketing Executive", "Social Media Specialist"]),
    searchedJob(2, ["Marketing Executive", "Social Media Specialist"]),
    searchedJob(3, ["Marketing Executive", "Content Specialist"]),
    searchedJob(4, ["Marketing Executive", "Sales Executive"]),
    searchedJob(5, ["Social Media Specialist", "Content Specialist"]),
    searchedJob(6, ["travel consultant"]),
    { id: "imported", title: "Imported", company: "X", url: "https://example.test/x" },
    { id: "manual", title: "Manual", company: "Y", url: "https://example.test/y", foundWith: {} },
  ];
  const { status, body } = await call("/api/workspaces/test", "PUT", {
    approvedRoles: ["Travel Consultant", "Hotel Sales Executive"],
    roleSearchHistory: history(
      "Marketing Executive",
      "Social Media Specialist",
      "Content Specialist",
      "Sales Executive",
      "Travel Consultant",
    ),
    jobs,
  });
  assert.equal(status, 200);
  assert.deepEqual(body.shortlistSummary.roleChange, {
    stale: 5,
    counted: 6,
    current: 2,
    previousRoles: ["Marketing Executive", "Social Media Specialist", "Content Specialist"],
  });
});

test("AC-18 there is no note when most jobs match the confirmed roles or none are confirmed", async (t) => {
  const { call } = await serve(t);
  const jobs = [
    searchedJob(1, ["Marketing Executive"]),
    searchedJob(2, ["Marketing Executive"]),
    searchedJob(3, ["Sales Executive"]),
    searchedJob(4, ["Sales Executive"]),
  ];
  const half = await call("/api/workspaces/test", "PUT", {
    approvedRoles: ["Marketing Executive"],
    jobs,
  });
  assert.equal(half.body.shortlistSummary.roleChange, null);
  const unconfirmed = await call("/api/workspaces/test", "PUT", { approvedRoles: [], jobs });
  assert.equal(unconfirmed.body.shortlistSummary.roleChange, null);
});

test("AC-18 the note names the roles, the count and what to do, in Chinese", () => {
  assert.equal(roleChangeText(null), "");
  const all = roleChangeText({
    stale: 4564,
    counted: 4564,
    current: 12,
    previousRoles: ["Marketing Executive", "Social Media Specialist"],
  });
  for (const part of ["12 个", "4,564", "都是按以前的岗位搜到的", "Marketing Executive"])
    assert.ok(all.includes(part), `${part} in ${all}`);
  assert.ok(all.includes("「开始搜索」"));
  assert.ok(all.includes("「方向」"));
  const some = roleChangeText({
    stale: 3000,
    counted: 4000,
    current: 3,
    previousRoles: ["Sales Executive"],
  });
  assert.ok(some.includes("3,000") && some.includes("4,000") && some.includes("3 个"), some);
  assert.ok(!some.includes("都是"));
  for (const text of [all, some])
    assert.doesNotMatch(text, /stale|counted|previousRoles|roleChange|[a-z]+_[a-z]+/u);
});

// ---------- AC-16: the application helper is an experiment, off by default ----------

function recordingController() {
  const calls = [];
  const controller = { calls, bind() {} };
  for (const name of [
    "state",
    "queue",
    "answer",
    "approve",
    "run",
    "pause",
    "login",
    "withdraw",
    "getAnswerBank",
    "putAnswerBank",
    "resumeFile",
    "showWindow",
    "recordOutcome",
    "retryExplanations",
  ])
    controller[name] = async (...args) => {
      calls.push(name);
      return { ok: true };
    };
  return controller;
}

test("AC-16 the helper is off by default and every helper route refuses without touching it", async (t) => {
  const controller = recordingController();
  const { call } = await serve(t, { applyController: controller });
  assert.deepEqual((await call("/api/features")).body, { applyHelper: false });
  for (const [path, method, body] of [
    ["/api/apply/state", "GET"],
    ["/api/apply/run", "POST", {}],
    ["/api/apply/queue", "POST", { ids: ["a"] }],
    ["/api/apply/answer-bank", "GET"],
  ]) {
    const result = await call(path, method, body);
    assert.equal(result.status, 409, path);
    assert.equal(result.body.ok, false);
    assert.equal(result.body.code, "apply_disabled");
    assert.match(result.body.message, /申请助手/u);
  }
  assert.deepEqual(controller.calls, []);
});

test("AC-16 turning the helper on is saved, survives a restart and opens the routes", async (t) => {
  const controller = recordingController();
  const first = await serve(t, { applyController: controller });
  assert.deepEqual((await first.call("/api/features", "PUT", { applyHelper: true })).body, {
    applyHelper: true,
  });
  assert.equal((await first.call("/api/apply/run", "POST", {})).status, 200);
  assert.deepEqual(controller.calls, ["run"]);
  await first.close();
  const second = await serve(t, { applyController: recordingController() }, first.dataRoot);
  assert.deepEqual((await second.call("/api/features")).body, { applyHelper: true });
});

test("AC-16 turning the helper off pauses it once and keeps working if pausing fails", async (t) => {
  const controller = recordingController();
  const { call } = await serve(t, { applyController: controller });
  await call("/api/features", "PUT", { applyHelper: true });
  await call("/api/features", "PUT", { applyHelper: false });
  await call("/api/features", "PUT", { applyHelper: false });
  assert.deepEqual(controller.calls, ["pause"]);

  const failing = recordingController();
  failing.pause = async () => {
    throw new Error("window already closed");
  };
  const other = await serve(t, { applyController: failing });
  await other.call("/api/features", "PUT", { applyHelper: true });
  const off = await other.call("/api/features", "PUT", { applyHelper: false });
  assert.equal(off.status, 200);
  assert.deepEqual((await other.call("/api/features")).body, { applyHelper: false });
});

test("AC-16 only a plain on/off value is accepted", async (t) => {
  const { call } = await serve(t, { applyController: recordingController() });
  for (const body of [{ applyHelper: "yes" }, { applyHelper: true, extra: 1 }, [], "null", {}])
    assert.equal((await call("/api/features", "PUT", body)).status, 400, JSON.stringify(body));
  assert.deepEqual((await call("/api/features")).body, { applyHelper: false });
});

test("AC-16 saving the career details does not reset the switch", async (t) => {
  const { call } = await serve(t, { applyController: recordingController() });
  await call("/api/features", "PUT", { applyHelper: true });
  const saved = await call("/api/workspaces/default/preferences", "PUT", {
    graduationDate: "2027-06-30",
  });
  assert.equal(saved.status, 200);
  assert.deepEqual((await call("/api/features")).body, { applyHelper: true });
});

test("AC-16 a damaged settings file reads as off and can be saved again", async (t) => {
  const root = await temporaryRoot(t);
  await writeFile(path.join(root, "features.json"), "{ not json");
  const errors = t.mock.method(console, "error", () => {});
  const { call } = await serve(t, { applyController: recordingController() }, root);
  assert.deepEqual((await call("/api/features")).body, { applyHelper: false });
  assert.equal(errors.mock.callCount(), 1);
  assert.equal((await call("/api/features", "PUT", { applyHelper: true })).status, 200);
  assert.deepEqual(JSON.parse(await readFile(path.join(root, "features.json"), "utf8")), {
    applyHelper: true,
  });
});

test("AC-16 the demo shows the helper", async (t) => {
  const { call } = await serve(t, { applyDemo: true });
  assert.deepEqual((await call("/api/features")).body, { applyHelper: true });
});

test("AC-16 the page hides helper controls until the switch is on, and the switch is on the resume page", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const tag = (id) => html.match(new RegExp(`<[a-z]+\\b[^>]*\\bid="${id}"[^>]*>`, "u"))?.[0] ?? "";
  for (const id of ["nav-apply-count", "apply-shortlist"]) {
    assert.match(tag(id), /\shidden(?=[\s>])/u, id);
    assert.match(tag(id), /data-feature="apply-helper"/u, id);
  }
  // The 申请 entry is always in the sidebar, so the helper can be found before it is on.
  assert.doesNotMatch(tag("step-apply"), /\shidden(?=[\s>])|data-feature/u);
  const view = html.indexOf('id="view-apply"');
  const intro = html.indexOf('id="apply-intro"');
  const enable = html.indexOf('id="apply-enable"');
  assert.ok(view >= 0 && intro > view && enable > intro);
  assert.match(tag("apply-intro"), /\shidden(?=[\s>])/u);
  const profile = html.indexOf('id="view-profile"');
  const targets = html.indexOf('id="view-targets"');
  const toggle = html.indexOf('id="feature-apply-helper"');
  assert.ok(profile >= 0 && toggle > profile && toggle < targets);
  assert.match(tag("feature-apply-helper"), /type="checkbox"/u);
});

// ---------- AC-19: the answer bank shows a market-only scope as the market ----------

test("AC-19 scope text names only what limits the answer", () => {
  assert.equal(scopeText({ market: "SG" }), "新加坡");
  assert.equal(scopeText({ scope: "global", market: "SG" }), "新加坡");
  assert.equal(scopeText({ scope: { org: "Acme" }, market: "SG" }), "公司：Acme · 新加坡");
  assert.equal(scopeText({}), "");
  assert.equal(scopeText({ scope: "global" }), "");
  assert.equal(
    scopeText({ scope: "global", market: "SG", applicationType: "internship" }),
    "新加坡 · 实习",
  );
  assert.equal(scopeText({ applicationType: "full_time" }), "全职");
});

// ---------- 0.11 acceptance run (UAT) findings ----------

test("UAT-1 the role note names the search button the page shows", () => {
  const change = { stale: 10, counted: 10, current: 2, previousRoles: ["Sales Executive"] };
  assert.ok(roleChangeText(change).includes("点「开始搜索」"));
  const resumed = roleChangeText(change, "继续搜索");
  assert.ok(resumed.includes("点「继续搜索」"), resumed);
  assert.ok(!resumed.includes("开始搜索"), resumed);
});

test("UAT-4 a start month stated in the title reads the same in the reason line and details", () => {
  assert.equal(statedStartText({ year: 2027, month: 1 }), "写明 2027 年 1 月开始");
  assert.equal(statedStartText({ year: 2027, yearOnly: true }), "写明 2027 年开始");
  assert.equal(statedStartText(null), "");
});

test("UAT-3 source names wrap between words, never inside a word such as LinkedIn", async () => {
  const css = await readFile(new URL("../public/styles.css", import.meta.url), "utf8");
  const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/gu)].filter(([, selector]) =>
    selector.split(",").some((part) => /^\s*\.src(?:\s*>\s*span)?\s*$/u.test(part)),
  );
  assert.ok(rules.length, "the source cell has styles");
  for (const [, selector, body] of rules)
    assert.doesNotMatch(body, /overflow-wrap:\s*anywhere|word-break:\s*break-all/u, selector);
});
