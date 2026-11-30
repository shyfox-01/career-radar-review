import test from "node:test";
import assert from "node:assert/strict";
import * as v from "../public/job-visibility.js";
test("preference visibility restores immediately and exempts tracked jobs", () => {
  const job = { company: "Acme", availability: "expired" };
  const preferences = { excludedCompanies: ["ACME"] };
  assert.equal(v.visibleJob(job, { preferences, showUnavailable: true }), false);
  assert.equal(v.visibleJob(job, { preferences, showUnavailable: true, showDropped: true }), true);
  assert.equal(v.visibleJob({ ...job, everTracked: true }, { preferences }), true);
  assert.equal(v.visibleJob({ company: "Acme" }, { preferences: { excludedCompanies: [] } }), true);
});
test("all sorting uses scores before age and preserves tied input order", () => {
  const jobs = [
    { id: "a", fitLevel: "strong", shortlistPoints: 1, shortlistEvidence: { ageDays: 0 } },
    { id: "b", fitLevel: "strong", shortlistPoints: 4, shortlistEvidence: { ageDays: 9 } },
    { id: "c", fitLevel: "strong", shortlistPoints: 4, shortlistEvidence: { ageDays: 9 } },
  ];
  assert.deepEqual(
    v.jobsForMode(jobs, "all").map((job) => job.id),
    ["b", "c", "a"],
  );
  assert.equal(
    v.shortlistWhyText(
      { shortlist: { why: ["same_family", "fresh"] }, shortlistEvidence: { ageDays: 1 } },
      { same_family: "相近岗位" },
    ),
    "相近岗位",
  );
});
test("rule and excluded company collapse with tracked exemptions and restore", () => {
  const job = { company: "ＡＣＭＥ", ruledOut: { rule: "x" } };
  assert.equal(v.visibleJob(job), false);
  assert.equal(v.visibleJob({ ...job, status: "saved" }), true);
  assert.equal(v.visibleJob(job, { showDropped: true }), true);
  assert.equal(
    v.collapsedByPreference({ company: "ＡＣＭＥ" }, { excludedCompanies: ["acme"] }),
    true,
  );
  assert.equal(
    v.collapsedByPreference(
      { company: "acme" },
      { preferredCompanies: ["acme"], excludedCompanies: [] },
    ),
    false,
  );
});
test("mode sorting, company family filtering, and facet intersection", () => {
  const jobs = [
    {
      id: "a",
      company: "Acme Pte Ltd",
      fitLevel: "strong",
      shortlistPoints: 3,
      shortlistEvidence: { ageDays: 4 },
      shortlist: { listed: true, rank: 2 },
      displayType: "internship",
    },
    {
      id: "b",
      company: "ACME Singapore",
      fitLevel: "strong",
      shortlistPoints: 3,
      shortlistEvidence: { ageDays: 1 },
      shortlist: { listed: true, rank: 1 },
      displayType: "full_time",
    },
    {
      id: "c",
      fitLevel: "adjacent",
      shortlistPoints: 90,
      shortlist: { listed: false },
      status: "saved",
    },
  ];
  assert.deepEqual(
    v.jobsForMode(jobs, "shortlist").map((j) => j.id),
    ["b", "a"],
  );
  assert.deepEqual(
    v.jobsForMode(jobs, "all").map((j) => j.id),
    ["b", "a", "c"],
  );
  assert.equal(v.filterCompany(jobs, "Acme LLC").length, 2);
  assert.equal(v.filterCompany(jobs, null).length, 3);
  assert.equal(v.filterJobs(jobs, { fit: "strong", type: "full_time" }).jobs[0].id, "b");
  assert.equal(v.filterJobs(jobs, { status: "saved" }).jobs[0].id, "c");
});
test("summary uses dynamic size and omits zero folds; row reasons use evidence", () => {
  assert.equal(
    v.shortlistSummaryText(
      { size: 100, listed: 50, candidates: 70, folded: { timing: 0, company_cap: 2 } },
      { company_cap: "超出每家公司上限" },
    ),
    "投递清单 50 / 候选 70 · 收起：超出每家公司上限 2",
  );
  assert.equal(
    v.shortlistSummaryText(
      {
        size: 100,
        listed: 100,
        candidates: 300,
        folded: { too_old: 3, not_named: 1629, new_code: 4 },
      },
      { too_old: "发布超过 3 周", not_named: "标题不含目标岗位" },
    ),
    "投递清单 100 / 候选 300 · 收起：标题不含目标岗位 1,629 · 其他 4 · 发布超过 3 周 3",
  );
  assert.match(
    v.shortlistWhyText(
      {
        shortlist: { listed: true, why: ["specific", "fresh"] },
        shortlistEvidence: { roles: ["Marketing Executive"], ageDays: 3 },
      },
      { specific: "标题明确", fresh: "新发布" },
    ),
    /Marketing Executive.*3 天/,
  );
});
