// The review list on the 申请 page (public/review-list.js), in a small DOM: the short view
// shows red and yellow only, 看全部 shows every row by page, the preview lists the whole
// application with its sources, the bottom button stays off while a red row is open, and the
// keyboard (Enter, E, Esc, ↑/↓, Ctrl+Enter) works on the list but never in a box being typed in.
import test from "node:test";
import assert from "node:assert/strict";
import {
  choicesFor,
  confirmLabel,
  coveredCards,
  createReviewLists,
  reviewPlan,
} from "../public/review-list.js";
import { buildReviewList } from "../src/apply/review-list.js";

// ---- A small DOM: parents, bubbling events, focus, data attributes and simple selectors ----
const camel = (name) => name.replace(/-([a-z])/gu, (_, c) => c.toUpperCase());
class Text {
  constructor(text) {
    this.nodeType = 3;
    this.textContent = String(text);
    this.parentNode = null;
  }
}
class El {
  constructor(doc, tag) {
    this.ownerDocument = doc;
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attrs = new Map();
    this.dataset = {};
    this.listeners = {};
    this.classes = new Set();
    this.value = "";
    this.checked = false;
    this.isContentEditable = false;
    this.selectionStart = 0;
    this.selectionEnd = 0;
    const classes = this.classes;
    this.classList = {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, on = !classes.has(c)) => (on ? classes.add(c) : classes.delete(c), on),
    };
  }
  set className(value) {
    this.classes.clear();
    for (const c of String(value).split(/\s+/u)) if (c) this.classes.add(c);
  }
  get className() {
    return [...this.classes].join(" ");
  }
  setAttribute(key, value) {
    if (key === "class") return (this.className = value);
    if (key.startsWith("data-")) this.dataset[camel(key.slice(5))] = String(value);
    this.attrs.set(key, String(value));
  }
  getAttribute(key) {
    if (key.startsWith("data-")) return this.dataset[camel(key.slice(5))] ?? null;
    if (key === "class") return this.className;
    return this.attrs.get(key) ?? null;
  }
  hasAttribute(key) {
    return this.getAttribute(key) !== null;
  }
  get disabled() {
    return this.attrs.has("disabled");
  }
  get hidden() {
    return this.attrs.has("hidden");
  }
  adopt(node) {
    const child = typeof node === "string" ? new Text(node) : node;
    if (child.parentNode)
      child.parentNode.children.splice(child.parentNode.children.indexOf(child), 1);
    child.parentNode = this;
    return child;
  }
  append(...nodes) {
    for (const node of nodes) this.children.push(this.adopt(node));
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this.append(...nodes);
  }
  set textContent(value) {
    this.replaceChildren(String(value));
  }
  get textContent() {
    return this.children.map((c) => c.textContent).join("");
  }
  addEventListener(type, fn) {
    (this.listeners[type] ??= []).push(fn);
  }
  dispatchEvent(event) {
    event.target ??= this;
    for (let node = this; node && !event.stopped; node = node.parentNode)
      for (const fn of node.listeners?.[event.type] ?? []) fn.call(node, event);
    return !event.defaultPrevented;
  }
  focus() {
    this.ownerDocument.activeElement = this;
    this.dispatchEvent(event("focusin"));
  }
  click() {
    if (!this.disabled) this.dispatchEvent(event("click"));
  }
  setSelectionRange(a, b) {
    this.selectionStart = a;
    this.selectionEnd = b;
  }
  contains(node) {
    for (let n = node; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
  matches(selector) {
    return selector.split(",").some((one) => matchChain(this, one.trim().split(/\s+/u)));
  }
  closest(selector) {
    for (let n = this; n?.nodeType === 1; n = n.parentNode) if (n.matches(selector)) return n;
    return null;
  }
  get elements() {
    return this.children.filter((c) => c.nodeType === 1);
  }
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.elements) {
        if (child.matches(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}
function matchOne(el, part) {
  const re = /([a-z]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/giu;
  let m;
  let used = 0;
  while ((m = re.exec(part))) {
    used += m[0].length;
    if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
    if (m[2] && !el.classes.has(m[2])) return false;
    if (m[3] && (m[4] === undefined ? !el.hasAttribute(m[3]) : el.getAttribute(m[3]) !== m[4]))
      return false;
  }
  return used === part.length;
}
function matchChain(el, parts) {
  if (!matchOne(el, parts.at(-1))) return false;
  if (parts.length === 1) return true;
  for (let n = el.parentNode; n?.nodeType === 1; n = n.parentNode)
    if (matchChain(n, parts.slice(0, -1))) return true;
  return false;
}
const event = (type, extra = {}) => ({
  type,
  defaultPrevented: false,
  stopped: false,
  preventDefault() {
    this.defaultPrevented = true;
  },
  stopPropagation() {
    this.stopped = true;
  },
  ...extra,
});
function makeDocument() {
  const doc = { activeElement: null };
  doc.createElement = (tag) => new El(doc, tag);
  return doc;
}
function hFor(doc) {
  return function h(tag, props = {}, ...children) {
    const element = doc.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") element.className = value;
      else if (key === "text") element.textContent = value;
      else if (key.startsWith("on")) element.addEventListener(key.slice(2), value);
      else element.setAttribute(key, value === true ? "" : String(value));
    }
    element.append(...children.flat().filter((child) => child !== null && child !== undefined));
    return element;
  };
}

// ---- The list under test, over a list the program built ----
const APP = {
  id: "a1",
  org: "Harbour Clinic",
  title: "Staff Nurse",
  state: "waiting_answers",
  answers: [
    ["name", "Full name", "Ada Example"],
    ["email", "Email", "ada@example.test"],
    ["city", "City", "Singapore"],
  ].map(([fieldKey, question, answer]) => ({
    fieldKey,
    signature: `s-${fieldKey}`,
    question,
    type: "text",
    answer,
    source: "answer_bank",
    page: "p1",
  })),
};
const field = (key, question, extra = {}) => ({
  key,
  question,
  type: "text",
  options: [],
  required: true,
  pageIdentity: "p2",
  ...extra,
});
const card = (id, type, f, extra = {}) => ({
  id,
  type,
  field: f,
  members: [{ applicationId: "a1", org: "Harbour Clinic", field: f }],
  ...extra,
});
const ITEMS = [
  card("q-ward", "question", field("ward", "Which ward rotation interests you most?")),
  card(
    "d-true",
    "declaration",
    field("true", "I certify the information is true", { type: "checkbox" }),
    {
      result: { reason: "declaration" },
    },
  ),
  card("q-study", "question", field("study", "Qualification you studied for"), {
    agentSuggestions: { a1: { text: "Bachelor of Nursing", tier: "floor" } },
  }),
  {
    ...card(
      "c-shift",
      "confirm",
      field("shift", "Are you able to work night shifts?", {
        type: "radio",
        options: ["Yes", "No"],
      }),
      { candidateAnswer: "Yes", result: { reason: "similar_question" } },
    ),
    members: [
      {
        applicationId: "a1",
        org: "Harbour Clinic",
        field: field("shift", "Are you able to work night shifts?", {
          type: "radio",
          options: ["Yes", "No"],
        }),
      },
      {
        applicationId: "a2",
        org: "Bay Hospital",
        field: field("shift", "Are you able to work night shifts?", {
          type: "radio",
          options: ["Yes", "No"],
        }),
      },
    ],
  },
];
const REVIEW = () => buildReviewList(APP, ITEMS);

function setup(item = REVIEW(), extra = {}) {
  const doc = makeDocument();
  const h = hFor(doc);
  const sent = [];
  const previews = [];
  const control = (f, initial) => {
    const node = h(f.type === "textarea" ? "textarea" : f.options?.length ? "select" : "input", {
      type: "text",
    });
    node.value = initial === undefined ? "" : String(initial);
    return { node, read: () => node.value, set: (v) => (node.value = String(v)) };
  };
  const lists = createReviewLists({
    h,
    document: doc,
    control,
    send: async (it, body) => {
      sent.push({ id: it.applicationId, body });
    },
    sendPreview: async (it, digest) => previews.push({ id: it.applicationId, digest }),
    ...extra,
  });
  const root = lists.nodeFor(item);
  const rows = () => root.querySelectorAll("li.review-row");
  const row = (q) => rows().find((r) => r.querySelector(".review-q").textContent.startsWith(q));
  const button = (scope, text) =>
    scope
      .querySelectorAll("button")
      .find((b) => b.textContent.replace(/(?:Ctrl↵|[↵EW1-9])$/u, "") === text);
  const key = (target, k, mods = {}) =>
    target.dispatchEvent(
      event("keydown", { key: k, ctrlKey: false, metaKey: false, altKey: false, ...mods }),
    );
  const confirmButton = () => root.querySelector(".review-confirm");
  return { doc, root, lists, rows, row, button, key, confirmButton, sent, previews, item };
}

test("the short view lists open rows only, with short status words and numbers", () => {
  const ui = setup();
  const marks = ui
    .rows()
    .map((r) =>
      r.classList.contains("red") ? "red" : r.classList.contains("yellow") ? "yellow" : "plain",
    );
  assert.deepEqual(marks, ["red", "red", "yellow", "yellow"]);
  const summary = ui.root.querySelector(".review-summary").textContent;
  assert.equal(summary, "待填 2待确认 2已填 3");
  // The counts are said once (the summary); the head says only how many pages.
  assert.equal(ui.root.querySelector(".review-meta").textContent, "共 2 页");
  // Numbers, not filler: no "其余 / 另外 N 项照旧" sentence, and no second count anywhere.
  assert.equal(ui.root.querySelector(".review-fold"), null);
  assert.equal(ui.root.querySelector(".review-blocker"), null);
  assert.equal(ui.root.textContent.match(/已填 3/gu)?.length, 1);
  assert.doesNotMatch(ui.root.textContent, /照旧|其余|请在这里填|程序核对过/u);
  // Each row says its status in a plain word and its kind in a short tag, never a code.
  assert.match(ui.row("Which ward").textContent, /待填/u);
  // No tag that only repeats the status or the row's button (无依据, 待上传, 窗口填写).
  assert.doesNotMatch(ui.root.textContent, /无依据|窗口填写/u);
  assert.match(ui.row("Qualification").textContent, /待确认/u);
  assert.doesNotMatch(ui.root.textContent, /no_basis|first_wording|model_identified|needs_answer/u);
  // The same question waiting in another application: ticked per application.
  const also = ui.row("Are you able").querySelector(".review-also");
  assert.equal(also.textContent, "同时用于Bay Hospital");
  assert.equal(also.querySelector("input").checked, true);
  // Whether an answer is kept is said as it is done.
  assert.match(ui.row("Which ward").textContent, /存入答案库/u);
  assert.match(ui.row("I certify").textContent, /不保存/u);
});

test("全部 lists every row by page, each one can be changed", () => {
  const ui = setup();
  ui.button(ui.root.querySelector(".review-seg"), "全部").click();
  assert.equal(ui.rows().length, 7);
  assert.deepEqual(
    ui.root.querySelectorAll(".review-group").map((g) => g.textContent),
    ["第 1 页", "第 2 页"],
  );
  const name = ui.row("Full name");
  assert.ok(name.classList.contains("plain"));
  assert.match(name.textContent, /Ada Example/u);
  ui.button(name, "修改").click();
  assert.ok(ui.row("Full name").querySelector("input"));
  ui.button(ui.root.querySelector(".review-seg"), "待办").click();
  assert.equal(ui.rows().length, 4);
});

test("the preview lists the whole application; a library value changed asks 只改这份 or the library too", async () => {
  const ui = setup();
  ui.button(ui.root, "预览").click();
  const table = ui.root.querySelector(".review-preview table");
  const head = table.querySelectorAll("th").map((th) => th.textContent);
  assert.deepEqual(head, ["", "题目", "将填入", "来源"]);
  const rowOf = (q) =>
    ui.root
      .querySelector(".review-preview table")
      .querySelectorAll("tbody tr")
      .find((tr) => tr.textContent.includes(q));
  assert.match(rowOf("Full name").textContent, /Ada Example答案库/u);
  assert.match(rowOf("Which ward").textContent, /待填待填/u);
  assert.match(rowOf("Qualification").textContent, /Bachelor of Nursing代填/u);
  rowOf("Full name").querySelector(".review-cell").click();
  const preview = ui.root.querySelector(".review-preview");
  assert.match(preview.textContent, /只改这份同时更新答案库/u);
  const radios = preview
    .querySelectorAll("input")
    .filter((i) => i.getAttribute("type") === "radio");
  assert.equal(radios.length, 2);
  radios[1].checked = true;
  radios[1].dispatchEvent(event("change"));
  const box = preview.querySelectorAll("input").find((i) => i.getAttribute("type") === "text");
  box.value = "Ada E.";
  ui.button(ui.root.querySelector(".review-preview"), "保存").click();
  assert.match(rowOf("Full name").textContent, /Ada E\.你填的/u);
  ui.button(ui.root.querySelector(".review-preview-head"), "保存并继续").click();
  await new Promise((resolve) => setImmediate(resolve));
  const sent = ui.sent[0].body.decisions.find((d) => d.value === "Ada E.");
  assert.equal(sent.library, true);
});

test("a form remembered from this site is previewed first and confirmed with its digest", async () => {
  const item = {
    ...REVIEW(),
    formPreview: {
      digest: "fp-1",
      rows: [
        { question: "Full name", value: "Ada Example", source: "memory" },
        { question: "Licence number", value: null, source: "memory", missing: true },
      ],
    },
  };
  const ui = setup(item);
  ui.button(ui.root, "预览").click();
  const preview = ui.root.querySelector(".review-preview");
  assert.match(preview.textContent, /按上次填写预填/u);
  assert.match(preview.textContent, /Ada Example上次填写/u);
  assert.match(preview.textContent, /待填待填/u);
  ui.button(preview, "确认并填入").click();
  await Promise.resolve();
  assert.deepEqual(ui.previews, [{ id: "a1", digest: "fp-1" }]);
});

test("保存并继续 sends only what the person decided; no draft is accepted for them", async () => {
  const ui = setup();
  const confirm = ui.confirmButton();
  assert.equal(confirm.disabled, true);
  assert.match(confirm.textContent, /^保存并继续/u);
  assert.equal(ui.root.querySelector(".review-summary").textContent, "待填 2待确认 2已填 3");
  confirm.click();
  assert.equal(ui.sent.length, 0);
  const ward = ui.row("Which ward").querySelector("input");
  ward.value = "Surgical";
  ward.focus();
  ui.key(ward, "Enter");
  assert.ok(ui.row("Which ward").classList.contains("decided"));
  ui.button(ui.row("I certify"), "是").click();
  // The other application's tick taken off for the shared question, then the row accepted.
  const also = ui.row("Are you able").querySelector(".review-also input");
  also.checked = false;
  also.dispatchEvent(event("change"));
  ui.button(ui.row("Are you able"), "用这个").click();
  // What is left is the one draft nobody looked at: 待确认, not 待填.
  assert.equal(ui.root.querySelector(".review-summary").textContent, "待确认 1已填 3");
  ui.confirmButton().click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ui.sent.length, 1);
  const { body } = ui.sent[0];
  assert.equal(body.digest, ui.item.digest);
  assert.equal(body.confirmAll, undefined);
  const byKey = (q) =>
    body.decisions.find((d) => d.key === ui.item.rows.find((r) => r.question.startsWith(q)).key);
  assert.deepEqual(
    [byKey("Which ward").action, byKey("Which ward").value, byKey("Which ward").others],
    ["edit", "Surgical", true],
  );
  assert.equal(byKey("I certify").value, true);
  assert.deepEqual(byKey("Are you able").applicationIds, []);
  // The agent's draft nobody looked at is not sent.
  assert.equal(byKey("Qualification"), undefined);
  assert.equal(byKey("Full name"), undefined);
});

test("keyboard: 1–9 pick an option, Enter uses the answer and moves on; ↑/↓ and J/K move", () => {
  const ui = setup();
  const focusedQ = () => ui.root.querySelector(".review-row.focus .review-q").textContent;
  ui.row("Which ward").focus();
  ui.key(ui.doc.activeElement, "ArrowDown");
  assert.match(focusedQ(), /^I certify/u);
  // 2 = the second choice (否) of the declaration.
  ui.key(ui.doc.activeElement, "2");
  assert.ok(ui.row("I certify").classList.contains("decided"));
  assert.match(focusedQ(), /^Qualification/u);
  ui.key(ui.doc.activeElement, "Enter");
  assert.ok(ui.row("Qualification").classList.contains("decided"));
  assert.match(ui.row("Qualification").textContent, /已确认/u);
  assert.match(focusedQ(), /^Are you able/u);
  assert.equal(ui.doc.activeElement, ui.row("Are you able"));
  ui.key(ui.doc.activeElement, "k");
  ui.key(ui.doc.activeElement, "J");
  assert.match(focusedQ(), /^Are you able/u);
  ui.button(ui.row("Qualification"), "撤销").click();
  assert.ok(!ui.row("Qualification").classList.contains("decided"));
});

test("keyboard: E opens the editor; keys typed in it stay in the box; Enter saves, Esc cancels", () => {
  const ui = setup();
  ui.row("Qualification").focus();
  ui.key(ui.doc.activeElement, "e");
  const box = ui.row("Qualification").querySelector("input");
  assert.ok(box, "the editor is open");
  assert.equal(ui.doc.activeElement, box);
  assert.equal(box.value, "Bachelor of Nursing");
  for (const k of ["j", "k", "e", "E", "1", "w", "ArrowDown"]) ui.key(box, k);
  assert.equal(ui.doc.activeElement, box);
  assert.ok(!ui.row("Qualification").classList.contains("decided"));
  box.value = "Diploma";
  box.dispatchEvent(event("input"));
  ui.key(box, "Escape");
  assert.equal(ui.row("Qualification").querySelector('input[type="text"]'), null);
  assert.match(ui.row("Qualification").textContent, /Bachelor of Nursing/u);
  ui.row("Qualification").focus();
  ui.key(ui.doc.activeElement, "E");
  const again = ui.row("Qualification").querySelector("input");
  again.value = "Bachelor of Science (Nursing)";
  ui.key(again, "Enter");
  assert.ok(ui.row("Qualification").classList.contains("decided"));
  assert.match(ui.row("Qualification").textContent, /Bachelor of Science \(Nursing\)你填的/u);
  assert.match(ui.row("Qualification").textContent, /已填/u);
});

test("keyboard: Ctrl+Enter is 保存并继续, and does nothing before anything is decided", async () => {
  const ui = setup();
  ui.row("Qualification").focus();
  ui.key(ui.doc.activeElement, "Enter", { ctrlKey: true });
  await Promise.resolve();
  assert.equal(ui.sent.length, 0);
  ui.button(ui.row("I certify"), "否").click();
  ui.key(ui.root, "Enter", { ctrlKey: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ui.sent.length, 1);
});

test("window rows: 去填写 opens the field (W), 已填好 only where the program cannot read it, ticks undo", async () => {
  const filled = [];
  const undone = [];
  const app = {
    ...APP,
    handItems: [
      {
        key: "w1",
        kind: "window",
        question: "University",
        fieldKey: "uni",
        signature: "s",
        required: true,
      },
      {
        key: "w2",
        kind: "window",
        question: "Signature",
        readable: false,
        unreadKey: "u",
        required: true,
      },
      {
        key: "w3",
        kind: "upload",
        question: "Academic transcript (PDF)",
        fieldKey: "t",
        signature: "s",
        required: true,
      },
      {
        key: "r1",
        kind: "readback",
        question: "Mobile number",
        fieldKey: "m",
        signature: "s",
        written: "+65 9000 0001",
        site: "90000001",
      },
      {
        key: "v1",
        kind: "validation",
        question: "Date of birth",
        fieldKey: "d",
        signature: "s",
        note: "日期要写成 日/月/年",
        written: "2003-02-17",
        fix: "17/02/2003",
      },
      { key: "w4", kind: "window", question: "Country", fieldKey: "c", signature: "s" },
    ],
    handTicks: { w4: { at: new Date().toISOString(), value: "Singapore" } },
  };
  const ui = setup(buildReviewList(app, []), {
    handFill: async (item, key) => filled.push(key),
    undoHand: async (item, key) => undone.push(key),
  });
  const uni = ui.row("University");
  assert.match(uni.textContent, /待填/u);
  assert.doesNotMatch(uni.textContent, /窗口填写/u);
  assert.equal(ui.button(uni, "已填好"), undefined);
  ui.button(uni, "去填写").click();
  ui.row("Signature").focus();
  ui.key(ui.doc.activeElement, "w");
  assert.deepEqual(filled, ["w1", "w2"]);
  assert.ok(ui.button(ui.row("Signature"), "已填好"));
  assert.ok(ui.button(ui.row("Academic transcript"), "去上传"));
  // The site rewrote the number: written → the site's, with 用网站的.
  const mobile = ui.row("Mobile number");
  assert.match(mobile.textContent, /\+65 9000 0001 → 90000001/u);
  ui.button(mobile, "用网站的").click();
  // A site error: one plain line and the fix.
  assert.match(
    ui.row("Date of birth").textContent,
    /需修改网站报错日期要写成 日\/月\/年2003-02-17 → 17\/02\/2003/u,
  );
  // A tick read from the window can be taken back for a few seconds.
  const country = ui.row("Country");
  // 已填 is said once, by the status word.
  assert.match(country.textContent, /Singapore✓/u);
  assert.equal(country.textContent.match(/已填/gu)?.length, 1);
  ui.button(country, "撤销").click();
  await Promise.resolve();
  assert.deepEqual(undone, ["w4"]);
  ui.button(ui.row("Signature"), "已填好").click();
  ui.confirmButton().click();
  await new Promise((resolve) => setImmediate(resolve));
  const actions = Object.fromEntries(ui.sent[0].body.decisions.map((d) => [d.key, d.action]));
  assert.deepEqual(actions, { r1: "site", w2: "done" });
});

test("a refresh with the same list keeps the person's decisions and the box being typed in", () => {
  const ui = setup();
  ui.row("Qualification").focus();
  ui.key(ui.doc.activeElement, "Enter");
  ui.row("Are you able").focus();
  ui.key(ui.doc.activeElement, "e");
  const box = ui.row("Are you able").querySelector("select");
  box.value = "No";
  box.dispatchEvent(event("input"));
  const node = ui.lists.nodeFor(REVIEW());
  assert.equal(node, ui.root);
  assert.equal(ui.row("Are you able").querySelector("select"), box);
  assert.equal(box.value, "No");
  assert.ok(ui.row("Qualification").classList.contains("decided"));
  const fewer = buildReviewList(
    APP,
    ITEMS.filter((i) => i.id !== "q-ward"),
  );
  ui.lists.nodeFor(fewer);
  assert.ok(ui.row("Qualification").classList.contains("decided"));
  assert.equal(ui.row("Which ward"), undefined);
});

test("the button's words and what it sends follow the decisions", () => {
  const item = REVIEW();
  assert.equal(confirmLabel(), "保存并继续");
  const plan = reviewPlan(item, new Map());
  assert.equal(plan.blocked.length, 4);
  assert.equal(plan.send.length, 0);
  assert.deepEqual(
    choicesFor({ fieldType: "checkbox", options: [] }).map((c) => c.label),
    ["是", "否"],
  );
  assert.deepEqual(
    choicesFor({ fieldType: "radio", options: ["Yes", "No"] }).map((c) => c.value),
    ["Yes", "No"],
  );
  // Up to nine options are numbered choices (1–9); more is a box.
  assert.equal(choicesFor({ fieldType: "select", options: [..."abcdefghi"] }).length, 9);
  assert.equal(choicesFor({ fieldType: "select", options: [..."abcdefghij"] }), null);
  assert.equal(choicesFor({ fieldType: "text", options: [] }), null);
});

test("补填模式 (G) walks every open row of every list", () => {
  const doc = makeDocument();
  const h = hFor(doc);
  const lists = createReviewLists({
    h,
    document: doc,
    control: (f, initial) => {
      const node = h("input", { type: "text" });
      node.value = initial ?? "";
      return { node, read: () => node.value, set: (v) => (node.value = v) };
    },
    send: async () => {},
  });
  const page = h("div", {});
  const one = buildReviewList(APP, [ITEMS[1]]);
  const again = field("t2", "I certify again", { type: "checkbox" });
  const two = buildReviewList({ ...APP, id: "a2", org: "Bay Hospital" }, [
    card("d2", "declaration", again, {
      result: { reason: "declaration" },
      members: [{ applicationId: "a2", org: "Bay Hospital", field: again }],
    }),
  ]);
  page.append(lists.nodeFor(one), lists.nodeFor(two));
  assert.equal(lists.startTour(), true);
  assert.match(doc.activeElement.textContent, /^I certify the information/u);
  doc.activeElement.dispatchEvent(
    event("keydown", { key: "1", ctrlKey: false, metaKey: false, altKey: false }),
  );
  // That list is done: on to the next list's first open row.
  assert.match(doc.activeElement.textContent, /^I certify again/u);
});

test("a question card is hidden only while every application waiting on it has a review list", () => {
  const review = { type: "review", id: "review:a1", applicationId: "a1" };
  const mine = { id: "q1", type: "question", members: [{ applicationId: "a1" }] };
  const shared = {
    id: "q2",
    type: "question",
    members: [{ applicationId: "a1" }, { applicationId: "a2" }],
  };
  const login = { id: "l1", type: "login", members: [{ applicationId: "a1" }] };
  const upload = { id: "u1", type: "manual_upload", members: [{ applicationId: "a1" }] };
  // Every open item of an application is in its one checklist: uploads and window cards too.
  assert.deepEqual([...coveredCards([review, mine, shared, login, upload])], ["q1", "u1"]);
  assert.deepEqual([...coveredCards([mine, shared])], []);
});

// ---- What the first walkthrough found on screen -------------------------------------------
test("after 保存并继续 the decisions are done: the button is off, nothing is sent twice", async () => {
  const ui = setup(REVIEW(), {
    send: async (it, body) => {
      ui.sent.push({ id: it.applicationId, body });
      return { ok: true, results: body.decisions.map((d) => ({ key: d.key, ok: true })) };
    },
  });
  ui.button(ui.row("I certify"), "是").click();
  assert.ok(!ui.confirmButton().disabled);
  ui.confirmButton().click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ui.sent.length, 1);
  // The server's list has not come back yet: the decision sent is not kept for another press.
  assert.equal(ui.confirmButton().disabled, true);
  ui.confirmButton().click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ui.sent.length, 1);
});

test("a row says each thing once: no 改 beside an open box, no source the tag already names", () => {
  const ui = setup();
  // The free-text question has its box open with 保存; a second 改 would start the same edit.
  const ward = ui.row("Which ward");
  assert.ok(ward.querySelector("input"));
  assert.equal(ui.button(ward, "改"), undefined);
  // The agent's draft: tagged 代填 once, not tagged and sourced.
  const study = ui.row("Qualification");
  assert.equal(study.textContent.match(/代填/gu)?.length, 1, study.textContent);
});

test("an optional row offers 留空; a required one does not", async () => {
  const optional = field("nick", "Preferred nickname", { required: false });
  const item = buildReviewList(APP, [...ITEMS, card("q-nick", "question", optional)]);
  const ui = setup(item);
  assert.equal(ui.button(ui.row("Which ward"), "留空"), undefined);
  const nick = ui.row("Preferred nickname");
  ui.button(nick, "留空").click();
  assert.match(ui.row("Preferred nickname").textContent, /留空/u);
  ui.confirmButton().click();
  await new Promise((resolve) => setImmediate(resolve));
  const sent = ui.sent[0].body.decisions.find((d) => d.key === nick.dataset.rowKey);
  assert.equal(sent.action, "skip");
});

test("a search box is answered in the list too; 去填写 stays as the other way", async () => {
  const app = {
    ...APP,
    handItems: [
      {
        key: "s1",
        kind: "window",
        question: "University",
        fieldKey: "uni",
        signature: "s",
        required: true,
        searchable: true,
        note: "没有与“NUS”一致的选项",
      },
    ],
  };
  const ui = setup(buildReviewList(app, []));
  const row = ui.row("University");
  assert.match(row.textContent, /需点选/u);
  assert.match(row.textContent, /没有与“NUS”一致的选项/u);
  assert.ok(ui.button(row, "去填写"));
  const box = row.querySelector("input");
  box.value = "National University of Singapore";
  box.focus();
  ui.key(box, "Enter");
  ui.confirmButton().click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(ui.sent[0].body.decisions[0], {
    key: "s1",
    action: "edit",
    value: "National University of Singapore",
    others: false,
  });
});

test("the preview's colour column is its own class, not the page's round .mark badge", () => {
  const ui = setup();
  ui.button(ui.root, "预览").click();
  const table = ui.root.querySelector(".review-table");
  assert.ok(table.querySelector("th.review-mark"));
  assert.equal(table.querySelector(".mark"), null);
});

test("a long answer the agent wrote shows its text and one 代填, never a stray word", () => {
  const text = "I trained on a surgical ward. ".repeat(8);
  const app = {
    ...APP,
    answers: [
      {
        fieldKey: "why",
        signature: "s-why",
        question: "Why are you interested in Harbour Clinic?",
        type: "textarea",
        answer: text,
        source: "agent_text",
        page: "p1",
      },
    ],
  };
  const item = buildReviewList(app, [], {
    agentFills: [{ fieldKey: "why", signature: "s-why", how: "own", value: text, approved: false }],
  });
  const ui = setup(item);
  const row = ui.row("Why are you interested");
  assert.match(row.textContent, /I trained on a surgical ward/u);
  assert.equal(row.textContent.match(/代填/gu)?.length, 1);
  assert.doesNotMatch(ui.root.textContent, /null|undefined/u);
});
