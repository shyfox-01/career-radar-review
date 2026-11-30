// The usage ring in the top bar: how much of today's allowance for the application helper is
// left in the wallet it uses (GET /api/ai/wallet-status), with a card that says it in plain
// words first and gives the numbers second. The functions that work out what to show are pure
// and tested in Node; the ones at the bottom build the DOM from them.

// The ring is 20 px with a 2.5 px stroke and r = 7.5, so its circumference is 2π·7.5.
export const RING_LENGTH = 47.12;
const LOW_SHARE = 0.3;
const LOW_SENTENCE = 0.25;

const clamp = (n) => Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0));
const percent = (share) => Math.round(clamp(share) * 100);

export function usd(value) {
  const n = Number(value) || 0;
  if (n > 0 && n < 0.001) return "不到 0.001 美元";
  return `${n.toFixed(n < 0.1 ? 3 : 2)} 美元`;
}

// "11 月 25 日 02:14", in the computer's own time.
export function resetText(iso) {
  const date = new Date(iso ?? NaN);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const modelName = (tier) => (tier ? String(tier.model ?? tier.label ?? "") : "");

// A spend in the wallet's own unit, said the way the card says it.
export function unitText(units, status) {
  const wallet = status?.wallet ?? {};
  if (wallet.free || wallet.unit === "none") return "免费";
  if (wallet.unit === "percent") {
    const allowance = wallet.allowanceToday;
    if (!allowance) return `本周额度 ${round1(units)}%`;
    const share = (Number(units) || 0) / allowance;
    return share > 0 && share < 0.01 ? "今日额度 <1%" : `今日额度 ${percent(share)}%`;
  }
  return usd(units);
}
const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

// What the chip shows: ring mode and fill, the name and the short usage words.
export function ringState(status) {
  if (!status?.available || !status.wallet) return null;
  const wallet = status.wallet;
  const floor = status.tiers?.floor ?? null;
  if (wallet.free) {
    const calls = (status.tiers?.floor?.calls ?? 0) + (status.tiers?.ceiling?.calls ?? 0);
    return {
      mode: "free",
      share: 1,
      offset: 0,
      name: `本机 · ${modelName(floor)}`,
      usage: calls ? `今日 ${calls} 次 · 免费` : "免费",
      title: "本机模型，免费",
    };
  }
  if (wallet.paused) {
    return {
      mode: "paused",
      share: 0,
      offset: RING_LENGTH,
      name: wallet.name,
      usage: wallet.pauseReason === "daily" ? "已暂停 · 今日额度已用完" : "已暂停 · 已达本周上限",
      title: "已暂停，进度已保存",
    };
  }
  const share = clamp(wallet.remainingShare ?? 1);
  const low = share <= LOW_SHARE;
  const more = status.moreAtThisModel;
  return {
    mode: low ? "low" : "normal",
    share,
    offset: Math.round(RING_LENGTH * (1 - share) * 100) / 100,
    name: wallet.name,
    usage: `今日剩余 ${percent(share)}%${low && Number.isFinite(more) ? ` · 约 ${more} 份` : ""}`,
    title: `今日额度剩余 ${percent(share)}%`,
  };
}

// The card's first line: one plain sentence for the situation.
export function headline(status) {
  const wallet = status?.wallet;
  if (!wallet) return "";
  if (wallet.paused) {
    const when = resetText(wallet.resetsAt);
    if (wallet.pauseReason === "daily") return "今日额度已用完，明天自动继续";
    return `已达本周上限${when ? `，${when} 重置` : ""}`;
  }
  if (wallet.free) return "今日仅用本机模型，免费";
  const share = clamp(wallet.remainingShare ?? 1);
  const more = status.moreAtThisModel;
  if (share <= LOW_SENTENCE)
    return `今日额度即将用完${Number.isFinite(more) ? `，约够 ${more} 份` : ""}`;
  const n = status.applicationsToday ?? 0;
  if (!n) return "今日未使用";
  if (status.averageUnits == null) return `今日已填 ${n} 份`;
  return wallet.unit === "percent"
    ? `今日已填 ${n} 份，平均每份占${unitText(status.averageUnits, status)}`
    : `今日已填 ${n} 份，平均每份约 ${usd(status.averageUnits)}`;
}

export function subline(status) {
  const ceiling = status?.tiers?.ceiling;
  if (!ceiling || ceiling.free || status.wallet?.paused) return null;
  if (!Number.isFinite(status.moreAtThisModel)) return null;
  return {
    text: `按当前高级模型（${modelName(ceiling)}），约还能填 `,
    strong: `${status.moreAtThisModel} 份`,
  };
}

// How hard the model thinks, said in Chinese: the server's labels end in low/medium/high.
const EFFORTS = { low: "低", medium: "中", high: "高", xhigh: "很高" };
export function tierText(tier) {
  const label = String(tier?.label ?? tier?.model ?? "");
  const effort = tier?.effort;
  if (!effort || !EFFORTS[effort] || !label.endsWith(` · ${effort}`)) return label;
  return `${label.slice(0, -effort.length)}${EFFORTS[effort]}`;
}

export function tierRows(status) {
  const rows = [];
  for (const [key, label] of [
    ["floor", "基础模型"],
    ["ceiling", "高级模型"],
  ]) {
    const tier = status?.tiers?.[key];
    if (!tier) continue;
    rows.push({
      tier: label,
      // The count stands apart, so a long model name is cut before it and never the count.
      model: tierText(tier),
      calls: `${tier.calls ?? 0} 次`,
      free: Boolean(tier.free),
      cost: tier.free ? "免费" : unitText(tier.units ?? 0, status),
    });
  }
  return rows;
}

// The last applications as small bars, oldest on the left; the height is the spend (calls
// when the wallet is free), the newest one solid.
export function bars(status) {
  const list = [...(status?.applications ?? [])].slice(0, 8).reverse();
  if (!list.length) return [];
  const free = status.wallet?.free;
  const metric = (a) =>
    free || a.unit === "none"
      ? (a.calls?.floor ?? 0) + (a.calls?.ceiling ?? 0)
      : Number(a.units) || 0;
  const max = Math.max(...list.map(metric), 0);
  return list.map((a, i) => ({
    org: a.org ?? "申请",
    height: max > 0 ? Math.max(6, Math.round((metric(a) / max) * 100)) : 6,
    tip: `${a.org ?? "申请"} · ${
      free || a.unit === "none"
        ? `${metric(a)} 次 · 免费`
        : unitText(a.units, status).replace(/^今日额度\s*/u, "")
    }`,
    current: i === list.length - 1,
  }));
}

export function escalationText(status) {
  const e = status?.escalations;
  if (!e?.count) return null;
  return `今日改用高级模型 ${e.count} 次，${e.passed ?? 0} 次成功`;
}

export function savedText(status) {
  const saved = status?.savedByLocal;
  if (!(saved > 0)) return null;
  return `本机模型节省约 ${usd(saved)}`;
}

// The second layer ("看数字"): label and value pairs, plus the weekly meter for Codex.
export function numbers(status) {
  const wallet = status?.wallet ?? {};
  const rows = [];
  let meter = null;
  if (wallet.weekly) {
    const used = wallet.weekly.usedPercent;
    rows.push([
      `Codex 本周已用（${wallet.estimateOnly ? "估算" : "Codex 记录"}）`,
      used == null ? "无法读取" : `${round1(used)}%`,
    ]);
    meter = { used: clamp((used ?? 0) / 100), line: clamp((wallet.weekly.line ?? 80) / 100) };
    rows.push(["本周上限", `${wallet.weekly.line ?? 100 - (wallet.weekly.reserve ?? 20)}%`]);
    const reset = resetText(wallet.resetsAt);
    if (reset) rows.push(["本周重置", reset]);
  }
  if (!wallet.free && wallet.allowanceToday != null) {
    rows.push([
      "今日额度",
      wallet.unit === "percent"
        ? `本周额度的 ${round1(wallet.allowanceToday)}%`
        : usd(wallet.allowanceToday),
    ]);
    rows.push([
      wallet.unit === "percent" ? "今日已用（估算）" : "今日已用",
      wallet.unit === "percent" ? `${round1(wallet.usedToday)}%` : usd(wallet.usedToday),
    ]);
  }
  if (wallet.topUpUsd != null) rows.push(["充值金额", usd(wallet.topUpUsd)]);
  if (status?.local?.tokens)
    rows.push(["本机模型用量（token）", status.local.tokens.toLocaleString("en-US")]);
  const notes = [];
  if (wallet.estimateOnly || wallet.readingProblem) notes.push("无法读取 Codex 用量，按估算");
  if (status?.priced === false) notes.push("未设置价格，按估算");
  return { rows, meter, notes };
}

// The banner at the top of the 申请 page while the wallet is paused, with its two ways on.
export function pauseBanner(status) {
  const wallet = status?.wallet;
  if (!wallet?.paused) return null;
  const when = resetText(wallet.resetsAt);
  const title =
    wallet.pauseReason === "reserve"
      ? `Codex 本周额度已用 ${wallet.weekly?.line ?? 80}%，申请助手已暂停`
      : wallet.pauseReason === "daily"
        ? "今日额度已用完，申请助手已暂停"
        : `${wallet.name}：额度已用完，申请助手已暂停`;
  const detail = [
    wallet.pauseReason === "daily" ? "明天自动继续" : when ? `${when} 重置` : null,
    wallet.pauseReason === "reserve" ? "剩余额度保留给你" : null,
    "进度已保存",
  ]
    .filter(Boolean)
    .join("，");
  const actions = [];
  if (wallet.pauseReason === "reserve") actions.push({ id: "settings", label: "调整本周上限" });
  else if (wallet.pauseReason === "daily") actions.push({ id: "settings", label: "提高今日额度" });
  if (status.canFloorOnly)
    actions.push({ id: "floor_only", label: "仅用基础模型继续", primary: true });
  return { walletId: wallet.id, title, detail, actions };
}

// ---- DOM ------------------------------------------------------------------------------

const SVG = "http://www.w3.org/2000/svg";
function svg(document, tag, attrs = {}) {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}

// The ring itself; `state` from ringState.
export function ringSvg(document, state) {
  const root = svg(document, "svg", {
    class: `ring ${state.mode}`,
    viewBox: "0 0 20 20",
    "aria-hidden": "true",
    "data-share": state.share,
  });
  root.append(
    svg(document, "circle", { class: "ring-track", cx: 10, cy: 10, r: 7.5 }),
    svg(document, "circle", {
      class: "ring-arc",
      cx: 10,
      cy: 10,
      r: 7.5,
      "stroke-dasharray": RING_LENGTH,
      "stroke-dashoffset": state.offset,
    }),
  );
  if (state.mode === "paused") {
    const mark = svg(document, "g", { class: "ring-pause", transform: "rotate(90 10 10)" });
    mark.append(
      svg(document, "rect", { x: 7.4, y: 6.6, width: 1.8, height: 6.8, rx: 0.9 }),
      svg(document, "rect", { x: 10.8, y: 6.6, width: 1.8, height: 6.8, rx: 0.9 }),
    );
    root.append(mark);
  }
  return root;
}

// The card's content for the popover; `actions` adds the buttons at the bottom.
export function usageCard(h, status, { open = false, onToggle = () => {} } = {}) {
  const nodes = [h("p", { class: "usage-headline", text: headline(status) })];
  const sub = subline(status);
  if (sub) nodes.push(h("p", { class: "usage-subline" }, sub.text, h("b", { text: sub.strong })));
  const saved = savedText(status);
  if (saved) nodes.push(h("p", { class: "usage-saved", text: saved }));
  const tiers = tierRows(status);
  if (tiers.length)
    nodes.push(
      h(
        "div",
        { class: "usage-tiers" },
        tiers.map((row) =>
          h(
            "div",
            { class: "usage-tier" },
            h("span", { class: "usage-tier-name", text: row.tier }),
            h(
              "span",
              { class: "usage-tier-what" },
              h("span", { class: "usage-tier-model", text: row.model, title: row.model }),
              h("span", { class: "usage-tier-calls", text: ` · ${row.calls}` }),
            ),
            row.free
              ? h("span", { class: "usage-free", text: "免费" })
              : h("span", { class: "usage-tier-cost", text: row.cost }),
          ),
        ),
      ),
    );
  const list = bars(status);
  if (list.length)
    nodes.push(
      h(
        "div",
        { class: "usage-bars-wrap" },
        h(
          "div",
          { class: "usage-bars-title" },
          h("span", { text: "每份申请用量" }),
          h("span", { text: `最近 ${list.length} 份` }),
        ),
        h(
          "div",
          { class: "usage-bars", role: "list" },
          list.map((bar) =>
            h("span", {
              class: `usage-bar${bar.current ? " current" : ""}`,
              role: "listitem",
              style: `height:${bar.height}%`,
              "aria-label": bar.tip,
              "data-bar-tip": bar.tip,
            }),
          ),
        ),
        h(
          "div",
          { class: "usage-bar-names", "aria-hidden": "true" },
          list.map((bar) => h("span", { text: bar.org })),
        ),
      ),
    );
  const escalation = escalationText(status);
  if (escalation) {
    const e = status.escalations;
    nodes.push(
      h(
        "p",
        { class: "usage-escalations" },
        h(
          "span",
          { class: "usage-dots", "aria-hidden": "true" },
          Array.from({ length: Math.min(e.count, 8) }, (_, i) =>
            h("i", { class: i < (e.passed ?? 0) ? "" : "miss" }),
          ),
        ),
        escalation,
      ),
    );
  }
  const n = numbers(status);
  if (n.rows.length || n.notes.length) {
    const details = h("details", { class: "usage-numbers" });
    details.open = open;
    details.addEventListener("toggle", () => onToggle(details.open));
    const grid = h("div", { class: "usage-kv" });
    n.rows.forEach(([label, value], i) => {
      grid.append(h("span", { text: label }), h("b", { text: value }));
      if (i === 0 && n.meter)
        grid.append(
          h(
            "span",
            { class: "usage-meter", "aria-hidden": "true" },
            h("span", { class: "usage-meter-used", style: `width:${percent(n.meter.used)}%` }),
            h("span", { class: "usage-meter-line", style: `left:${percent(n.meter.line)}%` }),
          ),
        );
    });
    details.append(
      h("summary", { text: "详细数据" }),
      grid,
      ...n.notes.map((text) => h("p", { class: "usage-note", text })),
    );
    nodes.push(details);
  }
  return nodes;
}
