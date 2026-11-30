import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { normalizeField, normalizeQuestion, questionSignature } from "../src/apply/field.js";
import { classifyQuestion } from "../src/apply/question-kinds.js";
import {
  emptyAnswerBank,
  putFact,
  addPhrasing,
  importJobSearchBank,
  normalizeMoney,
  createAnswerBank,
} from "../src/apply/answer-bank.js";
import { matchQuestion as matchCore, moneyForField } from "../src/apply/match.js";
import { buildTodo, answerTodo } from "../src/apply/todo.js";
import {
  createApplication,
  transitionApplication,
  recordResumeUpload,
  resumeSha256,
  createApplicationStore,
} from "../src/apply/application.js";
import { explanationInput } from "../src/ai/explain-question.js";
import { AT, field, bankWith, temporaryRoot } from "./apply-fixtures.js";

const matchQuestion = (f, bank, context = {}) =>
  matchCore(f, bank, { type: "internship", market: "SG", ...context });
const app = (id, fields, extra = {}) => ({
  id,
  org: id,
  market: "SG",
  type: "internship",
  state: "waiting_answers",
  fields,
  ...extra,
});
const answer = (f, value, bank = emptyAnswerBank(), extra = {}) =>
  answerTodo(
    buildTodo([app("Alpha", [f], extra)], bank)[0],
    { value, ...(extra.reuse ? { reuse: true } : {}) },
    bank,
    { at: AT },
  ).bank;
const sensitive = {
  1: [
    "I confirm that the information provided is true and correct",
    "本人确认以上信息无误",
    "Declaration",
    "I acknowledge",
    "I attest",
    "I understand and agree",
    "e-signature",
    "本人承诺",
  ],
  2: [
    "Has your nursing registration ever been suspended or revoked?",
    "Have you ever been charged with or found guilty of any offence?",
    "Have you ever been dismissed or asked to resign from any employment?",
  ],
  4: [
    "I agree to the processing of my personal data for recruitment purposes",
    "I authorize the company to conduct a background check",
    "Keep my CV on file for future opportunities",
    "我愿意接收招聘资讯推送",
    "Are you willing to undergo a background check?",
    "Contact my referees",
    "Data processing",
    "Privacy notice",
    "Newsletter",
    "Keep my information",
  ],
  5: [
    "Are you Hispanic or Latino?",
    "Do you have any disabilities?",
    "Do you have any medical condition that may affect your ability to perform this role?",
    "Veterans",
    "Marital status",
    "Nationality of origin",
  ],
  6: [
    "To improve the candidate experience, which gender do you identify with?",
    "We aim for an inclusive experience. Do you identify as a person with a disability?",
    "Training and knowledge: EEO self-identification",
    "Experience with GDPR compliance: I agree to the privacy policy",
  ],
  16: [
    "Have you ever been charged in a court of law?",
    "Have you ever been found guilty of any offense?",
    "Are you bound by any non-compete or restrictive covenant?",
    "Are you currently under investigation by any professional body?",
    "是否曾被解雇或被要求辞职",
    "是否有未结的诉讼或法律纠纷",
    "Convictions",
    "Insolvency",
    "Terminated",
    "Debarred",
    "Health condition",
    "Injury",
    "Illness",
  ],
};
for (const [n, questions] of Object.entries(sensitive))
  test(`#${n} sensitive signals stay per application even with a corrupt matching fact`, () => {
    for (const question of questions) {
      const f = field(question, { type: "checkbox" });
      const bank = bankWith({ phrasings: [question], valueType: "boolean", value: true });
      assert.equal(matchQuestion(f, bank).status, "user_only", question);
      const items = buildTodo([app("Alpha", [f]), app("Beta", [f])], bank);
      assert.equal(items.length, 2, question);
      const result = answerTodo(items[0], { value: false }, emptyAnswerBank(), { at: AT });
      assert.equal(result.bank.facts.length, 0);
      assert.deepEqual(result.affected, ["Alpha"]);
      assert.equal(matchQuestion(f, result.bank, { org: "Gamma" }).status, "user_only");
    }
  });

test("#7 #13 section, checkbox and AI signals can only tighten classification", () => {
  for (const context of [
    "Declarations",
    "Self-Identification",
    "EEO",
    "Equal Opportunity",
    "Diversity",
    "Privacy",
    "Consent",
    "Terms",
    "Agreement",
    "Signature",
    "Acknowledgment",
    "Acknowledgement",
    "声明",
    "承诺",
    "隐私",
    "同意",
  ]) {
    assert.equal(
      matchQuestion(field("Full name", { context }), bankWith()).status,
      "user_only",
      context,
    );
    assert.equal(
      matchQuestion(field("Full name", { sectionType: context }), bankWith()).status,
      "user_only",
      context,
    );
  }
  for (const question of [
    "I confirm",
    "I agree",
    "I acknowledge",
    "I accept",
    "I understand",
    "Confirm",
    "我已阅读并确认",
  ]) {
    const f = field(question, {
      type: "checkbox",
      context: "Declaration: I declare that the information is true",
    });
    assert.equal(buildTodo([app("Alpha", [f]), app("Beta", [f])], emptyAnswerBank()).length, 2);
  }
  for (const guess of ["Declaration", "CONSENT", "voluntary"]) {
    const f = field("Have you ever been arrested?");
    const items = buildTodo([app("Alpha", [f]), app("Beta", [f])], emptyAnswerBank(), {
      explanations: [{ id: explanationInput(f).id, kind_guess: guess }],
    });
    assert.equal(items.length, 2);
    assert.ok(items.every((i) => i.type === "declaration"));
  }
  assert.equal(
    matchQuestion(field("Unrecognized question"), emptyAnswerBank(), { kindGuess: "fact" }).status,
    "ask",
  );
});

test("#8 unknown skills ask safely and narrow professional exceptions never suppress attestations", () => {
  for (const q of [
    "Experience with medical devices",
    "Years of experience in sanctions screening",
    "Experience with GDPR compliance",
    "Data privacy training",
    "Are you on OPT in the US?",
    "Nursing registration number",
    "Accounting qualification",
    "Engineering degree",
    "Unknown preference",
  ]) {
    assert.equal(classifyQuestion(q), "ask", q);
    assert.equal(matchQuestion(field(q), emptyAnswerBank()).status, "ask");
  }
  assert.equal(classifyQuestion("I confirm my experience with medical devices"), "declaration");
  for (const question of [
    "Experience with medical devices; any health conditions?",
    "Experience with sanctions screening; convictions in courts?",
    "Data privacy training; I consent to background checks",
    "Experience with GDPR compliance; authorization for newsletters",
  ])
    assert.equal(matchQuestion(field(question), emptyAnswerBank()).status, "user_only", question);
});

for (const n of [3, 17])
  test(`#${n} company questions cannot become global or leak to another company`, () => {
    for (const q of [
      "Have you previously worked for this organisation?",
      "Are you related to any current employee?",
      "是否有亲戚在本公司工作",
      "Have you applied for a position with us before?",
      "Have you previously applied to this company?",
      "Do you know anyone currently working at our company?",
      "Are you currently employed by this organisation?",
      "Have you interned with us before?",
      "Friends working here",
      "Previously employed by Alpha",
      "How did you hear about this role?",
      "Referral",
      "Experience at Alpha",
    ]) {
      const f = field(q);
      const items = buildTodo([app("Alpha", [f]), app("Beta", [f])], emptyAnswerBank());
      const result = answerTodo(items[0], { value: "Yes", scope: "global" }, emptyAnswerBank(), {
        at: AT,
      });
      assert.equal(result.bank.facts.length, 0, q);
      assert.deepEqual(result.affected, ["Alpha"]);
      assert.notEqual(
        matchQuestion(f, result.bank, { org: "Beta", market: "SG" }).status,
        "fill",
        q,
      );
    }
    assert.equal(
      importJobSearchBank([
        {
          id: 1,
          question: "Have you previously worked for this organisation?",
          kind: "fact",
          answer: "No",
          scope: "global",
          confirmed: true,
          autofill: true,
        },
      ]).facts.length,
      0,
    );
  });

test("#9 #18 #22 normalization preserves programming languages, comparisons, currency and numeric units", () => {
  for (const [left, right] of [
    ["> 5 years", "< 5 years"],
    [">5 years", "<5 years"],
    ["C++", "C#"],
    ["C", "C++"],
    ["C", "C#"],
    ["Expected salary ($)", "Expected salary (€)"],
    ["Expected hourly rate (£)", "Expected hourly rate (€)"],
    ["A+", "A"],
    ["5.5", "55"],
  ]) {
    assert.notEqual(normalizeQuestion(left), normalizeQuestion(right));
    const a = field(`Do you have ${left} experience?`),
      b = field(`Do you have ${right} experience?`);
    assert.notEqual(questionSignature(a), questionSignature(b));
    assert.notEqual(explanationInput(a).id, explanationInput(b).id);
    assert.equal(buildTodo([app("A", [a, b])], emptyAnswerBank()).length, 2);
    assert.notEqual(matchQuestion(b, bankWith({ phrasings: [a.question] })).status, "fill");
  }
  assert.equal(normalizeQuestion("≥ 5"), normalizeQuestion(">= 5"));
  assert.equal(normalizeQuestion("≤ 5"), normalizeQuestion("<= 5"));
  assert.match(normalizeQuestion("5+ years"), /5\+/u);
  assert.equal(normalizeQuestion("10% $20/year"), "10% $20/year");
});

test("#11 credential metadata is rejected before reading value; password expertise is ordinary text", () => {
  for (const q of [
    "您是否有密码学或信息安全相关工作经验？",
    "Have you worked with password managers or one-time password (OTP) systems?",
    "Have you administered password policies in Active Directory?",
  ])
    assert.equal(normalizeField(field(q)).question, q);
  for (const extra of [
    { type: "password" },
    { autocomplete: "current-password" },
    { autocomplete: "new-password" },
    { autocomplete: "one-time-code" },
  ]) {
    let reads = 0;
    const f = {
      ...field("Login"),
      ...extra,
      get value() {
        reads++;
        throw Error("secret read");
      },
    };
    assert.throws(() => normalizeField(f), /Credentials/u);
    assert.equal(reads, 0);
  }
});

test("#12 canonical direction is established through addPhrasing, confirm and synthetic import", () => {
  let bank = answer(field("Can you work without a sponsorship?"), false, emptyAnswerBank(), {
    reuse: true,
  });
  assert.equal(bank.facts[0].commonId, undefined);
  const f = field("Can you work without sponsorship?");
  const item = buildTodo([app("Alpha", [f])], bank)[0];
  bank = answerTodo(item, { same: true, polarity: "same" }, bank, { at: AT }).bank;
  assert.equal(bank.facts[0].commonId, "needs_sponsorship");
  assert.equal(bank.facts[0].value, true);
  assert.equal(
    matchQuestion(field("Do you require sponsorship?"), bank, { market: "SG" }).value,
    "Yes",
  );
  const imported = importJobSearchBank([
    {
      id: 7,
      kind: "fact",
      scope: "global",
      market: "SG",
      confirmed: true,
      autofill: true,
      question: "Are you able to work in Singapore without sponsorship?",
      answer: "Yes",
      patterns: ["Can you work without sponsorship?"],
    },
  ]);
  for (const q of [
    "Do you require sponsorship?",
    "Will you need visa sponsorship?",
    "是否需要担保",
  ])
    assert.equal(matchQuestion(field(q), imported, { market: "SG" }).value, "No");
  const legacy = bankWith({
    market: "SG",
    valueType: "boolean",
    value: true,
    phrasings: ["Do you require sponsorship?"],
  });
  delete legacy.facts[0].commonId;
  delete legacy.facts[0].canonicalDirection;
  assert.equal(matchQuestion(field("是否需要担保"), legacy, { market: "SG" }).status, "confirm");
});

test("#14 #23 #24 section categories isolate self, other people, education and availability", () => {
  for (const q of ["Full name", "Mobile number", "Email address"]) {
    const bank = answer(field(q, { context: "Personal particulars" }), "Synthetic");
    for (const context of [
      "Emergency contact",
      "Referee",
      "Reference",
      "Next of kin",
      "Family",
      "紧急联系人",
    ]) {
      const f = field(q, { context });
      assert.equal(matchQuestion(f, bank).status, "ask", context);
      assert.equal(answer(f, "Other").facts.length, 0);
    }
  }
  const edu = field("Start date", { key: "edu", sectionType: "education" }),
    avail = field("Start date", { key: "avail" });
  const items = buildTodo([app("A", [edu, avail]), app("B", [avail])], emptyAnswerBank());
  assert.equal(items.length, 2);
  assert.equal(items[0].members.length, 1);
  const bank = answer(edu, "2019-08-01");
  assert.equal(matchQuestion(avail, bank).status, "ask");
  const reverse = answer(avail, "2027-01-04");
  assert.equal(matchQuestion(edu, reverse).status, "ask");
});

test("#15 regional facts and todo identities never cross SG HK CN", () => {
  for (const q of [
    "Do you require sponsorship?",
    "Do you have the right to work here?",
    "是否具有当地工作资格",
    "Work pass type",
    "Citizenship",
  ]) {
    const f = field(q);
    const bank = answer(f, /sponsorship|right|资格/u.test(q) ? true : "Synthetic");
    for (const market of ["HK", "CN", undefined])
      assert.equal(matchQuestion(f, bank, { market }).status, "ask", q);
    assert.equal(
      buildTodo(
        [app("A", [f]), app("B", [f], { market: "HK" }), app("C", [f], { market: "CN" })],
        emptyAnswerBank(),
      ).length,
      3,
    );
  }
});

test("#19 #27 money requires field-local currency period and scale; salary vocabulary never becomes text", () => {
  const cny = normalizeMoney({ currency: "CNY", amount: 30000, period: "month" });
  assert.equal(
    moneyForField(cny, field("期望年薪", { context: "薪资要求（人民币，单位：万元）" })).ok,
    false,
  );
  assert.equal(moneyForField(cny, field("期望年薪（人民币，单位：万元）")).value, 36);
  const sgd = normalizeMoney({ currency: "SGD", amount: 4500, period: "month" });
  assert.equal(moneyForField(sgd, field("Expected annual salary SGD million")).ok, false);
  for (const value of ["5", "5k"])
    assert.equal(
      answer(field("Expected monthly salary SGD k"), value, emptyAnswerBank(), { reuse: true })
        .facts[0].value.monthlyAmount,
      5000,
    );
  for (const scale of ["k", "K", "thousand", "千", "'000"])
    assert.equal(moneyForField(sgd, field(`Expected annual salary SGD ${scale}`)).value, 54);
  for (const scale of ["million", "mil", "m"])
    assert.equal(
      normalizeMoney({ currency: "SGD", amount: `1${scale}`, period: "month" }).monthlyAmount,
      1e6,
    );
  assert.equal(
    normalizeMoney({ currency: "CNY", amount: "3万", period: "month" }).monthlyAmount,
    30000,
  );
  for (const f of [
    field("Expected annual salary", { context: "Remuneration SGD '000" }),
    field("Expected salary SGD", { context: "commit to a year" }),
    field("Expected salary", { context: "Part-time (SGD per hour), paid a month in arrears" }),
    field("Expected monthly salary", { context: "SGD (gross, per annum)" }),
  ])
    assert.equal(moneyForField(sgd, f).ok, false);
  for (const word of [
    "salary",
    "compensation",
    "pay",
    "remuneration",
    "package",
    "CTC",
    "薪资",
    "薪水",
    "工资",
    "待遇",
    "月薪",
    "年薪",
  ]) {
    const f = field(`Expected ${word}`, {
      hint: word === "年薪" ? "SGD per year" : "SGD per month",
    });
    const bank = answer(f, "5k", emptyAnswerBank(), { reuse: true });
    assert.equal(bank.facts[0].valueType, "money", word);
    assert.equal(bank.facts[0].value.monthlyAmount, word === "年薪" ? 5000 / 12 : 5000);
    assert.equal(matchQuestion({ ...f, hint: "USD per year" }, bank).status, "ask");
  }
  const unknown = field("What is your expected salary?", { context: "Monthly, SGD" });
  assert.throws(() => answer(unknown, "5000", emptyAnswerBank(), { reuse: true }), /currency/u);
  const items = buildTodo(
    [app("A", [unknown]), app("B", [{ ...unknown, context: "Annual base salary in USD" }])],
    emptyAnswerBank(),
  );
  assert.equal(items.length, 2);
  const result = answerTodo(
    items[0],
    { value: { currency: "SGD", amount: 5000, period: "month" } },
    emptyAnswerBank(),
    { at: AT },
  );
  assert.equal(result.resolved.length, 0);
});

test("#20 completed graduation cannot answer expected graduation", () => {
  const bank = answer(
    field("Graduation date", { context: "Highest qualification attained" }),
    "2024-06",
  );
  for (const q of ["Expected graduation date", "预计毕业日期"])
    assert.equal(matchQuestion(field(q, { context: "Current studies" }), bank).status, "ask");
});

test("#21 past preference dates ask with an explicit Chinese explanation", () => {
  const bank = answer(field("Available start date"), "2026-03-01");
  const result = matchQuestion(field("Earliest start date"), bank, { now: "2026-11-08" });
  assert.equal(result.status, "ask");
  assert.equal(result.explanation_zh, "你上次填的日期已经过了");
  assert.equal(
    matchQuestion(field("Earliest start date"), bank, { now: "2026-02-01" }).status,
    "fill",
  );
});

test("#25 short and long open answers are company-scoped and never resolve another company", () => {
  for (const q of [
    "Why do you want to join us?",
    "What interests you about this role?",
    "Why this role?",
    "Cover letter",
  ])
    for (const value of ["I want to grow at Alpha", "Alpha ".repeat(50)]) {
      const f = field(q, { type: "textarea" });
      const items = buildTodo([app("Alpha", [f]), app("Beta", [f])], emptyAnswerBank());
      assert.equal(items.length, 2);
      const result = answerTodo(items[0], { value, scope: "global" }, emptyAnswerBank(), {
        at: AT,
      });
      assert.deepEqual(result.affected, ["Alpha"]);
      assert.equal(result.bank.facts.length, 0);
      assert.equal(matchQuestion(f, result.bank, { org: "Beta" }).status, "ask");
    }
});

test("#26 company confirmation follows the displayed preference and a live global fact", () => {
  let bank = putFact(
    emptyAnswerBank(),
    {
      id: "notice",
      kind: "preference",
      valueType: "text",
      value: "1 month",
      phrasings: ["Notice period"],
    },
    { at: AT, lastUsed: { org: "Alpha", type: "internship" } },
  );
  bank = putFact(
    bank,
    { id: "notice", kind: "preference", value: "2 months" },
    { at: "2026-02-01", lastUsed: { org: "Beta", type: "internship" } },
  );
  const f = field("Notice periods");
  const item = buildTodo([app("Alpha", [f])], bank)[0];
  assert.equal(item.candidateAnswer, "1 month");
  bank = answerTodo(item, { same: true, scope: "org" }, bank, { at: "2026-03-01" }).bank;
  assert.equal(matchQuestion(f, bank, { org: "Alpha" }).value, "1 month");
  assert.equal(bank.facts.length, 1);
  let phone = bankWith({ id: "phone", value: "+65 8000 0001", phrasings: ["Phone number"] });
  const alias = field("Phone numbers");
  phone = answerTodo(
    buildTodo([app("Alpha", [alias])], phone)[0],
    { same: true, scope: "org" },
    phone,
    { at: AT },
  ).bank;
  phone = putFact(
    phone,
    { id: "phone", kind: "fact", value: "+65 9000 0002" },
    { at: "2026-02-01" },
  );
  for (const q of ["Mobile number", "电话号码", "Phone numbers"])
    assert.equal(matchQuestion(field(q), phone, { org: "Alpha" }).value, "+65 9000 0002");
});

test("#28 choosing one duplicate phrasing resolves ambiguity permanently", () => {
  const f = field("Nursing registration type");
  let bank = answer(f, "RN", emptyAnswerBank(), { reuse: true });
  bank = answer(
    field(f.question, { type: "select", options: ["Registered Nurse (RN)"] }),
    "Registered Nurse (RN)",
    bank,
    { reuse: true },
  );
  const item = buildTodo([app("Gamma", [f])], bank)[0];
  assert.equal(item.result.reason, "ambiguous");
  const selected = item.candidates.find((c) => c.value === "RN").fact.id;
  bank = answerTodo(item, { same: true, factId: selected }, bank, { at: AT }).bank;
  assert.equal(matchQuestion(f, bank).value, "RN");
  assert.equal(buildTodo([app("Gamma", [f])], bank).length, 0);
});

test("#29 age is the person's fact, never filled by itself; thresholds calculate from birth date", () => {
  // Age is a fact about the person (not a declaration): asked, kept in the library, offered
  // next time, never filled by itself from a saved number.
  for (const q of ["How old are you?", "Age", "年龄", "What is your age range?"])
    assert.equal(
      matchQuestion(field(q), bankWith({ valueType: "number", value: 24, phrasings: [q] })).status,
      "ask",
    );
  const bank = answer(field("Date of birth"), "2008-11-09", emptyAnswerBank(), { reuse: true });
  const f = field("Are you at least 18?", { type: "radio", options: ["Yes", "No"] });
  assert.equal(matchQuestion(f, bank, { now: "2026-11-08" }).value, "No");
  assert.equal(matchQuestion(f, bank, { now: "2026-11-09" }).value, "Yes");
  assert.equal(matchQuestion(f, emptyAnswerBank()).status, "ask");
  assert.equal(
    matchQuestion(field("Do you have at least 18 years of experience?"), bank).status,
    "ask",
  );
});

test("#31 changed resume returns to filling and cannot be approved without verified reupload", () => {
  const hash = resumeSha256("A"),
    changed = resumeSha256("B");
  const ready = {
    ...createApplication({ id: "a", org: "A", resumeSha256: hash }),
    state: "ready_for_approval",
  };
  let next = transitionApplication(ready, "approved", { at: AT, currentResumeSha256: changed });
  assert.equal(next.state, "filling");
  assert.equal(next.resumeSha256, hash);
  assert.throws(() => transitionApplication(next, "ready_for_approval", { at: AT }));
  assert.throws(() => recordResumeUpload(next, hash));
  next = transitionApplication(recordResumeUpload(next, changed), "ready_for_approval", { at: AT });
  next = transitionApplication(next, "approved", { at: AT, currentResumeSha256: changed });
  assert.equal(next.approval.resumeSha256, changed);
});

test("#33 confirm displays the current direction and composes boolean polarity once", () => {
  let bank = answer(field("Can you work without sponsorship?"), true);
  const f = field("Can you work without the sponsorship?");
  const item = buildTodo([app("Alpha", [f])], bank)[0];
  assert.equal(item.candidateAnswer, true);
  bank = answerTodo(item, { same: true, polarity: "same" }, bank, { at: AT }).bank;
  assert.equal(matchQuestion(f, bank, { market: "SG" }).value, "Yes");
});

test("#34 #37 malformed applications and fields record reasons without losing other todos", () => {
  const diagnostics = [];
  const items = buildTodo(
    [
      null,
      app("bad1", [], { state: "needs_login" }),
      app("bad2", [], {
        state: "needs_login",
        entryUrl: "https://wd3.myworkdaysite.com/en-US/careers/login",
      }),
      app("bad3", [], {
        state: "needs_login",
        entryUrl: "https://boards.greenhouse.io/embed/job_app?token=4567890",
      }),
      app("valid", [
        { ...field("Broken"), options: [7] },
        field("Have you administered password policies in Active Directory?"),
      ]),
      app("approval", [], { state: "ready_for_approval" }),
    ],
    emptyAnswerBank(),
    { diagnostics },
  );
  assert.equal(diagnostics.length, 5);
  assert.ok(diagnostics.every((d) => d.reason));
  assert.deepEqual(
    items.map((i) => i.type),
    ["question", "approval"],
  );
});

test("#36 #38 unknown outcomes require explicit reconciliation and old evidence never becomes a new receipt", () => {
  const frozen = {
    ...createApplication({ id: "A", org: "A", resumeSha256: resumeSha256("A") }),
    state: "submit_unknown",
  };
  assert.throws(() =>
    transitionApplication(frozen, "submitted", { at: AT, evidence: "confirmed_not_submitted" }),
  );
  assert.throws(() => transitionApplication(frozen, "failed", { at: AT }));
  const failed = transitionApplication(frozen, "failed", {
    at: AT,
    evidence: "confirmed_not_submitted",
  });
  const retry = transitionApplication(failed, "resolving_entry", { at: AT });
  assert.equal(retry.evidence, null);
  assert.equal(retry.events[0].evidence, "confirmed_not_submitted");
  const submitted = transitionApplication({ ...retry, state: "submitting" }, "submitted", {
    at: AT,
  });
  assert.equal(submitted.evidence, null);
});

test("#39 unit-sensitive text and numeric fields refuse cross-unit reuse", () => {
  const weeks = field("Notice period", { type: "number", context: "Availability (in weeks)" });
  const bank = answer(weeks, "4");
  assert.equal(
    matchQuestion({ ...weeks, context: "Availability (in months)" }, bank).status,
    "ask",
  );
  assert.equal(
    matchQuestion(
      field("Notice period", { type: "number" }),
      answer(field("Notice period"), "1 month"),
    ).status,
    "ask",
  );
  const gpa = answer(field("GPA", { context: "Education out of 4.0" }), 3.5);
  assert.equal(matchQuestion(field("GPA", { context: "Education out of 5.0" }), gpa).status, "ask");
});

test("#40 value conflicts resolve once or request an edited answer without overwriting global facts", () => {
  const bank = bankWith({
    commonId: "address",
    value: "Blk 123 Example Avenue 4 #05-67",
    phrasings: ["Address"],
  });
  const f = field("Address", { maxLength: 10 });
  const item = buildTodo([app("Alpha", [f])], bank)[0];
  assert.equal(item.result.reason, "max_length");
  const yes = answerTodo(item, { same: true }, bank, { at: AT });
  assert.equal(yes.item.type, "question");
  const edited = answerTodo(yes.item, { value: "Blk 123" }, yes.bank, { at: AT });
  const rejected = answerTodo(item, { same: false }, bank, { at: AT });
  assert.equal(
    answerTodo(rejected.item, { value: "Blk 123" }, rejected.bank, { at: AT }).bank.facts[0].value,
    bank.facts[0].value,
  );
  assert.equal(edited.bank.facts[0].value, bank.facts[0].value);
  assert.equal(
    buildTodo([app("Alpha", [f], { resolved: edited.resolved })], edited.bank).length,
    0,
  );
  const conflict = field("Address", { prefilled: true, value: "Site address" });
  const accepted = answerTodo(
    buildTodo([app("Alpha", [conflict])], bank)[0],
    { same: true },
    bank,
    { at: AT },
  );
  assert.equal(accepted.resolved[0].value, bank.facts[0].value);
  for (const reason of [
    "date_precision",
    "repeat_record_unknown",
    "invalid_boolean",
    "invalid_polarity",
    "option_missing",
    "incomplete_options",
    "list_needs_options",
    "checkbox_needs_boolean",
    "money_unit_or_currency_unknown",
  ]) {
    const next = answerTodo({ ...item, result: { ...item.result, reason } }, { same: true }, bank, {
      at: AT,
    });
    assert.equal(next.item.type, "question", reason);
    assert.equal(next.item.oneOff, true);
  }
});

test("#40 identity confirmations settle unconfirmed values and legacy direction markers", () => {
  const f = field("Full name");
  const bank = bankWith();
  bank.facts[0].confirmedAt = null;
  const pending = buildTodo([app("Alpha", [f])], bank)[0];
  assert.equal(pending.result.reason, "unconfirmed_answer");
  assert.equal(
    buildTodo([app("Alpha", [f])], answerTodo(pending, { same: true }, bank, { at: AT }).bank)
      .length,
    0,
  );
  const legacy = bankWith({ commonId: "school", phrasings: ["School"] });
  legacy.facts[0].canonicalDirection = false;
  const translated = field("大学名称");
  const item = buildTodo([app("Alpha", [translated])], legacy)[0];
  assert.equal(item.result.reason, "direction_unconfirmed");
  const result = answerTodo(item, { same: true }, legacy, { at: AT });
  assert.equal(result.bank.facts[0].canonicalDirection, true);
  assert.equal(buildTodo([app("Alpha", [translated])], result.bank).length, 0);
});

test("#41 undefined update rejects before writing and subsequent transactions still work", async (t) => {
  const root = await temporaryRoot(t);
  const store = createAnswerBank(root);
  await store.update(() => bankWith());
  const before = await readFile(path.join(root, "answer-bank.json"), "utf8");
  await assert.rejects(
    store.update((b) => {
      b.facts[0].note = "seen";
    }),
  );
  assert.equal(await readFile(path.join(root, "answer-bank.json"), "utf8"), before);
  assert.equal((await store.update((b) => b)).facts.length, 1);
  const apps = createApplicationStore(root);
  await apps.update((b) => b);
  await assert.rejects(apps.update(() => undefined));
  assert.deepEqual((await apps.load()).applications, []);
});
