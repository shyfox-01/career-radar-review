import test from "node:test";
import assert from "node:assert/strict";
import { jobTypeView } from "../src/domain/job-type-view.js";
import { deduplicateJobs } from "../src/domain/jobs.js";
import { filterJobs, showTypeFilter, visibleJob } from "../public/job-visibility.js";

const plan = [
  { id: "intern", employmentType: "internship" },
  { id: "full", employmentType: "full_time" },
  { id: "other", employmentType: "unknown" },
];

test("saved unknown types use explicit titles before search hints", () => {
  for (const [title, type] of [
    ["Assistant Part-Time", "part_time"],
    ["Assistant Full Time", "full_time"],
    ["Analyst Intern", "internship"],
  ]) {
    for (const employmentType of ["unknown", undefined, "contract"]) {
      assert.deepEqual(
        jobTypeView({ title, employmentType, sourceTaskIds: ["intern", "full"] }, plan),
        { type, basis: "listing" },
      );
    }
  }
  assert.deepEqual(jobTypeView({ title: "Part-Time Assistant", employmentType: "full_time" }), {
    type: "full_time",
    basis: "listing",
  });
  assert.deepEqual(jobTypeView({ title: "Assistant Full Time/Part Time" }), {
    type: null,
    basis: null,
  });
  assert.deepEqual(
    jobTypeView({ title: "Assistant Full Time/Part Time", sourceTaskId: "full" }, plan),
    {
      type: "full_time",
      basis: "search",
    },
  );
});

test("listing types take priority over every search hint", () => {
  for (const type of ["internship", "full_time", "part_time"]) {
    assert.deepEqual(
      jobTypeView(
        {
          employmentType: type,
          sourceTaskIds: ["intern", "full"],
          targetEmploymentType: "full_time",
          targetEmploymentTypes: ["internship"],
        },
        plan,
      ),
      { type, basis: "listing" },
    );
  }
});

test("type view combines task IDs, legacy hints and merged hints", () => {
  const cases = [
    [{ sourceTaskId: "intern" }, "internship", "search"],
    [{ sourceTaskIds: ["full", "full"] }, "full_time", "search"],
    [{ sourceTaskId: "intern", sourceTaskIds: ["full"] }, null, "mixed_search"],
    [{ sourceTaskId: "intern", targetEmploymentType: "full_time" }, null, "mixed_search"],
    [{ sourceTaskId: "missing", targetEmploymentType: "internship" }, "internship", "search"],
    [{ targetEmploymentTypes: ["full_time", "internship"] }, null, "mixed_search"],
    [{ targetEmploymentTypes: ["full_time", "full_time"] }, "full_time", "search"],
    [{ title: "Manually added" }, null, null],
    [{ employmentType: "unknown", source: "CSV" }, null, null],
    [{ sourceTaskId: "other", targetEmploymentType: "part_time" }, null, null],
  ];
  for (const [job, type, basis] of cases) assert.deepEqual(jobTypeView(job, plan), { type, basis });
  assert.deepEqual(jobTypeView({ targetEmploymentType: "full_time" }), {
    type: "full_time",
    basis: "search",
  });
});

test("deduplication retains all search types through richer cards and repeated merges", () => {
  const first = {
    id: "a",
    url: "https://example.test/job",
    targetEmploymentType: "internship",
    sourceTaskId: "intern",
  };
  const second = {
    ...first,
    id: "b",
    description: "Richer card",
    targetEmploymentType: "full_time",
    sourceTaskId: "full",
  };
  for (const input of [
    [first, second],
    [second, first],
  ]) {
    const [merged] = deduplicateJobs(input);
    assert.deepEqual(new Set(merged.targetEmploymentTypes), new Set(["internship", "full_time"]));
    assert.equal(merged.targetEmploymentType, "full_time");
    assert.deepEqual(jobTypeView(merged), { type: null, basis: "mixed_search" });
    const [again] = deduplicateJobs([merged, first]);
    assert.deepEqual(new Set(again.targetEmploymentTypes), new Set(["internship", "full_time"]));
    assert.deepEqual(new Set(again.sourceTaskIds), new Set(["intern", "full"]));
  }
  assert.equal(first.targetEmploymentTypes, undefined);
});

const jobs = [
  { id: "a", displayType: "internship", typeBasis: "listing", fitLevel: "strong" },
  { id: "b", displayType: "internship", typeBasis: "search", fitLevel: "adjacent" },
  { id: "c", displayType: "full_time", fitLevel: "strong", status: "saved" },
  { id: "d", displayType: "part_time", fitLevel: "broad" },
  { id: "e", displayType: null, typeBasis: "mixed_search", fitLevel: "strong" },
  { id: "f", displayType: null, typeBasis: null, fitLevel: "broad" },
];

test("type and fit filters intersect and counts apply the opposite selection", () => {
  const result = filterJobs(jobs, { fit: "strong", type: "internship" });
  assert.deepEqual(
    result.jobs.map((job) => job.id),
    ["a"],
  );
  assert.deepEqual(result.fitCounts, { all: 2, strong: 1, adjacent: 1, broad: 0 });
  assert.deepEqual(result.typeCounts, {
    all: 3,
    internship: 1,
    full_time: 1,
    part_time: 0,
    unknown: 1,
  });
  assert.deepEqual(
    filterJobs(jobs, { type: "internship" }).jobs.map((job) => job.id),
    ["a", "b"],
  );
  assert.deepEqual(
    filterJobs(jobs, { type: "unknown" }).jobs.map((job) => job.id),
    ["e", "f"],
  );
  assert.deepEqual(
    filterJobs(jobs, { type: "part_time" }).jobs.map((job) => job.id),
    ["d"],
  );
  assert.equal(filterJobs(jobs).jobs.length, jobs.length);
  assert.equal(filterJobs([]).typeCounts.all, 0);
});

test("counts respect status and the visibility switches supplied by the caller", () => {
  const result = filterJobs(jobs, { status: "saved", type: "full_time" });
  assert.deepEqual(
    result.jobs.map((job) => job.id),
    ["c"],
  );
  assert.equal(result.fitCounts.all, 1);
  assert.equal(result.typeCounts.all, 1);
  const extra = { displayType: "part_time", reviewStatus: "needs_review" };
  assert.equal(
    filterJobs([...jobs, extra].filter((job) => visibleJob(job))).typeCounts.part_time,
    1,
  );
  assert.equal(
    filterJobs([...jobs, extra].filter((job) => visibleJob(job, { showReview: true }))).typeCounts
      .part_time,
    2,
  );
});

test("empty optional type buttons hide unless selected", () => {
  for (const type of ["part_time", "unknown"]) {
    assert.equal(showTypeFilter(type, 0, "all"), false);
    assert.equal(showTypeFilter(type, 0, type), true);
    assert.equal(showTypeFilter(type, 1, "all"), true);
  }
  for (const type of ["all", "internship", "full_time"])
    assert.equal(showTypeFilter(type, 0, "all"), true);
});
