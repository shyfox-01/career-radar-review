import test from "node:test";
import assert from "node:assert/strict";

import { auditRowsToCsv, importJobsWithAudit } from "../src/domain/import-audit.js";

test("mixed CSV rows are accepted, normalized, merged, quarantined, and audited", () => {
  const csv = [
    "title,company,location,employmentType,status,score,url,legacyNote",
    "Data Intern,Fictional One,Singapore,internship,new,70,https://example.test/jobs/1,keep elsewhere",
    " AI Intern , Fictional Two ,Hong Kong,Intern,已投递,82,https://example.test/jobs/2,old",
    "AI Intern,Fictional Two,Hong Kong,internship,applied,82,https://example.test/jobs/2?utm_source=feed,duplicate",
    ",Missing Title,Singapore,internship,new,50,https://example.test/jobs/3,bad",
  ].join("\r\n");

  const result = importJobsWithAudit(csv);

  assert.equal(result.snapshot.jobs.length, 2);
  assert.deepEqual(result.summary, {
    accepted: 1,
    normalized: 1,
    merged: 1,
    quarantined: 1,
    ignoredColumns: 1,
    totalRows: 4,
  });
  assert.equal(result.snapshot.jobs.find((job) => job.title === "AI Intern").status, "applied");
  assert.ok(
    result.auditRows.some((row) => row.action === "ignored_column" && row.field === "legacyNote"),
  );
  assert.ok(result.auditRows.some((row) => row.action === "quarantined" && row.rowNumber === 5));
  assert.ok(result.auditRows.some((row) => row.action === "merged" && row.rowNumber === 4));
});

test("audit CSV neutralizes spreadsheet formulas", () => {
  const csv = auditRowsToCsv([
    {
      rowNumber: 2,
      field: "title",
      action: "normalized",
      reasonCode: "trimmed",
      originalValue: "=1+1",
      resultingValue: "safe",
    },
  ]);
  assert.match(csv, /"'=1\+1"/u);
});

test("Object built-in names are not taken as status or job type aliases", () => {
  const names = ["constructor", "toString", "__proto__"];
  const statusCsv = ["title,company,status", ...names.map((name, i) => `T${i},C,${name}`)].join(
    "\n",
  );
  const statusResult = importJobsWithAudit(statusCsv);
  assert.equal(statusResult.snapshot.jobs.length, 0);
  assert.equal(statusResult.summary.quarantined, names.length);
  assert.ok(
    statusResult.auditRows
      .filter((row) => row.action === "quarantined")
      .every((row) => row.reasonCode === "unsupported_status"),
  );

  const typeCsv = [
    "title,company,employmentType",
    ...names.map((name, i) => `T${i},C,${name}`),
  ].join("\n");
  const typeResult = importJobsWithAudit(typeCsv);
  assert.deepEqual(
    names.map(
      (_, i) => typeResult.snapshot.jobs.find((job) => job.title === `T${i}`).employmentType,
    ),
    names,
  );
});

test("a CSV reads part-time and 正式 as the Excel import and the jobs page do", () => {
  const header = "id,title,company,location,employmentType,status,score,source,url\r\n";
  const rows = ["兼职", "Part-time", "part_time", "正式", "全职", "实习"].map(
    (type, i) =>
      `p-${i},"Role ${i}","Co ${i}","Singapore",${type},saved,70,Board,https://example.test/p-${i}`,
  );
  const result = importJobsWithAudit(header + rows.join("\r\n"));
  assert.deepEqual(
    result.snapshot.jobs.map((job) => job.employmentType),
    ["part_time", "part_time", "part_time", "full_time", "full_time", "internship"],
  );
});
