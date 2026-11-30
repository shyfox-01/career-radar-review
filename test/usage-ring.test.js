// The usage ring in the top bar (public/usage-ring.js): how full it is, its colour band, the
// plain sentence the card opens with, the paused and local-only looks, the numbers layer and
// the pause banner's two ways on.
import test from "node:test";
import assert from "node:assert/strict";
import {
  RING_LENGTH,
  bars,
  escalationText,
  headline,
  numbers,
  pauseBanner,
  resetText,
  ringState,
  ringSvg,
  savedText,
  subline,
  tierRows,
  tierText,
  unitText,
  usageCard,
} from "../public/usage-ring.js";
import { demoWalletStatus } from "../src/apply/demo.js";

const NOW = Date.parse("2026-11-22T06:00:00.000Z");
const status = (patch = {}, wallet = {}) => {
  const base = demoWalletStatus(NOW);
  return { ...base, ...patch, wallet: { ...base.wallet, ...wallet } };
};
const free = () =>
  status(
    {
      tiers: {
        floor: {
          label: "本机 · qwen3.5:9b",
          model: "qwen3.5:9b",
          provider: "ollama",
          free: true,
          calls: 12,
        },
      },
      moreAtThisModel: null,
    },
    {
      id: "local",
      name: "本机",
      unit: "none",
      free: true,
      weekly: null,
      allowanceToday: null,
      remainingShare: 1,
    },
  );

test("the ring's arc is the share left today; above 30% it is normal, at or below it is low", () => {
  const normal = ringState(status());
  assert.equal(normal.mode, "normal");
  assert.equal(normal.share, 0.64);
  assert.equal(normal.offset, Math.round(RING_LENGTH * 0.36 * 100) / 100);
  assert.equal(normal.name, "Codex 会员");
  assert.equal(normal.usage, "今日剩余 64%");
  const edge = ringState(status({}, { remainingShare: 0.3 }));
  assert.equal(edge.mode, "low");
  const low = ringState(status({ moreAtThisModel: 3 }, { remainingShare: 0.2 }));
  assert.equal(low.mode, "low");
  assert.equal(low.usage, "今日剩余 20% · 约 3 份");
  // Out-of-range readings are clamped, never drawn past the circle.
  assert.equal(ringState(status({}, { remainingShare: 1.7 })).offset, 0);
  assert.equal(ringState(status({}, { remainingShare: -1 })).offset, RING_LENGTH);
  // No wallet to show: the chip stays the screening AI's dot.
  assert.equal(ringState(null), null);
  assert.equal(ringState({ available: false }), null);
});

test("local only: a full ring, the model's name and 免费; the card says no money was spent", () => {
  const ring = ringState(free());
  assert.deepEqual(
    [ring.mode, ring.share, ring.offset, ring.name, ring.usage],
    ["free", 1, 0, "本机 · qwen3.5:9b", "今日 12 次 · 免费"],
  );
  assert.equal(headline(free()), "今日仅用本机模型，免费");
  assert.equal(subline(free()), null);
  assert.deepEqual(tierRows(free()), [
    { tier: "基础模型", model: "本机 · qwen3.5:9b", calls: "12 次", free: true, cost: "免费" },
  ]);
  // Bars count calls when nothing is spent.
  assert.match(bars(free())[0].tip, /\d+ 次 · 免费$/u);
});

test("paused: the danger ring with a pause mark, and the reason in the chip and the card", () => {
  const paused = demoWalletStatus(NOW, { paused: true });
  const ring = ringState(paused);
  assert.deepEqual(
    [ring.mode, ring.offset, ring.usage],
    ["paused", RING_LENGTH, "已暂停 · 已达本周上限"],
  );
  assert.equal(headline(paused), `已达本周上限，${resetText(paused.wallet.resetsAt)} 重置`);
  const daily = status({}, { paused: true, pauseReason: "daily" });
  assert.equal(ringState(daily).usage, "已暂停 · 今日额度已用完");
  assert.equal(headline(daily), "今日额度已用完，明天自动继续");
  // No "about N more" while paused.
  assert.equal(subline(paused), null);
});

test("the card's first line picks one sentence for the situation", () => {
  assert.equal(headline(status()), "今日已填 6 份，平均每份占今日额度 6%");
  assert.equal(
    headline(status({ moreAtThisModel: 2 }, { remainingShare: 0.25 })),
    "今日额度即将用完，约够 2 份",
  );
  assert.equal(headline(status({ applicationsToday: 0, averageUnits: null })), "今日未使用");
  const usd = status(
    { averageUnits: 0.042 },
    { id: "claude-plan", name: "Claude 会员", unit: "usd", weekly: null, allowanceToday: 1 },
  );
  assert.equal(headline(usd), "今日已填 6 份，平均每份约 0.042 美元");
  assert.deepEqual(subline(status()), {
    text: "按当前高级模型（gpt-6.1-sol），约还能填 ",
    strong: "10 份",
  });
});

test("tiers, bars, escalations and savings say it in Chinese with the wallet's unit", () => {
  const rows = tierRows(status());
  assert.deepEqual(rows[1], {
    tier: "高级模型",
    model: "Codex · gpt-6.1-sol · 低",
    calls: "3 次",
    free: false,
    cost: "今日额度 36%",
  });
  assert.equal(
    tierText({ label: "Codex · gpt-6.2-sol · xhigh", effort: "xhigh" }),
    "Codex · gpt-6.2-sol · 很高",
  );
  assert.equal(tierText({ label: "本机 · qwen3.5:9b" }), "本机 · qwen3.5:9b");
  const list = bars(status());
  assert.equal(list.length, 6);
  // Oldest on the left, the newest solid; the tallest is the costliest.
  assert.equal(list.at(-1).org, "海港银行");
  assert.equal(list.at(-1).current, true);
  assert.equal(list.filter((b) => b.current).length, 1);
  assert.equal(Math.max(...list.map((b) => b.height)), 100);
  assert.equal(list.find((b) => b.org === "青石资本").height, 100);
  assert.ok(list.every((b) => b.height >= 6));
  assert.equal(list.find((b) => b.org === "青石资本").tip, "青石资本 · 13%");
  assert.equal(escalationText(status()), "今日改用高级模型 4 次，3 次成功");
  assert.equal(escalationText(status({ escalations: { count: 0 } })), null);
  assert.equal(savedText(status({ savedByLocal: 0.31 })), "本机模型节省约 0.31 美元");
  assert.equal(savedText(status()), null);
  assert.equal(unitText(0.01, status()), "今日额度 <1%");
});

test("看数字: the weekly meter for Codex and today's numbers, with estimates said so", () => {
  const n = numbers(status());
  assert.deepEqual(n.rows[0], ["Codex 本周已用（Codex 记录）", "57%"]);
  assert.deepEqual(n.rows[1], ["本周上限", "80%"]);
  assert.equal(n.rows[2][0], "本周重置");
  assert.deepEqual(n.meter, { used: 0.57, line: 0.8 });
  assert.ok(n.rows.some(([label, value]) => label === "今日额度" && value === "本周额度的 5%"));
  assert.ok(n.rows.some(([label]) => label === "本机模型用量（token）"));
  assert.deepEqual(n.notes, []);
  const guess = numbers(status({ priced: false }, { estimateOnly: true }));
  assert.match(guess.rows[0][0], /估算/u);
  assert.deepEqual(guess.notes, ["无法读取 Codex 用量，按估算", "未设置价格，按估算"]);
});

test("the pause banner offers 调整本周上限 or 提高今日额度, and 仅用基础模型 only for a local floor", () => {
  assert.equal(pauseBanner(status()), null);
  const reserve = pauseBanner(demoWalletStatus(NOW, { paused: true }));
  assert.equal(reserve.walletId, "codex-plan");
  assert.equal(reserve.title, "Codex 本周额度已用 80%，申请助手已暂停");
  assert.match(reserve.detail, /重置，剩余额度保留给你，进度已保存$/u);
  assert.deepEqual(
    reserve.actions.map((a) => [a.id, a.label]),
    [
      ["settings", "调整本周上限"],
      ["floor_only", "仅用基础模型继续"],
    ],
  );
  const daily = pauseBanner(
    status({ canFloorOnly: false }, { paused: true, pauseReason: "daily", unit: "usd" }),
  );
  assert.deepEqual(
    daily.actions.map((a) => a.label),
    ["提高今日额度"],
  );
  assert.match(daily.detail, /明天自动继续/u);
  const quota = pauseBanner(
    status(
      { canFloorOnly: false },
      { paused: true, pauseReason: "quota_error", name: "Claude 会员" },
    ),
  );
  assert.equal(quota.title, "Claude 会员：额度已用完，申请助手已暂停");
});

// A small DOM for the ring and the card.
class El {
  constructor(tag) {
    this.tag = tag;
    this.attrs = {};
    this.children = [];
    this.listeners = {};
    this.className = "";
  }
  setAttribute(key, value) {
    this.attrs[key] = String(value);
  }
  getAttribute(key) {
    return this.attrs[key] ?? null;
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
  addEventListener(name, fn) {
    this.listeners[name] = fn;
  }
  all(test) {
    return this.children.flatMap((c) =>
      typeof c === "string" ? [] : [...(test(c) ? [c] : []), ...c.all(test)],
    );
  }
}
const doc = { createElement: (tag) => new El(tag), createElementNS: (_, tag) => new El(tag) };
function h(tag, props = {}, ...children) {
  const element = doc.createElement(tag);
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

test("the ring is drawn as an arc over a track, with a pause mark only when paused", () => {
  const normal = ringSvg(doc, ringState(status()));
  assert.equal(normal.getAttribute("class"), "ring normal");
  const arc = normal.children.find((c) => c.getAttribute("class") === "ring-arc");
  assert.equal(Number(arc.getAttribute("stroke-dashoffset")), ringState(status()).offset);
  assert.equal(normal.all((c) => c.getAttribute("class") === "ring-pause").length, 0);
  const paused = ringSvg(doc, ringState(demoWalletStatus(NOW, { paused: true })));
  assert.equal(paused.getAttribute("class"), "ring paused");
  assert.equal(paused.all((c) => c.getAttribute("class") === "ring-pause").length, 1);
});

test("the card puts the plain words first and the numbers behind 看数字", () => {
  let opened = null;
  const nodes = usageCard(h, status({ savedByLocal: 0.31 }), {
    onToggle: (open) => {
      opened = open;
    },
  });
  assert.equal(nodes[0].className, "usage-headline");
  assert.equal(nodes[0].textContent, "今日已填 6 份，平均每份占今日额度 6%");
  const classes = nodes.map((n) => n.className);
  assert.deepEqual(classes, [
    "usage-headline",
    "usage-subline",
    "usage-saved",
    "usage-tiers",
    "usage-bars-wrap",
    "usage-escalations",
    "usage-numbers",
  ]);
  const details = nodes.at(-1);
  assert.equal(details.open, false);
  assert.equal(details.children[0].textContent, "详细数据");
  details.open = true;
  details.listeners.toggle();
  assert.equal(opened, true);
  const bar = nodes[4].all(
    (c) => String(c.className).startsWith("usage-bar ") || c.className === "usage-bar",
  );
  assert.equal(bar.length, 6);
  assert.ok(bar.every((b) => /^height:\d+%$/u.test(b.getAttribute("style"))));
  // Local only: no bars of money, no numbers layer for a wallet that has none.
  const local = usageCard(h, free());
  assert.equal(local[0].textContent, "今日仅用本机模型，免费");
  assert.ok(!local.some((n) => n.className === "usage-subline"));
});
