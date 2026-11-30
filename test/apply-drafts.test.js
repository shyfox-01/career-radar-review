import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  STUDENT_COMPANY,
  createDraftModel,
  draftAllowed,
  draftByRules,
  fitOptionAllowed,
  identifyByRules,
  identifyPrompt,
  parseIdentify,
  personalField,
  typeAllowed,
  typeInfo,
} from "../src/apply/drafts.js";
import {
  MODEL_WINDOW_TOKENS,
  catalogEntries,
  catalogTokens,
  confirmedFacts,
  createRetriever,
  factLines,
} from "../src/apply/retrieve.js";
import {
  QUESTION_TYPES_VERSION,
  addTypePhrasing,
  confirmTemplate,
  confirmType,
  createQuestionTypes,
  emptyQuestionTypes,
  matchCustomType,
  migrateQuestionTypes,
  templateAllowed,
  templateFor,
} from "../src/apply/question-types.js";
import { createAiManager } from "../src/ai/manager.js";
import { estimateTokens } from "../src/ai/screen.js";
import { DRAFT_QUESTIONS, DRAFT_TODAY, RESUMES, draftField } from "./fixtures/apply/drafts.js";

const NOW = DRAFT_TODAY;
const TODAY = NOW.slice(0, 10);
const AT = "2026-11-21T10:00:00.000Z";
const student = () => RESUMES.student.bank();
const nurse = () => RESUMES.nurse.bank();
const text = (question, extra = {}) => ({
  key: JSON.stringify(["t", { by: "id", value: question }]),
  question,
  type: "text",
  options: [],
  ...extra,
});
const radio = (question, options) => text(question, { type: "radio", options });

// A stand-in for the local model: replies by kind, every call recorded.
function fakeModel(replies = {}) {
  const calls = [];
  const ask = async (input) => {
    calls.push(input);
    const reply = replies[input.kind];
    if (reply instanceof Error) throw reply;
    return typeof reply === "function" ? reply(input) : (reply ?? "{}");
  };
  return { ask, calls };
}
const unavailable = () => Object.assign(new Error("off"), { code: "local_model_unavailable" });

async function root(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "career-radar-drafts-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// --- Identify ----------------------------------------------------------------------------

test("the rules settle known wordings, the person's own questions and essays without a model", () => {
  assert.equal(identifyByRules(text("Expected graduation date")), "expected_graduation");
  assert.equal(identifyByRules(text("Gender")), "user_only");
  assert.equal(identifyByRules(radio("Are you Hispanic/Latino?", ["Yes", "No"])), "user_only");
  assert.equal(
    identifyByRules(text("Why are you excited to join us?", { type: "textarea" })),
    "essay",
  );
  assert.equal(identifyByRules(text("Current company")), null);
  // A lone checkbox that states something is ticked by the person, even without "consent".
  const contact = text(
    "Yes, the company can contact me about future job opportunities for up to 4 years",
    { type: "checkbox" },
  );
  assert.equal(personalField(contact), true);
  assert.equal(identifyByRules(contact), "user_only");
  assert.equal(personalField(text("Do you have a driving licence?", { type: "checkbox" })), false);
});

test("a model's type passes the batch-1 checks, and declarations stay the person's", () => {
  assert.equal(typeAllowed("employer", text("Current company")), "employer");
  // A text type never answers a yes/no question.
  assert.equal(typeAllowed("school", radio("Are you enrolled as a student?", ["Yes", "No"])), null);
  assert.equal(typeAllowed("new", text("Name pronunciation")), "new");
  assert.equal(
    typeAllowed("employer", text("I consent to my interview being recorded")),
    "user_only",
  );
  assert.equal(
    typeAllowed("school", text("Tell us about yourself", { type: "textarea" })),
    "essay",
  );
  assert.equal(typeAllowed("custom:unknown", text("Anything")), null);
});

test("an identify reply is a listed type, or new with the model's own description", () => {
  const ids = ["employer", "school"];
  assert.deepEqual(
    parseIdentify('{"item":"employer","about":"x","about_zh":"","form":"short_text"}', ids).item,
    "employer",
  );
  const unlisted = parseIdentify(
    '{"item":"pronunciation","about":"How the name is pronounced","about_zh":"姓名读音","form":"short_text"}',
    ids,
  );
  assert.deepEqual(unlisted, {
    item: "new",
    proposal: { about: "How the name is pronounced", aboutZh: "姓名读音", form: "short_text" },
  });
  assert.equal(parseIdentify('{"item":"new","about":"","form":"date"}', ids), null);
  assert.equal(parseIdentify("not json", ids), null);
});

test("identify never shoehorns: a refused pick becomes a proposal for the person to confirm", async () => {
  const model = fakeModel({
    identify: '{"about":"Student status","about_zh":"是否在读","form":"choice","item":"school"}',
  });
  const drafts = createDraftModel({ ask: model.ask });
  const result = await drafts.identify(
    radio("Are you currently enrolled as a full-time student?", ["Yes", "No"]),
  );
  assert.equal(result.typeId, "new");
  assert.equal(result.refused, "school");
  assert.deepEqual(result.proposal, {
    about: "Student status",
    aboutZh: "是否在读",
    form: "yes_no",
  });
  assert.equal(model.calls.length, 1);
  assert.ok(model.calls[0].maxOutputTokens <= 256);
  // The catalog in the prompt says what each type means, not only its name.
  assert.match(model.calls[0].prompt, /^employer: Employer name \/ Company name$/mu);

  const off = createDraftModel({ ask: fakeModel({ identify: unavailable() }).ask });
  assert.equal((await off.identify(text("Current company"))).code, "model_unavailable");
  const gender = fakeModel();
  assert.equal(
    (await createDraftModel({ ask: gender.ask }).identify(text("Gender"))).typeId,
    "user_only",
  );
  assert.equal(gender.calls.length, 0);
});

// --- Retrieve ----------------------------------------------------------------------------

test("retrieval sends a type's related facts, nothing when none bear on it", () => {
  const retriever = createRetriever();
  const employer = retriever.facts({
    type: typeInfo("employer"),
    field: text("Current company"),
    bank: student(),
    now: NOW,
  });
  assert.equal(employer.mode, "related");
  const ids = new Set(employer.facts.map((f) => f.commonId));
  for (const id of ["employer", "employment_end", "school", "expected_graduation"])
    assert.ok(ids.has(id), id);
  assert.ok(!ids.has("languages"));
  const licence = retriever.facts({
    type: typeInfo("driving_license"),
    field: text("Driving licence"),
    bank: student(),
    now: NOW,
  });
  assert.equal(licence.facts.length, 0);
  // A record's status is read from all the person's facts, even those not sent.
  const major = retriever.facts({
    type: typeInfo("major"),
    field: text("Major"),
    bank: student(),
    now: NOW,
  });
  assert.match(major.facts[0].line, /studying now/u);
  assert.equal(major.facts[0].status, "studying");
  // A type the catalog lacks sees every confirmed fact while they fit.
  const fresh = retriever.facts({
    type: { about: "Name pronunciation", form: "short_text" },
    field: text("Name pronunciation"),
    bank: student(),
    now: NOW,
  });
  assert.equal(fresh.mode, "all");
  assert.equal(fresh.facts.length, confirmedFacts(student()).length);
});

test("retrieval switches to top-K when the catalog or the facts outgrow their limits", () => {
  const many = Array.from({ length: 400 }, (_, i) => ({
    id: `custom:filler_${i}`,
    about: `Filler question number ${i}`,
    form: "short_text",
    phrasings: [],
    confirmedAt: AT,
  }));
  const field = text("When do you graduate?");
  const small = createRetriever().catalog({ field, customTypes: [] });
  assert.equal(small.mode, "all");
  assert.equal(small.entries.length, 61);
  const big = createRetriever().catalog({ field, customTypes: many });
  assert.equal(big.mode, "top_k");
  assert.equal(big.entries.length, 25);
  assert.ok(big.entries.some((e) => e.id === "graduation"));
  // A tight budget switches as well, before any catalog limit.
  assert.equal(createRetriever({ promptBudget: 100 }).catalog({ field }).mode, "top_k");
  const facts = createRetriever({ factLimit: 5, factTopK: 4 }).facts({
    type: { about: "languages spoken", form: "short_text" },
    field: text("Which languages do you speak?"),
    bank: student(),
    now: NOW,
  });
  assert.equal(facts.mode, "top_k");
  assert.equal(facts.facts.length, 4);
  assert.equal(facts.facts[0].commonId, "languages");
});

test("the prompts stay far inside the local model's window", () => {
  const retriever = createRetriever();
  assert.ok(retriever.budget <= MODEL_WINDOW_TOKENS - 1_024);
  const entries = catalogEntries([]);
  const prompt = identifyPrompt({ question: "Current company", type: "text", entries });
  assert.ok(catalogTokens(entries) < 1_500);
  assert.ok(estimateTokens(prompt) < retriever.budget);
  for (const resume of Object.values(RESUMES)) {
    const lines = factLines(confirmedFacts(resume.bank()), TODAY);
    assert.ok(estimateTokens(lines.map((l) => l.line).join("\n")) < 1_000);
  }
});

// --- Draft -------------------------------------------------------------------------------

function rulesDraft(bank, question, typeId, extra) {
  const field = text(question, extra);
  const type = typeInfo(typeId);
  const { facts } = createRetriever().facts({ type, field, bank, now: NOW });
  return draftByRules({ type, field, facts });
}

test("the typical student questions draft from the resume by rules", () => {
  const company = rulesDraft(student(), "Current company", "employer");
  assert.equal(company.answer, STUDENT_COMPANY);
  assert.equal(
    rulesDraft(student(), "What College or University do you currently attend?", "school").answer,
    "Singapore Management University",
  );
  assert.equal(
    rulesDraft(student(), "What is your expected graduation year?", "expected_graduation").answer,
    "June 2027",
  );
  assert.equal(rulesDraft(student(), "What is your GPA?", "gpa").answer, "3.72");
  assert.equal(
    rulesDraft(student(), "Most recent employer", "employer").answer,
    "Harbourfront Capital Partners",
  );
  assert.equal(
    rulesDraft(student(), "Which university did you graduate from?", "school").code,
    "no_evidence",
  );
  // The nurse works now and studies no more.
  assert.equal(
    rulesDraft(nurse(), "Current company", "employer").answer,
    "Eastbridge General Hospital",
  );
  assert.equal(
    rulesDraft(nurse(), "What University do you currently attend?", "school").code,
    "no_evidence",
  );
  assert.equal(
    rulesDraft(nurse(), "What is your expected graduation year?", "expected_graduation").code,
    "no_evidence",
  );
  assert.equal(rulesDraft(nurse(), "Graduation year", "graduation").answer, "June 2024");
  assert.equal(
    rulesDraft(nurse(), "Highest level of education completed", "highest_education").answer,
    "Bachelor of Science in Nursing",
  );
});

test("a degree whose graduation date is still ahead counts as studied now, as resumes often write it", async () => {
  const { syntheticBank } = await import("./fixtures/apply/drafts.js");
  // The shape a real resume gave: the ongoing degree lists "Graduation: Dec 2027", an earlier
  // one finished, the expected graduation saved on its own, and the last job ended.
  const rows = [
    ["school", "Harbour University", "education", 0],
    ["degree", "Master of Science", "education", 0],
    ["graduation", "2027-12", "education", 0],
    ["school", "Riverside College", "education", 1],
    ["degree", "Bachelor of Arts", "education", 1],
    ["graduation", "2025-12", "education", 1],
    ["expected_graduation", "2027-05-31", "education"],
    ["employer", "Old Travel Agency", "employment", 0],
    ["employment_start", "2025-03", "employment", 0],
    ["employment_end", "2026-03", "employment", 0],
  ];
  const bank = syntheticBank(rows);
  assert.equal(rulesDraft(bank, "Current company", "employer").answer, STUDENT_COMPANY);
  assert.equal(
    rulesDraft(bank, "What College or University do you currently attend?", "school").answer,
    "Harbour University",
  );
  assert.match(
    rulesDraft(bank, "What is your expected graduation year?", "expected_graduation").answer,
    /2027/u,
  );
  assert.equal(
    rulesDraft(bank, "Which university did you graduate from?", "school").answer,
    "Riverside College",
  );
  // Without the loose expected date, the degree's own future graduation date answers it.
  const own = syntheticBank(rows.filter(([id]) => id !== "expected_graduation"));
  assert.match(
    rulesDraft(own, "What is your expected graduation year?", "expected_graduation").answer,
    /December 2027/u,
  );
});

test("a drafted answer must stand on facts that were sent, in one line", () => {
  const field = text("Name pronunciation");
  const { facts } = createRetriever().facts({
    type: { about: "x", form: "short_text" },
    field,
    bank: student(),
    now: NOW,
  });
  const name = facts.find((f) => f.commonId === "full_name").ref;
  assert.equal(
    draftAllowed(`{"answer":"Lim Jia Hui","basis":["${name}"]}`, { facts, form: "short_text" }).ok,
    true,
  );
  assert.equal(
    draftAllowed('{"answer":"Lim Jia Hui","basis":["f99"]}', { facts, form: "short_text" }).reason,
    "no_basis",
  );
  assert.equal(
    draftAllowed('{"answer":"Lim Jia Hui","basis":[]}', { facts, form: "short_text" }).reason,
    "no_basis",
  );
  assert.equal(
    draftAllowed(`{"answer":"Tan Ah Kow","basis":["${name}"]}`, { facts, form: "short_text" })
      .reason,
    "not_grounded",
  );
  assert.equal(
    draftAllowed(`{"answer":"Lim\\nJia Hui","basis":["${name}"]}`, { facts, form: "short_text" })
      .reason,
    "not_one_line",
  );
  assert.equal(
    draftAllowed('{"answer":"","basis":[]}', { facts, form: "short_text" }).code,
    "no_evidence",
  );
  const grad = facts.find((f) => f.commonId === "expected_graduation").ref;
  assert.equal(
    draftAllowed(`{"answer":"June 2027","basis":["${grad}"]}`, { facts, form: "date" }).ok,
    true,
  );
  assert.equal(
    draftAllowed(`{"answer":"May 2027","basis":["${grad}"]}`, { facts, form: "date" }).ok,
    false,
  );
  assert.equal(
    draftAllowed(`{"answer":"June 2028","basis":["${grad}"]}`, { facts, form: "date" }).ok,
    false,
  );
  // "Current" stands only on a current record: an ended job does not answer it.
  const old = facts.find((f) => f.commonId === "employer").ref;
  assert.equal(
    draftAllowed(`{"answer":"Harbourfront Capital Partners","basis":["${old}"]}`, {
      facts,
      form: "short_text",
      question: "Current company",
    }).reason,
    "not_current",
  );
  const ok = draftAllowed(`{"answer":"Lim Jia Hui","basis":["${name}"]}`, {
    facts,
    form: "short_text",
  });
  assert.equal(ok.evidence, "简历：姓名 Lim Jia Hui");
  assert.deepEqual(ok.basis, ["resume:applicant:self:full_name"]);
});

test("the model drafts only what rules cannot, and never a 'No' from missing facts", async () => {
  const model = fakeModel({
    draft: ({ prompt }) => {
      const ref = prompt.match(/^(f\d+)\. Languages spoken/mu)?.[1];
      return prompt.includes("Mandarin?")
        ? `{"answer":"Yes","basis":["${ref}"]}`
        : '{"answer":"No","basis":["f1"]}';
    },
  });
  const drafts = createDraftModel({ ask: model.ask });
  const proposal = { about: "Speaks Mandarin", aboutZh: "会说普通话", form: "yes_no" };
  const yes = await drafts.draft({
    field: radio("Do you speak Mandarin?", ["Yes", "No"]),
    typeId: "new",
    proposal,
    bank: student(),
    now: NOW,
  });
  assert.equal(yes.ok, true);
  assert.equal(yes.answer, "Yes");
  assert.equal(yes.by, "model");
  assert.equal(yes.evidence, "简历：语言 English, Mandarin");
  const no = await drafts.draft({
    field: radio("Do you hold a nursing licence?", ["Yes", "No"]),
    typeId: "new",
    proposal: { ...proposal, about: "Holds a nursing licence" },
    bank: student(),
    now: NOW,
  });
  // Refused either way: the fact it cites is not about a licence, and a "No" would come from
  // what the facts lack.
  assert.equal(no.ok, false);
  assert.ok(["no_from_absence", "not_grounded"].includes(no.reason), no.reason);
  assert.equal(model.calls.length, 2);
  assert.equal(model.calls[0].kind, "draft");
  // A rules draft, a type without facts and the person's own questions ask no model.
  const before = model.calls.length;
  assert.equal(
    (
      await drafts.draft({
        field: text("Current company"),
        typeId: "employer",
        bank: student(),
        now: NOW,
      })
    ).answer,
    STUDENT_COMPANY,
  );
  assert.equal(
    (
      await drafts.draft({
        field: text("Driving licence"),
        typeId: "driving_license",
        bank: student(),
        now: NOW,
      })
    ).code,
    "no_evidence",
  );
  assert.equal(
    (await drafts.draft({ field: text("Gender"), typeId: "gender", bank: student(), now: NOW }))
      .code,
    "user_only",
  );
  assert.equal(
    (
      await drafts.draft({
        field: text("Anything"),
        typeId: "user_only",
        bank: student(),
        now: NOW,
      })
    ).code,
    "user_only",
  );
  assert.equal(model.calls.length, before);
});

test("only resume facts the person confirmed reach the model", async () => {
  const bank = student();
  bank.facts.find((f) => f.commonId === "languages").confirmedAt = null;
  const model = fakeModel({ draft: '{"answer":"","basis":[]}' });
  await createDraftModel({ ask: model.ask }).draft({
    field: text("Name pronunciation"),
    typeId: "new",
    proposal: { about: "Name pronunciation", form: "short_text" },
    bank,
    now: NOW,
  });
  assert.doesNotMatch(model.calls[0].prompt, /Mandarin/u);
  assert.match(model.calls[0].prompt, /Lim Jia Hui/u);
});

// --- Fit to the form ---------------------------------------------------------------------

test("a template becomes exactly one of the page's options, never 'Other' or another year", async () => {
  assert.equal(fitOptionAllowed("June 2027", "Summer 2027"), true);
  assert.equal(fitOptionAllowed("June 2027", "Summer 2028"), false);
  assert.equal(fitOptionAllowed("June 2027", "Other"), false);
  assert.equal(fitOptionAllowed("Other", "Other"), true);
  assert.equal(fitOptionAllowed("Finance", "Business / Finance"), true);

  // Classes that differ only by year: the season names the class, so a May graduation takes
  // "Summer 2027" by the rules, without asking the model.
  const cohort = radio("What is your expected graduation year?", [
    "Summer 2027",
    "Summer 2028",
    "Other",
  ]);
  const quiet = fakeModel();
  const byYear = await createDraftModel({ ask: quiet.ask }).fit({
    field: cohort,
    answer: "May 2027",
    form: "date",
  });
  assert.deepEqual([byYear.ok, byYear.value, byYear.by], [true, "Summer 2027", "rules"]);
  assert.equal(quiet.calls.length, 0);
  const noYear = await createDraftModel({ ask: quiet.ask }).fit({
    field: cohort,
    answer: "May 2029",
    form: "date",
  });
  assert.equal(noYear.ok, false);

  const pick = (n) => fakeModel({ option: `{"choice": ${n}}` });
  const field = radio("What is your expected graduation year?", [
    "Summer 2027",
    "December 2027",
    "Other",
  ]);
  const ok = await createDraftModel({ ask: pick(1).ask }).fit({
    field,
    answer: "June 2027",
    form: "date",
  });
  assert.deepEqual([ok.ok, ok.value], [true, "Summer 2027"]);
  for (const n of [2, 3, 0, 9])
    assert.equal(
      (
        await createDraftModel({ ask: pick(n).ask }).fit({
          field,
          answer: "June 2027",
          form: "date",
        })
      ).ok,
      false,
      String(n),
    );

  const none = fakeModel();
  const drafts = createDraftModel({ ask: none.ask });
  assert.equal(
    (
      await drafts.fit({
        field: text("x", { type: "select", options: ["2026", "2027"] }),
        answer: "June 2027",
        form: "date",
      })
    ).value,
    "2027",
  );
  assert.equal(
    (
      await drafts.fit({
        field: radio("Speak Mandarin?", ["Yes", "No"]),
        answer: "Yes",
        form: "yes_no",
      })
    ).value,
    "Yes",
  );
  assert.equal(
    (
      await drafts.fit({
        field: text("Grad", { type: "month" }),
        answer: "June 2027",
        form: "date",
      })
    ).value,
    "2027-06",
  );
  assert.equal(
    (await drafts.fit({ field: text("Grad", { type: "date" }), answer: "June 2027", form: "date" }))
      .ok,
    false,
  );
  assert.equal(
    (await drafts.fit({ field: text("Current company"), answer: STUDENT_COMPANY })).value,
    STUDENT_COMPANY,
  );
  assert.equal(
    (await drafts.fit({ field: text("Short", { maxLength: 5 }), answer: STUDENT_COMPANY })).ok,
    false,
  );
  assert.equal(none.calls.length, 0);
});

// --- Custom types and templates ----------------------------------------------------------

test("question types load from older shapes and refuse a newer version", () => {
  assert.deepEqual(migrateQuestionTypes(undefined), emptyQuestionTypes());
  assert.deepEqual(migrateQuestionTypes({}), emptyQuestionTypes());
  const old = migrateQuestionTypes([
    {
      id: "custom:enrolled",
      about: "Enrolled as a student",
      about_zh: "是否在读",
      form: "yes_no",
      phrasings: ["Are you enrolled?"],
      confirmedAt: AT,
    },
    { id: "employer", about: "not a custom id" },
  ]);
  assert.equal(old.version, QUESTION_TYPES_VERSION);
  assert.equal(old.types.length, 1);
  assert.equal(old.types[0].aboutZh, "是否在读");
  assert.deepEqual(old.templates, []);
  assert.throws(() => migrateQuestionTypes({ version: QUESTION_TYPES_VERSION + 1, types: [] }));
});

test("templates are kept only for types that may hold one, one line each", () => {
  let data = emptyQuestionTypes();
  assert.equal(templateAllowed("gender", data), false);
  assert.equal(templateAllowed("referral_source", data), false);
  assert.equal(templateAllowed("expected_graduation", data), true);
  assert.throws(() => confirmTemplate(data, { typeId: "gender", answer: "Female", at: AT }));
  assert.throws(() => confirmTemplate(data, { typeId: "school", answer: "A\nB", at: AT }));
  assert.throws(() => confirmTemplate(data, { typeId: "school", answer: "x".repeat(121), at: AT }));
  assert.throws(() => confirmTemplate(data, { typeId: "custom:nothing", answer: "Yes", at: AT }));
  data = confirmTemplate(data, {
    typeId: "school",
    answer: "Singapore Management University",
    evidence: "简历：学校 Singapore Management University",
    at: AT,
  });
  assert.equal(templateFor(data, "school").answer, "Singapore Management University");
});

test("a confirmed template is reused in a later application, in choice and text forms (D-5)", async () => {
  const data = confirmTemplate(emptyQuestionTypes(), {
    typeId: "expected_graduation",
    answer: "June 2027",
    evidence: "简历：预计毕业日期 2027 年 6 月",
    basis: ["resume:education:0:expected_graduation"],
    bank: student(),
    now: NOW,
    at: AT,
  });
  const model = fakeModel({
    identify:
      '{"about":"Graduation year","about_zh":"","form":"date","item":"expected_graduation"}',
    option: '{"choice": 1}',
  });
  const drafts = createDraftModel({ ask: model.ask });
  const choice = await drafts.suggest(
    radio("What is your expected graduation year?", ["Summer 2027", "Summer 2028", "Other"]),
    { types: data, bank: student(), now: NOW },
  );
  assert.deepEqual(
    [choice.status, choice.value, choice.evidence],
    ["template", "Summer 2027", "简历：预计毕业日期 2027 年 6 月"],
  );
  const typed = await drafts.suggest(text("Expected graduation date"), {
    types: data,
    bank: student(),
    now: NOW,
  });
  // Once the facts it stood on change, the template is not used: the studies ended.
  const ended = await drafts.suggest(text("Expected graduation date"), {
    types: data,
    bank: emptyBankLike(),
    now: NOW,
  });
  assert.notEqual(ended.status, "template");
  assert.deepEqual([typed.status, typed.value], ["template", "June 2027"]);
  // Neither asked for a draft; the classes differ only by year, so the rules chose the option.
  assert.deepEqual(
    model.calls.map((c) => c.kind),
    ["identify"],
  );
});
const emptyBankLike = () => ({ version: 1, facts: [], references: [] });

test("a confirmed new type is recognised in another wording and reuses its template (D-2)", async () => {
  let { data, type } = confirmType(
    emptyQuestionTypes(),
    { about: "Enrolled as a full-time student", aboutZh: "是否全日制在读", form: "yes_no" },
    { at: AT, question: "Are you currently enrolled as a full-time student?" },
  );
  data = confirmTemplate(data, { typeId: type.id, answer: "Yes", at: AT });
  assert.equal(type.id, "custom:enrolled_as_a_full_time_student");
  assert.equal(
    matchCustomType(data, "Are you currently enrolled as a full-time student?").id,
    type.id,
  );
  // The same wording needs no model; another wording is recognised by the model from the list.
  const model = fakeModel({
    identify: `{"about":"Student status","about_zh":"","form":"yes_no","item":"${type.id}"}`,
  });
  const drafts = createDraftModel({ ask: model.ask });
  const same = await drafts.suggest(
    radio("Are you currently enrolled as a full-time student?", ["Yes", "No"]),
    { types: data, bank: student(), now: NOW },
  );
  assert.deepEqual([same.status, same.value], ["template", "Yes"]);
  assert.equal(model.calls.length, 0);
  const other = await drafts.suggest(
    radio("Are you a full-time university student at the moment?", ["Yes", "No"]),
    { types: data, bank: student(), now: NOW },
  );
  assert.deepEqual([other.status, other.typeId, other.value], ["template", type.id, "Yes"]);
  assert.match(
    model.calls[0].prompt,
    /custom:enrolled_as_a_full_time_student: Enrolled as a full-time student \(yes_no\)/u,
  );
  data = addTypePhrasing(data, type.id, "Are you a full-time university student at the moment?");
  assert.equal(
    matchCustomType(data, "are you a full-time university student at the moment").id,
    type.id,
  );
});

test("question types persist beside the answer bank and old files load", async (t) => {
  const dir = await root(t);
  await writeFile(
    path.join(dir, "question-types.json"),
    JSON.stringify([{ id: "custom:old", about: "Old type", form: "short_text", confirmedAt: AT }]),
  );
  const store = createQuestionTypes(dir);
  assert.equal((await store.load()).types[0].id, "custom:old");
  const { type } = await store.confirmType(
    { about: "Name pronunciation", aboutZh: "姓名读音", form: "short_text" },
    { at: AT, question: "Name pronounciation" },
  );
  await store.confirmTemplate({ typeId: type.id, answer: "LIM jah-HWAY", at: AT });
  const saved = JSON.parse(await readFile(path.join(dir, "question-types.json"), "utf8"));
  assert.equal(saved.version, QUESTION_TYPES_VERSION);
  assert.deepEqual(
    saved.types.map((x) => x.id),
    ["custom:old", "custom:name_pronunciation"],
  );
  assert.equal(saved.templates[0].answer, "LIM jah-HWAY");
});

// --- The whole path ----------------------------------------------------------------------

test("the person's own questions get no suggestion at all, whatever the model says (D-6)", async () => {
  const model = fakeModel({
    identify: '{"about":"x","about_zh":"","form":"yes_no","item":"new"}',
    draft: '{"answer":"Yes","basis":["f1"]}',
    option: '{"choice": 1}',
  });
  const drafts = createDraftModel({ ask: model.ask });
  for (const entry of DRAFT_QUESTIONS.filter((q) => q.expect.includes("user_only"))) {
    const result = await drafts.suggest(draftField(entry), {
      types: emptyQuestionTypes(),
      bank: student(),
      now: NOW,
    });
    assert.equal(result.status, "user_only", entry.id);
    assert.equal(result.value, undefined, entry.id);
  }
  assert.ok(model.calls.every((c) => c.kind === "identify"));
});

test("with the local model off, a card still gets a reason instead of a draft (D-7)", async () => {
  const drafts = createDraftModel({
    ask: fakeModel({ identify: unavailable(), draft: unavailable() }).ask,
  });
  const result = await drafts.suggest(text("Current company"), {
    types: emptyQuestionTypes(),
    bank: student(),
    now: NOW,
  });
  assert.equal(result.status, "model_unavailable");
  const viaRules = await drafts.suggest(text("Expected graduation date"), {
    types: emptyQuestionTypes(),
    bank: student(),
    now: NOW,
  });
  assert.deepEqual([viaRules.status, viaRules.value], ["suggested", "June 2027"]);
});

test("draft calls go to the local model through the AI connection with a small reply budget", async (t) => {
  const calls = [];
  const manager = createAiManager({
    dataRoot: await root(t),
    env: { CAREER_RADAR_OLLAMA_MODEL: "qwen-test" },
    locateCli: async () => null,
    ollama: {
      id: "ollama",
      name: "Ollama",
      status: async () => ({
        installed: true,
        authenticated: true,
        compatible: true,
        model: "test",
      }),
      completionClient: async () => ({
        kind: "local",
        model: "test",
        async complete(input) {
          calls.push(input);
          return { text: '{"answer":"","basis":[]}', usage: { inputTokens: 5, outputTokens: 2 } };
        },
      }),
    },
  });
  const drafts = createDraftModel({ ask: (input) => manager.provider.chooseOne(input) });
  const result = await drafts.draft({
    field: text("Name pronunciation"),
    typeId: "new",
    proposal: { about: "Name pronunciation", form: "short_text" },
    bank: student(),
    now: NOW,
  });
  assert.equal(result.code, "no_evidence");
  assert.equal(calls.length, 1);
  assert.match(calls[0].system, /only from the facts/u);
  assert.ok(calls[0].maxOutputTokens > 64 && calls[0].maxOutputTokens <= 256);
  assert.deepEqual(calls[0].schema.required, ["answer", "basis"]);
});
