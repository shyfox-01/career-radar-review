// Resume chunks (A-21): the rule splitter on resumes from several fields and in Chinese, the
// fixed quality check, the local model for line numbers only, long resumes, and two columns.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import PDFDocument from "pdfkit";
import {
  CHUNK_LIMITS,
  chunkQuality,
  chunkResume,
  chunkSummary,
  headingKind,
  modelBlocksAllowed,
  ruleChunks,
} from "../src/apply/resume-chunks.js";
import { pageReadingOrder, readingOrderText, columnSplit } from "../src/resume/layout.js";
import {
  CHEF_RESUME,
  CHINESE_RESUME,
  NURSE_RESUME,
  PLAIN_RESUME,
  STUDENT_RESUME,
  TEACHER_RESUME,
  TWO_COLUMN_ITEMS,
} from "./fixtures/apply/resumes/index.js";

const kinds = (chunks) => chunks.map((c) => c.kind);

test("headings of many fields and of Chinese resumes are known", () => {
  for (const [line, kind] of [
    ["Clinical Experience", "experience"],
    ["KITCHEN EXPERIENCE", "experience"],
    ["Teaching Experience", "experience"],
    ["Placements:", "experience"],
    ["Licences and Certifications", "certifications"],
    ["Portfolio", "portfolio"],
    ["Exhibitions", "portfolio"],
    ["Volunteer", "activities"],
    ["教育背景", "education"],
    ["一、工作经历", "experience"],
    ["实习经历", "experience"],
    ["校园经历", "activities"],
    ["自我评价", "summary"],
    ["专业技能", "skills"],
  ])
    assert.equal(headingKind(line), kind, line);
  assert.equal(headingKind("Registered Nurse (Singapore Nursing Board)"), null);
  assert.equal(headingKind("x".repeat(CHUNK_LIMITS.headingChars + 1)), null);
});

test("the rules split resumes from business, nursing, kitchens, teaching and Chinese ones", async () => {
  const cases = [
    [STUDENT_RESUME, ["contact", "education", "experience", "experience", "skills", "languages"]],
    [
      NURSE_RESUME,
      [
        "contact",
        "summary",
        "experience",
        "experience",
        "education",
        "education",
        "certifications",
        "languages",
      ],
    ],
    [
      CHEF_RESUME,
      ["contact", "summary", "experience", "experience", "certifications", "certifications"],
    ],
    [TEACHER_RESUME, ["contact", "experience", "education", "activities"]],
    [CHINESE_RESUME, ["contact", "education", "experience", "skills", "awards"]],
  ];
  for (const [text, expected] of cases) {
    const result = await chunkResume(text);
    assert.equal(result.method, "rules");
    assert.deepEqual(kinds(result.chunks), expected);
    assert.equal(result.layoutUncertain, false);
    // Every chunk's text is the resume's own lines.
    const lines = text.split("\n");
    for (const c of result.chunks)
      assert.equal(
        c.text,
        lines
          .slice(c.lines[0] - 1, c.lines[1])
          .join("\n")
          .trim(),
      );
  }
  const nurse = (await chunkResume(NURSE_RESUME)).chunks.filter((c) => c.kind === "experience");
  assert.deepEqual(
    nurse.map((c) => [c.entryTitle, c.dates]),
    [
      ["Eastbridge General Hospital", { start: "Aug 2024", end: "Present" }],
      ["Sunrise Nursing Home", { start: "Jun 2021", end: "Dec 2022" }],
    ],
  );
  const chinese = (await chunkResume(CHINESE_RESUME)).chunks.find((c) => c.kind === "education");
  assert.deepEqual(chinese.dates, { start: "2021年9月", end: "2025年6月" });
  assert.deepEqual(chunkSummary([chinese])[0], {
    index: chinese.index,
    kind: "education",
    firstLine: "教育背景",
    lines: chinese.lines,
  });
});

test("the fixed check fails a resume without headings, a job without a date, a huge chunk or headings read out of order", () => {
  assert.deepEqual(chunkQuality(ruleChunks(PLAIN_RESUME)).reasons, [
    "few_sections",
    "low_coverage",
  ]);
  const undated =
    "Name\n\nEducation\nSome School\n\nExperience\nShop Assistant\nServed customers\n\nSkills\nTills";
  assert.ok(chunkQuality(ruleChunks(undated)).reasons.includes("entry_without_date"));
  const long = `Name\n\nSkills\n${"word ".repeat(700)}\n\nEducation\nSchool, 2019 - 2021`;
  assert.ok(chunkQuality(ruleChunks(long)).reasons.includes("chunk_too_long"));
  const interleaved = [
    "Name",
    "Experience",
    "A, 2020 - 2021",
    "Skills",
    "x",
    "Experience",
    "B, 2019 - 2020",
    "Skills",
    "y",
    "Experience",
    "C, 2018 - 2019",
  ].join("\n");
  assert.ok(chunkQuality(ruleChunks(interleaved)).reasons.includes("headings_interleaved"));
});

const lines = PLAIN_RESUME.split("\n");
test("the local model gives line numbers only; its own text is never used", async () => {
  const calls = [];
  const ask = async (input) => {
    calls.push(input);
    return JSON.stringify({
      blocks: [
        { kind: "contact", from: 1, to: 1, text: "Invented Person, PhD" },
        { kind: "experience", from: 2, to: 3 },
        { kind: "education", from: 4, to: 4 },
        { kind: "languages", from: 5, to: 5 },
      ],
    });
  };
  const result = await chunkResume(PLAIN_RESUME, { ask });
  assert.equal(result.method, "model");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, "chunk");
  assert.match(calls[0].prompt, /^L2 I have worked as a bus captain/mu);
  assert.deepEqual(kinds(result.chunks), ["contact", "experience", "education", "languages"]);
  assert.equal(result.chunks[0].text, "Daniel Ong");
  assert.doesNotMatch(JSON.stringify(result), /Invented Person/u);
});

test("line numbers out of range, overlapping, of an unknown kind or covering too little are refused", async () => {
  for (const [blocks, code] of [
    [[{ kind: "other", from: 0, to: 5 }], "out_of_range"],
    [[{ kind: "other", from: 1, to: 9 }], "out_of_range"],
    [
      [
        { kind: "other", from: 1, to: 3 },
        { kind: "skills", from: 3, to: 5 },
      ],
      "overlap",
    ],
    [[{ kind: "hobbies", from: 1, to: 5 }], "unknown_kind"],
    [[{ kind: "other", from: 1, to: 2 }], "low_coverage"],
    [[{ kind: "other", from: "1", to: 5 }], "not_integer"],
  ])
    assert.equal(modelBlocksAllowed({ blocks }, lines).code, code);
  const result = await chunkResume(PLAIN_RESUME, {
    ask: async () => JSON.stringify({ blocks: [{ kind: "other", from: 3, to: 1 }] }),
  });
  assert.equal(result.method, "whole");
  assert.equal(result.layoutUncertain, true);
  assert.equal(result.chunks.length, 1);
  assert.equal(result.chunks[0].text, PLAIN_RESUME);
  // No model at all: the whole resume, flagged.
  assert.equal((await chunkResume(PLAIN_RESUME)).method, "whole");
  const down = await chunkResume(PLAIN_RESUME, {
    ask: async () => {
      throw Object.assign(new Error("off"), { code: "local_model_unavailable" });
    },
  });
  assert.equal(down.method, "whole");
});

test("a resume over 300 lines is never sent: its rule sections are kept", async () => {
  const text = ["Name", "Profile", ...Array.from({ length: 320 }, (_, i) => `line ${i}`)].join(
    "\n",
  );
  let asked = false;
  const result = await chunkResume(text, { ask: async () => ((asked = true), "{}") });
  assert.equal(asked, false);
  assert.equal(result.method, "sections");
  assert.equal(result.layoutUncertain, true);
  assert.ok(result.chunks.length >= 1);
});

test("a two-column page is read left column first, then the right, and then splits cleanly", async () => {
  assert.ok(columnSplit(TWO_COLUMN_ITEMS) > 40 && columnSplit(TWO_COLUMN_ITEMS) < 300);
  const read = pageReadingOrder(TWO_COLUMN_ITEMS);
  assert.equal(read.twoColumn, true);
  const ordered = read.text.split("\n");
  assert.ok(ordered.indexOf("English, Malay") < ordered.indexOf("Experience"));
  const result = await chunkResume(read.text);
  assert.equal(result.method, "rules");
  assert.deepEqual(kinds(result.chunks), [
    "contact",
    "skills",
    "languages",
    "experience",
    "education",
  ]);
  // One column stays as it is.
  const single = { width: 600, items: TWO_COLUMN_ITEMS.items.map((i) => ({ ...i, x: 40 })) };
  assert.equal(pageReadingOrder(single).twoColumn, false);
});

test("the PDF reader (unpdf) gives text positions for a real two-column PDF", async () => {
  const doc = new PDFDocument({ autoFirstPage: true, size: [600, 800], margin: 20 });
  const chunks = [];
  doc.on("data", (c) => chunks.push(c));
  const left = ["Alex Koh", "Skills", "Inventory control", "Languages", "English, Malay"];
  const right = [
    "Experience",
    "Fairprice Group",
    "Store Supervisor, 2020 - Present",
    "Education",
    "Temasek Polytechnic, 2016 - 2019",
  ];
  left.forEach((t, i) => doc.text(t, 40, 40 + i * 20, { lineBreak: false }));
  right.forEach((t, i) => doc.text(t, 320, 40 + i * 20, { lineBreak: false }));
  doc.end();
  await once(doc, "end");
  const read = await readingOrderText(Buffer.concat(chunks));
  assert.equal(read.twoColumn, true);
  const ordered = read.text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  assert.deepEqual(ordered, [...left, ...right]);
  assert.equal(await readingOrderText(Buffer.from("not a pdf")), null);
});
