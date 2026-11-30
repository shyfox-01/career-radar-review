import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { emptyAnswerBank, putFact, addPhrasing } from "../src/apply/answer-bank.js";
import { buildTodo, answerTodo } from "../src/apply/todo.js";
import { matchQuestion } from "../src/apply/match.js";
import { COMMON_QUESTIONS, commonQuestion } from "../src/apply/common-questions.js";
import {
  classifyQuestion,
  canPromote,
  regionalQuestion,
  ageThreshold,
  sensitiveQuestion,
} from "../src/apply/question-kinds.js";
import { normalizeQuestion, sectionCategory } from "../src/apply/field.js";
import { applicationFields } from "../src/apply/reuse.js";
import { moneyUnits, moneyForField } from "../src/apply/money.js";
import { prepareResumeSeed } from "../src/apply/resume-seed.js";
import { explanationInput } from "../src/ai/explain-question.js";
import { field, AT, bankWith } from "./apply-fixtures.js";

const now = "2026-11-08T00:00:00Z";
const context = { org: "Gamma", market: "SG", type: "internship", now };
const app = (id, fields, extra = {}) => ({
  id,
  org: id,
  state: "waiting_answers",
  type: "internship",
  market: "SG",
  fields,
  ...extra,
});
const answer = (item, value, bank = emptyAnswerBank(), extra = {}) =>
  answerTodo(item, { value, ...extra }, bank, { at: now });
const question = (f, bank = emptyAnswerBank(), extra = {}) =>
  buildTodo([app("Alpha", [f], extra)], bank, { now })[0];

const wordings = JSON.parse(
  readFileSync(new URL("./fixtures/apply/review26-wordings.json", import.meta.url)),
);
test("A sweep: every review wording answered at two companies never fills a third", () => {
  assert.ok(wordings.length >= 90);
  for (const { n, question: text, ...section } of wordings) {
    const f = field(text, {
      type: "radio",
      options: ["Yes", "No"],
      optionsComplete: true,
      ...section,
    });
    let bank = emptyAnswerBank();
    const items = buildTodo([app("Alpha", [f]), app("Beta", [f])], bank, { now });
    assert.ok(items.length, `#${n} ${text}`);
    for (const item of items) bank = answer(item, "No", bank).bank;
    assert.equal(bank.facts.length, 0, `#${n} ${text}`);
    assert.notEqual(matchQuestion(f, bank, context).status, "fill", `#${n} ${text}`);
    const next = question(f, bank, { org: "Gamma" });
    // Declarations and consents are never kept; everything else comes back as a reference.
    const kept =
      !["declaration", "consent"].includes(classifyQuestion(f)) || sensitiveQuestion(text);
    assert.equal(next.reference?.value, kept ? "No" : undefined, `reference #${n} ${text}`);
  }
});

test("#29 #30 all company and motivation wordings prohibit promotion", () => {
  for (const { question: text } of wordings.filter((r) => [29, 30].includes(r.n))) {
    const bank = emptyAnswerBank();
    const item = question(field(text), bank);
    assert.equal(item.canReuse, false, text);
    assert.throws(
      () => answer(item, "Synthetic answer", bank, { reuse: true }),
      /cannot be reused/,
      text,
    );
    assert.deepEqual(bank, emptyAnswerBank());
  }
});

test("#3 #10 duplicate explicit record indices cannot cross-fill", () => {
  const fields = [0, 1].map((n) =>
    field("School", { key: `school${n}`, context: "Education", repeatIndex: 0 }),
  );
  const items = buildTodo([app("Alpha", fields)], emptyAnswerBank());
  assert.equal(items.length, 2);
  const result = answer(items[0], "First University");
  const numbered = applicationFields(fields);
  assert.equal(matchQuestion(numbered[0], result.bank, context).status, "fill");
  assert.equal(matchQuestion(numbered[1], result.bank, context).status, "ask");
  assert.equal(answer(items[1], "Other University").bank.facts.length, 0);
});

test("A whitelist, unknown one-off, explicit promotion, selected applications and reference identity", () => {
  assert.ok(COMMON_QUESTIONS.every((c) => ["global", "market", "type", "never"].includes(c.reuse)));
  const f = field("Experience with a newly invented instrument");
  const bank = emptyAnswerBank();
  const item = buildTodo([app("Alpha", [f]), app("Beta", [f])], bank)[0];
  assert.equal(item.waitingCount, 2);
  const once = answer(item, "Three years", bank, { applicationIds: ["Alpha"] });
  assert.deepEqual(once.affected, ["Alpha"]);
  assert.equal(once.bank.facts.length, 0);
  const next = question(f, once.bank, { org: "Gamma" });
  assert.equal(next.reference.company, "Alpha");
  assert.equal(
    answer(next, undefined, once.bank, { useReference: true }).resolved[0].value,
    "Three years",
  );
  for (const change of [{ context: "Other subject" }, { type: "radio", options: ["Yes", "No"] }])
    assert.equal(question({ ...f, ...change }, once.bank).reference, null);
  const promoted = answer(item, "Three years", bank, { reuse: true, applicationIds: ["Alpha"] });
  assert.equal(promoted.bank.facts[0].reuse, "global");
  assert.equal(matchQuestion(f, promoted.bank, context).status, "fill");
  assert.equal(
    buildTodo([app("Beta", [f])], promoted.bank)[0].result.reason,
    "application_not_selected",
  );
  const name = answer(question(field("Full name")), "Synthetic Person");
  assert.equal(matchQuestion(field("Full name"), name.bank, context).value, "Synthetic Person");
});

test("#12 #13 #25 sensitive bilingual wording vetoes promotion without mutation", () => {
  for (const { n, question: text } of wordings.filter((r) => [12, 13, 25].includes(r.n))) {
    const f = field(text);
    const bank = emptyAnswerBank();
    const item = question(f, bank);
    assert.equal(item.type, "declaration", `#${n} ${text}`);
    assert.equal(item.canReuse, false, text);
    assert.throws(() => answer(item, "No", bank, { reuse: true }), /cannot be reused/);
    assert.deepEqual(bank, emptyAnswerBank());
  }
  for (const text of [
    "性別",
    "推薦碼",
    "是否曾被判刑",
    "本人聲明資料真實",
    "是否懷孕",
    "是否違法",
    "我同意私隱條款",
  ])
    assert.equal(canPromote(field(text)), false, text);
});

const thirdParties = [
  "Next-of-Kin Details",
  "Parent / Guardian Information",
  "Spouse Details",
  "In Case of Emergency",
  "Person to contact in an emergency",
  "Referral Information",
  "Referrer details",
  "Employee Referral",
  "Dependants",
  "Guarantor",
  "紧急联络人",
  "紧急情况联系人",
  "家长信息",
  "配偶信息",
  "内推人信息",
  "Contact in case of emergency",
  "緊急聯絡人",
  "Spouse / Partner details",
  "Parent / Guardian",
  "父母信息",
  "监护人",
  "Supervisor details",
  "Previous manager",
  "Contact details of your line manager",
  "直属上级",
];
for (const n of [1, 11, 32])
  test(`#${n} personal facts never fill third-party headings or repeated contacts`, () => {
    const bank = bankWith({ value: "Synthetic Person" });
    for (const heading of thirdParties) {
      const f = field("Full name", { context: heading });
      assert.equal(matchQuestion(f, bank, context).status, "ask", heading);
      assert.equal(canPromote(f), false, heading);
    }
    const fields = applicationFields([
      field("Full name", { key: "self" }),
      field("Full name", { key: "other", context: "Unseen heading" }),
    ]);
    assert.equal(matchQuestion(fields[0], bank, context).status, "fill");
    assert.equal(matchQuestion(fields[1], bank, context).reason, "repeated_personal_field");
    const later = applicationFields([field("Full name", { key: "later" })], fields);
    assert.equal(later[0].selfOccurrence, 2);
    assert.equal(matchQuestion(later[0], bank, context).status, "ask");
  });

for (const n of [3, 10, 33])
  test(`#${n} repeated education employment and referee fields never merge within an application`, () => {
    for (const [heading, label] of [
      ["Education", "School"],
      ["Employment", "Employer name"],
      ["Referees", "Full name"],
    ]) {
      const fields = [
        field(label, { key: "one", context: heading }),
        field(label, { key: "two", context: heading }),
      ];
      const items = buildTodo([app("Alpha", fields)], emptyAnswerBank());
      assert.equal(items.length, 2);
      const result = answer(items[0], "Record one");
      assert.equal(result.resolved.length, 1);
      assert.equal(result.resolved[0].fieldKey, "one");
      const numbered = applicationFields(fields);
      assert.notEqual(matchQuestion(numbered[1], result.bank, context).status, "fill");
      if (heading === "Education") {
        assert.deepEqual(
          numbered.map((f) => f.repeatIndex),
          [0, 1],
        );
        assert.equal(matchQuestion(numbered[0], result.bank, context).value, "Record one");
      }
    }
  });

for (const n of [4, 21, 34])
  test(`#${n} bare start dates never use availability`, () => {
    const bank = bankWith({
      commonId: "start_date",
      kind: "preference",
      valueType: "date",
      value: "2027-01-04",
      applicationType: "internship",
      phrasings: ["Available start date"],
    });
    for (const heading of [
      "",
      "Other information",
      "Career History",
      "Positions held",
      "Current position",
      "Most recent job",
      "工作经验",
      "工作經歷",
      "Qualifications",
      "University details",
      "Tertiary institution",
      "School attended",
      "Degree information",
      "Course details",
      "Polytechnic / ITE",
      "院校信息",
      "在读院校",
      "Previous employer",
      "Employer 1",
      "任职经历",
      "工作履历",
      "Internship",
    ]) {
      const f = field("Start date", { context: heading });
      assert.notEqual(commonQuestion(f.question, f)?.common.id, "start_date", heading);
      assert.notEqual(matchQuestion(f, bank, context).status, "fill", heading);
    }
  });

for (const n of [7, 24])
  test(`#${n} Preferences is not referee and work authorization is not consent`, () => {
    for (const heading of [
      "Preferences",
      "Job Preferences",
      "Work preferences",
      "Job reference: R-123",
    ])
      assert.equal(sectionCategory({ context: heading }), "applicant");
    const f = field("Are you authorized to work locally?");
    assert.equal(classifyQuestion(f), "fact");
    const result = answer(question(f), "Yes");
    assert.equal(result.bank.facts[0].reuse, "market");
    assert.equal(matchQuestion(f, result.bank, context).value, "Yes");
    assert.equal(matchQuestion(f, result.bank, { ...context, market: "HK" }).status, "ask");
  });

for (const n of [14, 26, 27, 28])
  test(`#${n} page section contract and generic labels cannot bypass personal decisions`, () => {
    for (const sectionType of ["voluntary", "declaration", "consent"])
      assert.equal(classifyQuestion(field("Full name", { sectionType })), sectionType);
    const headings = [
      "Equal Employment Opportunity",
      "Voluntary disclosure",
      "U.S. Equal Employment Opportunity Commission",
      "Applicant's Undertaking",
      "Attestation",
      "Certification",
      "Authorization",
      "By typing your name below you are signing this application",
      "授权书",
      "Background Screening Authorization",
      "Applicant Certification",
      "Legal",
      "Disclosure",
      "PDPA Notice",
      "Data Protection Notice",
      "Personal Information Collection Statement",
      "Talent Network",
      "背景调查授权",
      "确认书",
      "免责条款",
      "人才库",
      "自愿填写",
      "多元化调查",
      "Gender",
      "Sexual orientation",
      "Have you ever been convicted of an offence in a court of law?",
      "Do you have a medical condition requiring adjustments?",
    ];
    for (const heading of headings) {
      const f = field("Full name", { context: heading });
      assert.equal(matchQuestion(f, bankWith(), context).status, "user_only", heading);
    }
    const items = buildTodo(
      [
        app("Alpha", [
          field("Yes", {
            key: "pool",
            context: "Would you like to join our talent community?",
            type: "checkbox",
          }),
          field("Yes", {
            key: "conv",
            context: "Have you ever been convicted of an offence in a court of law?",
            type: "checkbox",
          }),
        ]),
      ],
      emptyAnswerBank(),
    );
    assert.equal(items.length, 2);
    assert.equal(answer(items[0], true).resolved.length, 1);
  });

for (const n of [15, 37])
  test(`#${n} expected current previous and ambiguous salaries stay distinct`, () => {
    for (const [texts, id] of [
      [["Expected monthly salary (SGD)", "Desired pay", "期望月薪"], "expected_salary"],
      [
        [
          "Present monthly salary (SGD)",
          "Existing monthly salary (SGD)",
          "Monthly basic pay at your present employer (SGD)",
          "现时月薪（新币）",
        ],
        "current_salary",
      ],
      [
        [
          "Last drawn monthly salary (SGD)",
          "Previous monthly salary (SGD)",
          "Most recent monthly salary (SGD)",
          "上一份工作的月薪（新币）",
          "离职前月薪（新币）",
          "原单位月薪（新币）",
        ],
        "previous_salary",
      ],
      [
        [
          "Minimum acceptable monthly salary (SGD)",
          "Monthly salary of your spouse (SGD)",
          "Salary",
        ],
        undefined,
      ],
    ])
      for (const text of texts) assert.equal(commonQuestion(text)?.common.id, id, text);
    const result = answer(question(field("Expected monthly salary (SGD)")), "6000");
    assert.equal(result.bank.facts.length, 0);
    assert.equal(result.resolved[0].value, "6000");
    assert.equal(
      matchQuestion(field("Last drawn monthly salary (SGD)"), result.bank, context).status,
      "ask",
    );
  });

for (const n of [16, 38])
  test(`#${n} periods are not magnitudes and bank-style salary units convert`, () => {
    for (const unit of ["p.m.", "per month", "/month", "月"])
      assert.deepEqual(moneyUnits(field(`Expected salary SGD ${unit}`)), {
        currency: "SGD",
        period: "month",
        scale: 1,
      });
    for (const unit of ["'000", "’000", "000s", "000's", "1000s", "x1000"])
      assert.equal(
        moneyForField(
          { currency: "SGD", monthlyAmount: 5000 },
          field(`Expected annual salary (SGD ${unit})`),
        ).value,
        60,
        unit,
      );
    assert.equal(
      moneyForField({ currency: "SGD", monthlyAmount: 5000 }, field("期望年薪（新币，单位：百元）"))
        .value,
      600,
    );
    assert.equal(moneyUnits(field("Expected annual salary SGD 1m")).scale, 1e6);
    const r = answer(
      question(field("Expected monthly salary", { hint: "SGD p.m." })),
      "5500",
      emptyAnswerBank(),
      { reuse: true },
    );
    assert.equal(r.bank.facts[0].value.monthlyAmount, 5500);
  });

for (const n of [17, 18, 20, 29, 30])
  test(`#${n} company and application-specific answers never become facts`, () => {
    const texts = [
      "Source of application",
      "招聘信息来源",
      "Referrer's name",
      "Position applied for",
      "Job requisition ID",
      "Why this company?",
      "Why this role?",
      "Preferred department",
      ...wordings.filter((r) => [29, 30].includes(r.n)).map((r) => r.question),
    ];
    for (const text of texts) {
      const f = field(text);
      const item = question(f);
      const result = answer(item, "Example");
      assert.equal(result.bank.facts.length, 0, text);
      assert.notEqual(matchQuestion(f, result.bank, context).status, "fill", text);
    }
  });

for (const n of [19, 31])
  test(`#${n} work-rights variants separate markets without inventing equivalence`, () => {
    for (const { question: text } of wordings.filter((r) => r.n === 31)) {
      assert.equal(regionalQuestion(text), true, text);
      const items = buildTodo(
        [app("Alpha", [field(text)]), app("Beta", [field(text)], { market: "HK" })],
        emptyAnswerBank(),
      );
      assert.equal(items.length, 2, text);
      const r = answer(items[0], "Yes");
      assert.equal(r.resolved.length, 1);
      assert.notEqual(
        matchQuestion(field(text), r.bank, { ...context, market: "HK" }).status,
        "fill",
      );
    }
  });

test("#22 AI reverse-worded sponsorship suggestion displays the current direction", () => {
  const bank = bankWith({
    commonId: "needs_sponsorship",
    valueType: "boolean",
    value: true,
    market: "HK",
    phrasings: ["Do you require sponsorship?"],
  });
  const f = field(
    "Will you be able to work in Hong Kong without an employer sponsoring your visa?",
  );
  const explanation = {
    id: explanationInput(f).id,
    advisoryOnly: true,
    confidence: 0.9,
    suggested_common_id: "needs_sponsorship",
    kind_guess: "fact",
  };
  const item = buildTodo([app("HK", [f], { market: "HK" })], bank, {
    explanations: [explanation],
  })[0];
  assert.equal(item.candidateAnswer, false);
  const r = answerTodo(item, { same: true, polarity: "same" }, bank, { at: now });
  assert.equal(matchQuestion(f, r.bank, { ...context, market: "HK" }).value, "No");
});

test("#23 duplicate selection exclusions stay local and re-answer restores the fact", () => {
  let bank = bankWith({ id: "one", value: "One" });
  bank = putFact(
    bank,
    { id: "two", kind: "fact", valueType: "text", value: "Two", phrasings: ["Full name"] },
    { at: now },
  );
  const item = question(field("Full name"), bank);
  const r = answerTodo(item, { same: true, factId: "one" }, bank, { at: now });
  assert.equal(matchQuestion(field("Full name"), r.bank, context).value, "One");
  assert.equal(
    matchQuestion(field("Full name"), r.bank, { ...context, market: "HK" }).reason,
    "ambiguous",
  );
  const restored = putFact(
    r.bank,
    { ...r.bank.facts.find((f) => f.id === "two"), value: "New" },
    { at: now },
  );
  assert.equal(restored.facts.find((f) => f.id === "two").excludedPhrasings.length, 0);
});

test("#23 explicitly promoted SGD and HKD salaries cannot exclude the other currency", () => {
  const sg = field("Expected salary", { hint: "SGD per month" });
  const hk = field("Expected salary", { hint: "HKD per month" });
  let bank = answer(question(sg), "6000", emptyAnswerBank(), { reuse: true }).bank;
  const item = question(hk, bank, { market: "HK" });
  bank = answer(item, "30000", bank, { reuse: true }).bank;
  assert.equal(matchQuestion(sg, bank, context).value, 6000);
  assert.equal(matchQuestion(hk, bank, { ...context, market: "HK" }).value, 30000);
  assert.ok(bank.facts.every((f) => !f.excludedPhrasings?.length));
});

test("#35 tenure is not age; #36 limits are calculated again on the filling date", () => {
  const bank = bankWith({
    commonId: "birth_date",
    valueType: "date",
    value: "2002-05-10",
    phrasings: ["Date of birth"],
  });
  for (const text of [
    "取得注册会计师资格是否年满5年",
    "执业护士注册是否年满3年",
    "在现单位工作是否年满2年",
    "毕业是否年满2年",
    "连续缴纳社保是否年满1年",
    "是否在新加坡居住年满2年",
  ]) {
    assert.equal(ageThreshold(text), null);
    assert.notEqual(matchQuestion(field(text), bank, context).status, "fill");
  }
  for (const [text, current, future] of [
    ["Are you under 25?", "Yes", "No"],
    ["是否未满35周岁", "Yes", "No"],
    ["35周岁以下", "Yes", "No"],
    ["Are you 18 or older?", "Yes", "Yes"],
    ["年满18周岁", "Yes", "Yes"],
  ]) {
    assert.equal(matchQuestion(field(text), bank, context).value, current);
    assert.equal(matchQuestion(field(text), bank, { ...context, now: "2040-01-01" }).value, future);
    assert.equal(matchQuestion(field(text), emptyAnswerBank(), context).status, "ask");
  }
});

test("#39 current-studies graduation cannot use completed degree date", () => {
  const bank = bankWith({
    commonId: "graduation",
    valueType: "date",
    value: "2024-06",
    sectionCategory: "education",
    repeatIndex: 0,
    phrasings: ["Graduation date"],
  });
  for (const heading of ["Current studies", "在读学历", "Education (current or most recent)"])
    assert.notEqual(
      matchQuestion(field("Graduation date", { context: heading, repeatIndex: 0 }), bank, context)
        .status,
      "fill",
    );
});
test("#40 minus grades retain meaning", () => {
  assert.notEqual(normalizeQuestion("Minimum grade A-"), normalizeQuestion("Minimum grade A"));
  assert.notEqual(normalizeQuestion("Minimum grade A-"), normalizeQuestion("Minimum grade A+"));
  assert.equal(normalizeQuestion("≥5"), normalizeQuestion(">=5"));
});
test("#41 professional medical marketing legal and engineering questions are ordinary", () => {
  for (const text of [
    "Years of experience in digital marketing",
    "Experience in marketing",
    "Are you a registered medical practitioner?",
    "Medical school attended",
    "Years of experience in medical sales",
    "Do you have experience in criminal law?",
    "Experience with court reporting",
    "Ethnic cuisine you can cook",
    "Experience in race car engineering",
    "Experience with medical devices",
  ])
    assert.equal(classifyQuestion(field(text)), "ask", text);
});

function seedHarness(rows) {
  let calls = 0;
  return {
    workspace: {
      resume: {
        sha256: "v1",
        redactedPreview: "Synthetic resume: Given name Mira, family name Example. Two degrees.",
      },
      preferences: { internshipAvailableFrom: "2027-01-05" },
    },
    client: {
      complete: async () => {
        calls++;
        return { text: JSON.stringify({ facts: rows }), usage: {} };
      },
    },
    budget: {
      startSearch: () => ({}),
      reserve: async () => ({}),
      settle: async () => {},
      recordFailure: async () => {},
    },
    count: () => calls,
    now,
  };
}
const rows = [
  { commonId: "full_name", value: "Mira Example", sectionCategory: "applicant", repeatIndex: null },
  { commonId: "first_name", value: "Mira", sectionCategory: "applicant", repeatIndex: null },
  { commonId: "last_name", value: "Example", sectionCategory: "applicant", repeatIndex: null },
  { commonId: "school", value: "School One", sectionCategory: "education", repeatIndex: 0 },
  { commonId: "school", value: "School Two", sectionCategory: "education", repeatIndex: 1 },
  {
    commonId: "expected_graduation",
    value: "2027-06",
    sectionCategory: "education",
    repeatIndex: 0,
  },
];
async function seeded(h) {
  const r = await prepareResumeSeed({ ...h, bank: emptyAnswerBank() });
  return answerTodo(r.review, {}, r.bank, { at: now, workspace: h.workspace }).bank;
}
test("#2 #8 internship availability uses the same category and type whether seeded or typed", async () => {
  const h = seedHarness(rows);
  const bank = await seeded(h);
  const f = field("Earliest start date");
  assert.equal(matchQuestion(f, bank, context).value, "2027-01-05");
  assert.equal(matchQuestion(f, bank, { ...context, type: "full-time" }).status, "ask");
  const typed = answer(question(f), "2027-01-05").bank.facts[0];
  const fromResume = bank.facts.find((f) => f.commonId === "start_date");
  assert.equal(typed.sectionCategory, fromResume.sectionCategory);
  assert.equal(typed.applicationType, fromResume.applicationType);
});
test("#5 reverted resume or preference clears stale card and restores facts without AI", async () => {
  const h = seedHarness(rows);
  let bank = await seeded(h);
  const original = structuredClone(h.workspace);
  h.workspace.preferences.internshipAvailableFrom = "2027-02-01";
  bank = (await prepareResumeSeed({ ...h, bank })).bank;
  assert.ok(bank.resumeReview);
  assert.equal(h.count(), 1);
  h.workspace = original;
  bank = (await prepareResumeSeed({ ...h, bank })).bank;
  assert.equal(bank.resumeReview, undefined);
  assert.equal(matchQuestion(field("Earliest start date"), bank, context).value, "2027-01-05");
});

test("#5 reverting the resume source or clearing it removes the stale review", async () => {
  const mutable = structuredClone(rows);
  const h = seedHarness(mutable);
  let bank = await seeded(h);
  const original = structuredClone(h.workspace.resume);
  mutable[0].value = "Changed Name";
  h.workspace.resume.sha256 = "v2";
  bank = (await prepareResumeSeed({ ...h, bank })).bank;
  assert.ok(bank.resumeReview);
  h.workspace.resume = original;
  bank = (await prepareResumeSeed({ ...h, bank })).bank;
  assert.equal(bank.resumeReview, undefined);
  assert.equal(bank.facts.find((f) => f.commonId === "full_name").value, "Mira Example");
  assert.ok(bank.facts.find((f) => f.commonId === "full_name").confirmedAt);
  assert.equal(h.count(), 2);
  h.workspace.resume.sha256 = "v3";
  bank = (await prepareResumeSeed({ ...h, bank })).bank;
  assert.ok(bank.resumeReview);
  h.workspace.resume.redactedPreview = "";
  bank = (await prepareResumeSeed({ ...h, bank })).bank;
  assert.equal(bank.resumeReview, undefined);
  assert.equal(h.count(), 3);
});
test("#6 resume confirmation returns waiting applications that can continue", async () => {
  const h = seedHarness(rows);
  const r = await prepareResumeSeed({ ...h, bank: emptyAnswerBank() });
  const review = buildTodo(
    [app("Alpha", [field("First name")]), app("Beta", [field("Unknown subject")])],
    r.bank,
  )[0];
  const result = answerTodo(review, {}, r.bank, { at: now, workspace: h.workspace });
  assert.deepEqual(result.affected, ["Alpha"]);
});
test("#9 preference-only changes do not extract again; deleted rows can be retained", async () => {
  const mutable = structuredClone(rows);
  const h = seedHarness(mutable);
  let bank = await seeded(h);
  mutable.pop();
  h.workspace.resume.sha256 = "v2";
  const r = await prepareResumeSeed({ ...h, bank });
  assert.ok(r.review.rows.some((r) => r.action === "remove"));
  bank = answerTodo(
    r.review,
    { rows: r.review.rows.map((r) => ({ ...r, keep: r.action === "remove" })) },
    r.bank,
    { at: now, workspace: h.workspace },
  ).bank;
  assert.ok(bank.facts.some((f) => f.commonId === "expected_graduation"));
  h.workspace.preferences.internshipAvailableFrom = "2027-02-01";
  await prepareResumeSeed({ ...h, bank });
  assert.equal(h.count(), 2);
});
test("#42 past graduation preference never overwrites ongoing study", async () => {
  const h = seedHarness(rows);
  h.workspace.preferences.graduationDate = "2021-06-30";
  const r = await prepareResumeSeed({ ...h, bank: emptyAnswerBank() });
  assert.equal(r.review.rows.filter((r) => r.commonId === "expected_graduation").length, 1);
  assert.equal(r.review.rows.find((r) => r.commonId === "expected_graduation").value, "2027-06");
  const h2 = seedHarness(rows.filter((r) => r.commonId !== "expected_graduation"));
  h2.workspace.preferences.graduationDate = "2021-06-30";
  assert.equal(
    (await prepareResumeSeed({ ...h2, bank: emptyAnswerBank() })).review.rows.some(
      (r) => r.commonId === "expected_graduation",
    ),
    false,
  );
});
test("#43 legal name requires its own confirmation then can be reused", async () => {
  const h = seedHarness(rows);
  const bank = await seeded(h);
  const f = field("Legal name");
  const item = question(f, bank);
  assert.equal(item.result.reason, "legal_name_confirmation");
  assert.equal(item.candidateAnswer, "Mira Example");
  const r = answerTodo(item, { same: true }, bank, { at: now });
  assert.equal(matchQuestion(f, r.bank, context).value, "Mira Example");
});
test("#44 merged answer rejects only members exceeding maxLength", () => {
  const f = field("Address");
  const item = buildTodo(
    [app("Alpha", [f]), app("Beta", [{ ...f, maxLength: 30 }])],
    emptyAnswerBank(),
  )[0];
  const r = answer(item, "Block 123 Example Avenue 4, #05-67, Singapore 560123");
  assert.deepEqual(r.affected, ["Alpha"]);
  assert.equal(r.resolved.length, 1);
  assert.equal(r.rejected[0].applicationId, "Beta");
  assert.equal(buildTodo([app("Beta", [{ ...f, maxLength: 30 }])], r.bank).length, 1);
});
