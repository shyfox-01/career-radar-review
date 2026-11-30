import test from "node:test";
import assert from "node:assert/strict";
import { statedStart, postedAgeDays } from "../src/domain/job-timing.js";

for (const [title, year, month, yearOnly = false] of [
  ["Marketing Intern (Nov - Apr 2027)", 2026, 11],
  ["Accounts Intern (Dec-May 27)", 2026, 12],
  ["Marketing Intern (Dec-May'27)", 2026, 12],
  ["Audit Intern, start Jan 26, 2027", 2027, 1],
  ["Marketing Intern, start Jan 26, 2027", 2027, 1],
  ["Christmas Sales Assistant (Dec 20 - Dec 31)", null],
  ["Event Crew (Nov 22 - Nov 30)", null],
  ["2027-2028 Graduate intake", 2027, null, true],
  ["2027 Cohort", 2027, null, true],
  ["Jan '27", 2027, 1],
  ["Jan 26", null],
  ["Jan-Jun 26 2027", 2027, 1],
  ["Jan-Jun 26, 2027", 2027, 1],
])
  test(`review 13/27 start precision: ${title}`, () => {
    assert.deepEqual(statedStart(title), year === null ? null : { year, month, yearOnly });
  });

for (const [postedText, expected] of [
  ["2026-11-05", 3],
  ["2026-11-05T00:00:00Z", 3],
  ["Posted 30+ days ago", 30],
  ["30+ days ago", 30],
  ["a month ago", 30],
  ["an hour ago", 0],
  ["3 Wed", null],
  ["12 Dec", 331],
  ["Posted 30 Dec 2025", 313],
  ["11月5日发布", 3],
  ["2026年11月5日", 3],
  ["2个月前", 60],
  ["2月前", 60],
  ["Closing in 30 days", null],
  ["Expires in 30 days", null],
  ["截止30天", null],
])
  test(`review 18/28 posting date: ${postedText}`, () => {
    assert.equal(postedAgeDays({ postedText, postedTextAt: "2026-11-08" }, "2026-11-08"), expected);
  });
test("review 18/28 explicit postedAt takes precedence without elapsed observation days", () => {
  assert.equal(
    postedAgeDays(
      { postedAt: "2026-11-05", postedText: "30 days ago", postedTextAt: "2026-11-01" },
      "2026-11-08",
    ),
    3,
  );
});
test("review 28 a date without a year keeps the year inferred when the card was observed", () => {
  assert.equal(
    postedAgeDays({ postedText: "11月5日发布", postedTextAt: "2026-11-08" }, "2027-11-06"),
    366,
  );
});

test("intake wording cannot replace an explicit month, season or quarter with January", () => {
  for (const [title, expected] of [
    ["Marketing Intern July 2027 Intake", { year: 2027, month: 7, yearOnly: false }],
    ["Fall 2026 cohort", { year: 2026, month: 9, yearOnly: false }],
    ["Spring 2027 Start", { year: 2027, month: 3, yearOnly: false }],
    ["Yr2026 Q4 Intake", { year: 2026, month: 10, yearOnly: false }],
    ["Jan to Jun 2027", { year: 2027, month: 1, yearOnly: false }],
    ["Sept 2027", { year: 2027, month: 9, yearOnly: false }],
    ["12027 intake", null],
    ["Fall 20270", null],
    ["2027 cohort", { year: 2027, month: null, yearOnly: true }],
  ])
    assert.deepEqual(statedStart(title), expected, title);
});

test("posting age advances the day after a card was read, using its own timestamp", () => {
  const job = {
    postedText: "3 days ago",
    postedTextAt: "2026-11-08T10:00:00Z",
    lastSeenAt: "2026-11-09T10:00:00Z",
  };
  assert.equal(postedAgeDays(job, "2026-11-08T10:00:00Z"), 3);
  assert.equal(postedAgeDays(job, "2026-11-09T10:00:00Z"), 4);
  assert.equal(
    postedAgeDays(
      { postedText: "3 days ago", lastSeenAt: job.postedTextAt },
      "2026-11-09T10:00:00Z",
    ),
    4,
  );
});
test("start ranges and posting age", () => {
  for (const title of ["Jan - Jun 2027", "Jan-Jun'27", "2027\u5e741\u6708"])
    assert.deepEqual(statedStart(title), { year: 2027, month: 1, yearOnly: false });
  assert.deepEqual(statedStart("Dec 2026 - Mar 2027"), { year: 2026, month: 12, yearOnly: false });
  assert.deepEqual(statedStart("Yr2026 Q4"), { year: 2026, month: 10, yearOnly: false });
  assert.equal(statedStart("2040 intake"), null);
  assert.equal(
    postedAgeDays({ postedText: "2 weeks ago", postedTextAt: "2026-11-01" }, "2026-11-08"),
    21,
  );
  assert.equal(postedAgeDays({ postedText: "tomorrow" }, "2026-11-08"), null);
});
import { deduplicateJobs } from "../src/domain/jobs.js";
test("start seasons, bounds and elapsed posting buckets", () => {
  for (const [text, expected] of [
    ["Summer 2027", { year: 2027, month: 6, yearOnly: false }],
    ["2027 Intake", { year: 2027, month: null, yearOnly: true }],
    ["2026 Q4", { year: 2026, month: 10, yearOnly: false }],
    ["2019 intake", null],
    ["2040 cohort", null],
    ["2027\u5e7413\u6708", null],
  ])
    assert.deepEqual(statedStart(text), expected);
  for (const [text, age] of [
    ["2d ago", 2],
    ["2 hours ago", 0],
    ["30 minutes ago", 0],
    ["2 months ago", 60],
    ["1 year ago", 365],
    ["3\u5929\u524d", 3],
    ["2\u5468\u524d", 14],
    ["\u6628\u5929", 1],
    ["unknown", null],
  ])
    assert.equal(
      postedAgeDays({ postedText: text, postedTextAt: "2026-11-08" }, "2026-11-08"),
      age,
      text,
    );
});
test("dedup retains paired text and observation timestamp including legacy migration", () => {
  const jobs = [
    {
      id: "a",
      url: "https://example.com/a",
      title: "Nurse",
      company: "A",
      postedText: "2 days ago",
      lastSeenAt: "2026-11-01",
      description: "longer",
    },
    {
      id: "b",
      url: "https://example.com/a",
      title: "Nurse",
      company: "A",
      postedText: "1 day ago",
      postedTextAt: "2026-11-08",
      lastSeenAt: "2026-11-08",
    },
  ];
  const [merged] = deduplicateJobs(jobs);
  // The newer observation wins even though the earlier card has more description.
  assert.equal(merged.postedText, "1 day ago");
  assert.equal(merged.postedTextAt, "2026-11-08");
  assert.equal(postedAgeDays(merged, "2026-11-08"), 1);
  const [again] = deduplicateJobs([merged, { ...jobs[1], description: "much much longer" }]);
  assert.equal(again.postedText, "1 day ago");
  assert.equal(again.postedTextAt, "2026-11-08");
});
