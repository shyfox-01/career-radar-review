import test from "node:test";
import assert from "node:assert/strict";

import { decodeCsvBytes, jobSnapshotFromCsv, jobsFromCsv, jobsToCsv } from "../src/domain/csv.js";

test("CSV snapshots round-trip quoted fields and lifecycle metadata", () => {
  const csv = jobsToCsv(
    [
      {
        id: "historic-1",
        title: "Data, AI Intern",
        company: 'Fictional "Harbour"',
        location: "Singapore",
        employmentType: "internship",
        status: "applied",
        statusUpdatedAt: "2026-09-05T10:00:00.000Z",
        firstSeenAt: "2026-09-01T08:00:00.000Z",
        lastSeenAt: "2026-09-05T08:00:00.000Z",
        postedAt: "2026-08-30",
        score: 82,
        source: "Example Board",
        verification: "source_checked",
        url: "https://example.test/jobs/1",
      },
    ],
    { lastDiscoveryAt: "2026-09-05T12:00:00.000Z" },
  );

  const snapshot = jobSnapshotFromCsv(`\uFEFF${csv}`);
  const jobs = snapshot.jobs;

  assert.equal(jobs.length, 1);
  assert.deepEqual(jobs[0], {
    id: "historic-1",
    title: "Data, AI Intern",
    company: 'Fictional "Harbour"',
    location: "Singapore",
    employmentType: "internship",
    status: "applied",
    statusUpdatedAt: "2026-09-05T10:00:00.000Z",
    firstSeenAt: "2026-09-01T08:00:00.000Z",
    lastSeenAt: "2026-09-05T08:00:00.000Z",
    postedAt: "2026-08-30",
    score: 82,
    source: "Example Board",
    verification: "source_checked",
    url: "https://example.test/jobs/1",
  });
  assert.equal(snapshot.lastDiscoveryAt, "2026-09-05T12:00:00.000Z");
});

test("CSV import accepts the version 0.1 export columns", () => {
  const jobs = jobsFromCsv(
    "id,title,company,location,employmentType,status,score,source,url\r\n" +
      'old-1,"ML Intern","Fictional Co","Hong Kong",internship,saved,74,Legacy,https://example.test/old-1',
  );

  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].id, "old-1");
  assert.equal(jobs[0].status, "saved");
  assert.equal(jobs[0].score, 74);
});

test("CSV import rejects files that are not Career Radar job snapshots", () => {
  assert.throws(
    () => jobsFromCsv("name,email\nCandidate,candidate@example.test"),
    /CSV must include title and company columns/,
  );
});

test("CSV export neutralizes formulas and import restores the literal text", () => {
  const csv = jobsToCsv([{ id: "1", title: "=1+1", company: "Fictional" }]);
  assert.match(csv, /"'=1\+1"/);
  assert.equal(jobsFromCsv(csv)[0].title, "=1+1");
});

test("an uploaded CSV is read as UTF-8, with or without a byte-order mark, or as GBK", () => {
  const header = "id,title,company,location,employmentType,status,score,source,url\r\n";
  const row =
    'cn-1,"数据分析师","星辉游戏","上海",full_time,saved,80,BOSS直聘,https://example.test/cn-1';
  // GBK bytes of the Chinese characters above, as Excel set to Chinese saves them.
  const GBK = {
    数: "cafd",
    据: "bedd",
    分: "b7d6",
    析: "cef6",
    师: "caa6",
    星: "d0c7",
    辉: "bbd4",
    游: "d3ce",
    戏: "cfb7",
    上: "c9cf",
    海: "baa3",
    直: "d6b1",
    聘: "c6b8",
  };
  const gbk = Buffer.concat(
    [...(header + row)].map((c) =>
      GBK[c] ? Buffer.from(GBK[c], "hex") : Buffer.from(c, "latin1"),
    ),
  );
  const utf8 = Buffer.from(header + row, "utf8");
  for (const [name, bytes] of [
    ["utf-8", utf8],
    ["utf-8 with BOM", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8])],
    ["gbk", gbk],
  ]) {
    const [job] = jobsFromCsv(decodeCsvBytes(bytes));
    assert.equal(job.title, "数据分析师", name);
    assert.equal(job.company, "星辉游戏", name);
    assert.equal(job.location, "上海", name);
    assert.equal(job.source, "BOSS直聘", name);
  }
});

test("GBK that happens to be valid UTF-8, and UTF-8 with a broken byte, are both read right", () => {
  const header = "id,title,company,location,employmentType,status,score,source,url\r\n";
  // 全职 and 实习 in GBK are also valid UTF-8 bytes (they would read as ȫְ and ʵϰ).
  const gbkRow = (type) =>
    Buffer.concat([
      Buffer.from(header + 'en-1,"Data Analyst","Acme Pte Ltd","Singapore",', "latin1"),
      Buffer.from(type, "hex"),
      Buffer.from(",saved,80,Board,https://example.test/en-1", "latin1"),
    ]);
  assert.equal(decodeCsvBytes(gbkRow("c8abd6b0")).includes("全职"), true);
  assert.equal(decodeCsvBytes(gbkRow("cab5cfb0")).includes("实习"), true);
  // Our own export (with a byte-order mark) with one stray byte keeps its Chinese.
  const bom = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from(header + 'cn-1,"数据分析师","星辉游戏","Caf', "utf8"),
    Buffer.from([0xe9]),
    Buffer.from('",full_time,saved,80,Board,https://example.test/cn-1', "utf8"),
  ]);
  const [job] = jobsFromCsv(decodeCsvBytes(bom));
  assert.equal(job.title, "数据分析师");
  // Accented letters in UTF-8 without a mark stay as they are.
  assert.equal(decodeCsvBytes(Buffer.from("Société Générale", "utf8")), "Société Générale");
});
