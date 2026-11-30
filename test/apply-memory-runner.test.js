// The memory layer through the runner, with a stand-in for the local model: an application's
// end (episode written, job description deleted, uses counted, form memory kept), form memory
// filling only after its preview is confirmed, the confirmed resume in chunks, and drafts that
// cite the resume's own lines and this job's sections when the saved answers say nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { createModelChooser } from "../src/apply/choices.js";
import { createDraftModel, sourceDraftAllowed } from "../src/apply/drafts.js";
import { createMemoryQuestionTypes } from "../src/apply/question-types.js";
import { createMemoryStore } from "../src/apply/memory/store.js";
import { createJobContextStore } from "../src/apply/job-context.js";
import { chunkResume } from "../src/apply/resume-chunks.js";
import { formFieldSignature, formKeyOf, formMemoryId } from "../src/apply/form-memory.js";
import { sourceLines } from "../src/apply/retrieve.js";
import { resumeFingerprint } from "../src/apply/resume-seed.js";
import { DRAFT_TODAY, RESUMES } from "./fixtures/apply/drafts.js";
import { STUDENT_RESUME } from "./fixtures/apply/resumes/index.js";

const HASH = "e".repeat(64);
const JD = `About us
Raine is a merchant bank.

What you'll do
Build financial models for live deals.

Requirements
Pursuing a degree in finance.`;
const at = (key, question, extra = {}) => ({
  key,
  locator: { key },
  question,
  type: "text",
  options: [],
  value: "",
  required: true,
  ...extra,
});
const FORMS = {
  raine: [at("name", "Full name")],
  idcard: [at("name", "Full name"), at("id", "Name exactly as on your identity card")],
  deals: [at("deals", "What kind of deals have you worked on?")],
};

function localModel() {
  const calls = [];
  const ask = async (input) => {
    calls.push(input);
    const { kind, prompt } = input;
    if (kind === "field") return '{"item":"none"}';
    if (kind === "identify")
      return JSON.stringify({
        about: "Deals worked on",
        about_zh: "做过的交易",
        form: "short_text",
        item: "new",
      });
    if (kind === "draft") {
      // From saved facts: nothing. From resume lines: the line about deals.
      const ref = prompt.match(/^(r\d+)\. .*mid-market deals/mu)?.[1];
      return JSON.stringify(
        ref ? { answer: "Mid-market deals", basis: [ref] } : { answer: "", basis: [] },
      );
    }
    return "{}";
  };
  return { ask, calls };
}

function harness({ model = localModel(), bank = RESUMES.student.bank() } = {}) {
  let saved = initialApplyState();
  saved.bank = bank;
  const memory = createMemoryStore({ now: () => DRAFT_TODAY });
  const contexts = createJobContextStore();
  const workspace = { resume: { sha256: HASH, redactedPreview: STUDENT_RESUME }, preferences: {} };
  const runner = createApplyRunner({
    repository: {
      load: async () => structuredClone(saved),
      update: async (fn) => {
        saved = await fn(saved);
      },
    },
    memory,
    jobContexts: contexts,
    resumeChunker: async ({ workspace: w }) => chunkResume(w.resume.redactedPreview),
    driverFactory: async (app) => {
      const tenant = new URL(app.entryUrl).pathname.split("/")[1];
      const fields = structuredClone(FORMS[tenant]);
      let closed = false;
      return {
        isClosed: () => closed,
        load: async () => {},
        read: async () => ({
          url: app.entryUrl,
          title: "Analyst",
          platform: "lever",
          supported: true,
          step: "Application",
          blockers: {},
          errors: [],
          entries: [],
          fields: structuredClone(fields),
          navigation: { submit: { buttons: [{ text: "Submit application" }], ambiguous: false } },
        }),
        fill: async (plan) =>
          plan.map((p) => {
            fields.find((f) => f.key === p.locator.key).value = p.checked ?? p.option ?? p.value;
            return { ok: true };
          }),
        click: async () => ({ ok: true }),
        show: async () => {},
        hide: async () => {},
        close: async () => {
          closed = true;
        },
        currentUrl: async () => app.entryUrl,
      };
    },
    hashResume: async () => HASH,
    getWorkspace: async () => structuredClone(workspace),
    now: () => DRAFT_TODAY,
    chooser: createModelChooser({ ask: model.ask, identity: async () => "ollama:test" }),
    drafter: createDraftModel({ ask: model.ask, timeoutMs: 5000 }),
    questionTypes: createMemoryQuestionTypes(),
  });
  return {
    runner,
    memory,
    contexts,
    model,
    workspace,
    saved: () => saved,
    app: (id) => saved.applications.find((a) => a.id === id),
    async start() {
      await runner.setResume({ path: "C:/resumes/synthetic.pdf", filename: "synthetic.pdf" });
    },
    async queue(id, tenant, job = null) {
      await runner.queue([
        {
          id,
          org: "Raine",
          entryUrl: `https://jobs.lever.co/${tenant}/1/apply`,
          ...(job ? { job } : {}),
        },
      ]);
      await runner.run();
      await runner.waitIdle();
    },
    async cards() {
      await runner.state();
      await runner.waitDrafts();
      return (await runner.state()).todo;
    },
  };
}

test("an application's end leaves an episode, counts uses, keeps form memory and deletes its job description", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  await h.start();
  await h.runner.queue([
    {
      id: "a1",
      org: "Raine",
      entryUrl: "https://jobs.lever.co/raine/1/apply",
      job: { description: JD },
    },
  ]);
  assert.equal((await h.contexts.load("a1")).sections.length, 3);
  // The description is working memory only: never in the saved application.
  assert.doesNotMatch(JSON.stringify(h.saved()), /merchant bank/u);
  await h.runner.run();
  await h.runner.waitIdle();
  assert.equal(h.app("a1").state, "ready_for_approval");
  assert.equal(await h.contexts.load("a1"), null);
  const episode = h.memory
    .all()
    .find((r) => r.subtype === "application" && r.content.applicationId === "a1");
  assert.deepEqual(episode.content.asked, [{ question: "Full name", source: "resume" }]);
  assert.doesNotMatch(JSON.stringify(episode), /Lim Jia Hui/u);
  const name = h.memory
    .all()
    .find((r) => r.subtype === "about_you" && r.content.commonId === "full_name");
  assert.equal(name.use.count, 1);
  const form = h.memory.all().find((r) => r.subtype === "form_memory");
  assert.equal(form.content.siteKey, h.app("a1").siteKey);
  assert.deepEqual(
    form.content.fields.map((f) => [f.source, f.commonId, f.ref]),
    [["memory", "full_name", name.id]],
  );
  assert.doesNotMatch(JSON.stringify(form), /Lim Jia Hui/u);
});

test("form memory fills a field the rules do not know only after the person confirmed the preview", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  await h.start();
  await h.runner.state();
  // The same site's same form, filled before: the second field came from the full name.
  const page = { step: "Application", fields: FORMS.idcard };
  const siteKey = "jobs.lever.co:idcard";
  const name = h.saved().bank.facts.find((f) => f.commonId === "full_name");
  await h.memory.put(
    {
      id: formMemoryId(siteKey, formKeyOf(page)),
      type: "procedure",
      subtype: "form_memory",
      content: {
        siteKey,
        formKey: formKeyOf(page),
        step: "Application",
        fields: FORMS.idcard.map((f) => ({
          signature: formFieldSignature(f),
          question: f.question,
          type: "text",
          source: "memory",
          factId: name.id,
          commonId: "full_name",
        })),
        lastFilledAt: "2026-11-01T00:00:00.000Z",
        lastApplicationId: "earlier",
        applications: 1,
      },
    },
    { by: "program" },
  );
  await h.queue("b1", "idcard");
  let app = h.app("b1");
  assert.equal(app.siteKey, siteKey);
  assert.notEqual(app.state, "ready_for_approval");
  assert.ok(app.formPlan);
  assert.equal(
    app.answers.find((a) => a.fieldKey === "id"),
    undefined,
  );
  const preview = await h.runner.formPreview("b1");
  assert.deepEqual(
    preview.rows.map((r) => [r.question, r.source, r.value]),
    [
      ["Full name", "memory", "Lim Jia Hui"],
      ["Name exactly as on your identity card", "memory", "Lim Jia Hui"],
    ],
  );
  // The preview's values are never kept with the application.
  assert.doesNotMatch(JSON.stringify(app.formPlan), /Lim Jia Hui/u);
  await assert.rejects(h.runner.confirmFormPreview("b1", "stale"), /预览已变化/u);
  await h.runner.confirmFormPreview("b1", preview.digest);
  await h.runner.waitIdle();
  app = h.app("b1");
  const written = app.answers.find((a) => a.fieldKey === "id");
  assert.equal(written.answer, "Lim Jia Hui");
  assert.equal(written.readback, "Lim Jia Hui");
  assert.equal(app.state, "ready_for_approval");
});

test("the confirmed resume is chunked into memory, and a draft cites its own lines and the job's", async (t) => {
  const h = harness();
  t.after(() => h.runner.shutdown());
  await h.start();
  const row = {
    key: "applicant:self:city",
    commonId: "city",
    sectionCategory: "applicant",
    repeatIndex: null,
    action: "upsert",
    value: "Singapore",
  };
  await h.runner.prepareResume(async (bank) => {
    const review = {
      id: "resume_review:synthetic",
      type: "resume_review",
      fingerprint: resumeFingerprint(h.workspace),
      rows: [row],
      extractedRows: [row],
      rawRows: [row],
    };
    return { bank: { ...bank, resumeReview: review }, review };
  });
  await h.runner.answer("resume_review:synthetic", { rows: [row] });
  await h.runner.waitMemory();
  const chunks = h.memory.resumeChunks({ resumeSha256: HASH });
  assert.deepEqual(
    chunks.map((c) => c.content.kind),
    ["contact", "education", "experience", "experience", "skills", "languages"],
  );
  await h.queue("c1", "deals", { description: JD });
  const card = (await h.cards()).find(
    (c) => c.field?.question === "What kind of deals have you worked on?",
  );
  assert.equal(card.draft.status, "suggested");
  assert.equal(card.draft.answer, "Mid-market deals");
  assert.match(card.draft.evidence, /^简历原文：Harbourfront Capital Partners/u);
  const prompt = h.model.calls.filter((c) => c.kind === "draft").at(-1).prompt;
  assert.match(prompt, /^r1\. \[resume · WORK EXPERIENCE\]/mu);
  assert.match(
    prompt,
    /^j1\. \[this job · responsibilities\] Build financial models for live deals\./mu,
  );
  // Contact lines are never sent.
  assert.doesNotMatch(prompt, /\[EMAIL\]|\[PHONE\]/u);
});

test("a draft from resume lines stands on resume lines only, never a yes or no, and only on their words", () => {
  const field = { question: "What kind of deals have you worked on?" };
  const type = { about: "Deals worked on", form: "short_text" };
  const chunks = [
    { id: "m_c1", content: { kind: "contact", heading: "", text: "Lim Jia Hui [EMAIL]" } },
    {
      id: "m_c2",
      content: {
        kind: "experience",
        heading: "WORK EXPERIENCE",
        entryTitle: "Harbourfront",
        text: "Harbourfront\nBuilt valuation models for two mid-market deals.",
      },
    },
  ];
  const job = {
    sections: [{ id: "j_1", kind: "responsibilities", heading: "", text: "Live deals in tech." }],
  };
  const lines = sourceLines({ field, type, chunks, job });
  assert.deepEqual(
    lines.resume.map((r) => r.id),
    ["m_c2"],
  );
  assert.deepEqual(
    lines.job.map((j) => j.id),
    ["j_1"],
  );
  const check = (reply, form = "short_text", question = field.question) =>
    sourceDraftAllowed(JSON.stringify(reply), { ...lines, form, question });
  assert.equal(check({ answer: "Mid-market deals", basis: ["r1"] }).ok, true);
  assert.equal(check({ answer: "Tech deals", basis: ["j1"] }).reason, "job_only");
  assert.equal(check({ answer: "Large-cap deals", basis: ["r1"] }).reason, "not_grounded");
  assert.equal(check({ answer: "Mid-market deals", basis: ["r9"] }).reason, "no_basis");
  assert.equal(check({ answer: "Yes", basis: ["r1"] }, "yes_no").code, "no_evidence");
  // A question about now stands only on a line whose dates run to the present.
  assert.equal(
    check(
      { answer: "Mid-market deals", basis: ["r1"] },
      "short_text",
      "Which deals are you currently working on?",
    ).reason,
    "not_current",
  );
});

test("an answer to the person's own type stands only on a saved answer about what it asks", async () => {
  const { draftAllowed } = await import("../src/apply/drafts.js");
  const { factLines } = await import("../src/apply/retrieve.js");
  const bank = RESUMES.student.bank();
  const facts = factLines(
    bank.facts.filter((f) => ["job_title", "school", "skills"].includes(f.commonId)),
    "2026-11-21",
    bank.facts,
  );
  const type = { custom: true, about: "Type of ward", form: "short_text" };
  const ref = (commonId) => facts.find((f) => f.commonId === commonId).ref;
  const reply = (answer, ...ids) => JSON.stringify({ answer, basis: ids.map(ref) });
  const question = "What type of ward do you work on?";
  assert.equal(
    draftAllowed(reply("Summer Analyst Intern", "job_title"), {
      facts,
      form: "short_text",
      question,
      type,
    }).reason,
    "not_related",
  );
  assert.equal(
    draftAllowed(reply("Full-time student", "school"), {
      facts,
      form: "short_text",
      question,
      type,
    }).reason,
    "not_related",
  );
  // A fact about what it asks still answers it.
  assert.equal(
    draftAllowed(reply("Excel", "skills"), {
      facts,
      form: "short_text",
      question: "Which spreadsheet skills do you have?",
      type: { custom: true, about: "Spreadsheet skills", form: "short_text" },
    }).ok,
    true,
  );
});
