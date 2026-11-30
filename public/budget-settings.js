// 额度设置 for the application helper (GET/PUT /api/ai/tiers): whether the agent fills the
// forms (off until the person turns it on), the agent model that drives each page and the
// stronger model a page goes to once when the first one did not finish, how much of each
// wallet the helper may use a day, the Codex reserve line, and whether plan models may see
// the person's confirmed answers and resume sections.

const EFFORTS = { low: "低", medium: "中", high: "高", xhigh: "很高" };
const LOCAL = "ollama";

const tierKey = (tier) =>
  tier ? JSON.stringify([tier.provider, tier.model, tier.effort ?? null]) : "";
export const tierFromKey = (key) => {
  try {
    const [provider, model, effort] = JSON.parse(key);
    return { provider, model, ...(effort ? { effort } : {}) };
  } catch {
    return null;
  }
};

// Every model the person can pick, by source: this computer, each plan with its efforts, each
// API key's model.
export function tierOptions(view) {
  const c = view?.candidates ?? {};
  const out = [];
  for (const model of c.local ?? [])
    out.push({ group: "本机（免费）", label: `本机 · ${model}`, tier: { provider: LOCAL, model } });
  for (const plan of c.plans ?? [])
    for (const entry of plan.models ?? [])
      for (const effort of entry.efforts ?? [])
        out.push({
          group: plan.name,
          label: `${plan.name} · ${entry.model} · ${EFFORTS[effort] ?? effort}`,
          tier: { provider: plan.provider, model: entry.model, effort },
        });
  for (const api of c.apis ?? [])
    if (api.model)
      out.push({
        group: api.name,
        label: `${api.name} · ${api.model}`,
        tier: { provider: api.provider, model: api.model },
      });
  // A saved choice stays selectable even when it is no longer offered.
  for (const tier of [view?.tiers?.floor, view?.tiers?.ceiling])
    if (tier && !out.some((o) => tierKey(o.tier) === tierKey(tier)))
      out.push({
        group: "当前设置",
        label: [tier.provider === LOCAL ? "本机" : tier.provider, tier.model, EFFORTS[tier.effort]]
          .filter(Boolean)
          .join(" · "),
        tier,
      });
  return out;
}

const walletOf = (tier) =>
  !tier
    ? null
    : tier.provider === LOCAL
      ? "local"
      : tier.provider === "codex-cli"
        ? "codex-plan"
        : tier.provider === "claude-cli"
          ? "claude-plan"
          : `api:${tier.provider}`;

// The same rule the server keeps (src/ai/tiers.js tierProblem), said before saving.
export function tierWarning(floor, ceiling) {
  if (!floor || !ceiling) return "请选择基础模型和高级模型";
  if (floor.provider === LOCAL) return null;
  return walletOf(floor) === walletOf(ceiling)
    ? null
    : "高级模型需与基础模型使用同一会员或 API key";
}

export function createBudgetSettings({ h, request, toast, root, saved = () => {} }) {
  let view = null;
  let loading = null;

  async function load() {
    if (!root) return;
    loading ??= request("/api/ai/tiers")
      .then((result) => {
        view = result;
        render();
      })
      .catch(() => {
        root.replaceChildren(h("p", { class: "card-sub", text: "无法读取额度设置" }));
      })
      .finally(() => {
        loading = null;
      });
    return loading;
  }

  function select(id, label, current, options) {
    const node = h("select", { id });
    const groups = new Map();
    for (const option of options) {
      if (!groups.has(option.group))
        groups.set(option.group, h("optgroup", { label: option.group }));
      const o = h("option", { value: tierKey(option.tier), text: option.label });
      groups.get(option.group).append(o);
    }
    node.append(...groups.values());
    node.value = tierKey(current);
    return {
      node,
      field: h("label", { class: "field" }, h("span", { class: "field-label", text: label }), node),
    };
  }

  function render() {
    const options = tierOptions(view);
    const floor = select("budget-floor", "基础模型（填写每一页）", view.tiers.floor, options);
    const ceiling = select(
      "budget-ceiling",
      "高级模型（基础模型未完成时重试）",
      view.tiers.ceiling,
      options,
    );
    const warning = h("p", { class: "ai-form-note warning", role: "status" });
    const check = () => {
      const text = tierWarning(tierFromKey(floor.node.value), tierFromKey(ceiling.node.value));
      warning.textContent = text ?? "";
      warning.hidden = !text;
    };
    floor.node.addEventListener("change", check);
    ceiling.node.addEventListener("change", check);
    check();
    const inputs = [];
    const walletRows = Object.entries(view.wallets ?? {}).map(([id, w]) => {
      const fields = [];
      const allowance = h("input", {
        id: `budget-${id}-allowance`,
        type: "number",
        min: "0",
        step: w.unit === "percent" ? "0.5" : "0.1",
        placeholder:
          w.unit === "percent"
            ? `自动（今日 ${w.allowanceToday ?? "—"}%）`
            : String(w.allowanceToday ?? ""),
      });
      allowance.value = w.dailyAllowance == null ? "" : String(w.dailyAllowance);
      inputs.push([id, "dailyAllowance", allowance, w]);
      fields.push(
        h(
          "label",
          { class: "field" },
          h("span", {
            class: "field-label",
            text: w.unit === "percent" ? "每日额度（占本周 %）" : "每日额度（美元）",
          }),
          allowance,
        ),
      );
      if (w.reserve !== undefined) {
        const reserve = h("input", {
          id: `budget-${id}-reserve`,
          type: "number",
          min: "0",
          max: "95",
          step: "1",
        });
        reserve.value = String(w.reserve);
        inputs.push([id, "reserve", reserve, w]);
        const line = h("small", {
          class: "field-hint",
          text: `本周上限：${100 - w.reserve}%`,
        });
        reserve.addEventListener("input", () => {
          const n = Number(reserve.value);
          line.textContent = Number.isFinite(n) ? `本周上限：${100 - n}%` : "";
        });
        fields.push(
          h(
            "label",
            { class: "field" },
            h("span", { class: "field-label", text: "保留额度（%）" }),
            reserve,
            line,
          ),
        );
      }
      return h(
        "div",
        { class: "budget-wallet" },
        h("h3", { text: w.name ?? id }),
        h("div", { class: "field-grid two-columns" }, fields),
      );
    });
    const facts = h("input", { type: "checkbox", id: "budget-plan-facts" });
    facts.checked = view.tiers.allowPlanFacts === true;
    const agentOn = h("input", { type: "checkbox", id: "budget-agent" });
    agentOn.checked = view.agent === true;
    const save = h("button", { type: "button", class: "btn btn-primary", text: "保存" });
    const reset = h("button", { type: "button", class: "btn btn-outline", text: "恢复默认" });
    save.addEventListener("click", async () => {
      const floorTier = tierFromKey(floor.node.value);
      const ceilingTier = tierFromKey(ceiling.node.value);
      if (tierWarning(floorTier, ceilingTier)) return check();
      const wallets = {};
      for (const [id, key, input, w] of inputs) {
        const raw = input.value.trim();
        const before = key === "reserve" ? w.reserve : w.dailyAllowance;
        const value = raw === "" ? null : Number(raw);
        if (value === (before ?? null)) continue;
        (wallets[id] ??= {})[key] = value;
      }
      save.disabled = true;
      try {
        view = await request("/api/ai/tiers", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            tiers: { floor: floorTier, ceiling: ceilingTier, allowPlanFacts: facts.checked },
            agent: agentOn.checked,
            ...(Object.keys(wallets).length ? { wallets } : {}),
          }),
        });
        render();
        toast("已保存");
        saved();
      } catch (error) {
        toast(`保存失败：${error.message}`, true);
      } finally {
        save.disabled = false;
      }
    });
    reset.addEventListener("click", async () => {
      try {
        view = await request("/api/ai/tiers", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reset: true }),
        });
        render();
        toast("已恢复默认");
        saved();
      } catch (error) {
        toast(`保存失败：${error.message}`, true);
      }
    });
    root.replaceChildren(
      h(
        "label",
        { class: "budget-facts" },
        agentOn,
        h(
          "span",
          {},
          h("strong", { text: "用 AI 填写申请表" }),
          h("small", {
            text: "默认关闭。开启后由基础模型按答案库代填每页；代填内容需你确认，不会自动提交。",
          }),
        ),
      ),
      h("div", { class: "field-grid two-columns" }, floor.field, ceiling.field),
      warning,
      ...walletRows,
      h(
        "label",
        { class: "budget-facts" },
        facts,
        h(
          "span",
          {},
          h("strong", {
            text: "允许会员模型读取答案库和简历片段",
          }),
          h("small", {
            text: "默认关闭。邮箱、电话、地址、证件号不会发送；关闭时会员模型不代填。",
          }),
        ),
      ),
      h("div", { class: "form-actions" }, save, reset),
    );
  }

  return {
    load,
    get view() {
      return view;
    },
  };
}
