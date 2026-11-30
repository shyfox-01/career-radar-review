import test from "node:test";
import assert from "node:assert/strict";
import { prepareResumeSeed, parseResumeSeed, resumeFingerprint } from "../src/apply/resume-seed.js";
import { emptyAnswerBank, createAnswerBank } from "../src/apply/answer-bank.js";
import { buildTodo, answerTodo } from "../src/apply/todo.js";
import { matchQuestion } from "../src/apply/match.js";
import { COMMON_QUESTIONS } from "../src/apply/common-questions.js";
import { createAiBudget } from "../src/ai/budget.js";
import { field, AT, temporaryRoot } from "./apply-fixtures.js";

const row = (commonId, value, sectionCategory = "applicant", repeatIndex = null) => ({
  commonId,
  value,
  sectionCategory,
  repeatIndex,
});
const fixtures = [
  {
    title: "English nursing",
    text: "Synthetic applicant: Mira Example. Preferred name Mira. Given name Mira; family name Example. BSc Nursing, Example College, 2018-09 to 2022-06, GPA 3.7. MSc Public Health, North Example University, 2025-09 to expected 2027-06. Staff Nurse, Example Hospital, 2022-07 to 2024-12. Nursing intern, Example Clinic, 2021-06 to 2021-08. Skills: wound care, patient education. Languages: English, Malay. Certificate: Basic Life Support.",
    rows: [
      row("full_name", "Mira Example"),
      row("first_name", "Mira"),
      row("last_name", "Example"),
      row("preferred_name", "Mira"),
      row("school", "Example College", "education", 0),
      row("degree", "Bachelor", "education", 0),
      row("major", "Nursing", "education", 0),
      row("education_start", "2018-09", "education", 0),
      row("graduation", "2022-06", "education", 0),
      row("gpa", 3.7, "education", 0),
      row("school", "North Example University", "education", 1),
      row("expected_graduation", "2027-06", "education", 1),
      row("employer", "Example Hospital", "employment", 0),
      row("job_title", "Staff Nurse", "employment", 0),
      row("employment_start", "2022-07", "employment", 0),
      row("employment_end", "2024-12", "employment", 0),
      row("employer", "Example Clinic", "employment", 1),
      row("job_title", "Nursing intern", "employment", 1),
      row("employment_start", "2021-06", "employment", 1),
      row("employment_end", "2021-08", "employment", 1),
      row("skills", ["wound care", "patient education"]),
      row("languages", ["English", "Malay"]),
      row("certifications", ["Basic Life Support"]),
    ],
  },
  {
    title: "Chinese mechanical engineering",
    text: "合成简历。姓名：林示例；姓：林；名：示例；常用名：小林。示例工科大学，机械工程学士，2019年9月至2023年6月，GPA 3.6。示例机械厂，机械工程师，2023年7月至2025年8月；示例设备公司，实习生，2022年6月至2022年9月。技能：CAD、机械制图。语言：普通话、英语。证书：示例工程证书。",
    rows: [
      row("full_name", "林示例"),
      row("chinese_name", "林示例"),
      row("first_name", "示例"),
      row("last_name", "林"),
      row("preferred_name", "小林"),
      row("school", "示例工科大学", "education", 0),
      row("degree", "Bachelor", "education", 0),
      row("major", "机械工程", "education", 0),
      row("education_start", "2019-09", "education", 0),
      row("graduation", "2023-06", "education", 0),
      row("gpa", 3.6, "education", 0),
      row("employer", "示例机械厂", "employment", 0),
      row("job_title", "机械工程师", "employment", 0),
      row("employment_start", "2023-07", "employment", 0),
      row("employment_end", "2025-08", "employment", 0),
      row("employer", "示例设备公司", "employment", 1),
      row("job_title", "实习生", "employment", 1),
      row("employment_start", "2022-06", "employment", 1),
      row("employment_end", "2022-09", "employment", 1),
      row("skills", ["CAD", "机械制图"]),
      row("languages", ["普通话", "英语"]),
      row("certifications", ["示例工程证书"]),
    ],
  },
];
function harness(fixture) {
  const calls = [],
    ledger = [];
  const workspace = {
    resume: {
      sha256: "synthetic-A",
      redactedPreview: fixture.text,
      text: "PRIVATE_RAW_RESUME",
      path: "PRIVATE_PATH",
    },
    preferences: {
      internshipAvailableFrom: "2027-07-01",
      singaporeResidency: "pass",
      careerNote: "PRIVATE_NOTE",
    },
  };
  return {
    workspace,
    calls,
    ledger,
    client: {
      model: "fake",
      complete: async (input) => {
        calls.push(input);
        return {
          text: `Here is JSON: \x60\x60\x60json\n${JSON.stringify({ facts: fixture.rows })}\n\x60\x60\x60`,
          usage: { inputTokens: 10, outputTokens: 20 },
        };
      },
    },
    budget: {
      startSearch: () => ({}),
      reserve: async (_, x) => {
        ledger.push(["reserve", x]);
        return {};
      },
      settle: async () => {
        ledger.push(["settle"]);
      },
      recordFailure: async () => {
        ledger.push(["failure"]);
      },
    },
  };
}

for (const fixture of fixtures)
  test(`I resume review ${fixture.title}: editable pending rows never fill before confirmation`, async (t) => {
    const h = harness(fixture);
    const result = await prepareResumeSeed({ ...h, bank: emptyAnswerBank(), providerId: "fake" });
    assert.equal(result.bank.facts.length, 0);
    assert.equal(result.review.type, "resume_review");
    assert.equal(h.calls.length, 1);
    assert.deepEqual(
      h.ledger.map((x) => x[0]),
      ["reserve", "settle"],
    );
    assert.ok(h.calls[0].schema);
    assert.doesNotMatch(h.calls[0].prompt, /PRIVATE_/u);
    assert.ok(h.calls[0].prompt.includes(fixture.text));
    const applications = [
      {
        id: "A",
        org: "Alpha",
        state: "waiting_answers",
        fields: [
          field("Full name"),
          field("Email address"),
          field("Phone number"),
          field("Address"),
        ],
      },
    ];
    const todos = buildTodo(applications, result.bank);
    assert.equal(todos[0].type, "resume_review");
    assert.equal(todos.filter((i) => i.type === "resume_review").length, 1);
    assert.equal(matchQuestion(field("Full name"), result.bank).status, "ask");
    const edits = result.review.rows.map((r) =>
      r.commonId === "preferred_name" ? { ...r, value: "Edited name" } : r,
    );
    const confirmed = answerTodo(todos[0], { rows: edits }, result.bank, {
      at: AT,
      workspace: h.workspace,
    });
    const store = createAnswerBank(await temporaryRoot(t));
    await store.update(() => confirmed.bank);
    const bank = await store.load();
    assert.equal(
      buildTodo(applications, bank).some((i) => i.type === "resume_review"),
      false,
    );
    for (const expected of fixture.rows) {
      const common = COMMON_QUESTIONS.find((c) => c.id === expected.commonId);
      const f = field(common.phrasings[0].text, {
        sectionCategory: expected.sectionCategory,
        repeatIndex: expected.repeatIndex,
        ...(Array.isArray(expected.value)
          ? { type: "checkboxgroup", options: expected.value }
          : {}),
      });
      const match = matchQuestion(f, bank, { type: "internship" });
      if (common.reuse === "never") {
        assert.equal(match.status, "ask", expected.commonId);
        assert.ok(
          bank.facts.some(
            (stored) =>
              stored.commonId === expected.commonId && stored.repeatIndex === expected.repeatIndex,
          ),
        );
        continue;
      }
      assert.equal(match.status, "fill", expected.commonId);
      assert.deepEqual(
        match.value,
        expected.commonId === "preferred_name" ? "Edited name" : expected.value,
      );
    }
    assert.equal(
      matchQuestion(field("Residency status"), bank, { market: "SG" }).value,
      "Pass holder",
    );
    assert.equal(matchQuestion(field("Residency status"), bank, { market: "HK" }).status, "ask");
    assert.equal(
      matchQuestion(field("Do you require sponsorship?"), bank, { market: "SG" }).status,
      "ask",
    );
    assert.equal(
      matchQuestion(field("Available start date", { sectionCategory: "availability" }), bank, {
        now: "2026-11-08",
        type: "internship",
      }).value,
      "2027-07-01",
    );
    assert.equal(buildTodo(applications, bank).filter((i) => i.type === "question").length, 3);
    assert.ok(bank.facts.every((f) => f.scope === "global" && f.confirmedAt === AT));
  });

test("I changed resume hashes or text create one delta card including removed records and reject stale confirmation", async () => {
  const fixture = fixtures[0],
    h = harness(fixture);
  let result = await prepareResumeSeed({ ...h, bank: emptyAnswerBank() });
  const pending = await prepareResumeSeed({
    ...h,
    bank: result.bank,
    getClient: () => {
      throw Error("cached");
    },
  });
  assert.equal(pending.usage.calls, 0);
  let bank = answerTodo(result.review, {}, result.bank, { at: AT, workspace: h.workspace }).bank;
  assert.equal((await prepareResumeSeed({ ...h, bank })).review, null);
  const changedRows = fixture.rows
    .filter((r) => r.commonId !== "certifications")
    .map((r) => (r.commonId === "preferred_name" ? { ...r, value: "New name" } : r));
  const workspace = {
    ...h.workspace,
    resume: {
      ...h.workspace.resume,
      redactedPreview: fixture.text + "\nPreferred name New name. Certificate removed.",
    },
  };
  result = await prepareResumeSeed({
    ...h,
    workspace,
    bank,
    client: { complete: async () => ({ text: JSON.stringify({ facts: changedRows }) }) },
  });
  assert.equal(result.review.rows.length, 2);
  assert.deepEqual(result.review.rows.map((r) => r.action).sort(), ["remove", "upsert"]);
  assert.notEqual(matchQuestion(field("Preferred name"), result.bank).status, "fill");
  assert.throws(
    () => answerTodo(result.review, {}, result.bank, { at: AT, workspace: h.workspace }),
    /stale/u,
  );
  bank = answerTodo(result.review, {}, result.bank, { at: AT, workspace }).bank;
  assert.equal(matchQuestion(field("Preferred name"), bank).value, "New name");
  assert.equal(
    bank.facts.some((f) => f.commonId === "certifications"),
    false,
  );
  const hashOnly = { ...workspace, resume: { ...workspace.resume, sha256: "synthetic-B" } };
  assert.notEqual(resumeFingerprint(hashOnly), resumeFingerprint(workspace));
  const newHash = await prepareResumeSeed({
    ...h,
    workspace: hashOnly,
    bank,
    client: { complete: async () => ({ text: JSON.stringify({ facts: changedRows }) }) },
  });
  assert.equal(newHash.review.rows.length, 0);
});

test("I graduation preference maps to the ongoing degree and identity is SG only", async () => {
  const h = harness(fixtures[0]);
  h.workspace.preferences.graduationDate = "2027-08";
  const result = await prepareResumeSeed({ ...h, bank: emptyAnswerBank() });
  assert.equal(result.review.rows.find((r) => r.commonId === "expected_graduation").repeatIndex, 1);
  assert.equal(
    result.review.rows.find((r) => r.commonId === "expected_graduation").value,
    "2027-06",
  );
  assert.equal(result.review.rows.find((r) => r.commonId === "graduation").value, "2022-06");
});

test("I parser tolerates fences numeric GPA and list strings but rejects unsupported and sensitive facts", () => {
  const rows = parseResumeSeed(
    JSON.stringify({
      facts: [
        row("gpa", "3.7", "education", 0),
        row("skills", "CAD，Mechanical design"),
        row("email", "synthetic@example.com"),
        row("gender", "Woman"),
        row("school", "Invalid slot", "education"),
        row("graduation", "2027-02-30", "education", 1),
      ],
    }),
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].value, 3.7);
  assert.deepEqual(rows[1].value, ["CAD", "Mechanical design"]);
});

test("I invalid AI extraction retries once, reserves and settles both attempts, and obeys stop", async () => {
  const h = harness(fixtures[1]);
  let calls = 0;
  const client = {
    complete: async (input) => {
      calls++;
      return calls === 1 ? { text: "bad" } : h.client.complete(input);
    },
  };
  const result = await prepareResumeSeed({ ...h, client, bank: emptyAnswerBank() });
  assert.equal(result.usage.calls, 2);
  assert.equal(h.ledger.filter((x) => x[0] === "settle").length, 2);
  calls = 0;
  await assert.rejects(
    prepareResumeSeed({
      ...h,
      bank: emptyAnswerBank(),
      client: {
        complete: async () => {
          calls++;
          return { text: "bad" };
        },
      },
    }),
  );
  assert.equal(calls, 2);
  let saved = {};
  const budget = createAiBudget({
    repository: {
      load: async () => saved,
      save: async (x) => {
        saved = x;
      },
    },
  });
  await budget.stop();
  await assert.rejects(prepareResumeSeed({ ...h, budget, bank: emptyAnswerBank() }), {
    code: "ai_stopped",
  });
});
