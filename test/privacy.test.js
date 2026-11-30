import test from "node:test";
import assert from "node:assert/strict";

import { redactResume } from "../src/domain/privacy.js";

test("redactResume removes common contact fields while preserving skills", () => {
  const input = [
    "Avery Tan",
    "avery.tan@example.com | +65 9123 4567",
    "linkedin.com/in/avery-tan github.com/averytan",
    "18 Example Road, Singapore 123456",
    "Python, SQL, PyTorch, product analytics",
  ].join("\n");

  const result = redactResume(input);

  assert.equal(result.text.includes("avery.tan@example.com"), false);
  assert.equal(result.text.includes("9123 4567"), false);
  assert.equal(result.text.includes("linkedin.com/in/avery-tan"), false);
  assert.equal(result.text.includes("18 Example Road"), false);
  assert.ok(result.text.includes("Python, SQL, PyTorch, product analytics"));
  assert.deepEqual(result.findings.map((finding) => finding.type).sort(), [
    "address",
    "email",
    "phone",
    "profile_url",
    "profile_url",
  ]);
});

test("redactResume keeps study and work dates and finds Chinese street addresses", () => {
  const input = [
    "Data Analyst Intern, Example Retail 2021-2023",
    "BSc Data Science 2019.09-2023.06",
    "2022.07-2022.09 数据分析实习",
    "Student ID 20210123456",
    "上海市中山路100号",
    "北京市朝阳区建国路88号院",
    "负责3个渠道的数据看板",
  ].join("\n");
  const lines = redactResume(input).text.split("\n");
  assert.equal(lines[0], "Data Analyst Intern, Example Retail 2021-2023");
  assert.equal(lines[1], "BSc Data Science 2019.09-2023.06");
  assert.equal(lines[2], "2022.07-2022.09 数据分析实习");
  assert.equal(lines[3], "Student ID [REDACTED PHONE]");
  assert.equal(lines[4], "[REDACTED ADDRESS]");
  assert.equal(lines[5], "[REDACTED ADDRESS]");
  assert.equal(lines[6], "负责3个渠道的数据看板");
});

test("redactResume rejects non-text input", () => {
  assert.throws(() => redactResume(null), /Resume text must be a string/);
});
