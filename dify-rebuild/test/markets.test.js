import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { configure, readNext, screenSaved } from "../src/scan.js";
import { createStore, listJobs, simulateWorkflow } from "../src/screening.js";
import { hasReader, interpret, readMyCareersFuture, sourceById, sources } from "../src/sources.js";
import { mergeAcrossSources, rankJobs } from "../src/ranking.js";
import { exportJobs } from "../src/excel.js";

test("three markets offer readers, manual search and separate saved checkpoints", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  for (const market of ["SG", "CN", "HK"]) {
    assert.ok(sources.some((source) => source.market === market && hasReader(source)));
    assert.ok(sources.some((source) => source.market === market && !hasReader(source)));
  }
  const a = sourceById("cn-liepin");
  const b = sourceById("hk-jobsdb");
  configure(db, a.id, "数据分析", "合成简历", a.id);
  configure(db, b.id, "Data Analyst", "Synthetic resume", b.id);
  const aStart = a.searchUrl("数据分析");
  const aNext = `${aStart}#career-radar-page=2`;
  const hkStart = b.searchUrl("Data Analyst");
  const card = {
    url: "https://www.liepin.com/job/123.shtml",
    title: "数据分析",
    company: "Example",
    description: "",
  };
  const first = await readNext(
    db,
    a.id,
    async (next) => {
      assert.equal(next, aStart);
      return interpret(
        {
          jobs: [card],
          scan: { stopReason: "page_limit", nextUrl: aNext, slotsRead: 1 },
        },
        a,
        next,
      );
    },
    null,
    a.id,
  );
  assert.equal(first.next, aNext);
  const independent = await readNext(
    db,
    b.id,
    async (next) => {
      assert.equal(next, hkStart);
      return interpret(
        { scan: { stopReason: "sign_in_required" }, capability: { authentication: "signed_out" } },
        b,
        next,
      );
    },
    null,
    b.id,
  );
  assert.equal(independent.status, "login_required");
  assert.equal(independent.next, hkStart);
  assert.match(independent.evidence, /signed_out/u);
  const retry = await readNext(
    db,
    a.id,
    async (next) => {
      assert.equal(next, aNext);
      return interpret(
        {
          jobs: [card],
          scan: {
            stopReason: "page_limit",
            nextUrl: `${aStart}#career-radar-page=3`,
            slotsRead: 1,
          },
        },
        a,
        next,
      );
    },
    null,
    a.id,
  );
  assert.equal(retry.status, "end_unconfirmed");
  assert.equal(retry.next, aNext);
  assert.equal(retry.pages, 1);
  const outcome = await screenSaved(db, a.id, simulateWorkflow);
  assert.equal(outcome.processed, 1);
  assert.equal(outcome.workflowError, false);
  assert.notEqual(listJobs(db, a.id)[0].reason, "职位资料不足");
});

test("MyCareersFuture cannot call its public search without declared eligibility", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  const source = sourceById("sg-mcf");
  assert.throws(() => configure(db, "mcf", "Analyst", "", source.id), /资格/u);
  const skip = await readMyCareersFuture(
    source,
    { eligibility: "pass" },
    {
      search() {
        assert.fail("Ineligible search");
      },
    },
  );
  assert.equal(skip.status, "ineligible");
});

test("the combined list merges the same original link and retains its source names", () => {
  const url = "https://www.linkedin.com/jobs/view/1000";
  const combined = mergeAcrossSources([
    { url, status: "pending", source: "LinkedIn SG" },
    { url, status: "keep", source: "LinkedIn HK" },
  ]);
  assert.deepEqual(combined, [{ url, status: "keep", source: "LinkedIn SG · LinkedIn HK" }]);
});

test("workbook preserves shortlist ordering and evidence from several markets", async () => {
  const records = [
    {
      id: "sg",
      market: "SG",
      source: "JobStreet",
      url: "https://sg.jobstreet.com/job/10",
      title: "Data Analyst",
      company: "Alpha",
      status: "keep",
    },
    {
      id: "cn",
      market: "CN",
      source: "猎聘",
      url: "https://www.liepin.com/job/20.shtml",
      title: "Senior Data Analyst",
      company: "Beta",
      status: "drop",
    },
    {
      id: "hk",
      market: "HK",
      source: "JobsDB",
      url: "https://hk.jobsdb.com/job/30",
      title: "Data Analyst Intern",
      company: "Gamma",
      status: "keep",
    },
  ];
  const sorted = rankJobs(records, ["Data Analyst"]);
  assert.deepEqual(
    sorted.map(({ id }) => id),
    ["hk", "sg", "cn"],
  );
  const data = await exportJobs(sorted, [
    {
      market: "HK",
      source: "JobsDB",
      status: "more",
      pages: 1,
      next: "https://hk.jobsdb.com/data-analyst-jobs?page=2",
    },
    {
      market: "CN",
      source: "猎聘",
      status: "login_required",
      pages: 0,
      evidence: '{"capability":{"authentication":"signed_out"}}',
    },
  ]);
  const zip = await JSZip.loadAsync(data);
  const jobs = await zip.file("xl/worksheets/jobs.xml").async("string");
  const cover = await zip.file("xl/worksheets/coverage.xml").async("string");
  assert.ok(jobs.indexOf("Gamma") < jobs.indexOf("Alpha"));
  assert.match(jobs, /r="I2" t="n"><v>1</u);
  assert.match(cover, /signed_out/u);
  assert.match(cover, /page=2/u);
});
