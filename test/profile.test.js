import test from "node:test";
import assert from "node:assert/strict";

import { normalizeCareerPreferences } from "../src/domain/profile.js";

test("career preferences keep only lean student job-search fields", () => {
  const result = normalizeCareerPreferences({
    educationLevel: "  Master  ",
    school: "  Fictional University ",
    major: " Data Science ",
    graduationDate: "2026-12-15",
    internshipAvailableFrom: "2026-05-01",
    markets: ["SG", "SG", "HK"],
    industries: [" FinTech ", "fintech", "Healthcare"],
    roleInterests: ["ML Engineer", " AI Product Manager "],
    emphasizedSkills: ["Python", " python ", "SQL"],
    excludedWork: ["Pure reporting"],
    internshipWindows: [{ start: "2026-05-01", end: "2026-08-31" }],
    earliestFullTimeStart: "2027-01-01",
    workAuthorizationNote: " Student Pass ",
    careerNote: " Interested in applied AI. ",
    unrelatedSecret: "must not survive",
  });

  assert.deepEqual(result, {
    graduationDate: "2026-12-15",
    internshipAvailableFrom: "2026-05-01",
    markets: ["SG", "HK"],
    industries: ["FinTech", "Healthcare"],
    roleInterests: ["ML Engineer", "AI Product Manager"],
    emphasizedSkills: ["Python", "SQL"],
    excludedWork: ["Pure reporting"],
    careerNote: "Interested in applied AI.",
    singaporeResidency: null,
    preferredCompanies: [],
    excludedCompanies: [],
    shortlistSize: 100,
    companyCap: 3,
    fullTimeBeforeGraduation: "graduate_only",
    chinaCities: [],
    minMonthlyPay: {},
  });
  for (const removed of [
    "educationLevel",
    "school",
    "major",
    "internshipWindows",
    "earliestFullTimeStart",
    "workAuthorizationNote",
  ]) {
    assert.equal(removed in result, false);
  }
  assert.equal("unrelatedSecret" in result, false);
});

test("career preferences validate graduation and internship start dates", () => {
  assert.throws(
    () => normalizeCareerPreferences({ graduationDate: "2026-02-30" }),
    /graduationDate/u,
  );
  assert.throws(
    () => normalizeCareerPreferences({ internshipAvailableFrom: "2026-02-30" }),
    /internshipAvailableFrom/u,
  );
});

test("career preferences reject unsupported markets", () => {
  assert.throws(
    () => normalizeCareerPreferences({ markets: ["SG", "US"] }),
    /Unsupported market: US/u,
  );
});
test("shortlist preference normalization validates limits", () => {
  const result = normalizeCareerPreferences({
    preferredCompanies: [" Acme ", "\uFF21\uFF23\uFF2D\uFF25"],
    shortlistSize: 50,
    companyCap: 0,
  });
  assert.deepEqual(result.preferredCompanies, ["Acme"]);
  assert.equal(result.shortlistSize, 50);
  assert.equal(result.companyCap, 0);
  for (const input of [
    { shortlistSize: 51 },
    { companyCap: 6 },
    { companyCap: "3" },
    { fullTimeBeforeGraduation: "bad" },
    { preferredCompanies: Array(51).fill("A") },
    { excludedCompanies: Array(51).fill("A") },
    { companyCap: -1 },
    { companyCap: 1.5 },
  ])
    assert.throws(() => normalizeCareerPreferences(input), RangeError);
});

test("career preferences keep chosen mainland cities from the city list", () => {
  const result = normalizeCareerPreferences({ chinaCities: [" 上海 ", "苏州", "上海", "金华"] });
  assert.deepEqual(result.chinaCities, ["上海", "苏州", "金华"]);
  assert.throws(() => normalizeCareerPreferences({ chinaCities: ["上海市"] }), /城市不在列表中/u);
  assert.throws(() => normalizeCareerPreferences({ chinaCities: ["Atlantis"] }), /Unknown city/u);
  assert.throws(() => normalizeCareerPreferences({ chinaCities: [42] }), /Unknown city/u);
  assert.throws(() => normalizeCareerPreferences({ chinaCities: "上海" }), /chinaCities/u);
  assert.throws(
    () => normalizeCareerPreferences({ chinaCities: Array(61).fill("上海") }),
    /最多选 60 个/u,
  );
});

test("career preferences keep a positive monthly minimum per market in its own currency", () => {
  const result = normalizeCareerPreferences({
    minMonthlyPay: { CN: 20000, SG: "4500", HK: "" },
  });
  assert.deepEqual(result.minMonthlyPay, { CN: 20000, SG: 4500 });
  assert.deepEqual(normalizeCareerPreferences({ minMonthlyPay: { CN: 8000.4 } }).minMonthlyPay, {
    CN: 8000,
  });
  assert.deepEqual(normalizeCareerPreferences({ minMonthlyPay: { HK: null } }).minMonthlyPay, {});
  for (const minMonthlyPay of [
    { CN: 0 },
    { CN: -5 },
    { SG: "abc" },
    { HK: Infinity },
    { SG: 0.5 },
    { CN: true },
    { CN: 500001 },
    { SG: 100001 },
  ])
    assert.throws(() => normalizeCareerPreferences({ minMonthlyPay }), /minMonthlyPay/u);
  assert.throws(() => normalizeCareerPreferences({ minMonthlyPay: { US: 5000 } }), /market/u);
  assert.throws(() => normalizeCareerPreferences({ minMonthlyPay: [20000] }), /minMonthlyPay/u);
});
