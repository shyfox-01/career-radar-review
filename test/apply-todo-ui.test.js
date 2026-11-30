import test from "node:test";
import assert from "node:assert/strict";
import { renderApplyTodos } from "../public/apply-todo.js";

class Node {
  constructor(tag, text = "") {
    this.tag = tag;
    this.text = text;
    this.children = [];
    this.listeners = {};
    this.value = "";
    this.checked = false;
  }
  set textContent(value) {
    this.text = value;
    this.children = [];
  }
  get textContent() {
    return this.text + this.children.map((c) => c.textContent).join("");
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  prepend(node) {
    this.children.unshift(node);
  }
  replaceChildren(...nodes) {
    this.children = nodes;
  }
  setAttribute() {}
  addEventListener(name, fn) {
    this.listeners[name] = fn;
  }
  querySelectorAll(tag) {
    return this.children.flatMap((c) => [
      ...(c.tag === tag ? [c] : []),
      ...c.querySelectorAll(tag),
    ]);
  }
  async fire(name) {
    this.listeners[name]?.({ preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));
  }
}
function harness(t, item, reply = {}) {
  globalThis.document = {
    createElement: (tag) => new Node(tag),
    createTextNode: (text) => new Node("text", text),
  };
  t.after(() => {
    delete globalThis.document;
  });
  const root = new Node("div"),
    calls = [];
  renderApplyTodos(root, [item], {
    answer: async (id, payload) => {
      calls.push({ id, payload });
      return reply;
    },
    refresh: async () => {},
  });
  return {
    root,
    calls,
    checks: root.querySelectorAll("input").filter((n) => n.type === "checkbox"),
    button: (text) => root.querySelectorAll("button").find((b) => b.textContent === text),
  };
}
const item = {
  id: "ordinary",
  type: "question",
  canReuse: true,
  field: { question: "Ordinary expertise", type: "text", options: [] },
  members: [
    { applicationId: "a", org: "Alpha" },
    { applicationId: "b", org: "Beta" },
  ],
  reference: { company: "Previous", value: "Prior answer" },
};

test("review26 UI reference is display-only until clicked and respects unchecked companies", async (t) => {
  const h = harness(t, item);
  assert.match(h.root.textContent, /Previous.*Prior answer/u);
  assert.equal(h.root.querySelectorAll("input").find((n) => n.type !== "checkbox").value, "");
  assert.equal(h.checks[2].checked, false);
  h.checks[1].checked = false;
  await h.button("用这个").fire("click");
  assert.deepEqual(h.calls[0], {
    id: item.id,
    payload: { applicationIds: ["a"], useReference: true },
  });
});
test("review26 UI explicit promotion is opt-in and sensitive cards never offer it", async (t) => {
  const h = harness(t, item);
  h.checks[2].checked = true;
  h.root.querySelectorAll("input").find((n) => n.type !== "checkbox").value = "New answer";
  await h.root.children[0].fire("submit");
  assert.deepEqual(h.calls[0].payload, {
    applicationIds: ["a", "b"],
    reuse: true,
    value: "New answer",
  });
  const sensitive = harness(t, { ...item, canReuse: false, type: "declaration" });
  assert.doesNotMatch(sensitive.root.textContent, /以后都用这个/u);
  assert.equal(sensitive.checks.length, 2);
});
test("review26 UI marks only rejected companies and lets a removed resume row be kept", async (t) => {
  const h = harness(t, item, { rejected: [{ applicationId: "b", maxLength: 30 }] });
  await h.button("用这个").fire("click");
  assert.match(h.root.textContent, /Beta：超过 30 字/u);
  const review = harness(t, {
    id: "resume",
    type: "resume_review",
    rows: [{ key: "gpa", commonId: "gpa", value: 3.6, repeatIndex: 0, action: "remove" }],
  });
  review.checks[0].checked = true;
  await review.button("确认简历信息").fire("click");
  assert.deepEqual(review.calls[0].payload.rows, [{ key: "gpa", value: 3.6, keep: true }]);
});
