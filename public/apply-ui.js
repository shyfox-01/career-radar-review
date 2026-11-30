import {
  TODO_GROUPS,
  sortedTodos,
  approvalIds,
  statusText,
  reasonText,
  answerText,
  FIELD_NAMES,
  factGroup,
  scopeText,
  sourceText,
  pendingCount,
  issueText,
  siteLabel,
  systemOf,
  canSelfApply,
  stateLabel,
  selfApplyText,
  factUsedAt,
  parkedText,
  checklistHeadline,
  routeText,
} from "./apply-view.js";
import { createReviewLists, coveredCards } from "./review-list.js";
import { pauseBanner } from "./usage-ring.js";
import { JOB_TYPE_BY_LABEL, JOB_TYPE_LABELS, labelFor } from "./job-labels.js";

// DOM helpers and notifications come from the existing app. Polls reuse cards by identity:
// changing runtime status must not erase an answer, selection or keyboard focus.
// How a job came into the application list, shown as a tag beside the application.
const ORIGIN_LABELS = { shortlist: "投递清单", saved: "已收藏", jobs: "职位页", import: "表格" };

export function createApplyView({
  h,
  request,
  toast,
  go,
  root,
  count,
  document = globalThis.document,
  window = globalThis.window,
  confirm = (message) => window.confirm(message),
  changed = () => {},
  // The wallet's pause banner: resume(walletId, mode) and settings() (open 额度设置).
  wallet = { resume: async () => {}, settings: () => {} },
  // 从搜索结果添加 → 其他职位: the jobs page's 全部, showing only jobs outside the 投递清单.
  pickOthers = () => go("jobs"),
  // 导入表格: imports a file into the jobs table as the jobs page does; resolves to the import's
  // result, whose importedJobIds are then added here.
  importTable = null,
  // The jobs table's record for a job id, or null (for 已不在投递清单).
  jobOf = () => null,
}) {
  let state = null,
    bank = null,
    visible = false,
    timer = null,
    pending = null,
    busy = false,
    generation = 0;
  let bankKey = "";
  let lastQueuedKey = null;
  let controlSequence = 0;
  const selected = new Set(),
    cards = new Map();
  // 在招聘网站上投递 starts all ticked; these are the ones the person unticked.
  const boardSkipped = new Set();
  // …and the ones they ticked on a board that had asked to stop.
  const boardPicked = new Set();
  const button = (text, onclick, primary = false) =>
    h("button", {
      type: "button",
      class: `btn ${primary ? "btn-primary" : "btn-outline"}`,
      text,
      onclick,
    });
  const check = (text, checked = false, onChange = () => {}) => {
    const input = h("input", { type: "checkbox" });
    input.checked = checked;
    input.addEventListener("change", () => onChange(input.checked));
    return { input, node: h("label", { class: "apply-check" }, input, h("span", { text })) };
  };
  const title = h("h1", { class: "view-title", tabindex: "-1", text: "申请" });
  const run = button(
    "开始处理",
    () => mutate(state?.runtime?.running && !state?.runtime?.paused ? "pause" : "run"),
    true,
  );
  const runtime = h("span", { class: "connection-state", role: "status" });
  const notice = h("p", { class: "note-line inline", role: "status", text: "正在加载申请…" });
  const resume = h("div", { class: "card apply-resume" });
  const todos = h("div", { class: "apply-groups" });
  // "4 份申请待办，共 6 项" with 开始补填 (G), which walks every open row of every checklist.
  const headline = h("div", { class: "card apply-headline apply-actions-row", hidden: true });
  const explanationNotice = h("div", {
    class: "apply-explanation-notice apply-actions-row",
    role: "status",
  });
  const applications = h("section", { class: "card apply-section apply-applications" });
  // Shown while the wallet the helper uses is paused at its line (PRD 9.13).
  const banner = h("div", { class: "wallet-banner", role: "status", hidden: true });
  let walletStatus = null;
  const library = h("section", { class: "card apply-section" });
  root.replaceChildren(
    h(
      "header",
      { class: "page-head apply-head" },
      h(
        "div",
        {},
        title,
        h("p", {
          class: "apply-description",
          text: "自动填写申请表，提交前由你批准。",
        }),
      ),
      h("div", { class: "run-actions apply-actions-row" }, runtime, run),
    ),
    notice,
    banner,
    resume,
    explanationNotice,
    headline,
    todos,
    applications,
    library,
  );

  async function api(path, payload, method = "POST") {
    const result = await request(
      `/api/apply/${path}`,
      payload === undefined && method === "GET"
        ? {}
        : {
            method,
            headers: { "content-type": "application/json" },
            body: payload === undefined ? undefined : JSON.stringify(payload),
          },
    );
    if (result.ok === false) {
      const error = new Error(
        result.code === "desktop_required" ? "申请助手仅桌面版可用" : reasonText(result.reason),
      );
      error.code = result.code;
      throw error;
    }
    return result;
  }
  function showError(error) {
    const message = String(error.message ?? "")
      .split(" / ")
      .at(-1);
    toast(
      /[\u3400-\u9fff]/u.test(message) && !/[a-z]+_[a-z]+/u.test(message)
        ? message
        : "操作失败，请稍后重试",
      true,
    );
  }
  async function mutate(path, payload, message) {
    if (busy) return null;
    busy = true;
    try {
      const result = await api(path, payload, path === "answer-bank" ? "PUT" : "POST");
      if (message) toast(message);
      // A poll started before the write may contain the old state. Finish it first,
      // then read again so queue buttons also update when this view is hidden.
      if (pending) await pending;
      bankKey = "";
      await refresh();
      return result;
    } catch (error) {
      showError(error);
      return null;
    } finally {
      busy = false;
    }
  }
  async function approve(ids) {
    if (!ids.length || !confirm(`批准并提交 ${ids.length} 份申请？提交后无法撤回。`)) return;
    const digests = Object.fromEntries(
      (state.todo ?? [])
        .filter((item) => item.type === "approval" && item.approvalDigest)
        .flatMap((item) =>
          item.members
            .filter((member) => ids.includes(member.applicationId))
            .map((member) => [member.applicationId, item.approvalDigest]),
        ),
    );
    const result = await mutate("approve", {
      ids,
      ...(Object.keys(digests).length ? { digests } : {}),
    });
    if (!result) return;
    const results = result.results ?? [];
    const approved = results.length
      ? results.filter((r) => r.approved).length
      : (result.approved?.length ?? 0);
    const returned = results.filter((r) => !r.approved);
    const messages = approved ? [`已批准 ${approved} 份`] : [];
    const refill = returned.filter((r) => r.state === "filling" && r.reason === "resume_changed");
    if (refill.length) messages.push(`${refill.length} 份因简历更换需重填`);
    const other = returned.filter((r) => r.reason !== "resume_changed");
    if (other.length) messages.push(`${other.length} 份未批准`);
    toast(messages.join("，") || "没有可批准的申请");
  }
  function inputControl(field, initial) {
    const type = field.type,
      options = field.options ?? [];
    let node, read, set;
    const optionValue = (value) =>
      typeof value === "boolean"
        ? (options.find((v) => (value ? /^(yes|是|有)$/iu : /^(no|否|无)$/iu).test(v)) ?? value)
        : value;
    if (["radio", "checkboxgroup"].includes(type)) {
      const name = `apply-answer-${++controlSequence}`;
      const values = options.map((option) => {
        const c = check(option);
        c.input.type = type === "radio" ? "radio" : "checkbox";
        c.input.name = name;
        return [option, c];
      });
      node = h(
        "fieldset",
        { class: "apply-options" },
        h("legend", { text: "请选择" }),
        values.map(([, c]) => c.node),
      );
      read = () =>
        type === "radio"
          ? values.find(([, c]) => c.input.checked)?.[0]
          : values.filter(([, c]) => c.input.checked).map(([v]) => v);
      set = (value) =>
        values.forEach(([v, c]) => {
          c.input.checked = Array.isArray(value) ? value.includes(v) : optionValue(value) === v;
        });
    } else if (["checkbox", "consent"].includes(type)) {
      node = h(
        "select",
        {},
        h("option", { value: "", text: "请选择" }),
        h("option", { value: "true", text: "是" }),
        h("option", { value: "false", text: "否" }),
      );
      read = () => (node.value === "" ? undefined : node.value === "true");
      set = (v) => {
        node.value = v == null ? "" : String(v);
      };
    } else if (["select", "combobox"].includes(type) && options.length) {
      node = h(
        "select",
        {},
        h("option", { value: "", text: "请选择" }),
        options.map((v) => h("option", { value: v, text: v })),
      );
      read = () => node.value;
      set = (v) => {
        node.value = options.includes(optionValue(v)) ? optionValue(v) : "";
      };
    } else {
      node = h(type === "textarea" ? "textarea" : "input", {
        type: ["date", "month", "number", "email", "tel"].includes(type) ? type : "text",
        rows: type === "textarea" ? 4 : null,
      });
      read = () => (type === "number" && node.value !== "" ? Number(node.value) : node.value);
      set = (v) => {
        node.value = answerText(v);
      };
    }
    node.setAttribute("aria-label", field.question ?? "答案");
    if (field.maxLength) node.maxLength = field.maxLength;
    set(initial);
    return { node, read, set };
  }
  const reviews = createReviewLists({
    h,
    document,
    control: (field, initial) => inputControl(field, initial),
    cardFor: (id) => (state?.todo ?? []).find((item) => item.id === id) ?? null,
    openWindow: (id) => mutate(`window/${encodeURIComponent(id)}`),
    // 去填写: the window opens at the field; the program reads it back and ticks it off.
    handFill: (item, key) => mutate(`hand/${encodeURIComponent(item.applicationId)}`, { key }),
    undoHand: (item, key) => mutate(`undo-hand/${encodeURIComponent(item.applicationId)}`, { key }),
    sendPreview: (item, digest) =>
      mutate(
        `form-preview/${encodeURIComponent(item.applicationId)}`,
        { digest },
        "已确认，正在填入",
      ),
    async send(item, body) {
      const result = await mutate(`review/${encodeURIComponent(item.applicationId)}`, body);
      if (!result) return null;
      const failed = (result.results ?? []).filter((r) => !r.ok);
      toast(
        failed.length
          ? `已保存 ${result.answered ?? 0} 项，${failed.length} 项未保存：${String(
              failed[0].message ?? "",
            )
              .split(" / ")
              .pop()}`
          : `已保存 ${result.answered ?? 0} 项`,
        failed.length > 0,
      );
      return result;
    },
  });
  function renderBanner() {
    const info = pauseBanner(walletStatus);
    banner.hidden = !info;
    if (!info) return banner.replaceChildren();
    banner.replaceChildren(
      h(
        "p",
        { class: "wallet-banner-text" },
        h("b", { text: info.title }),
        h("span", { class: "wallet-banner-detail", text: info.detail }),
      ),
      h(
        "div",
        { class: "apply-actions-row" },
        info.actions.map((action) =>
          button(
            action.label,
            async () => {
              if (action.id === "settings") return wallet.settings();
              try {
                await wallet.resume(info.walletId, action.id);
                toast("已继续，本次只用基础模型");
              } catch (error) {
                showError(error);
              }
            },
            action.primary === true,
          ),
        ),
      ),
    );
  }
  function explanation(item, node) {
    node.replaceChildren();
    const e = item.explanation;
    const unavailable = !e?.explanation_zh && item.explanationStatus === "unavailable";
    node.append(
      h(
        "p",
        { class: "apply-actions-row" },
        h("span", {
          text: e?.explanation_zh || (unavailable ? "暂无说明" : "正在生成说明…"),
        }),
        ...(unavailable ? [button("重新生成说明", () => mutate("explanations/retry", {}))] : []),
      ),
    );
    for (const option of e?.options_guidance ?? [])
      node.append(h("p", {}, h("strong", { text: `${option.option}：` }), option.guidance_zh));
    if (e?.polarity_note_zh)
      node.append(h("p", { class: "note-line inline warn", text: e.polarity_note_zh }));
  }
  const appTitle = (member) => {
    const app = state.applications.find((a) => a.id === member.applicationId);
    return `${member.org ?? app?.org ?? "申请"} · ${app?.title || "未知职位"}`;
  };
  const errorList = (item) => {
    const errors = item.errors ?? item.validationErrors ?? [];
    return errors.length
      ? h(
          "ul",
          { class: "apply-validation-errors" },
          errors.map((error) =>
            h("li", {
              text:
                typeof error === "string"
                  ? error
                  : (error.message ?? error.text ?? error.question ?? "网站报错"),
            }),
          ),
        )
      : null;
  };
  function makeCard(item) {
    const node = h("article", {
      class: item.type === "declaration" ? "apply-declaration-question" : "card apply-todo-card",
      "data-todo-id": item.id,
    });
    const details = h("div", { class: "apply-explanation" });
    const draft = draftArea();
    const message = h("p", { role: "status" });
    const send = async (payload) => {
      const result = await mutate(`todo/${encodeURIComponent(item.id)}`, payload);
      if (!result) return;
      if (item.type === "resume_review") {
        toast("简历信息已确认。");
        return;
      }
      if (payload.same === false) {
        toast("已设为新问题");
        return;
      }
      const n = result.affected?.length ?? 0;
      toast(
        `已用于 ${n} 份申请${result.rejected?.length ? `，${result.rejected.length} 份超出字数` : ""}${
          result.template ? "，已存为同类题答案" : ""
        }`,
      );
    };
    if (item.type === "resume_review") {
      const edits = (item.rows ?? []).map((row) => {
        const control = inputControl(
          { type: "text", question: FIELD_NAMES[row.commonId] ?? "简历信息" },
          row.value,
        );
        const keep = check(row.action === "remove" ? "保留" : "不保存");
        keep.node.title = row.action === "remove" ? "保留原答案" : "不保存";
        control.node.id = `apply-review-${++controlSequence}`;
        const types = row.applicationType
          ? inputControl(
              { type: "select", options: Object.values(JOB_TYPE_LABELS), question: "适用申请类型" },
              labelFor(JOB_TYPE_LABELS, row.applicationType),
            )
          : null;
        node.append(
          h(
            "div",
            { class: "apply-review-row" },
            h(
              "label",
              { class: "apply-review-label", for: control.node.id },
              h("span", {
                text: `${FIELD_NAMES[row.commonId] ?? "简历信息"}${row.repeatIndex == null ? "" : ` · 第 ${row.repeatIndex + 1} 段`}`,
              }),
              h("span", {
                class: "tag",
                text:
                  { add: "新增", update: "修改", change: "修改", remove: "删除" }[
                    row.change ?? row.action
                  ] ?? "待确认",
              }),
            ),
            h(
              "div",
              { class: "apply-review-value" },
              control.node,
              row.previousValue !== undefined
                ? h("p", {
                    class: "apply-previous",
                    text: `原来：${answerText(row.previousValue)}`,
                  })
                : null,
              types?.node,
            ),
            keep.node,
          ),
        );
        return () => ({
          key: row.key,
          value: Array.isArray(row.value)
            ? control
                .read()
                .split(/[;；]/u)
                .map((v) => v.trim())
                .filter(Boolean)
            : typeof row.value === "number"
              ? Number(control.read())
              : control.read(),
          ...(types
            ? {
                applicationType: JOB_TYPE_BY_LABEL[types.read()],
              }
            : {}),
          ...(row.action === "remove"
            ? { keep: keep.input.checked }
            : { skip: keep.input.checked }),
        });
      });
      node.append(
        h(
          "div",
          { class: "apply-actions-row apply-review-actions" },
          button("确认", () => send({ rows: edits.map((edit) => edit()) }), true),
        ),
      );
    } else if (item.type === "login_batch") {
      const sites = item.sites ?? [];
      const label = (site) => siteLabel(site.orgs, site.system);
      if (item.status === "logging_in") {
        const current = sites.find((site) => site.siteKey === item.current);
        node.append(
          h("h3", { text: "登录中" }),
          h("p", {
            class: "apply-prep-progress",
            text: current
              ? `第 ${item.position} 个，共 ${item.total} 个：${label(current)}`
              : `共 ${item.total} 个网站`,
          }),
          h("p", {
            text: "登录后自动打开下一个。密码、验证码需你自行输入。",
          }),
        );
      } else {
        const shown = sites
          .slice(0, 3)
          .map((site) => `${label(site)} ${site.count} 份`)
          .join("、");
        node.append(
          h("h3", {
            text: `需登录 ${item.total} 个网站（${shown}${sites.length > 3 ? "等" : ""}）`,
          }),
          h(
            "ul",
            { class: "apply-prep-sites" },
            sites.map((site) => h("li", { text: `${label(site)} · ${site.count} 份申请` })),
          ),
          h("p", {
            text: "依次打开各网站的登录页，登录后自动关闭；不需要的可跳过。",
          }),
          h(
            "div",
            { class: "apply-actions-row" },
            button("开始登录", () => mutate("login-prep/start", {}), true),
          ),
        );
      }
    } else if (item.type === "login") {
      const orgs = [...new Set((item.members ?? []).map((m) => m.org))];
      const batch = state?.loginPrep?.status === "logging_in";
      node.append(
        h("h3", {
          text: `需登录：${siteLabel(orgs, systemOf(item.site))} · ${item.waitingCount ?? item.members.length} 份申请`,
        }),
        details,
        h("p", {
          text: "密码、验证码和邮箱确认需你自行完成。",
        }),
        h(
          "div",
          { class: "apply-actions-row" },
          [
            ["open", "打开登录窗口"],
            ["done", "我已登录"],
            batch ? ["skip", "跳过"] : ["later", "稍后登录"],
          ].map(([action, label]) =>
            button(label, () => mutate(`login/${encodeURIComponent(item.site)}`, { action })),
          ),
        ),
      );
    } else if (item.type === "self_apply") {
      const id = item.applicationId ?? item.members[0].applicationId;
      const self = (action, text) => mutate(`self/${encodeURIComponent(id)}`, { action }, text);
      node.append(
        h("h3", { text: appTitle(item.members[0]) }),
        h("p", { class: "apply-self-notice", role: "status", text: selfApplyText(item) }),
        h("p", {
          text:
            item.status === "login"
              ? "密码、验证码和邮箱确认需你自行完成。"
              : "未填项和提交需你自行完成，声明类题目不代填。",
        }),
        h(
          "div",
          { class: "apply-actions-row" },
          ...(item.status === "login"
            ? []
            : [
                button("查看窗口", () => self("open")),
                button("我已投递", () => self("submitted", "已标记为已投递"), true),
              ]),
          button("未投递，关闭", () => self("close")),
        ),
      );
    } else if (item.type === "agent_stop") {
      // The agent stopped at a cap, a wallet's line or going round in circles; progress kept.
      const id = item.applicationId ?? item.members[0].applicationId;
      const why = {
        budget_limit: "已达本份申请的用量上限，进度已保存",
        wallet_paused: "已达额度上限，额度恢复后自动继续",
        no_progress: "页面无法前进，进度已保存",
      }[item.reason];
      node.append(
        h("h3", { text: appTitle(item.members[0]) }),
        h("p", { text: why ?? "已暂停" }),
        h(
          "div",
          { class: "apply-actions-row" },
          ...(item.canRetry
            ? [button("重试", () => mutate(`retry/${encodeURIComponent(id)}`), true)]
            : []),
          button("手动投递", async () => {
            const result = await mutate(`self/${encodeURIComponent(id)}`, { action: "open" });
            if (result?.status) toast(selfApplyText(result));
          }),
          button("查看窗口", () => mutate(`window/${encodeURIComponent(id)}`)),
        ),
      );
    } else if (item.type === "parked") {
      node.append(
        h("h3", { text: `${item.count} 份申请已暂停` }),
        ...item.members.map((member) =>
          h(
            "div",
            { class: "apply-parked-row" },
            h("h4", { text: appTitle(member) }),
            h("p", { text: parkedText(member) }),
            ...(member.questions?.length
              ? [
                  h(
                    "ul",
                    { class: "apply-parked-questions" },
                    member.questions.map((text) => h("li", { text })),
                  ),
                ]
              : []),
            h(
              "div",
              { class: "apply-actions-row" },
              button("手动投递", async () => {
                const result = await mutate(`self/${encodeURIComponent(member.applicationId)}`, {
                  action: "open",
                });
                if (result?.status) toast(selfApplyText(result));
              }),
              button("查看窗口", () =>
                mutate(`window/${encodeURIComponent(member.applicationId)}`),
              ),
            ),
          ),
        ),
      );
    } else if (item.type === "manual_page") {
      const id = item.applicationId ?? item.members[0].applicationId;
      const fields = (item.fields ?? []).map((f) => f.question).filter(Boolean);
      node.append(
        h("h3", { text: "需在窗口中填写" }),
        h("p", { text: `${appTitle(item.members[0])}${item.step ? ` · ${item.step}` : ""}` }),
        ...(fields.length
          ? [
              h("p", { text: `待填 ${fields.length} 项：` }),
              h(
                "ul",
                { class: "apply-validation-errors" },
                fields.map((text) => h("li", { text })),
              ),
            ]
          : []),
        h("p", { text: "填好后点「继续」，无需点网站上的按钮。" }),
        h(
          "div",
          { class: "apply-actions-row" },
          button("去填写", () => mutate(`window/${encodeURIComponent(id)}`)),
          button(
            "继续",
            () => mutate(`todo/${encodeURIComponent(item.id)}`, { action: "done" }),
            true,
          ),
        ),
      );
    } else if (["verification", "manual_upload", "validation"].includes(item.type)) {
      const id = item.applicationId ?? item.members[0].applicationId;
      const upload = item.type === "manual_upload",
        validation = item.type === "validation";
      node.append(
        h("h3", {
          text: upload
            ? `待上传：${item.field?.question ?? "文件"}`
            : validation
              ? "需修改：网站提示填写有误"
              : "待验证",
        }),
        h("p", { text: appTitle(item.members[0]) }),
        ...(errorList(item) ? [errorList(item)] : []),
        h(
          "div",
          { class: "apply-actions-row" },
          button(upload ? "去上传" : validation ? "去修改" : "去验证", () =>
            mutate(`window/${encodeURIComponent(id)}`),
          ),
          ...(validation
            ? []
            : [
                button(
                  upload ? "已上传，继续" : "已验证，继续",
                  () => mutate(`todo/${encodeURIComponent(item.id)}`, { action: "done" }),
                  true,
                ),
              ]),
        ),
      );
    } else if (item.type === "approval") {
      const id = item.members[0].applicationId;
      const c = check(
        `${appTitle(item.members[0])} · 已填 ${item.questionCount} 项`,
        selected.has(id),
        (on) => {
          on ? selected.add(id) : selected.delete(id);
          updateBatch();
        },
      );
      const table = h(
        "table",
        { class: "apply-answer-table", hidden: true },
        h(
          "thead",
          {},
          h(
            "tr",
            {},
            ["题目", "答案", "来源"].map((text) => h("th", { text })),
          ),
        ),
        h(
          "tbody",
          {},
          (item.answers ?? []).map((a) =>
            h(
              "tr",
              {},
              h("td", { text: a.question }),
              h("td", { text: answerText(a.answer ?? a.value) }),
              h("td", { text: sourceText(a.source) }),
            ),
          ),
        ),
      );
      const expand = button("查看全部答案", () => {
        table.hidden = !table.hidden;
        expand.setAttribute("aria-expanded", String(!table.hidden));
      });
      expand.setAttribute("aria-expanded", "false");
      node.append(
        h(
          "div",
          { class: "apply-approval-head" },
          c.node,
          h(
            "div",
            { class: "apply-actions-row" },
            expand,
            button("批准并提交", () => approve([id]), true),
          ),
        ),
        ...(item.stepSends
          ? [h("p", { class: "apply-approval-note", text: reasonText("step_sends") })]
          : []),
        table,
      );
    } else {
      node.append(h("h3", { text: item.field.question }), details);
      const companies = new Map();
      if (["question", "confirm"].includes(item.type)) {
        const companyRow = h(
          "div",
          { class: "apply-companies" },
          h("span", { text: `适用 ${item.waitingCount ?? item.members.length} 份申请：` }),
        );
        for (const m of item.members)
          if (!companies.has(m.applicationId)) {
            const c = check(m.org, true);
            c.node.className = "apply-check apply-company-chip";
            companies.set(m.applicationId, c.input);
            companyRow.append(c.node);
          }
        node.append(companyRow);
      }
      const selectedCompanies = () => [...companies].filter(([, c]) => c.checked).map(([id]) => id);
      const confirmAnswer = (payload) => {
        const ids = selectedCompanies();
        if (!ids.length) {
          message.textContent = "请至少选择一份申请";
          return;
        }
        return send({
          ...payload,
          ...(ids.length < companies.size ? { applicationIds: ids } : {}),
        });
      };
      if (item.type === "confirm") {
        node.append(
          h("p", {
            text: `与「${item.candidate?.phrasings?.[0]?.text ?? item.field.question}」是同一题？已答：${answerText(item.candidateAnswer)}`,
          }),
          h(
            "div",
            { class: "apply-actions-row" },
            button("是，用此答案", () => confirmAnswer({ same: true, polarity: "same" }), true),
            button("否，作为新问题", () => confirmAnswer({ same: false })),
          ),
        );
      } else {
        const control = inputControl(item.field);
        // The draft worked out for this question (filled in by renderTodos as it arrives).
        if (item.type === "question") node.append(draft.node);
        if (item.reference) {
          const ref = item.reference;
          node.append(
            h(
              "div",
              { class: "apply-actions-row apply-reference" },
              h("span", {
                text:
                  item.type === "declaration"
                    ? `上次（${ref.company ?? ref.org}）：${answerText(ref.value)}，仅供参考`
                    : `上次（${ref.company ?? ref.org}）：${answerText(ref.value)}`,
              }),
              item.type !== "declaration" ? button("用这个", () => control.set(ref.value)) : null,
            ),
          );
        }
        node.append(control.node);
        // On a drafted card the same box keeps the answer as the template for this kind of
        // question; on any other card it saves the answer for the same question as before.
        const reuse = item.type === "question" ? check("存为同类题答案") : null;
        // Shown when the answer may be saved for later, or kept as a template once a draft
        // can hold one (see draftArea).
        let reuseShown = Boolean(reuse && item.canReuse);
        const reusePayload = () => {
          if (!reuse?.input.checked || !reuseShown) return {};
          const d = draft.current;
          if (d?.template)
            return {
              template: true,
              ...(d.typeId === "new" && draft.about ? { about: draft.about.value } : {}),
            };
          return item.canReuse ? { reuse: true } : {};
        };
        draft.bind({
          control,
          reuse,
          companies: selectedCompanies,
          send,
          reusePayload,
          message,
          showReuse: (show) => {
            reuseShown = Boolean(reuse && (show || item.canReuse));
            actions.replaceChildren(...(reuseShown ? [reuse.node] : []), submit);
          },
        });
        const submit = button(
          "保存",
          () => {
            const value = control.read(),
              ids = selectedCompanies();
            if (
              value === undefined ||
              value === "" ||
              (typeof value === "number" && !Number.isFinite(value))
            ) {
              message.textContent = "请填写答案";
              return;
            }
            if (item.type === "question" && !ids.length) {
              message.textContent = "请至少选择一份申请";
              return;
            }
            return send({
              value,
              ...(item.type === "question" ? { applicationIds: ids } : {}),
              ...reusePayload(),
            });
          },
          true,
        );
        draft.submit = submit;
        const actions = h(
          "div",
          { class: "apply-actions-row apply-answer-actions" },
          reuseShown ? reuse.node : null,
          submit,
        );
        node.append(actions);
      }
    }
    message.className = "apply-card-message";
    node.append(message);
    return { node, details, item, draft };
  }
  // A question card's draft: the suggested answer and the facts it stands on, a "用这个" that
  // sends it as it is (the same as typing it), or why there is none. Rebuilt only when the
  // draft itself changes, so a refresh never takes away what the person is typing.
  function draftArea() {
    const area = {
      node: h("div", { class: "apply-draft", hidden: true }),
      current: null,
      key: null,
      about: null,
      parts: null,
      submit: null,
      bind(parts) {
        area.parts = parts;
      },
      update(value) {
        const key = JSON.stringify(value ?? null);
        if (key === area.key || !area.parts) return;
        const offered = !area.current?.template && value?.template;
        const withdrawn = area.current?.template && !value?.template;
        area.key = key;
        area.current = value ?? null;
        area.about = null;
        const { control, reuse, companies, send, reusePayload, message, showReuse } = area.parts;
        const suggested = ["suggested", "template"].includes(value?.status);
        const rows = [];
        if (suggested && value.typeId === "new" && value.proposal) {
          // What the model thinks is asked, in plain words the person can correct.
          area.about = h("input", {
            type: "text",
            class: "apply-draft-about-input",
            value: value.proposal.aboutZh || value.proposal.about,
            maxlength: 100,
          });
          area.about.setAttribute("aria-label", "这题问的是");
          rows.push(
            h(
              "label",
              { class: "apply-draft-about" },
              h("span", { text: "这题问的是：" }),
              area.about,
            ),
          );
        } else if (suggested && value.aboutZh)
          rows.push(h("p", { class: "apply-draft-about", text: `这题问的是：${value.aboutZh}` }));
        if (suggested) {
          rows.push(
            h(
              "p",
              { class: "apply-draft-answer" },
              h("span", { text: "建议答案：" }),
              h("strong", { text: answerText(value.value) }),
            ),
          );
          if (value.evidence)
            rows.push(h("p", { class: "apply-draft-evidence", text: `依据：${value.evidence}` }));
          rows.push(
            h(
              "div",
              { class: "apply-actions-row" },
              button(
                "用这个",
                () => {
                  const ids = companies();
                  if (!ids.length) {
                    message.textContent = "请至少选择一份申请";
                    return;
                  }
                  return send({ value: value.value, applicationIds: ids, ...reusePayload() });
                },
                true,
              ),
              button("修改", () => {
                control.set(value.value);
                control.node.focus?.();
              }),
            ),
          );
        } else if (value?.status === "pending")
          rows.push(h("p", { class: "apply-draft-note", text: "正在生成建议…" }));
        else if (value?.note) rows.push(h("p", { class: "apply-draft-note", text: value.note }));
        area.node.replaceChildren(...rows);
        area.node.hidden = !rows.length;
        // A template is offered only with a draft the person sees, beside what it would be kept
        // as ("这题问的是"). It is ticked to begin with only when the rules recognised the
        // question's wording; for a type the model guessed, the person ticks it themselves.
        if (reuse) {
          const keep = Boolean(suggested && value?.template);
          showReuse(keep);
          if (offered && keep) reuse.input.checked = Boolean(value.byRules);
          if (withdrawn) reuse.input.checked = false;
        }
        // One primary action per card: "用这个" when there is a draft, else "提交".
        area.submit?.classList.toggle("btn-primary", !suggested);
        area.submit?.classList.toggle("btn-outline", suggested);
      },
    };
    return area;
  }
  // 在招聘网站上投递: one block per board (what a press sends there, the online-resume check,
  // a stop the board asked for), every job ticked unless the person unticked it, and one
  // 批准所选 for the ticked ones. The program presses nothing until they approve.
  async function approveBoard(ids) {
    if (!ids.length) return;
    const names = [
      ...new Set(
        (state.todo ?? [])
          .filter((item) => item.type === "board" && ids.includes(item.members[0].applicationId))
          .map((item) => item.board.name),
      ),
    ];
    if (
      !confirm(
        `批准并投递 ${ids.length} 份？程序会在${names.join("、")}上替你点投递，发出后无法撤回。`,
      )
    )
      return;
    const digests = Object.fromEntries(
      (state.todo ?? [])
        .filter((item) => item.type === "board" && ids.includes(item.members[0].applicationId))
        .map((item) => [item.members[0].applicationId, item.approvalDigest]),
    );
    const result = await mutate("approve", { ids, digests });
    if (!result) return;
    const results = result.results ?? [];
    const approved = results.filter((r) => r.approved).length;
    const resume = results.filter((r) => r.reason === "board_resume").length;
    toast(
      [approved ? `已批准 ${approved} 份` : "", resume ? `${resume} 份要先确认在线简历` : ""]
        .filter(Boolean)
        .join("，") || "没有可批准的申请",
    );
  }
  function boardGroup(list, label) {
    const boards = state.boards ?? {};
    // A board that asked to stop starts unticked: its jobs go out again only when the person
    // ticks them on purpose.
    const startsTicked = (item) => !boards[item.board.sourceId]?.stopped;
    const isTicked = (item) =>
      boardSkipped.has(item.id) ? false : boardPicked.has(item.id) || startsTicked(item);
    const ticked = () => list.filter(isTicked).map((item) => item.members[0].applicationId);
    const approveButton = button("", () => approveBoard(ticked()), true);
    const updateCount = () => {
      const n = ticked().length;
      approveButton.textContent = `批准所选（${n}）`;
      approveButton.disabled = !n;
    };
    const group = h(
      "section",
      { class: "apply-group apply-board-group" },
      h("h2", { text: label }),
      h("p", {
        class: "apply-board-note",
        text: "这些职位在网站上一点就投，不用填表。批准后程序替你点，每份之间等一会儿，每个网站每天有上限。",
      }),
    );
    const bySite = new Map();
    for (const item of list) {
      const key = item.board.sourceId;
      if (!bySite.has(key)) bySite.set(key, []);
      bySite.get(key).push(item);
    }
    for (const [sourceId, items] of bySite) {
      const board = items[0].board;
      const record = boards[sourceId] ?? {};
      const site = h(
        "div",
        { class: "card apply-board-site", "data-board": sourceId },
        h(
          "div",
          { class: "apply-board-head" },
          h("strong", { text: board.name }),
          h("span", { class: "apply-board-action", text: board.action ?? "" }),
        ),
      );
      if (record.stopped)
        site.append(
          h(
            "div",
            { class: "apply-board-notice danger", role: "status" },
            h("span", {
              text:
                record.stopped.reason === "signin"
                  ? `${board.name}要先登录，这一批已停下，剩下的没有投。到「搜索与跟进」里登录后再批准。`
                  : `${board.name}出现验证或「操作过于频繁」，这一批已停下，剩下的没有投。`,
            }),
            button("知道了", () =>
              mutate(`board/${encodeURIComponent(sourceId)}`, { action: "dismiss" }),
            ),
          ),
        );
      if (!record.resumeConfirmed)
        site.append(
          h(
            "div",
            { class: "apply-board-notice", role: "status" },
            h("span", {
              text: `第一次在${board.name}上投：这批会发你在${board.name}上的在线简历。打开网站，到「我的简历」看一眼是否完整`,
            }),
            button("打开网站", () =>
              mutate(`board/${encodeURIComponent(sourceId)}`, { action: "resume" }),
            ),
            button("简历没问题", () =>
              mutate(`board/${encodeURIComponent(sourceId)}`, { action: "confirm" }),
            ),
          ),
        );
      if ((record.sentToday ?? 0) >= (record.dailyCap ?? Infinity))
        site.append(
          h("p", {
            class: "apply-board-note",
            text: `今天已在${board.name}上投了 ${record.sentToday} 份，到上限了，批准的明天接着投。`,
          }),
        );
      for (const item of items) {
        const id = item.members[0].applicationId;
        const member = item.members[0];
        const c = check(appTitle(member), isTicked(item), (on) => {
          if (on) {
            boardSkipped.delete(item.id);
            boardPicked.add(item.id);
          } else {
            boardPicked.delete(item.id);
            boardSkipped.add(item.id);
          }
          updateCount();
        });
        site.append(
          h(
            "div",
            { class: "apply-board-row", "data-todo-id": item.id },
            c.node,
            item.reason
              ? h("span", { class: "apply-board-reason", text: reasonText(item.reason) })
              : null,
            button("打开", () => mutate(`board/${encodeURIComponent(id)}`, { action: "open" })),
          ),
        );
      }
      group.append(site);
    }
    group.append(h("div", { class: "apply-actions-row apply-board-approve" }, approveButton));
    updateCount();
    return group;
  }
  let batch;
  function updateBatch() {
    if (!batch) return;
    const ids = approvalIds(state.todo, selected);
    batch.textContent = `批准所选（${ids.length}）`;
    batch.disabled = !ids.length;
  }
  function renderHeadline(items) {
    const lists = items.filter((item) => item.type === "review");
    const text = checklistHeadline(lists);
    // Only checklists get the line; 待批准 has its own heading below.
    headline.hidden = !text;
    if (headline.hidden) return headline.replaceChildren();
    headline.replaceChildren(
      h("strong", { class: "apply-headline-text", text }),
      h(
        "button",
        {
          type: "button",
          class: "btn btn-outline",
          onclick: () => reviews.startTour(),
        },
        "开始补填",
        h("kbd", { text: "G" }),
      ),
    );
  }
  // G anywhere on the page (not while typing in a box): the first open row of the first list.
  root.addEventListener?.("keydown", (event) => {
    if (event.key !== "g" && event.key !== "G") return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const tag = String(event.target?.tagName ?? "").toUpperCase();
    if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || event.target?.isContentEditable) return;
    if (reviews.startTour()) event.preventDefault();
  });
  function renderTodos() {
    // Remember where the person is typing before any card moves: moving a card into the new
    // groups below takes focus out of it, so reading document.activeElement later is too late.
    const focused = todos.contains(document.activeElement) ? document.activeElement : null;
    let caret = null;
    try {
      if (focused && typeof focused.selectionStart === "number")
        caret = [focused.selectionStart, focused.selectionEnd, focused.selectionDirection];
    } catch {
      /* Inputs without a text selection (checkbox, date) have no caret to keep. */
    }
    const all = state.todo ?? [];
    const covered = coveredCards(all);
    const items = sortedTodos(all.filter((item) => !covered.has(item.id)));
    const valid = new Set(items.map((item) => item.id));
    reviews.prune(valid);
    for (const key of cards.keys()) if (!valid.has(key)) cards.delete(key);
    const ids = approvalIds(items, selected);
    selected.clear();
    ids.forEach((id) => selected.add(id));
    const groups = [];
    batch = null;
    for (const key of [...boardSkipped]) if (!valid.has(key)) boardSkipped.delete(key);
    for (const key of [...boardPicked]) if (!valid.has(key)) boardPicked.delete(key);
    for (const [type, label] of TODO_GROUPS) {
      const list = items.filter((item) => item.type === type);
      if (!list.length) continue;
      if (type === "board") {
        groups.push(boardGroup(list, label));
        continue;
      }
      // The checklist's own headline ("N 份申请待办，共 M 项") already heads this group.
      const group = h(
        "section",
        { class: "apply-group" },
        type === "review" ? null : h("h2", { text: label }),
      );
      if (type === "approval" && list.length > 1) {
        batch = button("", () => approve(approvalIds(state.todo, selected)), true);
        group.append(h("div", { class: "apply-actions-row" }, batch));
        updateBatch();
      }
      const declarations = new Map();
      for (const item of list) {
        if (type === "review") {
          group.append(reviews.nodeFor(item));
          continue;
        }
        // Rebuild only when the answer contract changes, never for a new explanation.
        const key = JSON.stringify([
          item.type,
          item.field,
          item.rows,
          item.members,
          item.answers,
          item.canReuse,
          item.candidateAnswer,
          item.errors,
          item.validationErrors,
          item.status,
          item.sites,
          item.position,
          item.fields,
          item.step,
          item.filled,
          item.linkedin,
          item.board,
          type === "login" ? state.loginPrep?.status : null,
        ]);
        let card = cards.get(item.id);
        if (!card || card.key !== key) {
          card = { ...makeCard(item), key };
          cards.set(item.id, card);
        }
        if (["question", "declaration", "confirm"].includes(type)) explanation(item, card.details);
        if (type === "question") card.draft.update(item.draft);
        if (type === "login") {
          const queue = state.loginQueue ?? [];
          card.details.textContent = `第 ${
            Math.max(
              0,
              queue.findIndex((q) => q.siteKey === item.site),
            ) + 1
          } 个，共 ${queue.length || list.length} 个`;
        }
        if (type === "declaration") {
          const id = item.members[0].applicationId;
          if (!declarations.has(id)) {
            const wrapper = h(
              "div",
              { class: "card apply-todo-card" },
              h("h3", { text: appTitle(item.members[0]) }),
            );
            declarations.set(id, wrapper);
            group.append(wrapper);
          }
          declarations.get(id).append(card.node);
        } else group.append(card.node);
      }
      groups.push(group);
    }
    if (!items.length) {
      const n = state.applications.filter((app) =>
        ["queued", "resolving_entry", "filling", "approved", "submitting"].includes(app.state),
      ).length;
      groups.push(
        h(
          "div",
          { class: "card apply-section" },
          h("p", { text: "暂无待办" }),
          n
            ? h("p", {
                text: state.runtime?.paused ? `已暂停 · ${n} 份未完成` : `处理中 ${n} 份`,
              })
            : null,
        ),
      );
    }
    renderHeadline(items);
    // Moving nodes preserves values but drops focus; restore it and the caret without scrolling.
    todos.replaceChildren(...groups);
    if (focused && todos.contains(focused) && document.activeElement !== focused) {
      focused.focus({ preventScroll: true });
      try {
        if (caret) focused.setSelectionRange(...caret);
      } catch {
        /* The field cannot take a selection; focus alone is kept. */
      }
    }
  }
  function renderApplications() {
    const listed = state.applications.filter((app) => app.state !== "withdrawn");
    applications.replaceChildren(
      h(
        "div",
        { class: "apply-list-head apply-actions-row" },
        h("h2", { text: "申请列表" }),
        listed.length
          ? h("span", { class: "apply-list-total", text: `共 ${listed.length} 份` })
          : null,
        h("span", { class: "apply-list-spacer" }),
        button("从搜索结果添加", () => toggleAddPanel()),
        importTable ? button("导入表格", () => chooseTable()) : null,
      ),
      addPanel,
    );
    for (const app of listed) {
      const tone = ["submitted", "approved"].includes(app.state)
        ? "ready"
        : ["waiting_answers", "needs_login", "ready_for_approval", "submit_unknown"].includes(
              app.state,
            )
          ? "waiting"
          : ["blocked", "failed"].includes(app.state)
            ? "expired"
            : "neutral";
      const note = app.userOutcome
        ? `已核查：${app.userOutcome.submitted ? "已提交" : "未提交"}`
        : app.state === "submit_unknown"
          ? "可能已提交，请到网站核实"
          : app.reason || app.runtimeIssue
            ? issueText(app)
            : "";
      const statusDetail = app.state === "blocked" ? statusText(app) : "";
      const issueDetail = String(app.detail ?? "")
        .split(" / ")
        .at(-1);
      const visibleIssue =
        /[\u3400-\u9fff]/u.test(issueDetail) &&
        !/[a-z]+_[a-z]+/u.test(issueDetail) &&
        !statusDetail.includes(issueDetail) &&
        !note.includes(issueDetail)
          ? issueDetail
          : "";
      // The same count its checklist shows, when it has one.
      const review = (state.todo ?? []).find(
        (i) => i.type === "review" && i.applicationId === app.id,
      );
      const answered = review ? (review.counts?.done ?? 0) : (app.answers?.length ?? 0);
      const progress =
        answered > 0 || app.state === "filling"
          ? `已填 ${answered} 项${app.pageNumber > 1 ? ` · 第 ${app.pageNumber} 页` : ""}`
          : "";
      const detail = [statusDetail, statusDetail.includes(note) ? "" : note, visibleIssue, progress]
        .filter(Boolean)
        .join(" · ");
      const actions = h(
        "div",
        { class: "apply-actions-row apply-application-actions" },
        h("span", {
          class: `badge connection-state ${tone}`,
          text: stateLabel(app),
        }),
        ...(canSelfApply(app)
          ? [
              button("手动投递", async () => {
                const result = await mutate(`self/${encodeURIComponent(app.id)}`, {
                  action: "open",
                });
                if (result?.status) toast(selfApplyText(result));
              }),
            ]
          : []),
        // A job board's application has no window of its own: its job page opens on the board.
        app.board
          ? button("打开", () => mutate(`board/${encodeURIComponent(app.id)}`, { action: "open" }))
          : button("查看窗口", () => mutate(`window/${encodeURIComponent(app.id)}`)),
      );
      if (!["withdrawn", "submitting"].includes(app.state))
        actions.append(
          button("撤回", () => {
            if (confirm("撤回这份申请？已提交给公司的无法在此撤销。"))
              return mutate(`withdraw/${encodeURIComponent(app.id)}`);
          }),
        );
      if (app.state === "submit_unknown")
        actions.append(
          h("span", { text: "核实结果：" }),
          ...[
            [true, app.board ? "已投递" : "已提交"],
            [false, app.board ? "未投递" : "未提交"],
          ].map(([submitted, text]) =>
            button(text, () =>
              mutate(`outcome/${encodeURIComponent(app.id)}`, { submitted }, "已记录"),
            ),
          ),
        );
      applications.append(
        h(
          "div",
          { class: "source-item apply-application" },
          h(
            "div",
            { class: "apply-application-summary" },
            h(
              "h3",
              {},
              `${app.org} · ${app.title || "未知职位"}`,
              ORIGIN_LABELS[app.origin]
                ? h("span", { class: "apply-origin", text: ORIGIN_LABELS[app.origin] })
                : null,
              offList(app) ? h("span", { class: "apply-origin", text: "已不在投递清单" }) : null,
            ),
            detail ? h("p", { class: "apply-application-detail", text: detail }) : null,
            routeText(app.route)
              ? h("p", { class: "apply-application-route", text: routeText(app.route) })
              : null,
            errorList(app),
          ),
          actions,
        ),
      );
    }
    if (!listed.length)
      applications.append(
        h(
          "p",
          { class: "apply-empty" },
          "还没有申请。打开「搜索与跟进」里的「自动填写申请」，投递清单的职位会自动加进来；也可以点上面的「从搜索结果添加」或「导入表格」。",
        ),
      );
  }
  // A table dragged onto the 申请 page does what 导入表格 does.
  if (importTable) {
    const tableFile = (event) =>
      [...(event.dataTransfer?.files ?? [])].find((file) => /\.(xlsx|csv)$/iu.test(file.name));
    root.addEventListener("dragover", (event) => {
      if ([...(event.dataTransfer?.items ?? [])].some((item) => item.kind === "file"))
        event.preventDefault();
    });
    root.addEventListener("drop", (event) => {
      const file = tableFile(event);
      if (!file) return;
      event.preventDefault();
      void addTable(file);
    });
  }
  // An application from the 投递清单 whose job has since left it (and was not saved).
  function offList(app) {
    if (app.origin !== "shortlist") return false;
    const job = jobOf(app.jobId);
    return Boolean(job) && !job.shortlist?.listed && job.status !== "saved";
  }
  // ---- 从搜索结果添加 and 导入表格 (agent-notes/prd-apply-sources.zh.md) ----
  const addPanel = h("div", { class: "apply-add-panel", hidden: true });
  async function toggleAddPanel() {
    if (!addPanel.hidden) {
      addPanel.hidden = true;
      return;
    }
    addPanel.hidden = false;
    addPanel.replaceChildren(h("p", { class: "note-line inline", text: "正在统计…" }));
    let counts = null;
    try {
      counts = await api("sources", undefined, "GET");
    } catch (error) {
      addPanel.replaceChildren(h("p", { class: "note-line inline warn", text: error.message }));
      return;
    }
    const row = (label, n, source) =>
      h(
        "div",
        { class: "apply-add-row" },
        h("strong", { text: label }),
        h("span", { text: n ? `${n} 个职位` : "没有可加入的职位" }),
        n
          ? button("全部加入", async () => {
              addPanel.hidden = true;
              await addSource({ source });
            })
          : null,
      );
    addPanel.replaceChildren(
      row("投递清单", counts?.shortlist ?? 0, "shortlist"),
      row("已收藏", counts?.saved ?? 0, "saved"),
      h(
        "div",
        { class: "apply-add-row" },
        h("strong", { text: "其他职位" }),
        h("button", {
          type: "button",
          class: "btn btn-ghost sm",
          text: "去职位页挑 →",
          onclick: () => {
            addPanel.hidden = true;
            pickOthers();
          },
        }),
      ),
    );
  }
  function chooseTable() {
    const input = h("input", { type: "file", accept: ".xlsx,.csv,text/csv" });
    input.addEventListener("change", () => {
      if (input.files?.[0]) void addTable(input.files[0]);
    });
    input.click();
  }
  async function addTable(file) {
    let imported;
    try {
      imported = await importTable(file);
    } catch (error) {
      toast(`导入失败：${error.message}`, true);
      return;
    }
    const ids = imported?.importedJobIds ?? [];
    const rowsText = unusableText(imported);
    if (!ids.length) {
      toast(`这份表里没有能加入的职位${rowsText}`, true);
      return;
    }
    await addSource({ source: "import", ids }, rowsText);
  }
  // 全部加入 or an imported table: the server applies the intake rules. Jobs removed from the
  // list before are added again only on a yes.
  async function addSource(body, extra = "") {
    const result = await mutate("add", body);
    if (!result) return;
    let added = result.added ?? 0;
    const again = result.removedBefore ?? [];
    if (
      again.length &&
      confirm(`其中 ${again.length} 个职位之前从申请列表移除过，也一起加入吗？`)
    ) {
      const more = await mutate("add", { ...body, ids: body.ids ? again : undefined, readd: true });
      added += more?.added ?? 0;
    }
    toast(addedText({ ...result, added }) + extra);
  }
  const BLOCKED_LABELS = {
    progressed: "已投递过",
    excluded_company: "是不看的公司",
    unavailable: "已截止或下架",
    incomplete: "缺少公司或链接",
  };
  function addedText(result) {
    const added = result.added ?? 0;
    const skipped = [
      ...Object.entries(result.blocked ?? {}).map(
        ([why, n]) => `${n} 个${BLOCKED_LABELS[why] ?? "不能申请"}`,
      ),
      ...(result.skipped ? [`${result.skipped} 个缺少公司或链接`] : []),
    ];
    return (
      (added ? `已加入 ${added} 份申请` : "没有新加入的申请") +
      (skipped.length ? `；${skipped.join("，")}，没加入` : "")
    );
  }
  // Rows of an imported table that cannot become an application: by row number where the file
  // says (CSV), otherwise as a count.
  function unusableText(imported) {
    const rows = imported?.unusableRows ?? [];
    if (rows.length)
      return (
        "；" +
        rows
          .slice(0, 5)
          .map((r) => `第 ${r.row} 行${r.missing ? `缺少${r.missing}` : "格式不对"}`)
          .join("，") +
        (rows.length > 5 ? ` 等 ${rows.length} 行` : "") +
        "，没加入"
      );
    const skipped = imported?.summary?.skipped ?? 0;
    return skipped ? `；${skipped} 行缺少职位名称或链接，没加入` : "";
  }
  function renderBank() {
    library.replaceChildren(h("h2", { text: "答案库" }));
    for (const group of [
      "基本信息",
      "联系方式",
      "学历",
      "经历",
      "工作准证",
      "可开始日期",
      "薪资",
      "其他",
    ]) {
      const facts = (bank?.facts ?? []).filter((fact) => factGroup(fact) === group);
      if (!facts.length) continue;
      const section = h("section", { class: "apply-bank-group" }, h("h3", { text: group }));
      for (const fact of facts) {
        const main = h(
          "div",
          { class: "apply-fact-main" },
          h("strong", {
            text:
              (fact.commonId && (fact.labelZh ?? FIELD_NAMES[fact.commonId])) ||
              fact.phrasings?.[0]?.text ||
              "未命名",
          }),
          h("span", { class: "apply-fact-value", text: answerText(fact.value) }),
        );
        const usedAt = factUsedAt(fact);
        const used = usedAt
          ? new Date(usedAt).toLocaleDateString("zh-CN", {
              month: "numeric",
              day: "numeric",
            })
          : "未使用";
        const row = h(
          "div",
          { class: "apply-fact" },
          main,
          h(
            "div",
            { class: "apply-fact-meta" },
            h("span", {
              text: [scopeText(fact), usedAt ? `最近使用 ${used}` : used]
                .filter(Boolean)
                .join(" · "),
            }),
            (fact.phrasings?.length ?? 0) > 1
              ? h(
                  "details",
                  {},
                  h("summary", { text: `${fact.phrasings.length} 种问法` }),
                  fact.phrasings.map((p) => h("p", { text: p.text })),
                )
              : null,
          ),
        );
        main.append(
          h(
            "div",
            { class: "apply-actions-row" },
            button("编辑", () => {
              const money = fact.valueType === "money";
              const control = inputControl(
                {
                  type:
                    money || fact.valueType === "number"
                      ? "number"
                      : fact.valueType === "boolean"
                        ? "checkbox"
                        : fact.valueType === "date"
                          ? fact.value.length === 7
                            ? "month"
                            : "date"
                          : "text",
                  question: "修改答案",
                },
                money ? fact.value.monthlyAmount : fact.value,
              );
              row.replaceChildren(
                control.node,
                ...(money ? [h("p", { text: `${fact.value.currency}／月` })] : []),
                h(
                  "div",
                  { class: "apply-actions-row" },
                  button(
                    "保存",
                    async () => {
                      const value = money
                        ? { ...fact.value, monthlyAmount: control.read() }
                        : fact.valueType === "list"
                          ? control
                              .read()
                              .split(/[;；]/u)
                              .map((v) => v.trim())
                              .filter(Boolean)
                          : control.read();
                      await mutate("answer-bank", { facts: [{ ...fact, value }] });
                    },
                    true,
                  ),
                  button("取消", renderBank),
                ),
              );
            }),
            button("删除", () => {
              if (confirm("删除这条答案？之后遇到同类题会重新询问。"))
                return mutate("answer-bank", { facts: [], deleteIds: [fact.id] });
            }),
          ),
        );
        section.append(row);
      }
      library.append(section);
    }
    const refs = (bank?.references ?? []).filter((r) =>
      ["declaration", "consent", "voluntary"].includes(r.kind),
    );
    library.append(
      h(
        "section",
        { class: "apply-bank-group" },
        h("h3", { text: "声明和同意（不自动填写）" }),
        refs.length
          ? refs.map((r) =>
              h(
                "div",
                { class: "apply-fact" },
                h("p", { text: `${r.company ?? r.org}：${r.text}` }),
                h("p", { text: answerText(r.value) }),
              ),
            )
          : h("p", { text: "暂无" }),
      ),
    );
  }
  function render() {
    const explanations = state.explanations;
    const unavailable = (state.todo ?? []).some((item) => item.explanationStatus === "unavailable");
    const explanationMessage =
      explanations?.status === "budget_paused"
        ? "今日 AI 额度用于筛选职位，说明稍后生成"
        : explanations?.message;
    explanationNotice.replaceChildren(
      ...(explanationMessage ? [h("span", { text: explanationMessage })] : []),
      ...(explanations?.retryAvailable && !unavailable
        ? [button("重新生成说明", () => mutate("explanations/retry", {}))]
        : []),
    );
    explanationNotice.hidden = !explanationMessage && !explanations?.retryAvailable && !unavailable;
    const covered = coveredCards(state.todo ?? []);
    count.textContent = String(
      pendingCount((state.todo ?? []).filter((item) => !covered.has(item.id))),
    );
    renderBanner();
    notice.textContent = state.demo ? "预览模式：示例数据，操作不会保存" : "";
    notice.hidden = !state.demo;
    const prep = state.loginPrep ?? {};
    runtime.textContent =
      prep.status === "resolving"
        ? `查找申请入口 ${Math.min((prep.resolved ?? 0) + 1, prep.total ?? 1)}/${prep.total ?? 1}`
        : prep.status === "logging_in"
          ? "待登录"
          : state.runtime.paused
            ? "已暂停"
            : state.runtime.running
              ? "运行中"
              : "空闲";
    run.textContent = state.runtime.running && !state.runtime.paused ? "暂停" : "开始处理";
    run.disabled = false;
    resume.replaceChildren(
      h("p", {
        text: state.resume
          ? `简历文件：${state.resume.filename}${state.resumePreparation ? "" : " · 已核对"}`
          : "未选择简历文件",
      }),
      ...(state.resumePreparation?.message
        ? [
            h("p", {
              class: `note-line inline${state.resumePreparation.status === "unavailable" ? " warn" : ""}`,
              role: "status",
              text: state.resumePreparation.message,
            }),
          ]
        : []),
      h(
        "div",
        { class: "apply-actions-row" },
        button(state.resume ? "更换" : "选择文件", () =>
          mutate("resume-file", { workspaceId: "default" }),
        ),
      ),
    );
    renderTodos();
    renderApplications();
  }
  async function refresh() {
    if (pending) return pending;
    pending = (async () => {
      try {
        state = await api("state", undefined, "GET");
        render();
        // The job list only shows which jobs are already queued. Redrawing it (thousands of
        // rows) on every two-second poll made the window stutter, so it is told only when
        // that set changes.
        const queuedKey = JSON.stringify(
          (state.applications ?? [])
            .filter((app) => app.workspaceId === "default")
            .map((app) => app.jobId)
            .sort(),
        );
        if (queuedKey !== lastQueuedKey) {
          lastQueuedKey = queuedKey;
          changed(state);
        }
        if (visible && !bankKey) {
          bank = await api("answer-bank", undefined, "GET");
          bankKey = "loaded";
          renderBank();
        }
      } catch (error) {
        if (error.code === "desktop_required") {
          state = null;
          notice.textContent = "申请助手仅桌面版可用";
          notice.hidden = false;
          run.disabled = true;
          runtime.textContent = "空闲";
          count.textContent = "0";
          resume.replaceChildren();
          todos.replaceChildren();
          applications.replaceChildren();
          library.replaceChildren();
        } else showError(error);
      } finally {
        pending = null;
      }
    })();
    return pending;
  }
  async function tick(epoch) {
    await refresh();
    if (visible && epoch === generation) timer = window.setTimeout(() => tick(epoch), 2000);
  }
  return {
    refresh,
    // The usage ring's status (GET /api/ai/wallet-status), for the pause banner.
    setWallet(status) {
      walletStatus = status ?? null;
      renderBanner();
    },
    setVisible(on) {
      if (visible === on) return;
      visible = on;
      generation++;
      if (timer) window.clearTimeout(timer);
      timer = null;
      if (on) {
        bankKey = "";
        void tick(generation);
      }
    },
    inQueue: (id) =>
      Boolean(
        state?.applications?.some(
          (app) => app.jobId === id && app.workspaceId === "default" && app.state !== "withdrawn",
        ),
      ),
    // The person's own pick: from a job's details (origin "jobs") or 全部加入申请 on the
    // 投递清单 (origin "shortlist"). A job they removed before is added again only on a yes.
    async queueJobs(jobs, batch = false, origin = "jobs") {
      await refresh();
      if (!state?.resume) {
        toast("请先在「申请」页选择简历文件", false, { label: "去选择", run: () => go("apply") });
        return;
      }
      const mine = state.applications.filter((app) => app.workspaceId === "default");
      const active = new Set(mine.filter((a) => a.state !== "withdrawn").map((a) => a.jobId));
      const removed = new Set(mine.filter((a) => a.state === "withdrawn").map((a) => a.jobId));
      let ids = jobs.filter((job) => !active.has(job.id)).map((job) => job.id);
      if (!ids.length) {
        toast("已在申请中");
        return;
      }
      const again = ids.filter((id) => removed.has(id));
      let readd = false;
      if (again.length) {
        const question =
          ids.length === 1
            ? "这个职位之前从申请列表移除过，要重新加入吗？"
            : `其中 ${again.length} 个职位之前从申请列表移除过，也一起重新加入吗？`;
        if (confirm(question)) readd = true;
        else ids = ids.filter((id) => !removed.has(id));
        if (!ids.length) return;
      }
      if (batch && !confirm(`将 ${ids.length} 个职位加入申请？`)) return;
      const result = await mutate("queue", { ids, workspaceId: "default", origin, readd });
      if (result)
        toast(`已加入 ${result.added ?? ids.length} 份申请`, false, {
          label: "查看",
          run: () => go("apply"),
        });
    },
  };
}
