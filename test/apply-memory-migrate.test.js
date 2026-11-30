// Moving the answer bank, question types and confirmed choices into the memory store: nothing
// lost (the old objects come back exactly), batch-1 changes give the same result through the
// adapters, a second run changes nothing, and a broken or newer file is never overwritten.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { emptyAnswerBank, putFact, putReference, markFactUsed } from "../src/apply/answer-bank.js";
import {
  confirmTemplate,
  confirmType,
  addCatalogWording,
  emptyQuestionTypes,
  createQuestionTypes,
} from "../src/apply/question-types.js";
import { rememberChoice } from "../src/apply/choices.js";
import { createMemoryStore } from "../src/apply/memory/store.js";
import { migrate } from "../src/apply/memory/migrate.js";
import { buildView } from "../src/apply/memory/views.js";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { createApplyStore } from "../src/apply/storage.js";
import { AT, bankWith, temporaryRoot } from "./apply-fixtures.js";
import { RESUMES } from "./fixtures/apply/drafts.js";

const views = (doc) => ({
  bank: buildView("bank", doc.records, doc.meta.layout.bank),
  types: buildView("types", doc.records, doc.meta.layout.types),
  choices: buildView("choices", doc.records, doc.meta.layout.choices),
});

// A seeded random answer bank: many facts of several kinds, references, odd extra keys.
function randomSample(seed = 7) {
  let x = seed;
  const rand = () => (x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const pick = (list) => list[Math.floor(rand() * list.length)];
  let bank = emptyAnswerBank();
  for (let i = 0; i < 120; i++)
    bank = putFact(
      bank,
      {
        id: `f${i}`,
        commonId: pick(["school", "major", "city", "skills", null]),
        kind: "fact",
        valueType: i % 2 ? "list" : "text",
        value: i % 2 ? [`a${i}`, `b${i}`] : `value ${i} ${rand()}`,
        scope: "global",
        phrasings: [`Question number ${i}?`],
        sectionCategory: pick(["applicant", "education", "employment"]),
        repeatIndex: pick([null, 0, 1]),
      },
      { at: AT },
    );
  for (let i = 0; i < 30; i++)
    bank = putReference(bank, {
      org: pick(["Raine", "ShopBack", "Acme Bank"]),
      text: `Why us ${i}?`,
      kind: "open",
      value: `answer ${i}`,
      at: AT,
      applicationId: `app${i}`,
    });
  bank.resumeReview = { id: "resume_review:x", rows: [{ key: "k", value: 1 }], suspended: [] };
  bank.someFutureKey = { nested: [1, 2, { three: 3 }] };
  let types = emptyQuestionTypes();
  types = confirmType(
    types,
    { about: "Speaks Mandarin", form: "yes_no" },
    { at: AT, question: "Do you speak Mandarin?" },
  ).data;
  types = addCatalogWording(types, "employer", "Which company do you work for now?", { at: AT });
  types = confirmTemplate(types, {
    typeId: "school",
    answer: "Singapore Management University",
    at: AT,
    bank: RESUMES.student.bank(),
  });
  types.extraTop = "kept";
  let choices = [];
  for (let i = 0; i < 40; i++)
    choices = rememberChoice(
      choices,
      {
        kind: "field",
        place: `site${i % 5}`,
        step: "Apply",
        question: `Q${i}`,
        type: "text",
        answer: `commonId${i}`,
      },
      AT,
    );
  return { bank, types, choices };
}

const SAMPLES = [
  { name: "empty", bank: emptyAnswerBank(), types: emptyQuestionTypes(), choices: [] },
  { name: "one fact", bank: bankWith(), types: emptyQuestionTypes(), choices: undefined },
  { name: "student", bank: RESUMES.student.bank(), types: emptyQuestionTypes(), choices: [] },
  {
    name: "nurse",
    bank: RESUMES.nurse.bank(),
    types: [{ id: "custom:old", about: "Old bare list" }],
    choices: [],
  },
  // Facts with the same id twice, a fact without an id, and a bank missing "references".
  {
    name: "odd",
    bank: { version: 1, facts: [{ id: "a", value: 1 }, { id: "a", value: 2 }, { value: 3 }] },
    types: { version: 1, types: [], wordings: [], templates: [] },
    choices: [
      { key: "k", kind: "entry", answer: "Apply", at: AT },
      { key: "k", kind: "entry", answer: "Apply", at: AT },
    ],
  },
  { name: "random", ...randomSample() },
];

for (const sample of SAMPLES)
  test(`migration gives back the ${sample.name} answer bank, types and choices exactly`, () => {
    const doc = migrate({
      runtime: { bank: sample.bank, choiceMemory: sample.choices },
      types: sample.types,
      at: AT,
    });
    const got = views(doc);
    assert.deepEqual(got.bank, sample.bank);
    assert.deepEqual(got.types, sample.types);
    assert.deepEqual(got.choices, sample.choices);
    // The same input twice: the same records, ids and all.
    assert.deepEqual(
      migrate({
        runtime: { bank: sample.bank, choiceMemory: sample.choices },
        types: sample.types,
        at: AT,
      }),
      doc,
    );
    // The mirror written from the views reads back the same.
    assert.equal(JSON.stringify(got.bank), JSON.stringify(sample.bank));
  });

test("batch-1 changes through the adapters equal the same changes made on the old objects", async () => {
  const { bank, types, choices } = randomSample(11);
  const memory = createMemoryStore({ ownTypes: true });
  await memory.open({ runtime: { bank, choiceMemory: choices } });
  // put the types in through the types store, as question-types.js does
  const typeStore = memory.typesStore();
  await typeStore.update(() => structuredClone(types));

  let direct = putFact(
    bank,
    {
      id: "new",
      kind: "fact",
      valueType: "text",
      value: "Tamil",
      scope: "global",
      phrasings: ["Mother tongue"],
    },
    { at: AT },
  );
  direct = putFact(
    direct,
    {
      id: "f4",
      kind: "fact",
      valueType: "text",
      value: "changed",
      scope: "global",
      phrasings: ["Question number 4?"],
    },
    { at: "2026-02-01T00:00:00.000Z" },
  );
  direct = putReference(direct, {
    org: "Raine",
    text: "Why Raine?",
    kind: "open",
    value: "x",
    at: AT,
    applicationId: "a",
  });
  direct = { ...direct, facts: direct.facts.filter((f) => f.id !== "f10") };
  await memory.syncBank(direct, { by: "person" });
  assert.deepEqual(memory.bankView(), direct);

  // The program marks a use: allowed, the value unchanged.
  const used = markFactUsed(direct, "f5", { value: null, org: "Raine", type: null, at: AT });
  await memory.syncBank(used, { by: "program" });
  assert.deepEqual(memory.bankView(), used);

  const directTypes = confirmTemplate(types, {
    typeId: "major",
    answer: "Finance",
    at: AT,
    bank: used,
  });
  await typeStore.update(() => structuredClone(directTypes));
  assert.deepEqual(memory.typesView(), directTypes);

  const directChoices = rememberChoice(
    choices,
    { kind: "entry", place: "x", step: "s", answer: "Apply now" },
    AT,
  );
  await memory.syncChoices(directChoices);
  assert.deepEqual(memory.choicesView(), directChoices);
  // An edited fact keeps its record id and gains a revision.
  const record = memory.all().find((r) => r.content?.id === "f4");
  assert.equal(record.rev, 2);
  assert.equal(record.history.at(-1).change, "edited");
});

test("the program may not change or add what the person confirmed; the person may", async () => {
  const memory = createMemoryStore();
  const bank = RESUMES.student.bank();
  await memory.open({ runtime: { bank } });
  const changed = structuredClone(bank);
  changed.facts[0].value = "Someone else";
  await assert.rejects(memory.syncBank(changed, { by: "program" }), { code: "memory_writer" });
  assert.throws(() => memory.checkBank(changed, { by: "program" }), { code: "memory_writer" });
  const added = putFact(
    bank,
    { id: "x", kind: "fact", valueType: "text", value: "v", scope: "global", phrasings: ["Q?"] },
    { at: AT },
  );
  await assert.rejects(memory.syncBank(added, { by: "program" }), { code: "memory_writer" });
  assert.deepEqual(memory.bankView(), bank);
  // A confirmation put on hold (a new resume waiting for review) is the program's to make.
  const held = structuredClone(bank);
  held.facts[0].confirmedAt = null;
  await memory.syncBank(held, { by: "program" });
  const restored = structuredClone(bank);
  await memory.syncBank(restored, { by: "program" });
  await memory.syncBank(changed, { by: "person" });
  assert.deepEqual(memory.bankView(), changed);
});

test("first use backs the old parts up, writes memory.json, and a restart reads it unchanged", async (t) => {
  const root = await temporaryRoot(t);
  const bank = RESUMES.nurse.bank();
  const choices = rememberChoice([], { kind: "entry", place: "p", step: "s", answer: "Apply" }, AT);
  let types = emptyQuestionTypes();
  types = confirmTemplate(types, { typeId: "school", answer: "Nanyang Polytechnic", at: AT, bank });
  await writeFile(path.join(root, "question-types.json"), JSON.stringify(types));
  const runtime = {
    bank,
    choiceMemory: choices,
    sites: { "lever:raine": { accountCreated: true, platform: "lever" } },
    loginHosts: { "lever:raine": ["login.example.com"] },
  };
  const memory = createMemoryStore({ dataRoot: root, now: () => AT });
  assert.equal((await memory.open({ runtime })).status, "migrated");
  const files = await readdir(root);
  const backup = files.find((f) => f.startsWith("memory-migration-backup-"));
  assert.ok(backup, "a backup file is written");
  const saved = JSON.parse(await readFile(path.join(root, backup), "utf8"));
  assert.deepEqual(saved.runtime.bank, bank);
  assert.deepEqual(saved.questionTypes, types);
  assert.deepEqual(saved.runtime.loginHosts, runtime.loginHosts);
  assert.ok(files.includes("memory.json"));
  // The account and the sign-in hosts become records too (no password anywhere).
  const kinds = memory.all().map((r) => `${r.type}/${r.subtype}`);
  assert.ok(kinds.includes("procedure/account"));
  assert.ok(kinds.includes("procedure/site_knowhow"));
  assert.doesNotMatch(await readFile(path.join(root, "memory.json"), "utf8"), /password/iu);

  const again = createMemoryStore({ dataRoot: root, now: () => "2026-03-01T00:00:00.000Z" });
  assert.equal((await again.open({ runtime })).status, "open");
  assert.deepEqual(again.bankView(), bank);
  assert.deepEqual(again.typesView(), types);
  assert.deepEqual(again.choicesView(), choices);
  assert.equal(
    (await readdir(root)).filter((f) => f.startsWith("memory-migration-backup-")).length,
    1,
  );
});

test("a mirror an older version changed is taken back in, keeping record ids", async (t) => {
  const root = await temporaryRoot(t);
  const bank = RESUMES.student.bank();
  const first = createMemoryStore({ dataRoot: root, now: () => AT });
  await first.open({ runtime: { bank } });
  const before = first.all().find((r) => r.content?.id === bank.facts[0].id);
  // The older version edits the answer bank in runtime.json.
  const older = structuredClone(bank);
  older.facts[0].value = "Lim J. H.";
  const next = createMemoryStore({ dataRoot: root, now: () => AT });
  assert.equal((await next.open({ runtime: { bank: older } })).status, "retaken");
  assert.deepEqual(next.bankView(), older);
  assert.equal(next.all().find((r) => r.content?.id === bank.facts[0].id).id, before.id);
});

test("a memory file from a newer version is left alone; a broken one is set aside and rebuilt", async (t) => {
  const root = await temporaryRoot(t);
  const bank = RESUMES.student.bank();
  const newer = JSON.stringify({ version: 99, records: [], meta: {} });
  await writeFile(path.join(root, "memory.json"), newer);
  const memory = createMemoryStore({ dataRoot: root });
  const opened = await memory.open({ runtime: { bank } });
  assert.equal(opened.status, "newer");
  assert.match(opened.notice.message, /更新的版本/u);
  // Batch-1 code keeps working on runtime.json's data; the file is never written.
  assert.deepEqual(memory.bankView(), bank);
  await memory.syncBank(
    putFact(
      bank,
      { id: "n", kind: "fact", valueType: "text", value: "v", scope: "global", phrasings: ["Q?"] },
      { at: AT },
    ),
    { by: "person" },
  );
  assert.equal(await readFile(path.join(root, "memory.json"), "utf8"), newer);

  const broken = path.join(root, "b");
  await mkdir(broken);
  await writeFile(path.join(broken, "memory.json"), "{ not json");
  const rebuilt = createMemoryStore({ dataRoot: broken, now: () => AT });
  const result = await rebuilt.open({ runtime: { bank } });
  assert.equal(result.status, "rebuilt");
  assert.deepEqual(rebuilt.bankView(), bank);
  const files = await readdir(broken);
  assert.ok(
    files.some((f) => f.startsWith("memory.broken-")),
    "the broken file is kept",
  );
});

test("the runner works through the memory store and keeps runtime.json and question-types.json as mirrors", async (t) => {
  const root = await temporaryRoot(t);
  const repository = createApplyStore(root, "runtime.json", initialApplyState());
  await repository.update(() => ({ ...initialApplyState(), bank: RESUMES.student.bank() }));
  const memory = createMemoryStore({ dataRoot: root, now: () => AT });
  const runner = createApplyRunner({
    repository,
    memory,
    questionTypes: createQuestionTypes(root, { memory }),
    driverFactory: async () => {
      throw new Error("no windows in this test");
    },
    hashResume: async () => "e".repeat(64),
    now: () => AT,
  });
  const bank = await runner.getAnswerBank();
  assert.equal(bank.facts.length, RESUMES.student.bank().facts.length);
  await runner.putAnswerBank([
    {
      id: "user:pref",
      kind: "fact",
      valueType: "text",
      value: "JH",
      scope: "global",
      phrasings: ["Preferred name"],
    },
  ]);
  const runtime = JSON.parse(await readFile(path.join(root, "runtime.json"), "utf8"));
  assert.ok(
    runtime.bank.facts.some((f) => f.id === "user:pref"),
    "runtime.json mirrors the change",
  );
  const reopened = createMemoryStore({ dataRoot: root });
  await reopened.open({ runtime });
  assert.deepEqual(reopened.bankView(), runtime.bank);
  const record = reopened.all().find((r) => r.content?.id === "user:pref");
  assert.equal(record.history[0].by, "person");
  await runner.shutdown();

  // Types confirmed through the memory store reach question-types.json too.
  const types = createQuestionTypes(root, { memory });
  await types.confirmTemplate({ typeId: "school", answer: "SMU", at: AT, bank: runtime.bank });
  const file = JSON.parse(await readFile(path.join(root, "question-types.json"), "utf8"));
  assert.equal(file.templates[0].answer, "SMU");
  assert.equal(memory.typesView().templates[0].answer, "SMU");
});
