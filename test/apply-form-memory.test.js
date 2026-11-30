// Form memory: references only, the same form only, and nothing filled from it before the
// person saw the preview.
import test from "node:test";
import assert from "node:assert/strict";
import {
  factRecordId,
  formFieldSignature,
  formKeyOf,
  formMemoryFrom,
  planFromMemory,
  prefillAllowed,
  previewRows,
} from "../src/apply/form-memory.js";
import { recordId } from "../src/apply/memory/records.js";
import { RESUMES } from "./fixtures/apply/drafts.js";

const f = (key, question, extra = {}) => ({ key, question, type: "text", value: "", ...extra });
const page = (fields) => ({ step: "Application", fields });
const FORM = [
  f("a", "Full name", { value: "Lim Jia Hui" }),
  f("b", "City"),
  f("c", "Cover letter", { type: "file" }),
];

test("a field's signature and a form's key ignore values, keys and order", () => {
  assert.equal(
    formFieldSignature(f("x", "Full name", { value: "A" })),
    formFieldSignature(f("y", "Full name")),
  );
  assert.notEqual(
    formFieldSignature(f("x", "Full name")),
    formFieldSignature(f("x", "Full name", { type: "select" })),
  );
  assert.equal(formKeyOf(page(FORM)), formKeyOf(page([...FORM].reverse())));
  assert.notEqual(formKeyOf(page(FORM)), formKeyOf(page([...FORM, f("d", "Phone")])));
});

test("form memory holds references, never values", () => {
  const bank = RESUMES.student.bank();
  const name = bank.facts.find((x) => x.commonId === "full_name");
  const memory = formMemoryFrom({
    siteKey: "lever:raine",
    page: page(FORM),
    at: "2026-11-22T00:00:00.000Z",
    filled: [
      { field: FORM[0], source: "memory", factId: name.id, commonId: "full_name" },
      { field: FORM[1], source: "window" },
    ],
  });
  assert.equal(memory.fields[0].ref, factRecordId(name.id));
  assert.equal(memory.fields[0].ref, recordId("fact/about_you", `bank:id:${name.id}`));
  assert.equal(memory.fields[1].source, "window");
  assert.doesNotMatch(JSON.stringify(memory), /Lim Jia Hui/u);
});

test("the same form gives a plan; a changed form gives none; only a confirmed plan fills", () => {
  const bank = RESUMES.student.bank();
  const name = bank.facts.find((x) => x.commonId === "full_name");
  const memory = formMemoryFrom({
    siteKey: "lever:raine",
    page: page(FORM),
    at: "2026-11-22T00:00:00.000Z",
    filled: [{ field: FORM[0], source: "memory", factId: name.id, commonId: "full_name" }],
  });
  const again = [f("k1", "Full name"), f("k2", "City"), f("k3", "Cover letter", { type: "file" })];
  const plan = planFromMemory(memory, page(again));
  assert.equal(plan.usable, true);
  assert.deepEqual(plan.fields[0], {
    fieldKey: "k1",
    question: "Full name",
    source: "memory",
    ref: factRecordId(name.id),
    factId: name.id,
    commonId: "full_name",
  });
  assert.equal(planFromMemory(memory, page([...again, f("k4", "Phone")])).reason, "form_changed");
  assert.equal(prefillAllowed(plan, null), false);
  assert.equal(prefillAllowed(plan, "other"), false);
  assert.equal(prefillAllowed(plan, plan.digest), true);
  const rows = previewRows(plan, bank);
  assert.equal(rows[0].value, "Lim Jia Hui");
  // A saved answer no longer confirmed is shown as missing, not filled.
  const held = structuredClone(bank);
  held.facts.find((x) => x.id === name.id).confirmedAt = null;
  assert.equal(previewRows(plan, held)[0].missing, true);
});
