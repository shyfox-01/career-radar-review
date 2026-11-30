// A job description as one application's working memory: cut into sections in English and
// Chinese, kept per application, deleted when the application ends.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import {
  MAX_SECTION_CHARS,
  buildJobContext,
  createJobContextStore,
  jobHeadingKind,
  relevantSections,
  splitJobDescription,
} from "../src/apply/job-context.js";
import { temporaryRoot } from "./apply-fixtures.js";

const ENGLISH = `About us
Raine is a merchant bank focused on technology, media and telecom.

What you'll do
Build financial models for live deals.
Prepare client presentations.

Requirements
Pursuing a degree in finance, economics or a related field.
Strong Excel skills.

Benefits
Hybrid working and a learning budget.`;

const CHINESE = `公司介绍
我们是一家连锁护理机构。

岗位职责
负责病房日常护理。

任职要求
持有注册护士执照；能适应轮班。`;

test("sections by heading, in English and Chinese", () => {
  assert.deepEqual(
    splitJobDescription(ENGLISH).map((s) => [s.id, s.kind]),
    [
      ["j_1", "company"],
      ["j_2", "responsibilities"],
      ["j_3", "requirements"],
      ["j_4", "benefits"],
    ],
  );
  assert.deepEqual(
    splitJobDescription(CHINESE).map((s) => s.kind),
    ["company", "responsibilities", "requirements"],
  );
  assert.equal(jobHeadingKind("Who you are:"), "requirements");
  assert.equal(jobHeadingKind("Strong Excel skills."), null);
});

test("without headings each paragraph is 'other'; a long section is cut between sentences", () => {
  const plain = splitJobDescription("We hire nurses.\n\nShifts are rotating.");
  assert.deepEqual(
    plain.map((s) => [s.kind, s.text]),
    [
      ["other", "We hire nurses."],
      ["other", "Shifts are rotating."],
    ],
  );
  const long = splitJobDescription(`Requirements\n${"You know Excel well. ".repeat(200)}`);
  assert.ok(long.length > 1);
  assert.ok(long.every((s) => s.kind === "requirements" && s.text.length <= MAX_SECTION_CHARS));
});

test("taken from the saved job, else from the page; sections that bear on a question", () => {
  const saved = buildJobContext({
    app: { id: "default:1", org: "Raine", title: "Analyst" },
    job: { description: ENGLISH, skills: ["Excel", "Modelling"] },
  });
  assert.equal(saved.takenFrom, "saved_job");
  assert.match(saved.sha256, /^[0-9a-f]{64}$/u);
  const page = buildJobContext({ app: { id: "x" }, job: {}, pageText: "Responsibilities\nCook." });
  assert.equal(page.takenFrom, "page");
  assert.equal(buildJobContext({ app: { id: "y" }, job: {} }), null);
  const why = relevantSections(saved, "Why do you want to join Raine, a merchant bank?");
  assert.equal(why[0].kind, "company");
  assert.deepEqual(relevantSections(saved, "Why Raine?", { kinds: ["requirements"] }), []);
});

test("kept per application in apply/context and deleted at the end", async (t) => {
  const root = await temporaryRoot(t);
  const store = createJobContextStore(root);
  const context = buildJobContext({ app: { id: "default:1" }, job: { description: ENGLISH } });
  await store.save("default:1", context);
  assert.deepEqual(await store.load("default:1"), context);
  assert.equal((await readdir(store.folder)).length, 1);
  await store.remove("default:1");
  assert.equal(await store.load("default:1"), null);
  assert.equal((await readdir(store.folder)).length, 0);
  const memory = createJobContextStore();
  await memory.save("a", context);
  assert.deepEqual(await memory.load("a"), context);
  await memory.remove("a");
  assert.equal(await memory.load("a"), null);
});
