// Statuses that change with time are worked out on the day, never stored (B-5).
import test from "node:test";
import assert from "node:assert/strict";
import {
  recordStatus as timeStatus,
  statusOn,
  validOn,
  studyingUntil,
  endOfPeriod,
  computedStatusValue,
} from "../src/apply/memory/time.js";
import { recordStatus } from "../src/apply/retrieve.js";

// Raine's way of writing an ongoing degree: "Graduation: Dec 2027".
const raine = [
  { id: "s", commonId: "school", value: "SMU", sectionCategory: "education", repeatIndex: 0 },
  {
    id: "g",
    commonId: "graduation",
    value: "2027-12",
    sectionCategory: "education",
    repeatIndex: 0,
  },
  { id: "e", commonId: "employer", value: "Cafe", sectionCategory: "employment", repeatIndex: 0 },
  {
    id: "x",
    commonId: "employment_end",
    value: "2026-12",
    sectionCategory: "employment",
    repeatIndex: 0,
  },
];

test("retrieve.js uses the memory layer's status function", () => {
  assert.equal(recordStatus, timeStatus);
});

test("studying now on 2026-11-22, graduated by January 2028; a job ending later is current", () => {
  assert.equal(statusOn(raine, "2026-11-22").get("s").status, "studying");
  assert.equal(statusOn(raine, "2028-01-15").get("s").status, "completed");
  assert.equal(statusOn(raine, "2026-11-22").get("e").status, "current");
  assert.equal(statusOn(raine, "2027-01-02").get("e").status, "ended");
});

test("an answer about studying now holds until the expected graduation, then stops", () => {
  const until = studyingUntil(raine, "2026-11-22");
  assert.equal(until, "2027-12-31");
  const record = { validUntil: until };
  assert.equal(validOn(record, "2027-12-31"), true);
  assert.equal(validOn(record, "2028-01-01"), false);
  assert.equal(validOn({ validFrom: "2027-01-01" }, "2026-12-31"), false);
  assert.equal(studyingUntil(raine, "2028-02-01"), null);
  assert.equal(endOfPeriod("2028-02"), "2028-02-29");
  assert.equal(endOfPeriod("2027"), "2027-12-31");
});

test("worked-out statuses are recognised so they are never stored as values", () => {
  for (const value of ["studying", "Current", "no_end", "completed"])
    assert.equal(computedStatusValue(value), true);
  assert.equal(computedStatusValue("Yes"), false);
  assert.equal(computedStatusValue(true), false);
});
