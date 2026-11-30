import test from "node:test";
import assert from "node:assert/strict";
import { readModelJson } from "../src/ai/model-json.js";

test("a model's JSON is read through fences, words around it and loose writing", () => {
  const cases = [
    ['{"keep":["a"]}', { keep: ["a"] }],
    ['```json\n{"keep":["a"]}\n```', { keep: ["a"] }],
    ['Here is the list:\n{"keep":["a","b"]}\nDone.', { keep: ["a", "b"] }],
    ['[{"id":1},{"id":2}] as asked', [{ id: 1 }, { id: 2 }]],
    ['{"keep":["a","b",],}', { keep: ["a", "b"] }],
    ["{'item': 'email', 'note': 'it is fine'}", { item: "email", note: "it is fine" }],
    ['{"ok": True, "value": None}', { ok: true, value: null }],
    ['{\n  // the choice\n  "choice": 2\n}', { choice: 2 }],
    ['{"text":"用户留存分析，{不是}括号"}', { text: "用户留存分析，{不是}括号" }],
  ];
  for (const [reply, value] of cases) assert.deepEqual(readModelJson(reply), value, reply);
});

test("a reply cut off before its last bracket is not completed into a shorter answer", () => {
  for (const reply of [
    '{"keep":["a","b"',
    '```json\n{"keep":[{"ref":"j1","reason":"fits"},{"ref":"j2"',
    '{"facts":[{"label":"name","value":"Ada"}',
    "no JSON here",
    "",
  ])
    assert.throws(() => readModelJson(reply), SyntaxError, reply);
});

test("brackets in the words around a reply, or two answers in one, never become a list", () => {
  assert.deepEqual(readModelJson('[Analysis]\n{"keep":[{"ref":"J1"}]}\n[/Analysis]'), {
    keep: [{ ref: "J1" }],
  });
  assert.deepEqual(readModelJson('Listings checked: [J1, J2]\n{"keep":[]}'), { keep: [] });
  assert.throws(() => readModelJson('{keep: ["J1"]}\n{"keep": []}'), SyntaxError);
});
