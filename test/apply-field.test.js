import test from "node:test";
import assert from "node:assert/strict";
import {
  FIELD_TYPES,
  normalizeField,
  normalizeQuestion,
  questionSignature,
} from "../src/apply/field.js";
import { field } from "./apply-fixtures.js";

test("field contract keeps only application data and defaults incomplete options", () => {
  const result = normalizeField(
    field("Name", { selector: "secret", password: "do not retain", value: false }),
  );
  assert.equal(result.value, false);
  assert.equal(result.optionsComplete, false);
  assert.equal(result.prefilled, false);
  assert.equal(result.selector, undefined);
  assert.equal(result.password, undefined);
  for (const type of FIELD_TYPES) assert.equal(normalizeField(field("Label", { type })).type, type);
  assert.throws(() => normalizeField(field("Password", { type: "password" })));
  assert.equal(normalizeField(field("Password policy experience")).type, "text");
  assert.throws(() => normalizeField(field("Code", { autocomplete: "one-time-code" })));
  for (const patch of [
    { key: "" },
    { question: "" },
    { repeatIndex: -1 },
    { maxLength: 1.5 },
    { options: [2] },
    { value: {} },
  ])
    assert.throws(() => normalizeField(field("Name", patch)));
});

test("normalization handles NFKC punctuation courtesy and signature option order", () => {
  assert.equal(normalizeQuestion("＊Ｐｌｅａｓｅ Kindly FULL NAME!"), "full name");
  assert.equal(normalizeQuestion("请填写姓名："), "姓名");
  assert.equal(
    questionSignature(field("Name?", { options: ["A", "B"] })),
    questionSignature(field("PLEASE name*", { options: ["B", "A"] })),
  );
  assert.notEqual(
    questionSignature(field("Name", { type: "select" })),
    questionSignature(field("Name")),
  );
});
