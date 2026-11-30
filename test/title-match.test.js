import test from "node:test";
import assert from "node:assert/strict";
import { namedRoles, titleNamesRole, roleFieldWords } from "../src/domain/title-match.js";
test("field words retain occupation and reject unrelated engineers", () => {
  assert.deepEqual(roleFieldWords("Senior Social Media Specialist"), ["social", "media"]);
  assert.equal(
    titleNamesRole("Social Media & Creatives Intern", "Social Media Specialist"),
    "words",
  );
  assert.equal(titleNamesRole("Sales Executive", "Marketing Executive"), null);
  assert.equal(titleNamesRole("Mechanical Engineer", "Data Engineer"), null);
  assert.equal(namedRoles("Marketing Intern", ["Marketing Executive"]).length, 1);
});
import { ROLE_CATALOG } from "../src/domain/roles.js";
import { isGenericRole, sameFamilySpelling } from "../src/domain/title-match.js";
import { clearTitleMatchCache, getTitleMatcher, catalogRole } from "../src/domain/title-match.js";

test("review18 cache hits, misses and role-set order give identical immutable results", () => {
  const roles = ["Accounts Executive", "Marketing Executive", "Early Childhood Teacher"];
  const matcher = getTitleMatcher(roles);
  assert.equal(getTitleMatcher([...roles].reverse()), matcher);
  for (const title of [
    "Accounting Intern",
    "Key Accounts Manager",
    "Kindergarten Teacher",
    "Barista",
    "市场营销实习生",
  ]) {
    clearTitleMatchCache();
    const cold = matcher.match(title);
    assert.equal(matcher.match(title), cold, "second lookup uses the cached object");
    clearTitleMatchCache();
    const missed = matcher.match(title);
    assert.notEqual(missed, cold);
    assert.deepEqual(missed, cold);
    assert.ok(Object.isFrozen(cold.named));
  }
  const mutableRoles = ["Marketing Executive"];
  const first = getTitleMatcher(mutableRoles);
  mutableRoles[0] = "Registered Nurse";
  assert.notEqual(
    getTitleMatcher(mutableRoles),
    first,
    "editing selected roles invalidates the matcher",
  );
  assert.equal(getTitleMatcher(mutableRoles).match("Marketing Intern").named.length, 0);
});

test("a role the catalog lacks borrows the family of a spelling it contains", () => {
  for (const [role, family] of [
    ["Community Operations Specialist", "marketing"],
    ["Growth Marketing Associate", "marketing"],
    ["Marketing Operations Coordinator", "marketing"],
    ["Product Operations Associate", "product"],
    ["Content Marketing Specialist", "marketing"],
    ["Early Childhood Teacher", "education"],
    ["ICU Nurse", "healthcare"],
  ])
    assert.equal(catalogRole(role)?.family, family, role);
  assert.equal(catalogRole("Unlisted Quantum Widget"), null);
});

test("one shared word with a longer catalog spelling does not decide the family", () => {
  // "product design engineer" and "community care associate" each share one word.
  assert.notEqual(catalogRole("Product Operations Associate")?.family, "engineering");
  assert.notEqual(catalogRole("Community Operations Specialist")?.family, "healthcare");
});

test("review18 a foreign alias covers only its own occurrence of the field words", () => {
  assert.ok(titleNamesRole("Marketing Intern / Sales & Marketing Manager", "Marketing Executive"));
  assert.ok(titleNamesRole("Key Accounts Manager / Accounts Intern", "Accounts Executive"));
  assert.equal(titleNamesRole("Key Accounts Manager", "Accounts Executive"), null);
});

test("review18 alias field words, plural directions and spacing cover distinct professions", () => {
  for (const [title, role] of [
    ["Accounting Intern", "Accounts Executive"],
    ["Audit Intern", "Audit Associate"],
    ["Human Resources Intern", "HR Executive"],
    ["Human Resource Executive", "HR Executive"],
    ["Logistic Intern", "Logistics Executive"],
    ["Logistics Intern", "Logistic Coordinator"],
    ["Pre-school Teacher", "Preschool Teacher"],
    ["Pre school Teacher", "Preschool Teacher"],
  ])
    assert.ok(titleNamesRole(title, role), `${title} / ${role}`);
});

test("review18 unavailable aliases are not invented for strong matches", () => {
  for (const [title, role] of [
    ["Nursing Officer", "Registered Nurse"],
    ["Data Analytics Intern", "Data Analyst"],
    ["Audit Intern", "Accounts Executive"],
    ["数据分析实习生", "Data Analyst"],
  ])
    assert.equal(titleNamesRole(title, role), null, `${title} / ${role}`);
});

test("review18 more specific cross-family spellings win in both directions", () => {
  for (const [title, wanted, other] of [
    ["Key Accounts Manager", "Account Executive", "Accounts Executive"],
    ["Information Security Officer", "Cybersecurity Analyst", "Security Officer"],
    ["Solutions Architect", "Solutions Architect", "Architect"],
    ["Accounts Executive", "Accounts Executive", "Account Executive"],
    ["Account Executive", "Account Executive", "Accounts Executive"],
  ]) {
    assert.ok(titleNamesRole(title, wanted), `${title} must name ${wanted}`);
    assert.equal(titleNamesRole(title, other), null, `${title} must not name ${other}`);
    assert.ok(titleNamesRole(other, other));
  }
  assert.equal(titleNamesRole("Security Officer", "Cybersecurity Analyst"), null);
  assert.equal(titleNamesRole("Architect", "Solutions Architect"), null);
  assert.ok(titleNamesRole("Marketing Intern", "Marketing Executive"));
});

test("review18 Chinese level suffixes are stripped only with a usable field left", () => {
  for (const [title, role] of [
    ["市场营销实习生", "Marketing Executive"],
    ["数据分析实习生", "数据分析专员"],
    ["人事实习生", "HR Executive"],
    ["物流实习生", "Logistics Executive"],
  ])
    assert.ok(titleNamesRole(title, role), title);
  assert.equal(titleNamesRole("甲实习生", "甲专员"), null);
});

test("review18 a generic role is specific only for its complete own spelling", () => {
  assert.equal(namedRoles("Sales Executive", ["Sales Executive"])[0].specific, true);
  assert.equal(namedRoles("Sales Engineer", ["Sales Executive"])[0]?.specific ?? false, false);
});

test("review18 inferred catalog entries supply family but never strong aliases", () => {
  assert.ok(sameFamilySpelling("Kindergarten Teacher", ["Early Childhood Teacher"]));
  assert.equal(titleNamesRole("Kindergarten Teacher", "Early Childhood Teacher"), null);
  assert.equal(sameFamilySpelling("Kindergarten Teacher", ["Unlisted Quantum Widget"]), null);
});
test("catalog matching covers marketing group and distinct professions", () => {
  const roles = ROLE_CATALOG.filter((r) => r.family === "marketing")
    .slice(0, 12)
    .map((r) => r.title);
  for (const title of [
    "Marketing Intern",
    "Social Media & Creatives Intern",
    "Digital Marketing Intern",
  ])
    assert.ok(namedRoles(title, roles).length);
  for (const title of ["Sales Executive", "New Product Introduction Engineer"])
    assert.equal(namedRoles(title, roles).length, 0);
  for (const [title, role] of [
    ["Staff Nurse", "Registered Nurse"],
    ["Accountant", "Accounts Executive"],
    ["Mechanical Engineering Intern", "Mechanical Engineer"],
    ["Early Childhood Educator", "Preschool Teacher"],
    ["\u673a\u68b0\u5de5\u7a0b\u5e08", "Mechanical Engineer"],
  ])
    assert.ok(titleNamesRole(title, role));
  assert.equal(titleNamesRole("Account Executive", "Accounts Executive"), null);
  assert.equal(titleNamesRole("Data Engineer", "Mechanical Engineer"), null);
  assert.equal(titleNamesRole("Account Executive", "\u4f1a\u8ba1"), null);
  assert.equal(isGenericRole("Engineer"), true);
  assert.equal(isGenericRole("Data Engineer"), false);
  assert.ok(sameFamilySpelling("Social Media Intern", ["Marketing Executive"]));
  for (const title of ["PR Intern", "Brand Executive", "Corporate Communications"])
    assert.ok(sameFamilySpelling(title, ["Marketing Executive"]), title);
  for (const role of [
    "Project Coordinator",
    "Sales Executive",
    "Business Executive",
    "Operations Executive",
  ])
    assert.equal(isGenericRole(role), true, role);
  assert.deepEqual(roleFieldWords("Executive Assistant"), ["executive", "assistant"]);
});
