// The memory store's records: who may write which kind, finding records for one question
// (scope, expiry, archive, ranking, limits), use counts, archiving, a replaceable ranker, and
// what an application leaves behind when it ends.
import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore, memoryLine } from "../src/apply/memory/store.js";
import { WRITERS, checkWriter, makeRecord, validateRecord } from "../src/apply/memory/records.js";
import { lexicalRanker } from "../src/apply/memory/rank.js";
import { RESUMES } from "./fixtures/apply/drafts.js";

const AT = "2026-11-22T08:00:00.000Z";

async function opened(now = () => AT) {
  const memory = createMemoryStore({ now });
  await memory.open({ runtime: { bank: RESUMES.student.bank(), choiceMemory: [] } });
  return memory;
}
const note = (id, text, scope = {}) => ({
  id,
  type: "procedure",
  subtype: "site_knowhow",
  content: { text, topic: "note" },
  scope,
});

test("only the person writes facts about them; the agent may not, the program only bookkeeping", async () => {
  const memory = await opened();
  const fact = {
    id: "m_agent_fact",
    type: "fact",
    subtype: "about_you",
    content: { id: "x", value: "made up" },
  };
  await assert.rejects(memory.put(fact, { by: "agent" }), { code: "memory_writer" });
  await assert.rejects(memory.put(fact, { by: "program" }), { code: "memory_writer" });
  await assert.rejects(memory.put({ ...note("m_bad1", "x"), subtype: "nope" }, { by: "program" }), {
    code: "memory_write",
  });
  // The agent keeps its own notes and proposes site know-how.
  await memory.put(
    {
      id: "m_note_1",
      type: "procedure",
      subtype: "agent_note",
      content: { text: "Lever: type the city" },
    },
    { by: "agent" },
  );
  await memory.put(note("m_hint_1", "Workday next button"), { by: "agent" });
  await assert.rejects(
    memory.put(
      {
        id: "m_note_2",
        type: "procedure",
        subtype: "agent_note",
        content: { text: "x".repeat(601) },
      },
      { by: "agent" },
    ),
    { code: "agent_note_long" },
  );
  // The person may write about themselves.
  await memory.put(fact, { by: "person" });
  assert.equal(memory.get("m_agent_fact").content.value, "made up");
  assert.deepEqual(WRITERS["fact/about_you"], ["person"]);
});

test("a status worked out from dates is never saved as an answer", () => {
  const record = makeRecord({
    type: "fact",
    subtype: "about_you",
    content: { id: "s", value: "studying" },
  });
  assert.throws(() => checkWriter("person", null, record), { code: "computed_status" });
  assert.throws(() => validateRecord({ ...record, validUntil: "June" }), /validUntil/u);
});

test("a query keeps records in scope, current, not replaced or put away, ranked and cut", async () => {
  const memory = await opened();
  await memory.put(note("m_raine_1", "Raine asks for the city by typing", { org: "raine" }), {
    by: "program",
  });
  await memory.put(note("m_shop_1", "ShopBack city menu", { org: "shopback" }), { by: "program" });
  await memory.put(note("m_global_1", "city boxes autocomplete everywhere"), { by: "program" });
  await memory.put(
    { ...note("m_old_1", "city old note"), validUntil: "2026-01-31" },
    { by: "program" },
  );
  await memory.put(
    { ...note("m_gone_1", "city archived"), archivedAt: "2026-05-01" },
    { by: "program" },
  );
  await memory.put(
    { ...note("m_repl_1", "city replaced"), supersededBy: "m_global_1" },
    { by: "program" },
  );
  const found = memory.query({
    subtypes: ["site_knowhow"],
    scope: { org: "raine" },
    text: "Which city do you live in? (typing)",
    today: AT,
  });
  assert.deepEqual(
    found.map((r) => r.id),
    ["m_raine_1", "m_global_1"],
  );
  assert.ok(found[0].score > found[1].score);
  assert.match(found[0].line, /^m_raine_1 · site_knowhow · /u);
  assert.deepEqual(
    memory
      .query({
        subtypes: ["site_knowhow"],
        scope: { org: "raine" },
        text: "city",
        includeArchived: true,
        today: AT,
      })
      .map((r) => r.id)
      .sort(),
    ["m_gone_1", "m_global_1", "m_raine_1"].sort(),
  );
  assert.equal(
    memory.query({ subtypes: ["site_knowhow"], text: "city", limit: 1, today: AT }).length,
    1,
  );
  assert.equal(
    memory.query({ subtypes: ["site_knowhow"], text: "city", tokenBudget: 1, today: AT }).length,
    0,
  );
  // Facts about the person are found by their wording and value.
  const school = memory.query({
    subtypes: ["about_you"],
    text: "Which university do you attend?",
    limit: 3,
    today: AT,
  });
  assert.equal(school[0].content.commonId, "school");
  assert.match(memoryLine(school[0]), /来自简历|你确认的/u);
});

test("the ranker can be replaced (the seam for vector search later)", async () => {
  const memory = await opened();
  await memory.put(note("m_a_0001", "alpha"), { by: "program" });
  await memory.put(note("m_b_0001", "beta"), { by: "program" });
  const reversed = { score: (_q, r) => (r.id === "m_b_0001" ? 10 : r.id === "m_a_0001" ? 5 : 0) };
  memory.setRanker(reversed);
  assert.deepEqual(
    memory.query({ subtypes: ["site_knowhow"], text: "alpha", today: AT }).map((r) => r.id),
    ["m_b_0001", "m_a_0001"],
  );
  memory.setRanker(lexicalRanker);
  assert.equal(
    memory.query({ subtypes: ["site_knowhow"], text: "alpha", today: AT })[0].id,
    "m_a_0001",
  );
  assert.throws(() => memory.setRanker({}), /ranker/u);
});

test("use counts rise when a record is written into a page; half a year unused puts it away", async () => {
  let now = AT;
  const memory = await opened(() => now);
  await memory.put(
    { id: "m_form_1", type: "procedure", subtype: "form_memory", content: { fields: [] } },
    { by: "program" },
  );
  await memory.put(note("m_hint_9", "hint"), { by: "program" });
  const fact = memory.all().find((r) => r.subtype === "about_you");
  await memory.touch([fact.content.id], { at: AT });
  assert.deepEqual(memory.get(fact.id).use, { count: 1, lastAt: "2026-11-22" });
  await memory.touch(["m_hint_9"], { at: "2027-04-01T00:00:00.000Z" });
  now = "2027-06-01T00:00:00.000Z";
  assert.equal(await memory.archiveSweep({ today: now }), 1);
  assert.ok(memory.get("m_form_1").archivedAt);
  assert.equal(memory.get("m_hint_9").archivedAt, null);
  // What the person confirmed, and what the older files are rebuilt from, is never put away.
  assert.ok(
    memory
      .all()
      .filter((r) => r.subtype === "about_you")
      .every((r) => !r.archivedAt),
  );
  now = "2030-01-01T00:00:00.000Z";
  await memory.archiveSweep({ today: now });
  assert.ok(
    memory
      .all()
      .filter((r) => r.subtype === "about_you")
      .every((r) => !r.archivedAt),
  );
});

test("an ended application leaves an episode without values, proves site know-how, counts uses", async () => {
  const memory = await opened();
  await memory.put({ ...note("m_hint_x", "Lever city box"), id: "m_hint_x" }, { by: "agent" });
  const fact = memory.all().find((r) => r.content?.commonId === "school");
  const app = {
    id: "default:job1",
    org: "Raine",
    title: "Analyst",
    siteKey: "lever:raine",
    state: "ready_for_approval",
    answers: [
      { question: "School", answer: "Singapore Management University", source: "answer_bank" },
      { question: "Why Raine?", answer: "Because", source: "person" },
    ],
  };
  const episode = await memory.consolidate(app, {
    edited: ["school"],
    provenKnowhow: ["m_hint_x"],
    usedFactIds: [fact.content.id],
  });
  assert.equal(episode.subtype, "application");
  assert.deepEqual(episode.content.asked, [
    { question: "School", source: "answer_bank" },
    { question: "Why Raine?", source: "person" },
  ]);
  assert.doesNotMatch(JSON.stringify(episode), /Singapore Management University|Because/u);
  assert.equal(memory.get("m_hint_x").content.verified, true);
  assert.equal(memory.get(fact.id).use.count, 1);
  // Ending again updates the same episode.
  await memory.consolidate({ ...app, state: "withdrawn" });
  assert.equal(memory.all().filter((r) => r.subtype === "application").length, 1);
});

test("resume chunks replace an earlier resume's chunks, which are put away", async () => {
  const memory = await opened();
  await memory.setResumeChunks({
    resumeSha256: "a".repeat(64),
    chunks: [{ index: 0, kind: "education", text: "SMU" }],
  });
  await memory.setResumeChunks({
    resumeSha256: "b".repeat(64),
    chunks: [{ index: 0, kind: "skills", text: "Excel" }],
  });
  assert.deepEqual(
    memory.resumeChunks().map((c) => c.content.text),
    ["Excel"],
  );
  assert.ok(memory.all().find((r) => r.content?.resumeSha256 === "a".repeat(64)).archivedAt);
  assert.equal(memory.resumeChunks({ resumeSha256: "a".repeat(64) }).length, 0);
});
