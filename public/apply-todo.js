const el = (tag, text) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};
const display = (v) =>
  typeof v === "boolean"
    ? v
      ? "是"
      : "否"
    : Array.isArray(v)
      ? v.join("；")
      : typeof v === "object"
        ? JSON.stringify(v)
        : String(v ?? "");
const rowNames = {
  full_name: "姓名",
  first_name: "名",
  last_name: "姓",
  chinese_name: "中文名",
  preferred_name: "常用名",
  school: "学校",
  degree: "学位",
  major: "专业",
  graduation: "毕业日期",
  expected_graduation: "预计毕业日期",
  education_start: "入学日期",
  gpa: "绩点",
  employer: "雇主",
  job_title: "职务",
  employment_start: "工作开始日期",
  employment_end: "工作结束日期",
  skills: "技能",
  languages: "语言",
  certifications: "证书",
  start_date: "实习可到岗日期",
  residency: "居住身份",
};
function check(parent, text, checked = false) {
  const label = el("label"),
    input = el("input");
  input.type = "checkbox";
  input.checked = checked;
  label.append(input, document.createTextNode(text));
  parent.append(label);
  return input;
}
function select(values) {
  const input = el("select");
  for (const [value, text] of [["", "请选择"], ...values]) {
    const option = el("option", text);
    option.value = value;
    input.append(option);
  }
  return input;
}

// The server rechecks selection, promotion and field limits before saving anything.
export function renderApplyTodos(container, items, { answer, refresh }) {
  container.replaceChildren();
  if (!items.length) container.append(el("p", "当前没有待处理问题。"));
  for (const item of items) {
    const card = el("form"),
      message = el("p");
    card.className = "apply-todo-card";
    message.setAttribute("role", "status");
    const send = async (payload) => {
      const buttons = [...card.querySelectorAll("button")];
      buttons.forEach((b) => {
        b.disabled = true;
      });
      try {
        const result = await answer(item.id, payload);
        await refresh();
        if (result.rejected?.length)
          container.prepend(
            el(
              "p",
              result.rejected
                .map(
                  (r) =>
                    `${item.members.find((m) => m.applicationId === r.applicationId)?.org ?? r.applicationId}：超过 ${r.maxLength} 字，尚未写入，请缩短答案。`,
                )
                .join(" "),
            ),
          );
      } catch (error) {
        message.textContent = String(error.message).split(" / ").at(-1);
      } finally {
        buttons.forEach((b) => {
          b.disabled = false;
        });
      }
    };
    const button = (text, fn) => {
      const b = el("button", text);
      b.type = "button";
      b.addEventListener("click", fn);
      card.append(b);
    };
    card.append(
      el(
        "h3",
        item.type === "resume_review"
          ? "确认简历信息"
          : (item.field?.question ?? (item.type === "approval" ? "等待批准提交" : "等待登录")),
      ),
    );
    if (item.type === "resume_review") {
      const edits = item.rows.map((row) => {
        const label = el(
            "label",
            `${rowNames[row.commonId] ?? "简历信息"}${row.repeatIndex == null ? "" : ` · 第 ${row.repeatIndex + 1} 段`}`,
          ),
          input = el("input");
        input.value = display(row.value);
        label.append(input);
        card.append(label);
        const toggle = check(
          card,
          row.action === "remove" ? "此项已删除，保留原答案" : "本次不保存此项",
        );
        const jobType = row.applicationType
          ? select([
              ["internship", "用于实习申请"],
              ["full_time", "用于全职申请"],
              ["part_time", "用于兼职申请"],
            ])
          : null;
        if (jobType) {
          jobType.value = row.applicationType;
          card.append(jobType);
        }
        return () => ({
          key: row.key,
          ...(jobType ? { applicationType: jobType.value } : {}),
          value: Array.isArray(row.value)
            ? input.value
                .split(/[;；]/u)
                .map((v) => v.trim())
                .filter(Boolean)
            : typeof row.value === "number"
              ? Number(input.value)
              : input.value,
          ...(row.action === "remove" ? { keep: toggle.checked } : { skip: toggle.checked }),
        });
      });
      button("确认简历信息", () => {
        void send({ rows: edits.map((edit) => edit()) });
      });
      card.append(message);
      card.addEventListener("submit", (event) => event.preventDefault());
      container.append(card);
      continue;
    }
    if (!["question", "confirm", "declaration"].includes(item.type)) {
      card.append(el("p", (item.members ?? []).map((m) => m.org).join("、")));
      container.append(card);
      continue;
    }
    if (item.field.context) card.append(el("p", item.field.context));
    if (item.explanation?.explanation_zh) card.append(el("p", item.explanation.explanation_zh));
    if (item.field.repeatIndex != null)
      card.append(el("p", `第 ${item.field.repeatIndex + 1} 段记录`));
    const companies = new Map();
    for (const m of item.members)
      if (!companies.has(m.applicationId)) companies.set(m.applicationId, check(card, m.org, true));
    const reuse = item.canReuse ? check(card, "以后都用这个") : null;
    const scope = () => ({
      applicationIds: [...companies].filter(([, input]) => input.checked).map(([id]) => id),
      ...(reuse?.checked ? { reuse: true } : {}),
    });
    if (item.reference) {
      card.append(
        el(
          "p",
          `上次你在 ${item.reference.company ?? item.reference.org} 答的是：${display(item.reference.value)}`,
        ),
      );
      button("用这个", () => {
        void send({ ...scope(), useReference: true });
      });
    }
    if (item.type === "confirm" && item.candidate) {
      card.append(el("p", `这道题的参考回答：${display(item.candidateAnswer)}`));
      const candidates =
        item.candidates?.length > 1
          ? select(item.candidates.map((c) => [c.fact.id, display(c.value)]))
          : null;
      const direction =
        item.candidate.valueType === "boolean"
          ? select([
              ["same", "按显示的回答"],
              ["inverted", "回答应当相反"],
            ])
          : null;
      if (candidates) card.append(candidates);
      if (direction) card.append(direction);
      button("确认这个回答", () => {
        if ((direction && !direction.value) || (candidates && !candidates.value)) {
          message.textContent = "请先选择回答和方向。";
          return;
        }
        void send({
          ...scope(),
          same: true,
          ...(direction ? { polarity: direction.value } : {}),
          ...(candidates ? { factId: candidates.value } : {}),
        });
      });
    }
    let input, read;
    if (["checkbox", "consent"].includes(item.field.type)) {
      input = select([
        ["true", "是"],
        ["false", "否"],
      ]);
      read = () => input.value === "true";
    } else if (
      ["select", "radio", "combobox"].includes(item.field.type) &&
      item.field.options.length
    ) {
      input = select(item.field.options.map((v) => [v, v]));
      read = () => input.value;
    } else if (item.field.type === "checkboxgroup") {
      input = el("fieldset");
      const options = item.field.options.map((v) => [v, check(input, v)]);
      read = () => options.filter(([, v]) => v.checked).map(([v]) => v);
    } else {
      input = el(item.field.type === "textarea" ? "textarea" : "input");
      read = () => input.value;
    }
    input.required = true;
    input.setAttribute("aria-label", item.field.question);
    const submit = el("button", "用于勾选的申请");
    submit.type = "submit";
    card.append(input, submit, message);
    card.addEventListener("submit", (event) => {
      event.preventDefault();
      void send({ ...scope(), value: read() });
    });
    container.append(card);
  }
}

const open = typeof document === "undefined" ? null : document.getElementById("open-apply-todos");
if (open) {
  const dialog = document.getElementById("apply-todos-dialog"),
    content = document.getElementById("apply-todos-content");
  const request = async (url, options) => {
    const response = await fetch(url, options),
      body = await response.json();
    if (!response.ok || body.ok === false)
      throw new Error(body.error ?? body.message ?? "读取失败，请重试");
    return body;
  };
  const refresh = async () => {
    const state = await request("/api/apply/state");
    renderApplyTodos(content, state.todo ?? [], {
      refresh,
      answer: (id, value) =>
        request(`/api/apply/todo/${encodeURIComponent(id)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(value),
        }),
    });
  };
  open.addEventListener("click", async () => {
    dialog.showModal();
    content.replaceChildren(el("p", "正在读取待处理清单…"));
    try {
      await refresh();
    } catch (error) {
      content.replaceChildren(el("p", error.message.split(" / ").at(-1)));
    }
  });
  document.getElementById("close-apply-todos").addEventListener("click", () => dialog.close());
}
