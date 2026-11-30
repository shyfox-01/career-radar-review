import test from "node:test";
import assert from "node:assert/strict";
import {
  matchQuestion as matchCore,
  matchOptions,
  textSimilarity,
  moneyForField,
} from "../src/apply/match.js";
const matchQuestion = (field, bank, context = {}) =>
  matchCore(field, bank, { market: "SG", ...context });
import { addPhrasing, putFact, putReference } from "../src/apply/answer-bank.js";
import { AT, bankWith, field } from "./apply-fixtures.js";
import { sensitiveQuestion } from "../src/apply/question-kinds.js";

test("exact normalization and common bilingual questions fill confirmed canonical facts", () => {
  const bank = bankWith({ commonId: "full_name" });
  assert.equal(matchQuestion(field("Please FULL NAME*"), bank).reason, "layer_1");
  const result = matchQuestion(field("姓名"), bank);
  assert.equal(result.reason, "layer_2");
  assert.equal(result.value, "Example");
  bank.facts[0].confirmedAt = null;
  assert.equal(matchQuestion(field("姓名"), bank).status, "confirm");
});

test("sponsorship reverse wording flips once in English Chinese and explicit learned aliases", () => {
  let bank = bankWith({
    commonId: "needs_sponsorship",
    market: "SG",
    valueType: "boolean",
    value: false,
    phrasings: ["Do you require sponsorship?"],
  });
  for (const question of ["Can you work without sponsorship?", "能否在无需担保的情况下工作"]) {
    const result = matchQuestion(field(question, { type: "radio", options: ["Yes", "No"] }), bank);
    assert.equal(result.status, "fill");
    assert.equal(result.value, "Yes");
  }
  assert.equal(
    matchQuestion(field("是否需要担保", { type: "radio", options: ["是", "否"] }), bank).value,
    "否",
  );
  bank = addPhrasing(bank, "synthetic", {
    text: "Without employer assistance?",
    polarity: "inverted",
  });
  assert.equal(
    matchQuestion(field("Without employer assistance?", { type: "checkbox" }), bank).value,
    true,
  );
});

test("monthly money converts annual salary and refuses missing mixed or mismatched units", () => {
  const bank = bankWith({
    commonId: "expected_salary",
    kind: "preference",
    valueType: "money",
    value: { currency: "SGD", monthlyAmount: 4321.5 },
    phrasings: ["Expected salary"],
  });
  assert.equal(matchQuestion(field("Expected annual salary (SGD)"), bank).status, "ask");
  const annual = moneyForField(
    bank.facts[0].value,
    field("Expected annual salary (SGD)", { type: "number" }),
  );
  assert.equal(annual.ok, true);
  assert.equal(annual.value, 51858);
  assert.equal(annual.converted, true);
  const monthly = moneyForField(bank.facts[0].value, field("期望月薪", { hint: "新币" }));
  assert.equal(monthly.value, 4321.5);
  assert.equal(monthly.converted, false);
  for (const [question, context] of [
    ["Expected salary", "SGD"],
    ["Expected monthly salary", ""],
    ["Expected salary", "SGD monthly or annual"],
    ["Expected monthly salary", "USD"],
    ["Expected monthly salary", "SGD / USD"],
    ["Expected monthly salary", "$"],
  ]) {
    const result = matchQuestion(field(question, { context }), bank);
    assert.equal(result.status, "ask", question + context);
    assert.equal(result.value, undefined);
  }
});

test("option mapping uses exact visible labels then explicit maps and aliases; no fuzzy choice", () => {
  const bank = bankWith({
    commonId: "work_pass",
    market: "SG",
    valueType: "choice",
    value: "Employment Pass",
    phrasings: ["Work pass type"],
  });
  assert.equal(
    matchQuestion(field("签证类型", { type: "select", options: ["EP", "S Pass"] }), bank).value,
    "EP",
  );
  assert.equal(
    matchQuestion(
      field("Work pass type", { type: "select", options: ["Employment Pass", "EP"] }),
      bank,
    ).value,
    "Employment Pass",
  );
  assert.equal(
    matchQuestion(
      field("Work pass type", { type: "select", options: ["Employment Pass holder"] }),
      bank,
    ).value,
    "Employment Pass holder",
  );
  assert.equal(
    matchQuestion(
      field("Work pass type", { type: "select", options: ["Employment Special Pass"] }),
      bank,
    ).status,
    "confirm",
  );
  const mapped = addPhrasing(bank, "synthetic", {
    text: "Work pass type",
    optionMap: { "Option 1": "Employment Pass" },
  });
  assert.equal(
    matchQuestion(field("Work pass type", { type: "select", options: ["Option 1"] }), mapped).value,
    "Option 1",
  );
  assert.equal(
    matchOptions(
      "EP",
      { options: ["Employment Pass", "Employment Pass holder"] },
      { optionAliases: { "Employment Pass": ["EP", "Employment Pass holder"] } },
    ).ok,
    false,
  );
});

test("ranked option preferences require complete menus; checkbox groups require every value", () => {
  const options = ["Second", "Third"];
  assert.equal(
    matchOptions(["First", "Second"], { type: "combobox", options, optionsComplete: false }).reason,
    "incomplete_options",
  );
  assert.equal(
    matchOptions(["First", "Second"], { type: "select", options, optionsComplete: true }).value,
    "Second",
  );
  assert.equal(
    matchOptions(["First", "Second"], { type: "checkboxgroup", options, optionsComplete: true }).ok,
    false,
  );
  assert.deepEqual(
    matchOptions(["Second", "Third"], { type: "checkboxgroup", options }).value,
    options,
  );
});

test("prefilled conflicts and maxLength never overwrite or truncate", () => {
  const bank = bankWith();
  assert.equal(
    matchQuestion(field("Full name", { prefilled: true, value: "Different" }), bank).reason,
    "prefilled_conflict",
  );
  assert.equal(
    matchQuestion(field("Full name", { prefilled: true, value: "Example" }), bank).status,
    "fill",
  );
  assert.equal(matchQuestion(field("Full name", { maxLength: 3 }), bank).reason, "max_length");
  assert.equal(matchQuestion(field("Full name", { maxLength: 0 }), bank).status, "confirm");
});

test("fuzzy matches always confirm including booleans; close conflicting candidates are uncertain", () => {
  const question = "Have you operated a synthetic machine?";
  const bank = bankWith({ phrasings: [question], valueType: "boolean", value: true });
  const typo = field("Have you operated a synthetix machine?");
  assert.ok(textSimilarity(question, typo.question) >= 0.88);
  assert.equal(matchQuestion(typo, bank).status, "confirm");
  assert.equal(matchQuestion(typo, bank).value, undefined);
  const conflict = putFact(
    bank,
    {
      id: "other",
      kind: "fact",
      valueType: "boolean",
      value: false,
      scope: "global",
      phrasings: ["Have you operated a synthetiy machine?"],
    },
    { at: AT },
  );
  assert.equal(matchQuestion(typo, conflict).reason, "ambiguous");
  assert.equal(matchQuestion(field("Unrelated unknown question"), bank).status, "ask");
});

test("company scope overrides global but never leaks; repeated education and employment stay apart", () => {
  const global = bankWith();
  const bank = putFact(
    global,
    {
      ...global.facts[0],
      id: "company",
      scope: { org: "Example Ltd" },
      value: "Company name variant",
    },
    { at: AT },
  );
  assert.equal(
    matchQuestion(field("Full name"), bank, { org: "Example Pte Ltd" }).value,
    "Company name variant",
  );
  assert.equal(matchQuestion(field("Full name"), bank, { org: "Other" }).value, "Example");
  const school = bankWith({
    commonId: "school",
    phrasings: ["School"],
    sectionType: "education",
    repeatIndex: 0,
  });
  assert.equal(
    matchQuestion(field("School", { sectionType: "education", repeatIndex: 0 }), school).status,
    "fill",
  );
  assert.equal(
    matchQuestion(field("School", { sectionType: "education", repeatIndex: 1 }), school).status,
    "ask",
  );
  assert.equal(
    matchQuestion(field("School", { sectionType: "employment", repeatIndex: 0 }), school).status,
    "ask",
  );
  const generic = bankWith({ commonId: "school", phrasings: ["School"] });
  assert.equal(
    matchQuestion(field("School", { sectionType: "education", repeatIndex: 1 }), generic).reason,
    "no_match",
  );
});

test("declaration consent voluntary always user_only even with matching corrupt reusable facts", () => {
  for (const question of [
    "I certify",
    "I declare my visa status",
    "Signature",
    "以上信息属实",
    "Consent to marketing",
    "Gender",
  ]) {
    let bank = bankWith({ phrasings: [question], valueType: "boolean", value: true });
    bank = putReference(bank, {
      org: "Example",
      text: question,
      field: field(question),
      kind: "declaration",
      value: false,
      at: AT,
    });
    const result = matchQuestion(field(question), bank, { org: "Example" });
    assert.equal(result.status, "user_only", question);
    // Declarations are never kept (decision 2); only a sensitive one comes back, still red.
    assert.equal(result.reference?.value ?? null, sensitiveQuestion(question) ? false : null);
    assert.equal(result.value, undefined);
  }
  assert.equal(
    matchQuestion(field("Why join this team?"), bankWith({ phrasings: ["Why join this team?"] }))
      .status,
    "ask",
  );
  assert.equal(
    matchQuestion(field("Resume", { type: "file" }), bankWith()).reason,
    "attachment_requires_runtime",
  );
});

test("date precision and nonboolean checkbox guards prevent invalid fills", () => {
  const bank = bankWith({
    commonId: "graduation",
    valueType: "date",
    value: "2026-06",
    phrasings: ["Graduation date"],
  });
  assert.equal(
    matchQuestion(field("Graduation date", { type: "date" }), bank).reason,
    "date_precision",
  );
  assert.equal(matchQuestion(field("Graduation date", { type: "month" }), bank).value, "2026-06");
  assert.equal(
    matchQuestion(field("Full name", { type: "checkbox" }), bankWith()).reason,
    "checkbox_needs_boolean",
  );
});
