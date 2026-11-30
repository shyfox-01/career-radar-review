import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  emptyAnswerBank,
  putFact,
  addPhrasing,
  selectPreference,
  normalizeOrg,
  putReference,
  referenceFor,
  importJobSearchBank,
  createAnswerBank,
  markFactUsed,
  normalizeMoney,
} from "../src/apply/answer-bank.js";
import { AT, bankWith, temporaryRoot } from "./apply-fixtures.js";
import { companyKey } from "../src/domain/shortlist.js";

test("facts preserve history, canonical types, source and immutable scopes", () => {
  const original = bankWith();
  const changed = putFact(
    original,
    { ...original.facts[0], value: "Synthetic revised" },
    { at: "2026-02-01" },
  );
  assert.equal(original.facts[0].value, "Example");
  assert.equal(changed.facts[0].history[0].value, "Example");
  assert.equal(changed.facts[0].source, "user");
  assert.equal(
    addPhrasing(changed, "synthetic", { text: "Your full name", polarity: "same" }).facts[0]
      .phrasings.length,
    2,
  );
  assert.throws(() =>
    putFact(changed, { ...changed.facts[0], scope: { org: "Other" } }, { at: AT }),
  );
  for (const [valueType, value] of [
    ["boolean", "no"],
    ["money", { currency: "SGD", monthlyAmount: -1 }],
    ["number", Infinity],
    ["date", "tomorrow"],
    ["list", [1]],
  ])
    assert.throws(() => bankWith({ valueType, value }));
  for (const kind of ["declaration", "consent", "voluntary"])
    assert.throws(() => bankWith({ kind }));
});

test("preferences retain three variants and choose company then job type then recency", () => {
  let bank = emptyAnswerBank();
  for (let i = 1; i <= 4; i += 1)
    bank = putFact(
      bank,
      {
        id: "notice",
        kind: "preference",
        valueType: "number",
        value: i,
        scope: "global",
        phrasings: ["Notice period"],
      },
      {
        at: `2026-01-0${i}`,
        lastUsed: { org: `Company ${i}`, type: i === 2 ? "internship" : "full_time" },
      },
    );
  const fact = bank.facts[0];
  assert.deepEqual(
    fact.variants.map((v) => v.value),
    [4, 3, 2],
  );
  assert.equal(selectPreference(fact, { org: "Company 3 Pte Ltd", type: "internship" }).value, 3);
  assert.equal(selectPreference(fact, { org: "Unknown", type: "internship" }).value, 2);
  assert.equal(selectPreference(fact, {}).value, 4);
  const used = markFactUsed(bank, "notice", {
    value: 2,
    org: "Later employer",
    type: "graduate",
    at: "2026-02-01",
  });
  assert.equal(selectPreference(used.facts[0], {}).value, 2);
  assert.equal(used.facts[0].variants.find((v) => v.value === 2).lastUsed.org, "lateremployer");
  assert.equal(normalizeOrg("Example Pte. Ltd."), companyKey("Example Pte. Ltd."));
});

test("calendar dates reject invalid days and preserve month precision", () => {
  for (const value of ["2026-02-30", "2026-13", "2026-00-01"])
    assert.throws(() => bankWith({ valueType: "date", value }));
  assert.equal(bankWith({ valueType: "date", value: "2024-02-29" }).facts[0].value, "2024-02-29");
});

test("salary ingestion normalizes explicit annual and monthly amounts without guessing units", () => {
  assert.deepEqual(normalizeMoney({ currency: "sgd", amount: 60000, period: "year" }), {
    currency: "SGD",
    monthlyAmount: 5000,
  });
  assert.deepEqual(normalizeMoney({ currency: "USD", amount: 6000, period: "month" }), {
    currency: "USD",
    monthlyAmount: 6000,
  });
  assert.throws(() => normalizeMoney({ currency: "SGD", amount: 60000 }));
  assert.throws(() => normalizeMoney({ currency: "$", amount: 60000, period: "year" }));
});

test("references are isolated by company and exact original wording", () => {
  const bank = putReference(emptyAnswerBank(), {
    org: "Example Ltd",
    text: "I certify",
    kind: "open",
    value: true,
    at: AT,
  });
  assert.equal(referenceFor(bank, "Example Pte Ltd", "I certify").value, true);
  assert.equal(referenceFor(bank, "Different", "I certify"), null);
  assert.equal(referenceFor(bank, "Example", "I certify!"), null);
});

test("declarations and consents are never kept; a sensitive answer is kept once per wording", () => {
  let bank = emptyAnswerBank();
  for (const [text, kind] of [
    ["I declare the information is true", "declaration"],
    ["I consent to the processing of my personal data", "consent"],
  ])
    bank = putReference(bank, { org: "Example Ltd", text, kind, value: true, at: AT });
  assert.equal(bank.references.length, 0);
  for (const value of ["No", "No"])
    bank = putReference(bank, {
      org: "Example Ltd",
      text: "Have you ever been convicted of a criminal offence?",
      kind: "declaration",
      value,
      at: AT,
    });
  assert.equal(bank.references.length, 1);
});

test("synthetic legacy import filters scope confirmation autofill supersession and quarantines legal", () => {
  const base = {
    kind: "fact",
    scope: "global",
    confirmed: true,
    autofill: true,
    question: "Full name",
    answer: "Synthetic Name",
  };
  const result = importJobSearchBank({
    entries: [
      { ...base, id: "good" },
      {
        ...base,
        id: "preference",
        kind: "preference",
        question: "Notice period",
        answer: "4 weeks",
      },
      { ...base, id: "scope", scope: "Example" },
      { ...base, id: "confirmation", confirmed: false },
      { ...base, id: "autofill", autofill: false },
      { ...base, id: "superseded", superseded_by: "good" },
      { ...base, id: "legal", kind: "legal", question: "Visa status", answer: "Synthetic pass" },
      {
        ...base,
        id: "consent",
        kind: "consent",
        scope: "Example Ltd",
        question: "Consent to updates",
        answer: false,
      },
      { ...base, id: "final", question: "I certify", answer: true },
      {
        ...base,
        id: "inverse",
        market: "SG",
        question: "Can you work without sponsorship?",
        answer: "Yes",
        patterns: [
          "Do you require sponsorship?",
          "Can you work without sponsorship?",
          "unverified regex.*",
        ],
      },
      { ...base, id: "salary", question: "Expected salary", answer: "5000" },
    ],
  });
  assert.equal(result.facts.length, 3);
  assert.equal(result.references.length, 3);
  assert.equal(result.skipped.length, 5);
  const inverse = result.facts.find((f) => f.id === "import:inverse");
  assert.equal(inverse.value, false);
  assert.equal(inverse.phrasings.length, 2);
  assert.equal(inverse.phrasings[0].polarity, "inverted");
  assert.equal(result.references.find((r) => r.legacyId === "legal").org, null);
  assert.equal(result.references.find((r) => r.legacyId === "consent").org, "example");
  const importedPreference = result.facts.find((f) => f.id === "import:preference");
  const updated = putFact(
    { ...emptyAnswerBank(), facts: [importedPreference] },
    { ...importedPreference, value: "2 weeks" },
    { at: AT },
  );
  assert.equal(selectPreference(updated.facts[0]).value, "2 weeks");
  assert.throws(() => importJobSearchBank({}));
});

test("answer bank queues concurrent transactions across instances, survives reload and failed updates", async (t) => {
  const root = await temporaryRoot(t);
  const a = createAnswerBank(root),
    b = createAnswerBank(root);
  await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      (i % 2 ? a : b).putFact(
        {
          id: `f${i}`,
          kind: "fact",
          valueType: "text",
          value: `Synthetic ${i}`,
          scope: "global",
          phrasings: ["Full name"],
        },
        { at: AT },
      ),
    ),
  );
  assert.equal((await createAnswerBank(root).load()).facts.length, 12);
  await assert.rejects(
    a.update(() => {
      throw new Error("synthetic failure");
    }),
  );
  assert.equal((await b.load()).facts.length, 12);
  assert.equal(JSON.parse(await readFile(path.join(root, "answer-bank.json"), "utf8")).version, 1);
  await writeFile(path.join(root, "answer-bank.json"), "bad json");
  await assert.rejects(a.load());
});
