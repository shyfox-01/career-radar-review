import test from "node:test";
import assert from "node:assert/strict";
import { classifyJobType } from "../src/sources/adapters/job-type.js";

test("explicit title types precede labels, while ambiguous titles defer to labels", () => {
  const cases = [
    ["Data Analyst Intern", "Full time", "internship"],
    ["Part-Time Internship", "", "internship"],
    ["数据分析实习生", "", "internship"],
    ["數據分析實習生", "", "internship"],
    ["Assistant - Part-Time", "Full time", "part_time"],
    ["Assistant (part time)", "", "part_time"],
    ["兼职助理", "", "part_time"],
    ["兼職助理", "", "part_time"],
    ["Assistant - Full-Time", "Part-time", "full_time"],
    ["Assistant (full time)", "", "full_time"],
    ["全职助理", "", "full_time"],
    ["全職助理", "", "full_time"],
    ["Dental Assistant - (Full Time/Part Time)", "", "unknown"],
    ["Dental Assistant - (Full Time/Part Time)", "Part-time", "part_time"],
    ["Dental Assistant - (Full Time/Part Time)", "Full-time", "full_time"],
    ["全职/兼职助理", "Internship", "internship"],
    ["全職/兼職助理", "", "unknown"],
    ["Assistant", "Full time / Part time", "part_time"],
    ["Assistant", "Internship / Full time", "internship"],
    ["International Assistant", "", "unknown"],
  ];
  for (const [title, labels, expected] of cases) {
    assert.equal(classifyJobType(title, labels), expected, `${title} / ${labels}`);
  }
});
test("listing evidence, not the requested search type, determines internship classification", () => {
  assert.equal(classifyJobType("Data Analyst"), "unknown");
  assert.equal(classifyJobType("International Analyst"), "unknown");
  assert.equal(classifyJobType("Data Analyst Intern"), "internship");
  assert.equal(classifyJobType("数据分析实习生"), "internship");
  assert.equal(classifyJobType("Analyst", "Full time"), "full_time");
  assert.equal(classifyJobType("Analyst", "Part-time"), "part_time");
});
