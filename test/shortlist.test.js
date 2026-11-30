import test from "node:test";
import assert from "node:assert/strict";
import { buildShortlist } from "../src/domain/shortlist.js";
const now = "2026-11-08";
const make = (id, title = "Marketing Intern", extra = {}) => ({
  id,
  title,
  company: id,
  status: "new",
  ...extra,
});

test("review 13 year-only timing compares years and never grants start_fits", () => {
  const result = buildShortlist(
    [
      make("same", "Marketing Intern 2027 Intake"),
      make("early", "Marketing Intern 2026 Cohort"),
      make("late", "Marketing Intern 2028 Intake"),
      make("month", "Marketing Intern May 2027"),
    ],
    {
      approvedRoles: ["Marketing Executive"],
      preferences: { internshipAvailableFrom: "2027-05-01", graduationDate: "2027-12-31" },
      now,
    },
  );
  assert.equal(result.jobs[0].shortlist.listed, true);
  assert.ok(!result.jobs[0].shortlist.why.includes("start_fits"));
  assert.equal(result.jobs[1].shortlist.fold, "timing");
  assert.equal(result.jobs[2].shortlist.fold, "timing");
  assert.ok(result.jobs[3].shortlist.why.includes("start_fits"));
  const january = buildShortlist([make("same", "Marketing Intern 2027 Intake")], {
    approvedRoles: ["Marketing Executive"],
    preferences: { internshipAvailableFrom: "2027-01-01" },
    now,
  });
  assert.ok(!january.jobs[0].shortlist.why.includes("start_fits"));
});

for (const suffix of [
  "Fresh Graduates Welcome",
  "Graduates",
  "Fresh Grads",
  "Management Associates",
  "Early-Career",
  "Early-Careers",
  "Interns",
  "Internships",
])
  test(`review 10 graduate wording: ${suffix}`, () => {
    const [job] = buildShortlist(
      [make("a", `Marketing Executive ${suffix}`, { employmentType: "full_time" })],
      {
        approvedRoles: ["Marketing Executive"],
        preferences: { graduationDate: "2027-06-30" },
        now,
      },
    ).jobs;
    assert.equal(job.shortlist.listed, true);
    assert.ok(job.shortlist.why.includes("early_title"));
  });

for (const title of [
  "Marketing Interns",
  "Internships - Marketing",
  "护士实习生",
  "护士见习",
  "护士毕业生",
])
  test(`review 10/14 early wording: ${title}`, () => {
    const [job] = buildShortlist([make("a", title)], {
      approvedRoles: ["Marketing Executive", "Registered Nurse"],
      now,
    }).jobs;
    assert.ok(job.shortlist.why.includes("early_title"));
  });

test("review 11 named candidates backfill before same-family fillers", () => {
  const jobs = [
    ...Array.from({ length: 40 }, (_, i) =>
      make(`n${i}`, `Marketing Intern ${i}`, { company: i < 6 ? "Acme" : `Named ${i}` }),
    ),
    ...Array.from({ length: 20 }, (_, i) => make(`f${i}`, `PR Intern ${i}`)),
  ];
  const result = buildShortlist(jobs, {
    approvedRoles: ["Marketing Executive"],
    preferences: { shortlistSize: 50, companyCap: 3 },
    now,
  });
  assert.equal(result.summary.listed, 50);
  assert.ok(result.jobs.slice(0, 40).every((j) => j.shortlist.listed));
  assert.equal(result.jobs.slice(40).filter((j) => j.shortlist.listed).length, 10);
});

test("review 12 cap backfill avoids shrinking a nearly full list", () => {
  const jobs = Array.from({ length: 101 }, (_, i) =>
    make(String(i), `Marketing Intern ${i}`, { company: i < 30 ? "Agency" : `Other ${i}` }),
  );
  const result = buildShortlist(jobs, {
    approvedRoles: ["Marketing Executive"],
    preferences: { shortlistSize: 100, companyCap: 3 },
    now,
  });
  assert.equal(result.summary.listed, 100);
  assert.equal(result.jobs[29].shortlist.fold, "company_cap");
  assert.ok(result.jobs[28].shortlist.listed);
});

test("review 7/15/16 unknown companies use canonical URL or id for dedup and caps", () => {
  const jobs = Array.from({ length: 6 }, (_, i) =>
    make(String(i), "Marketing Intern", {
      company: ["", "SG", "Singapore Pte Ltd"][i % 3],
      url: `https://example.test/job/${i}`,
    }),
  );
  jobs.push(
    make("copy", "Marketing Intern", {
      company: "",
      url: "https://example.test/job/0?utm_source=test",
    }),
  );
  const result = buildShortlist(jobs, {
    approvedRoles: ["Marketing Executive"],
    preferences: { shortlistSize: 5, companyCap: 1 },
    now,
  });
  assert.equal(result.summary.candidates, 6);
  assert.equal(result.summary.listed, 5);
  assert.equal(result.jobs[6].shortlist.fold, "duplicate");
  assert.ok(result.jobs.every((j) => j.shortlist.fold !== "company_cap"));
  assert.equal(
    buildShortlist([make("a", undefined, { company: "" }), make("b", undefined, { company: "" })], {
      approvedRoles: ["Marketing Executive"],
      now,
    }).summary.listed,
    2,
  );
});

for (const status of ["saved", "applied", "interview", "offer", "rejected"])
  test(`review 17/33 tracked ${status} suppresses new and viewed copies`, () => {
    const result = buildShortlist(
      [
        make("new", undefined, { company: "ACME", postedText: "today" }),
        make("tracked", undefined, { company: "Acme Pte Ltd", status }),
        make("viewed", undefined, { company: "ACME Singapore", status: "viewed" }),
      ],
      { approvedRoles: ["Marketing Executive"], now },
    );
    assert.equal(result.jobs[0].shortlist.fold, "tracked_copy");
    assert.equal(result.jobs[2].shortlist.fold, "tracked_copy");
    assert.equal(result.jobs[1].shortlist?.rank ?? null, status === "saved" ? 1 : null);
  });

test("review 40 standalone graduation year excludes fiscal years and date-range ends", () => {
  const result = buildShortlist(
    [
      make("standalone", "Marketing Executive 2027"),
      make("range", "Marketing Executive (Contract Dec 2026 - Mar 2027)"),
      make("fiscal", "Marketing Executive FY2027 Campaigns"),
      make("future", "Marketing Executive (Start 2028)"),
    ],
    { approvedRoles: ["Marketing Executive"], preferences: { graduationDate: "2027-06-30" }, now },
  );
  assert.deepEqual(
    result.jobs.map((j) => j.shortlist.fold ?? "listed"),
    ["listed", "full_time_before_graduation", "full_time_before_graduation", "listed"],
  );
});

test("review 42 shortlist tolerates null optional workspace fields", () => {
  assert.doesNotThrow(() =>
    buildShortlist([make("a")], {
      preferences: null,
      profile: null,
      approvedRoles: null,
      searchPlan: null,
      now,
    }),
  );
  assert.doesNotThrow(() => buildShortlist(null, null));
});

test("review 17/33 tracked copies retain their reason even when old or outside named roles", () => {
  const result = buildShortlist(
    [
      make("saved", "Sales Executive", { status: "saved", company: "Acme" }),
      make("copy", "Sales Executive", { company: "Acme", postedText: "30 days ago" }),
    ],
    { approvedRoles: ["Marketing Executive"], now },
  );
  assert.equal(result.jobs[1].shortlist.fold, "tracked_copy");
});

test("review 11/12 same-family candidates also backfill after their company cap", () => {
  const jobs = [
    make("named"),
    ...Array.from({ length: 6 }, (_, i) =>
      make(`family${i}`, `PR Intern ${i}`, { company: i < 5 ? "Family Co" : "Other" }),
    ),
  ];
  const result = buildShortlist(jobs, {
    approvedRoles: ["Marketing Executive"],
    preferences: { shortlistSize: 6, companyCap: 1 },
    now,
  });
  assert.equal(result.summary.listed, 6);
  assert.equal(result.jobs[0].shortlist.rank, 1);
  assert.ok(result.jobs[6].shortlist.listed);
  assert.equal(result.jobs[5].shortlist.fold, "company_cap");
});

test("review 11/12 family selection shares the actual selected company counts", () => {
  const result = buildShortlist(
    [
      make("named1", "Marketing Intern One", { company: "Acme" }),
      make("named2", "Marketing Intern Two", { company: "Acme" }),
      make("familyA", "PR Intern One", { company: "Acme" }),
      make("familyB", "PR Intern Two", { company: "Other" }),
      make("familyC", "PR Intern Three", { company: "Third" }),
    ],
    {
      approvedRoles: ["Marketing Executive"],
      preferences: { shortlistSize: 3, companyCap: 1 },
      now,
    },
  );
  assert.equal(result.summary.listed, 3);
  assert.ok(result.jobs[0].shortlist.listed);
  assert.ok(result.jobs[1].shortlist.listed);
  assert.equal(result.jobs[2].shortlist.fold, "company_cap");
  assert.ok(result.jobs[3].shortlist.listed);
  assert.equal(result.jobs[4].shortlist.fold, "beyond_size");
});

test("review 18/28 exact posting dates earn freshness and old lower bounds fold", () => {
  const result = buildShortlist(
    [
      make("fresh", undefined, { postedText: "2026-11-05" }),
      make("old", undefined, { postedText: "2026-10-01" }),
      make("bound", undefined, { postedText: "30+ days ago" }),
    ],
    { approvedRoles: ["Marketing Executive"], now },
  );
  assert.ok(result.jobs[0].shortlist.why.includes("fresh"));
  assert.equal(result.jobs[1].shortlist.fold, "too_old");
  assert.equal(result.jobs[2].shortlist.fold, "too_old");
});
test("shortlist preserves jobs and folds evidence and age; saved bypasses exclusions", () => {
  const jobs = [
    make("a"),
    make("b", "Sales Executive"),
    make("c", undefined, { postedText: "22 days ago", postedTextAt: now }),
    make("d", "Sales Executive", { status: "saved", aiDropped: true }),
  ];
  const result = buildShortlist(jobs, { approvedRoles: ["Marketing Executive"], now });
  assert.deepEqual(
    result.jobs.map((j) => j.shortlist.fold ?? j.shortlist.rank),
    [2, "not_named", "too_old", 1],
  );
  assert.equal(jobs[0].shortlist, undefined);
  assert.equal(result.summary.candidates, 2);
  assert.deepEqual(result.summary.folded, { not_named: 1, too_old: 1 });
});
test("scope exclusions restore without mutation and saved bypass all folds", () => {
  const jobs = [
    make("a", undefined, { company: "Acme" }),
    make("b", undefined, { status: "applied" }),
    make("c", undefined, { availability: "expired" }),
    make("d", undefined, { reviewStatus: "needs_review" }),
    make("e", undefined, { aiDropped: true }),
    make("f", "Sales Executive", { status: "saved", company: "Acme", availability: "expired" }),
  ];
  const options = {
    approvedRoles: ["Marketing Executive"],
    preferences: { excludedCompanies: [" ACME "] },
    now,
  };
  const result = buildShortlist(jobs, options);
  assert.deepEqual(
    result.jobs.map((j) => j.shortlist?.listed ?? null),
    [null, null, null, null, null, true],
  );
  assert.deepEqual(result.summary.folded, {});
  assert.equal(
    buildShortlist(jobs, { ...options, preferences: {} }).jobs[0].shortlist.listed,
    true,
  );
});
test("timing and three graduation policies", () => {
  const preferences = { internshipAvailableFrom: "2027-01-01", graduationDate: "2027-06-01" };
  const jobs = [
    make("a", "Marketing Intern Dec 2026"),
    make("b", "Marketing Intern Jul 2027"),
    make("c", "Marketing Executive"),
    make("d", "Graduate Marketing Executive 2027"),
  ];
  const run = (extra) =>
    buildShortlist(jobs, {
      approvedRoles: ["Marketing Executive"],
      preferences: { ...preferences, ...extra },
      now,
    }).jobs;
  assert.deepEqual(
    run({}).map((j) => j.shortlist.fold ?? "listed"),
    ["timing", "timing", "full_time_before_graduation", "listed"],
  );
  assert.equal(run({ fullTimeBeforeGraduation: "all" })[2].shortlist.listed, true);
  assert.equal(
    run({ fullTimeBeforeGraduation: "none" })[3].shortlist.fold,
    "full_time_before_graduation",
  );
  assert.equal(
    buildShortlist(jobs, { approvedRoles: ["Marketing Executive"], now }).summary.listed,
    4,
  );
});

test("only management trainees explicitly qualify as graduate formal roles", () => {
  const result = buildShortlist(
    [
      make("a", "Marketing Trainee", { employmentType: "full_time" }),
      make("b", "Marketing Management Trainee", { employmentType: "full_time" }),
      make("c", "Marketing Intern July 2027 Intake"),
    ],
    {
      approvedRoles: ["Marketing Executive"],
      preferences: { internshipAvailableFrom: "2027-06-01", graduationDate: "2027-12-01" },
      now,
    },
  );
  assert.equal(result.jobs[0].shortlist.fold, "full_time_before_graduation");
  assert.equal(result.jobs[1].shortlist.listed, true);
  assert.equal(result.jobs[2].shortlist.listed, true);
});
test("dedup freshness precedes score and preferred companies boost named candidates", () => {
  const jobs = [
    make("a", undefined, { company: "Acme Pte Ltd", postedText: "12 days ago", postedTextAt: now }),
    make("b", undefined, { company: "ACME Singapore", postedText: "1 day ago", postedTextAt: now }),
    make("c", undefined, { company: "Best" }),
  ];
  const result = buildShortlist(jobs, {
    approvedRoles: ["Marketing Executive"],
    preferences: { preferredCompanies: ["Best"] },
    now,
  });
  assert.equal(result.jobs[0].shortlist.fold, "duplicate");
  assert.equal(result.jobs[2].shortlist.rank, 1);
  assert.ok(result.jobs[2].shortlist.why.includes("preferred_company"));
});
test("company cap backfills to target and saved may exceed target", () => {
  const jobs = Array.from({ length: 51 }, (_, i) =>
    make(String(i), `Marketing Intern ${i}`, { company: i < 5 ? "Acme" : `Other ${i}` }),
  );
  const result = buildShortlist(jobs, {
    approvedRoles: ["Marketing Executive"],
    preferences: { shortlistSize: 50, companyCap: 3 },
    now,
  });
  assert.equal(result.summary.candidates, 51);
  // One of the two capped rows fills the remaining place; only the other stays folded.
  assert.equal(result.summary.listed, 50);
  assert.equal(result.jobs.filter((j) => j.shortlist.fold === "company_cap").length, 1);
  assert.equal(
    buildShortlist(jobs.slice(0, 50), {
      approvedRoles: ["Marketing Executive"],
      preferences: { shortlistSize: 50 },
      now,
    }).summary.listed,
    50,
  );
  assert.equal(
    buildShortlist(
      jobs.map((j) => ({ ...j, status: "saved" })),
      { preferences: { shortlistSize: 50 }, now },
    ).summary.listed,
    51,
  );
});

test("company cap counts only selected jobs after the size cutoff", () => {
  const jobs = Array.from({ length: 55 }, (_, i) =>
    make(String(i), `Marketing Intern ${i}`, {
      company: i >= 50 ? "Late Company" : `Company ${i}`,
    }),
  );
  const result = buildShortlist(jobs, {
    approvedRoles: ["Marketing Executive"],
    preferences: { shortlistSize: 50, companyCap: 3 },
    now,
  });
  assert.deepEqual(result.summary, {
    size: 50,
    listed: 50,
    candidates: 55,
    folded: { beyond_size: 5 },
  });
  assert.equal(result.jobs[54].shortlist.fold, "beyond_size");
  const unlimited = buildShortlist(jobs, {
    approvedRoles: ["Marketing Executive"],
    preferences: { shortlistSize: 50, companyCap: 0 },
    now,
  });
  assert.deepEqual(unlimited.summary.folded, { beyond_size: 5 });
});
test("nurse shortlist retains nursing and rejects unrelated occupations", () => {
  const result = buildShortlist([make("a", "Staff Nurse"), make("b", "Data Engineer")], {
    approvedRoles: ["Registered Nurse"],
    now,
  });
  assert.equal(result.summary.listed, 1);
  assert.equal(result.jobs[1].shortlist.fold, "not_named");
});
test("same family remains behind every named candidate with zero points", () => {
  const result = buildShortlist(
    [
      make("a", "Social Media Intern", { postedText: "1 day ago", postedTextAt: now }),
      make("b", "Marketing Executive"),
    ],
    { approvedRoles: ["Marketing Executive"], now },
  );
  assert.equal(result.jobs[0].shortlist.rank, 2);
  assert.equal(result.jobs[0].shortlist.points, 0);
  assert.deepEqual(result.jobs[0].shortlist.why, ["same_family"]);
});
test("graduation later this month still applies policy and missing preferences skip timing", () => {
  const jobs = [make("a", "Marketing Executive"), make("b", "Marketing Intern Dec 2026")];
  const result = buildShortlist(jobs, {
    approvedRoles: ["Marketing Executive"],
    preferences: { graduationDate: "2026-11-30" },
    now,
  });
  assert.equal(result.jobs[0].shortlist.fold, "full_time_before_graduation");
  assert.equal(result.jobs[1].shortlist.fold, "timing");
  assert.equal(
    buildShortlist(jobs, { profile: { roleTitles: ["Marketing Executive"] }, now }).summary.listed,
    2,
  );
});
