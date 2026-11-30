import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import JSZip from "jszip";

import {
  CSV_EMPLOYMENT_ALIASES,
  FIT_LABELS,
  JOB_STATUSES,
  JOB_STATUS_ALIASES,
  JOB_STATUS_LABELS,
  JOB_TYPES,
  JOB_TYPE_BY_LABEL,
  JOB_TYPE_LABELS,
  MARKET_LABELS,
  MARKET_SHORT_LABELS,
  UNKNOWN_TYPE_LABEL,
  XLSX_TYPE_ALIASES,
  codeFor,
  labelFor,
} from "../public/job-labels.js";
import { ALLOWED_JOB_STATUSES } from "../src/store/workspace-store.js";
import { jobsToXlsx } from "../src/domain/xlsx.js";
import { readJobsXlsx } from "../src/domain/xlsx-import.js";

const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined);

test("the shared names are pinned, so a rename is a visible decision", () => {
  assert.deepEqual(JOB_STATUS_LABELS, {
    new: "新职位",
    viewed: "已查看",
    saved: "已收藏",
    applied: "已投递",
    interview: "面试中",
    offer: "已获 Offer",
    rejected: "未通过",
  });
  assert.deepEqual(JOB_TYPE_LABELS, { internship: "实习", full_time: "全职", part_time: "兼职" });
  assert.equal(UNKNOWN_TYPE_LABEL, "未标注");
  assert.deepEqual(MARKET_LABELS, { SG: "新加坡", CN: "中国大陆", HK: "中国香港" });
  assert.deepEqual(MARKET_SHORT_LABELS, { SG: "新加坡", CN: "大陆", HK: "香港" });
  assert.deepEqual(FIT_LABELS, { strong: "强匹配", adjacent: "较匹配", broad: "可尝试" });
});

test("status order is the same for labels, the saved workspace and the dropdown", () => {
  assert.deepEqual(Object.keys(JOB_STATUS_LABELS), [...JOB_STATUSES]);
  assert.deepEqual([...ALLOWED_JOB_STATUSES], [...JOB_STATUSES]);
  assert.deepEqual(Object.keys(JOB_TYPE_LABELS), [...JOB_TYPES]);
});

test("every status label and code reads back as its code, lowercased or not", () => {
  for (const [code, label] of Object.entries(JOB_STATUS_LABELS)) {
    for (const value of [code, label, label.toLocaleLowerCase("en")]) {
      assert.equal(codeFor(JOB_STATUS_ALIASES, value), code);
      assert.equal(own(JOB_STATUS_ALIASES, value.toLocaleLowerCase("en")), code);
    }
  }
  assert.equal(codeFor(JOB_STATUS_ALIASES, "Offer"), "offer");
  for (const value of ["constructor", "toString", "__proto__", "", "稍后"])
    assert.equal(codeFor(JOB_STATUS_ALIASES, value), undefined);
});

test("every alias has a lowercase twin, so a lowercase-only lookup finds the same code", () => {
  for (const aliases of [JOB_STATUS_ALIASES, CSV_EMPLOYMENT_ALIASES]) {
    for (const [key, code] of Object.entries(aliases))
      assert.equal(own(aliases, key.toLocaleLowerCase("en")), code, key);
  }
});

test("status labels fit the Excel dropdown list", () => {
  for (const label of Object.values(JOB_STATUS_LABELS)) assert.doesNotMatch(label, /[,"]/u);
  assert.ok(`"${Object.values(JOB_STATUS_LABELS).join(",")}"`.length <= 255);
});

test("the importer reads back every type and market name the export writes", async () => {
  const inferred = (name) =>
    Object.entries(XLSX_TYPE_ALIASES).find(([label]) => name.includes(label))?.[1];
  for (const [code, label] of Object.entries(JOB_TYPE_LABELS)) {
    assert.equal(inferred(`投递清单·${label}`), code);
    assert.equal(inferred(`全部·${label}`), code);
    assert.equal(own(XLSX_TYPE_ALIASES, label), code);
    assert.equal(own(JOB_TYPE_BY_LABEL, label), code);
    assert.equal(labelFor(JOB_TYPE_LABELS, code), label);
  }
  assert.equal(labelFor(JOB_TYPE_LABELS, "constructor"), undefined);

  const markets = Object.keys(MARKET_SHORT_LABELS);
  const jobs = [];
  for (const status of JOB_STATUSES)
    for (const employmentType of [...JOB_TYPES, undefined])
      for (const market of markets) {
        const n = jobs.length + 1;
        jobs.push({
          id: `j${n}`,
          title: `Role ${n}`,
          company: `Co ${n}`,
          url: `https://example.test/jobs/${n}`,
          source: "linkedin",
          status,
          employmentType,
          market,
        });
      }
  const searchPlan = markets.map((market, i) => ({
    id: `t${i}`,
    market,
    sourceId: "linkedin",
    roleTitle: "Analyst",
    employmentType: "internship",
  }));
  const bytes = await jobsToXlsx(
    { jobs, searchPlan, approvedRoles: ["Analyst"] },
    { now: new Date("2026-11-20T00:00:00Z") },
  );
  const workbook = await (await JSZip.loadAsync(bytes)).file("xl/workbook.xml").async("string");
  for (const label of Object.values(JOB_TYPE_LABELS)) assert.ok(workbook.includes(`·${label}`));

  const { records } = await readJobsXlsx(bytes);
  const byId = new Map(records.map((record) => [record.id, record]));
  for (const job of jobs) {
    const record = byId.get(job.id);
    assert.equal(record.status, job.status, job.id);
    assert.equal(record.employmentType, job.employmentType ?? "unknown", job.id);
    assert.equal(record.market, job.market, job.id);
  }
});

test("the page's static names match the shared tables", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const statusButtons = [
    ...html.matchAll(
      /data-status="([a-z_]+)"[^>]*>(?:<span class="glyph[\s\S]*?<\/span>)?([^<]+)</gu,
    ),
  ];
  assert.deepEqual(
    statusButtons.map(([, code, text]) => [code, text]),
    Object.entries(JOB_STATUS_LABELS),
  );
  const typeButtons = [...html.matchAll(/data-type="([a-z_]+)"[^>]*>([^<]+)</gu)].filter(
    ([, code]) => code !== "all",
  );
  assert.deepEqual(
    typeButtons.map(([, code, text]) => [code, text]),
    [...Object.entries(JOB_TYPE_LABELS), ["unknown", UNKNOWN_TYPE_LABEL]],
  );
  const chips = [...html.matchAll(/name="employment" value="([a-z_]+)"[^>]*\/><span>([^<]+)</gu)];
  assert.ok(chips.length > 0);
  for (const [, code, text] of chips) assert.equal(text, JOB_TYPE_LABELS[code]);
});

test("the shared tables load in the browser and in a bare sandbox", () => {
  const source = readFileSync(new URL("../public/job-labels.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /^\s*import\b/mu);
  assert.doesNotMatch(source, /node:|require\(/u);
  const context = vm.createContext({});
  vm.runInContext(
    `${source.replace(/^export /gmu, "")}\nthis.labels = JOB_STATUS_LABELS;`,
    context,
  );
  assert.equal(context.labels.applied, "已投递");
});
