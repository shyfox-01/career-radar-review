import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/screening.js";
import { matchingReadback, recognizedFields } from "../src/applications/fields.js";
import { fixtureHtml } from "../src/applications/fixtures.js";
import { createApplicationStore, reviewToken, unanswered } from "../src/applications/store.js";

const snapshot = [
  { key: "f1", question: "Full name", type: "text", required: true, maxLength: 60 },
  { key: "f2", question: "Describe your experience with SQL", type: "textarea", required: true },
  { key: "f3", question: "I agree to the privacy policy", type: "checkbox", required: true },
  { key: "f4", question: "Gender (voluntary)", type: "select", options: ["Prefer not to say"] },
  { key: "f5", question: "Upload résumé", type: "file", required: true },
];
const form = (obj) => new URLSearchParams(obj);
const workflowResult = (inputs, picks) => ({
  ...inputs,
  selections_json: JSON.stringify({ picks }),
});

test("recognition protects declarations, consent, voluntary disclosures and credentials", () => {
  const fields = recognizedFields(snapshot);
  assert.deepEqual(
    fields.slice(0, 4).map(({ kind }) => kind),
    ["fact", "open", "consent", "voluntary"],
  );
  assert.throws(
    () => recognizedFields([{ key: "f1", question: "Password", type: "password" }]),
    /Credentials/u,
  );
  const html = fixtureHtml("analyst");
  assert.match(html, /form-action 'none'/u);
  assert.match(html, /type="submit" disabled/u);
  assert.throws(() => fixtureHtml("https://example.test"), /不存在/u);
});

test("only professionally relevant questions and synthetic fact IDs travel to Dify", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  const store = createApplicationStore(db, "scope");
  const current = store.create("analyst", snapshot);
  const drafted = await store.draft("analyst", current.revision, async (input) => {
    assert.deepEqual(JSON.parse(input.questions_json), [
      { id: "f2", question: snapshot[1].question },
    ]);
    assert.doesNotMatch(input.facts_json, /Example Applicant|@example\.test/u);
    return workflowResult(input, [{ id: "f2", facts: ["sql"] }]);
  });
  assert.equal(drafted.drafts.f1.text, "Example Applicant");
  assert.match(drafted.drafts.f2.text, /coursework project/u);
  assert.deepEqual(Object.keys(drafted.drafts), ["f1", "f2"]);
  assert.equal(unanswered(drafted).length, 5, "drafts are not filled answers");
  assert.throws(
    () => store.confirm("analyst", drafted.revision, reviewToken(drafted), "yes"),
    /待|处理/u,
  );
  assert.throws(
    () => store.save("analyst", drafted.revision, form({ "action-f3": "draft" })),
    /核对/u,
  );
  const saved = store.save(
    "analyst",
    drafted.revision,
    form({
      "action-f1": "draft",
      "action-f2": "draft",
      "action-f3": "answer",
      "value-f3": "是",
      "action-f4": "skip",
      "action-f5": "answer",
      "value-f5": "模拟简历 A",
    }),
  );
  const stale = reviewToken(saved);
  const revised = store.save(
    "analyst",
    saved.revision,
    form({ "action-f5": "answer", "value-f5": "模拟简历 B" }),
  );
  assert.throws(() => store.confirm("analyst", saved.revision, stale, "yes"), /已更新/u);
  assert.throws(() => store.confirm("analyst", revised.revision, stale, "yes"), /审阅/u);
  assert.throws(
    () => store.confirm("analyst", revised.revision, reviewToken(revised), null),
    /审阅/u,
  );
  const second = store.create("research", snapshot);
  assert.throws(
    () => store.confirm("research", second.revision, reviewToken(revised), "yes"),
    /审阅/u,
  );
  const approved = store.confirm("analyst", revised.revision, reviewToken(revised), "yes");
  assert.ok(approved.confirmed);
  assert.equal(store.get("research").confirmed, null);
  assert.throws(
    () => store.confirm("analyst", revised.revision, reviewToken(revised), "yes"),
    /已更新/u,
  );
  assert.equal(store.reopen("analyst", approved.revision).confirmed, null);
});

test("invalid model evidence leaves the question open and late drafts cannot overwrite edits", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  const store = createApplicationStore(db, "scope");
  const current = store.create("analyst", snapshot);
  const failed = await store.draft("analyst", current.revision, async (inputs) =>
    workflowResult(inputs, [{ id: "f2", facts: ["invented"] }]),
  );
  assert.equal(failed.draftRun, "workflow_failed");
  assert.equal(failed.drafts.f2, undefined);
  assert.equal(failed.drafts.f1.text, "Example Applicant");
  let finish;
  const request = store.draft(
    "analyst",
    failed.revision,
    async (inputs) =>
      new Promise((resolve) => {
        finish = () => resolve(workflowResult(inputs, [{ id: "f2", facts: ["sql"] }]));
      }),
  );
  store.save(
    "analyst",
    failed.revision,
    form({ "action-f2": "answer", "value-f2": "My manually checked answer" }),
  );
  finish();
  await assert.rejects(request, /已更新/u);
  assert.equal(store.get("analyst").answers.f2.value, "My manually checked answer");
});

test("generic optional remarks are left for the user instead of being sent to Dify", async (t) => {
  const db = createStore(":memory:");
  t.after(() => db.close());
  const store = createApplicationStore(db, "scope");
  const current = store.create("research", [
    { key: "f1", question: "描述你的数据研究经历", type: "textarea" },
    { key: "f2", question: "其他说明", type: "textarea" },
  ]);
  const drafted = await store.draft("research", current.revision, async (input) => {
    assert.deepEqual(JSON.parse(input.questions_json), [
      { id: "f1", question: "描述你的数据研究经历" },
    ]);
    return workflowResult(input, [{ id: "f1", facts: ["python"] }]);
  });
  assert.match(drafted.drafts.f1.text, /Python/u);
  assert.equal(drafted.drafts.f2, undefined);
});

test("the form readback rejects changed questions or mismatched answers", () => {
  const short = snapshot.slice(0, 1);
  const application = {
    fields: recognizedFields(short),
    answers: { f1: { mode: "human", value: "Example Applicant" } },
  };
  assert.equal(
    matchingReadback(application, [{ ...short[0], preview: "Example Applicant" }]),
    true,
  );
  assert.equal(matchingReadback(application, [{ ...short[0], preview: "Other" }]), false);
  assert.equal(
    matchingReadback(application, [
      { ...short[0], question: "Email", preview: "Example Applicant" },
    ]),
    false,
  );
});
