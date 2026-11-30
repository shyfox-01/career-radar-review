// 额度设置 (public/budget-settings.js): the floor and ceiling to pick from, the same-source rule
// said before saving, and what a save sends (only the wallet numbers the person changed).
import test from "node:test";
import assert from "node:assert/strict";
import {
  createBudgetSettings,
  tierFromKey,
  tierOptions,
  tierWarning,
} from "../public/budget-settings.js";
import { demoTiersView } from "../src/apply/demo.js";

class El {
  constructor(tag) {
    this.tag = tag;
    this.attrs = {};
    this.children = [];
    this.listeners = {};
    this.value = "";
    this.checked = false;
    this.hidden = false;
    this.disabled = false;
  }
  setAttribute(key, value) {
    this.attrs[key] = String(value);
    if (key === "id") this.id = String(value);
  }
  set textContent(value) {
    this.children = [String(value)];
  }
  get textContent() {
    return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes) {
    this.children = nodes;
  }
  addEventListener(name, fn) {
    (this.listeners[name] ??= []).push(fn);
  }
  async fire(name) {
    for (const fn of this.listeners[name] ?? []) await fn({});
  }
  find(test) {
    for (const c of this.children) {
      if (typeof c === "string") continue;
      if (test(c)) return c;
      const inner = c.find(test);
      if (inner) return inner;
    }
    return null;
  }
}
function h(tag, props = {}, ...children) {
  const element = new El(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") element.className = value;
    else if (key === "text") element.textContent = value;
    else if (key.startsWith("on")) element.addEventListener(key.slice(2), value);
    else element.setAttribute(key, value);
  }
  element.append(...children.flat().filter((c) => c !== null && c !== undefined));
  return element;
}

test("every model to pick from is listed by source, with efforts in Chinese", () => {
  const options = tierOptions(demoTiersView());
  assert.ok(options.some((o) => o.label === "本机 · qwen3.5:9b" && o.group === "本机（免费）"));
  assert.ok(options.some((o) => o.label === "Codex 会员 · gpt-6.1-sol · 中"));
  assert.ok(!options.some((o) => /medium|high|low/u.test(o.label)));
  // A saved choice no longer offered stays selectable.
  const view = demoTiersView();
  view.tiers.ceiling = { provider: "codex-cli", model: "gpt-old", effort: "high" };
  assert.ok(tierOptions(view).some((o) => o.group === "当前设置" && /gpt-old · 高/u.test(o.label)));
});

test("a ceiling from another source than a paid floor is refused before saving", () => {
  const local = { provider: "ollama", model: "qwen3.5:9b" };
  const codex = { provider: "codex-cli", model: "gpt-6.2-sol", effort: "medium" };
  const claude = { provider: "claude-cli", model: "claude-sonnet-5-5" };
  assert.equal(tierWarning(local, codex), null);
  assert.equal(tierWarning(codex, { ...codex, effort: "high" }), null);
  assert.equal(tierWarning(codex, claude), "高级模型需与基础模型使用同一会员或 API key");
  assert.equal(tierWarning(null, codex), "请选择基础模型和高级模型");
  assert.deepEqual(tierFromKey(JSON.stringify(["codex-cli", "gpt-6.2-sol", "low"])), {
    provider: "codex-cli",
    model: "gpt-6.2-sol",
    effort: "low",
  });
});

test("a save sends the tiers, the opt-in, and only the wallet numbers that changed", async () => {
  const calls = [];
  const toasts = [];
  let savedCount = 0;
  const root = new El("div");
  const settings = createBudgetSettings({
    h,
    root,
    toast: (text, bad) => toasts.push([text, Boolean(bad)]),
    saved: () => savedCount++,
    request: async (url, options = {}) => {
      calls.push({
        url,
        method: options.method ?? "GET",
        body: options.body && JSON.parse(options.body),
      });
      return demoTiersView();
    },
  });
  await settings.load();
  const byId = (id) => root.find((n) => n.id === id);
  const floor = byId("budget-floor");
  const reserve = byId("budget-codex-plan-reserve");
  assert.ok(floor && reserve);
  assert.equal(reserve.value, "20");
  assert.match(root.textContent, /本周上限：80%/u);
  // Reserve lowered to 10: the hint follows as it is typed.
  reserve.value = "10";
  await reserve.fire("input");
  assert.match(root.textContent, /本周上限：90%/u);
  byId("budget-plan-facts").checked = true;
  const save = root.find((n) => n.tag === "button" && n.textContent === "保存");
  await save.fire("click");
  const put = calls.find((c) => c.method === "PUT");
  assert.ok(put, "a PUT was sent");
  assert.equal(put.url, "/api/ai/tiers");
  assert.equal(put.body.tiers.allowPlanFacts, true);
  assert.deepEqual(put.body.tiers.floor, demoTiersView().tiers.floor);
  assert.deepEqual(put.body.wallets, { "codex-plan": { reserve: 10 } });
  assert.deepEqual(toasts.at(-1), ["已保存", false]);
  assert.equal(savedCount, 1);
  // A paid floor with a ceiling from another source is not sent; the rule is shown instead.
  const before = calls.length;
  byId("budget-floor").value = JSON.stringify(["codex-cli", "gpt-6.2-sol", "low"]);
  byId("budget-ceiling").value = JSON.stringify(["claude-cli", "claude-sonnet-5-5", null]);
  await root.find((n) => n.tag === "button" && n.textContent === "保存").fire("click");
  assert.equal(calls.length, before);
  assert.match(root.textContent, /高级模型需与基础模型使用同一会员或 API key/u);
});
