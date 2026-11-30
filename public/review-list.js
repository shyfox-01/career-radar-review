// The checklist on the 申请 page: one per application (type "review" from
// src/apply/review-list.js), holding every open item of it: questions, drafts to confirm, fields
// done in the window, uploads, site errors and values the site rewrote. Red rows need the
// person, yellow ones a look; filled rows fold into one count. Each draft is accepted on its own
// (there is no confirm-all). The keyboard works only while a list has focus and never while the
// person types in a box: 1–9 picks an option, Enter = 用这个, E = 改一下, W = 去填写, ↑/↓ or
// J/K = another row, Ctrl+Enter = 保存并继续; G (on the page) walks every open row of every list.
// Nothing here approves or sends an application.
import {
  answerText,
  reviewReasonText,
  reviewSourceText,
  reviewStatus,
  reviewSummary,
  reviewDiffText,
  REVIEW_SAVES,
  REVIEW_SOURCE_PILLS,
} from "./apply-view.js";

const CHOICE_LIMIT = 9;
const LONG_TEXT = 160;
const TEXT_ENTRY = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const HAND = new Set(["upload", "window", "menu", "validation", "readback"]);
const typing = (el) =>
  Boolean(el && (TEXT_ENTRY.has(String(el.tagName).toUpperCase()) || el.isContentEditable));

// Whether a row is answered with a few numbered buttons instead of a box.
export function choicesFor(row) {
  if (["checkbox", "consent"].includes(row.fieldType) && !row.options.length)
    return [
      { label: "是", value: true },
      { label: "否", value: false },
    ];
  if (
    ["radio", "select", "combobox"].includes(row.fieldType) &&
    row.options.length &&
    row.options.length <= CHOICE_LIMIT
  )
    return row.options.map((o) => ({ label: o, value: o }));
  return null;
}

// A row still waiting for the person.
export const openRow = (row) => !["filled", "ticked"].includes(row.state) || row.mark === "red";
// An optional question or window field still open may be left empty (留空), as the server allows.
const SKIPPABLE = new Set(["question", "declaration", "confirm", "window", "menu"]);
export const skippable = (row) => row.required !== true && SKIPPABLE.has(row.kind) && openRow(row);

// What 保存并继续 sends now (only what the person decided), and what is still open.
export function reviewPlan(item, decisions) {
  const send = [];
  const blocked = [];
  for (const row of item.rows) {
    const d = decisions.get(row.key);
    if (!d) {
      if (openRow(row)) blocked.push(row.key);
      continue;
    }
    if (row.state === "filled" && d.action === "use" && row.mark !== "red" && !row.reasons.length)
      continue;
    send.push({ key: row.key, ...d });
  }
  return { send, blocked };
}

export const confirmLabel = () => "保存并继续";

// h: the app's element helper; control(field, initial) → { node, read, set } (the to-do
// cards' input control); send(item, body) posts the decisions; sendPreview(item, digest)
// confirms a form-memory preview; openWindow(id) shows the application window; handFill(item,
// key) opens the window at a field (去填写); undoHand(item, key) takes a tick back.
export function createReviewLists({
  h,
  document = globalThis.document,
  control,
  send,
  sendPreview = async () => null,
  openWindow = async () => null,
  handFill = async () => null,
  undoHand = async () => null,
  cardFor = () => null,
}) {
  const lists = new Map();
  // 补填模式 (G): on from the first open row of the first list to the last of the last.
  let touring = false;
  const order = () => [...lists.values()].filter((l) => l.node.parentNode !== null);

  function tourNext(fromId) {
    if (!touring) return false;
    const all = order();
    const at = all.findIndex((l) => l.state.item.id === fromId);
    for (const list of [...all.slice(at + 1), ...all.slice(0, Math.max(0, at))])
      if (list.focusFirst()) return true;
    touring = false;
    return false;
  }

  function make(initial) {
    void cardFor;
    const state = {
      item: initial,
      expanded: false,
      preview: false,
      decisions: new Map(),
      drafts: new Map(),
      apps: new Map(),
      saves: new Map(),
      library: new Map(),
      open: new Set(),
      editing: null,
      focusKey: null,
      busy: false,
    };
    const root = h("section", {
      class: "review",
      tabindex: "0",
      "data-todo-id": initial.id,
      "aria-label": `${initial.org ?? "申请"} 的待办`,
    });
    const rowNodes = new Map();
    const editors = new Map();

    const rows = () => state.item.rows;
    const visible = () => (state.expanded ? rows() : rows().filter((r) => openRow(r) || r.undo));
    const valueOf = (row) => {
      const d = state.decisions.get(row.key);
      return d?.action === "edit" ? d.value : row.value;
    };
    const attention = (row) => openRow(row) && !state.decisions.has(row.key);

    function setFocus(key, { dom = true } = {}) {
      state.focusKey = key;
      for (const [k, node] of rowNodes) node.classList.toggle("focus", k === key);
      if (dom) rowNodes.get(key)?.focus({ preventScroll: false });
    }
    // The next row still waiting after this one; none left in this list goes on to the next
    // list in 补填模式.
    function next(fromKey) {
      const list = visible();
      const at = list.findIndex((r) => r.key === fromKey);
      const after = [...list.slice(at + 1), ...list.slice(0, Math.max(0, at))];
      const found = after.find(attention);
      if (!found && tourNext(state.item.id)) return null;
      return (found ?? list[at + 1] ?? list[at])?.key ?? null;
    }
    function move(step) {
      const list = visible();
      if (!list.length) return;
      const at = list.findIndex((r) => r.key === state.focusKey);
      const to = list[Math.min(list.length - 1, Math.max(0, at + step))] ?? list[0];
      setFocus(to.key);
    }
    function decide(row, decision) {
      state.decisions.set(row.key, decision);
      state.editing = null;
      state.drafts.delete(row.key);
      const to = next(row.key);
      if (to) state.focusKey = to;
      draw({ focus: Boolean(to) });
    }
    function accept(row) {
      if (HAND.has(row.kind) && row.state === "needs_window") return goFill(row);
      if (valueOf(row) === undefined) return startEdit(row);
      decide(row, { action: row.kind === "readback" ? "site" : "use" });
    }
    function startEdit(row, where = "list") {
      if (row.editable === false) return;
      state.editing = row.key;
      state.editingIn = where;
      state.focusKey = row.key;
      draw({ focus: true });
    }
    function cancelEdit() {
      const key = state.editing;
      state.editing = null;
      state.drafts.delete(key);
      draw({ focus: true });
    }
    function saveEdit(row) {
      const editor = editors.get(row.key);
      const value = editor ? editor.read() : state.drafts.get(row.key);
      if (value === undefined || value === "" || (Array.isArray(value) && !value.length)) return;
      decide(row, { action: "edit", value });
    }
    const choose = (row, value) => decide(row, { action: "edit", value });
    function undo(row) {
      state.decisions.delete(row.key);
      state.focusKey = row.key;
      draw({ focus: true });
    }
    async function goFill(row) {
      if (!HAND.has(row.kind)) return openWindow(state.item.applicationId);
      await handFill(state.item, row.key);
    }
    async function confirm() {
      const plan = reviewPlan(state.item, state.decisions);
      if (!plan.send.length || state.busy) return;
      state.busy = true;
      draw();
      try {
        const result = await send(state.item, {
          digest: state.item.digest,
          decisions: plan.send.map((d) => {
            const row = rows().find((r) => r.key === d.key);
            const apps = state.apps.get(d.key);
            return {
              key: d.key,
              action: d.action,
              ...(d.action === "edit" ? { value: d.value } : {}),
              others: apps ? apps.size > 0 : row.othersDefault !== false,
              ...(apps ? { applicationIds: [...apps] } : {}),
              ...(state.saves.has(d.key) ? { save: state.saves.get(d.key) } : {}),
              ...(state.library.get(d.key) ? { library: true } : {}),
            };
          }),
        });
        // Saved: those decisions are done. Kept, they would be sent again on the next press
        // for rows that are already filled. A row the server refused keeps its decision.
        if (result) {
          const refused = new Set(
            (result.results ?? []).filter((r) => r.ok === false).map((r) => r.key),
          );
          for (const { key } of plan.send) {
            if (refused.has(key)) continue;
            for (const map of [state.decisions, state.drafts, state.apps, state.saves])
              map.delete(key);
            state.library.delete(key);
          }
        }
      } finally {
        state.busy = false;
        draw();
      }
    }

    root.addEventListener("keydown", (event) => {
      const row = rows().find((r) => r.key === state.focusKey);
      const inBox = typing(event.target);
      if (event.key === "Escape" && state.editing) {
        event.preventDefault();
        return cancelEdit();
      }
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        if (inBox && String(event.target.tagName).toUpperCase() === "TEXTAREA") return;
        event.preventDefault();
        return confirm();
      }
      if (inBox) {
        // In the edit box Enter saves (a long answer keeps Enter for new lines).
        const key =
          event.target.dataset?.reviewKey ??
          event.target.closest?.("[data-review-key]")?.dataset?.reviewKey;
        const editing = rows().find((r) => r.key === key);
        if (
          event.key === "Enter" &&
          editing &&
          String(event.target.tagName).toUpperCase() === "INPUT"
        ) {
          event.preventDefault();
          saveEdit(editing);
        }
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (["ArrowDown", "j", "J"].includes(event.key)) {
        event.preventDefault();
        return move(1);
      }
      if (["ArrowUp", "k", "K"].includes(event.key)) {
        event.preventDefault();
        return move(-1);
      }
      if (!row) return;
      if (/^[1-9]$/u.test(event.key)) {
        const choices = attention(row) ? choicesFor(row) : null;
        const pick = choices?.[Number(event.key) - 1];
        if (pick) {
          event.preventDefault();
          return choose(row, pick.value);
        }
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        return accept(row);
      }
      if (event.key === "e" || event.key === "E") {
        event.preventDefault();
        return startEdit(row);
      }
      if ((event.key === "w" || event.key === "W") && HAND.has(row.kind)) {
        event.preventDefault();
        return goFill(row);
      }
    });
    root.addEventListener("focusin", (event) => {
      const key = event.target?.dataset?.rowKey;
      if (key && key !== state.focusKey) setFocus(key, { dom: false });
    });

    const button = (text, onclick, kind = "outline", extra = {}) =>
      h("button", {
        type: "button",
        class: `btn ${kind === "primary" ? "btn-primary" : kind === "ghost" ? "btn-ghost" : "btn-outline"} review-btn`,
        onclick,
        ...extra,
        text,
      });
    const kbd = (text) => h("kbd", { text });
    const keyed = (text, key, onclick, kind = "outline", focused = false) =>
      h(
        "button",
        {
          type: "button",
          class: `btn ${kind === "primary" || (focused && kind !== "ghost") ? "btn-primary" : kind === "ghost" ? "btn-ghost" : "btn-outline"} review-btn`,
          onclick,
        },
        text,
        focused && key ? kbd(key) : null,
      );

    function editor(row, { inline = false } = {}) {
      const field = {
        type: row.fieldType === "consent" ? "checkbox" : row.fieldType,
        question: row.question,
        options: row.options,
        maxLength: row.maxLength,
      };
      const initial = state.drafts.has(row.key) ? state.drafts.get(row.key) : valueOf(row);
      const c = control(field, initial);
      editors.set(row.key, c);
      c.node.dataset.reviewKey = row.key;
      const keep = () => state.drafts.set(row.key, c.read());
      c.node.addEventListener("input", keep);
      c.node.addEventListener("change", keep);
      // Changing a value that came from the library: this application only, or the library too.
      const fromLibrary =
        state.editingIn === "preview" &&
        row.kind === "filled" &&
        ["confirmed", "library"].includes(row.source);
      const scope = fromLibrary
        ? h(
            "div",
            { class: "review-scope apply-actions-row", role: "radiogroup" },
            ...[
              ["只改这份", false],
              ["同时更新答案库", true],
            ].map(([label, both]) => {
              const radio = h("input", { type: "radio", name: `scope-${row.key}` });
              radio.checked = (state.library.get(row.key) ?? false) === both;
              radio.addEventListener("change", () => state.library.set(row.key, both));
              return h("label", {}, radio, h("span", { text: label }));
            }),
          )
        : null;
      return h(
        "div",
        { class: "review-edit apply-actions-row" },
        c.node,
        inline ? null : h("span", { class: "review-hint" }, kbd("Esc"), " 取消"),
        button("保存", () => saveEdit(row), "primary"),
        scope,
      );
    }

    function valueLine(row) {
      const value = valueOf(row);
      const d = state.decisions.get(row.key);
      if (d?.action === "skip")
        return [
          h("div", { class: "review-ans" }, h("span", { class: "review-src", text: "留空" })),
        ];
      const long =
        typeof value === "string" && (row.fieldType === "textarea" || value.length > LONG_TEXT);
      // Said once: a source the row's tag already names (代填, 答案库) is not repeated.
      const named = d?.action === "edit" ? "你填的" : reviewSourceText(row);
      const src = !d && row.reasons.some((r) => reviewReasonText(r) === named) ? null : named;
      if (long) {
        const open = state.open.has(row.key);
        return [
          h(
            "div",
            { class: `review-long${open ? " open" : ""}` },
            h("span", { class: "review-long-text", text: value }),
            value.length > LONG_TEXT
              ? h(
                  "div",
                  { class: "apply-actions-row" },
                  h("button", {
                    type: "button",
                    class: "review-more",
                    text: open ? "收起" : `展开（${value.length} 字）`,
                    onclick: () => {
                      open ? state.open.delete(row.key) : state.open.add(row.key);
                      draw();
                    },
                  }),
                )
              : null,
          ),
          ...(src
            ? [h("div", { class: "review-ans" }, h("span", { class: "review-src", text: src }))]
            : []),
        ];
      }
      // Written → what the site made of it (or what the site asks for).
      if (["readback", "validation"].includes(row.kind) && row.written !== undefined && !d)
        return [
          h(
            "div",
            { class: "review-ans" },
            h("s", { class: "review-val", text: answerText(row.written) }),
            h("span", { class: "review-arrow", text: " → " }),
            h("span", {
              class: "review-val",
              text: value === undefined ? "？" : answerText(value),
            }),
          ),
        ];
      return [
        h(
          "div",
          { class: "review-ans" },
          h("span", { class: "review-val", text: answerText(value) }),
          src ? h("span", { class: "review-src", text: src }) : null,
        ),
      ];
    }

    // Whether the answer is kept: a tick box for the library, a short word otherwise.
    function savesLine(row) {
      if (!row.saves || row.saves === "kept" || HAND.has(row.kind)) return null;
      if (row.state === "filled" && !state.decisions.has(row.key)) return null;
      if (row.saves === "library") {
        const box = h("input", { type: "checkbox" });
        box.checked = state.saves.get(row.key) ?? true;
        box.addEventListener("change", () => state.saves.set(row.key, box.checked));
        return h("label", { class: "review-lib" }, box, h("span", { text: REVIEW_SAVES.library }));
      }
      return h("span", { class: "review-lib no", text: REVIEW_SAVES[row.saves] ?? "" });
    }
    // The same question waiting in other applications: answered once, ticked per application.
    function appsLine(row) {
      if (!row.also.length || row.state === "filled") return null;
      const chosen =
        state.apps.get(row.key) ??
        new Set(row.othersDefault !== false ? row.also.map((a) => a.applicationId) : []);
      return h(
        "div",
        { class: "review-also apply-actions-row" },
        h("span", { text: "同时用于" }),
        ...row.also.map((a) => {
          const box = h("input", { type: "checkbox" });
          box.checked = chosen.has(a.applicationId);
          box.addEventListener("change", () => {
            const next = new Set(chosen);
            box.checked ? next.add(a.applicationId) : next.delete(a.applicationId);
            state.apps.set(row.key, next);
            chosen.clear();
            next.forEach((id) => chosen.add(id));
          });
          return h("label", {}, box, h("span", { text: a.org ?? "申请" }));
        }),
      );
    }

    function rowNode(row) {
      const d = state.decisions.get(row.key);
      const editing = state.editing === row.key && state.editingIn !== "preview";
      const choices = attention(row) ? choicesFor(row) : null;
      const needs = ["needs_answer"].includes(row.state) && !d;
      const focused = state.focusKey === row.key;
      const node = h("li", {
        class: ["review-row", row.mark ?? "plain", focused ? "focus" : "", d ? "decided" : ""]
          .filter(Boolean)
          .join(" "),
        tabindex: "-1",
        "data-row-key": row.key,
        "aria-label": `${row.question}：${reviewStatus(row, d)}`,
      });
      rowNodes.set(row.key, node);
      const tags = [...new Set(row.reasons.map(reviewReasonText))].filter(Boolean).slice(0, 2);
      const main = h(
        "div",
        { class: "review-main" },
        h(
          "div",
          { class: "review-q" },
          row.question || "（无题目）",
          row.required ? h("span", { class: "review-req", text: "*", "aria-label": "必填" }) : null,
        ),
        h(
          "div",
          { class: "review-why" },
          h("span", {
            class: `review-status ${row.mark ?? "plain"}`,
            text: reviewStatus(row, d),
          }),
          ...tags.map((t) => h("span", { class: `review-tag ${row.mark ?? "plain"}`, text: t })),
        ),
        // One plain clause when it helps the decision: what the site said, in Chinese.
        row.note && !d ? h("p", { class: "review-note", text: row.note }) : null,
      );
      const body = [];
      // A search box is answered here too: the program types it and picks the exact suggestion.
      const searchBox = row.searchable === true && row.state === "needs_window" && !d;
      const inlineEditor = (needs && !choices && !HAND.has(row.kind)) || searchBox;
      if (searchBox && state.item.watching === row.key)
        body.push(h("p", { class: "review-watch", role: "status", text: "正在读取…" }));
      if (editing || inlineEditor) body.push(editor(row, { inline: !editing }));
      else if (row.state === "ticked")
        body.push(
          h(
            "div",
            { class: "review-ans" },
            h("span", {
              class: "review-val",
              text: row.value == null ? "" : answerText(row.value),
            }),
            // The status already says 已填; the tick alone marks it read back.
            h("span", { class: "review-src ok", text: "✓", "aria-hidden": "true" }),
          ),
        );
      else if (row.state === "needs_window" && !d) {
        if (state.item.watching === row.key)
          body.push(h("p", { class: "review-watch", role: "status", text: "正在读取…" }));
      } else if (!needs) body.push(...valueLine(row));
      const diff = !editing && d?.action !== "edit" ? reviewDiffText(row, valueOf(row)) : null;
      if (diff)
        body.push(
          h(
            "div",
            { class: "review-diff" },
            diff.before,
            h("s", { text: diff.old }),
            diff.middle,
            h("b", { text: diff.now }),
          ),
        );
      const also = appsLine(row);
      if (also) body.push(also);
      const saves = attention(row) || d ? savesLine(row) : null;
      if (saves) body.push(saves);
      const ops = h("div", { class: "review-ops apply-actions-row" });
      if (editing) {
        /* The editor carries its own save button. */
      } else if (d) ops.append(button("撤销", () => undo(row), "ghost"));
      else if (row.state === "ticked") {
        if (row.undo) ops.append(button("撤销", () => undoHand(state.item, row.key), "ghost"));
      } else if (needs && choices)
        ops.append(
          h(
            "div",
            { class: "review-choices apply-actions-row", role: "group", "aria-label": "选一个" },
            choices.map((choice, i) =>
              h(
                "button",
                {
                  type: "button",
                  class: "btn btn-outline review-btn",
                  onclick: () => choose(row, choice.value),
                },
                choice.label,
                kbd(String(i + 1)),
              ),
            ),
          ),
        );
      else if (row.state === "needs_window") {
        ops.append(
          keyed(
            row.kind === "upload" ? "去上传" : "去填写",
            "W",
            () => goFill(row),
            searchBox ? "ghost" : "primary",
            focused,
          ),
        );
        if (row.readable === false)
          ops.append(button("已填好", () => decide(row, { action: "done" }), "ghost"));
      } else if (row.state === "pending") {
        ops.append(
          keyed(
            row.kind === "readback" ? "用网站的" : "用这个",
            "↵",
            () => accept(row),
            "outline",
            focused,
          ),
          keyed("修改", "E", () => startEdit(row), "outline", focused),
        );
        if (HAND.has(row.kind))
          ops.append(keyed("去填写", "W", () => goFill(row), "ghost", focused));
      } else if (needs && HAND.has(row.kind))
        ops.append(keyed("去填写", "W", () => goFill(row), "primary", focused));
      // A row whose editor is already open has its own 保存; no second way to start editing.
      else if (row.editable !== false && !inlineEditor)
        ops.append(button("修改", () => startEdit(row), "ghost"));
      // An optional field may stay empty.
      if (!d && !editing && skippable(row))
        ops.append(button("留空", () => decide(row, { action: "skip" }), "ghost"));
      node.append(main, ...body, ops);
      node.addEventListener("click", (event) => {
        if (state.focusKey !== row.key && !typing(event.target)) setFocus(row.key, { dom: false });
      });
      return node;
    }

    function previewPanel() {
      const plan = reviewPlan(state.item, state.decisions);
      const form = state.item.formPreview;
      const pages = [...new Set(rows().map((r) => r.page))].sort((a, b) => a - b);
      const table = h(
        "table",
        { class: "review-table" },
        h(
          "thead",
          {},
          h(
            "tr",
            {},
            h("th", { class: "review-mark", "aria-label": "标记" }),
            h("th", { text: "题目" }),
            h("th", { text: "将填入" }),
            h("th", { text: "来源" }),
          ),
        ),
        h(
          "tbody",
          {},
          pages.flatMap((page) => [
            ...(pages.length > 1 || state.item.pages > 1
              ? [h("tr", { class: "pagerow" }, h("td", { colspan: "4", text: `第 ${page} 页` }))]
              : []),
            ...rows()
              .filter((r) => r.page === page && r.kind !== "upload")
              .map((row) => {
                const value = valueOf(row);
                const editing = state.editing === row.key && state.editingIn === "preview";
                const edited = state.decisions.get(row.key)?.action === "edit";
                const pill = edited
                  ? "confirmed"
                  : (REVIEW_SOURCE_PILLS[
                      ["needs_answer", "needs_window"].includes(row.state) ? "person" : row.source
                    ] ?? "confirmed");
                return h(
                  "tr",
                  {},
                  h("td", { class: "review-mark" }, h("i", { class: row.mark ?? "" })),
                  h("td", { class: "review-cell-q", text: row.question }),
                  h(
                    "td",
                    {},
                    editing
                      ? editor(row)
                      : h("span", {
                          class: `review-cell${value === undefined ? " empty" : ""}`,
                          role: "button",
                          tabindex: row.editable === false ? null : "0",
                          "aria-label": `改「${row.question}」`,
                          text: value === undefined ? "待填" : answerText(value),
                          onclick: () => startEdit(row, "preview"),
                          onkeydown: (event) => {
                            if (event.key !== "Enter" && event.key !== " ") return;
                            event.preventDefault();
                            event.stopPropagation();
                            startEdit(row, "preview");
                          },
                        }),
                  ),
                  h(
                    "td",
                    {},
                    h("span", {
                      class: `review-pill ${pill}`,
                      text: edited ? "你填的" : reviewSourceText(row),
                    }),
                  ),
                );
              }),
          ]),
        ),
      );
      const formTable = form
        ? h(
            "table",
            { class: "review-table" },
            h(
              "thead",
              {},
              h(
                "tr",
                {},
                h("th", { text: "题目" }),
                h("th", { text: "将填入" }),
                h("th", { text: "来源" }),
              ),
            ),
            h(
              "tbody",
              {},
              form.rows.map((r) =>
                h(
                  "tr",
                  {},
                  h("td", { class: "review-cell-q", text: r.question ?? "" }),
                  h("td", {
                    class: r.value == null ? "review-empty" : "",
                    text: r.value == null ? "待填" : answerText(r.value),
                  }),
                  h(
                    "td",
                    {},
                    h("span", {
                      class: `review-pill ${r.source === "memory" ? "form" : r.missing ? "person" : "website"}`,
                      text: r.source === "memory" ? (r.missing ? "待填" : "上次填写") : "网站已有",
                    }),
                  ),
                ),
              ),
            ),
          )
        : null;
      return h(
        "div",
        { class: "review-preview", role: "region", "aria-label": "预览" },
        h(
          "div",
          { class: "review-preview-head apply-actions-row" },
          h(
            "div",
            {},
            h("h3", { text: `${state.item.org ?? "申请"} · ${state.item.title ?? ""}` }),
            form ? h("p", { text: "按上次填写预填，确认后填入" }) : null,
          ),
          button("关闭", () => {
            state.preview = false;
            draw();
          }),
          form
            ? button("确认并填入", () => sendPreview(state.item, form.digest), "primary")
            : button(confirmLabel(), confirm, "primary", {
                disabled: !plan.send.length || state.busy ? true : null,
              }),
        ),
        h("div", { class: "review-table-wrap" }, formTable ?? table),
        form ? h("div", { class: "review-table-wrap" }, table) : null,
      );
    }

    function draw({ focus = false } = {}) {
      const item = state.item;
      const hadFocus = root.contains(document.activeElement);
      const active = document.activeElement;
      const activeKey = active?.dataset?.reviewKey ?? null;
      let caret = null;
      try {
        if (activeKey && typeof active.selectionStart === "number")
          caret = [active.selectionStart, active.selectionEnd];
      } catch {
        /* Not a text box. */
      }
      rowNodes.clear();
      editors.clear();
      if (!rows().some((r) => r.key === state.focusKey))
        state.focusKey = (visible().find(attention) ?? visible()[0])?.key ?? null;
      const plan = reviewPlan(item, state.decisions);
      const filled = rows().filter((r) => !openRow(r)).length;
      const left = plan.blocked.length;
      // Red among what is still undecided, so the summary agrees with the rows shown.
      const leftRed = rows().filter((r) => plan.blocked.includes(r.key) && r.mark === "red").length;
      const leftFix = rows().filter(
        (r) => plan.blocked.includes(r.key) && r.mark === "red" && r.kind === "validation",
      ).length;
      const head = h(
        "div",
        { class: "review-head" },
        h(
          "div",
          { class: "review-who" },
          h("h3", { text: `${item.org ?? "申请"} · ${item.title || "未知职位"}` }),
          // The counts are said once, in the summary below.
          item.pages > 1 ? h("p", { class: "review-meta", text: `共 ${item.pages} 页` }) : null,
          item.notice
            ? h("p", { class: "review-notice", role: "status", text: `已暂停：${item.notice}` })
            : null,
          h(
            "div",
            { class: "review-summary" },
            reviewSummary({ red: leftRed, fix: leftFix, open: left, done: filled }).map((s) =>
              h(
                "span",
                {},
                h("i", { class: `review-dot ${s.tone}`, "aria-hidden": "true" }),
                s.text,
              ),
            ),
          ),
        ),
        h(
          "div",
          { class: "seg review-seg apply-actions-row", role: "group", "aria-label": "显示范围" },
          h("button", {
            type: "button",
            text: "待办",
            "aria-pressed": String(!state.expanded),
            onclick: () => {
              state.expanded = false;
              draw();
            },
          }),
          h("button", {
            type: "button",
            text: "全部",
            "aria-pressed": String(state.expanded),
            onclick: () => {
              state.expanded = true;
              draw();
            },
          }),
        ),
        h(
          "div",
          { class: "apply-actions-row" },
          button(state.preview ? "收起预览" : "预览", () => {
            state.preview = !state.preview;
            draw();
          }),
          item.windowOpen
            ? button("查看窗口", () => openWindow(item.applicationId), "ghost")
            : null,
        ),
      );
      const body = [];
      if (state.expanded) {
        const pages = [...new Set(rows().map((r) => r.page))].sort((a, b) => a - b);
        for (const page of pages) {
          body.push(h("div", { class: "review-group", text: `第 ${page} 页` }));
          body.push(
            h(
              "ul",
              { class: "review-rows" },
              rows()
                .filter((r) => r.page === page)
                .map(rowNode),
            ),
          );
        }
      } else {
        // Filled rows are behind 全部; the summary already counts them.
        const shown = visible();
        if (shown.length) body.push(h("ul", { class: "review-rows" }, shown.map(rowNode)));
      }
      const foot = h(
        "div",
        { class: "review-foot apply-actions-row" },
        h(
          "div",
          { class: "review-keys", "aria-hidden": "true" },
          h("span", {}, kbd("1"), "–", kbd("9"), " 选"),
          h("span", {}, kbd("↵"), " 用这个"),
          h("span", {}, kbd("E"), " 修改"),
          h("span", {}, kbd("W"), " 去填写"),
          h("span", {}, kbd("↑"), kbd("↓"), " 换一项"),
        ),
        left ? null : h("span", { class: "review-after", text: "已完成" }),
        h(
          "button",
          {
            type: "button",
            class: "btn btn-primary review-confirm",
            disabled: !plan.send.length || state.busy ? true : null,
            onclick: confirm,
          },
          state.busy ? "正在保存…" : confirmLabel(),
          state.busy ? null : kbd("Ctrl"),
          state.busy ? null : kbd("↵"),
        ),
      );
      root.replaceChildren(head, ...(state.preview ? [previewPanel()] : []), ...body, foot);
      // Focus stays where the person was: the box they type in (with its caret), else the row.
      if (!(focus || hadFocus)) return;
      const box = activeKey ? editors.get(activeKey)?.node : null;
      const target =
        (state.editing && editors.get(state.editing)?.node) ||
        box ||
        rowNodes.get(state.focusKey) ||
        root;
      if (target.focus) target.focus({ preventScroll: true });
      try {
        if (caret && target === box) target.setSelectionRange(...caret);
      } catch {
        /* The control takes no selection. */
      }
    }

    function update(item) {
      const changed =
        item.digest !== state.item.digest ||
        item.watching !== state.item.watching ||
        item.notice !== state.item.notice ||
        JSON.stringify(item.rows.map((r) => r.undo ?? false)) !==
          JSON.stringify(state.item.rows.map((r) => r.undo ?? false));
      state.item = item;
      if (!changed && root.children?.length) return;
      // Decisions on rows that are still there stay; a row that went away takes its own.
      const keys = new Set(item.rows.map((r) => r.key));
      for (const map of [state.decisions, state.drafts, state.apps, state.saves, state.library])
        for (const key of [...map.keys()]) if (!keys.has(key)) map.delete(key);
      if (state.editing && !keys.has(state.editing)) state.editing = null;
      draw();
    }
    // 补填模式: focus this list's first open row; false when none is left.
    function focusFirst() {
      const first = rows().find(attention);
      if (!first) return false;
      state.expanded = false;
      state.focusKey = first.key;
      draw({ focus: true });
      root.scrollIntoView?.({ block: "nearest" });
      return true;
    }
    draw();
    return { node: root, update, state, focusFirst };
  }

  return {
    nodeFor(item) {
      let list = lists.get(item.id);
      if (!list) {
        list = make(item);
        lists.set(item.id, list);
      } else list.update(item);
      return list.node;
    },
    prune(ids) {
      for (const id of [...lists.keys()]) if (!ids.has(id)) lists.delete(id);
    },
    get: (id) => lists.get(id),
    // G: from the first open row of the first list, through every list.
    startTour() {
      touring = true;
      for (const list of order()) if (list.focusFirst()) return true;
      touring = false;
      return false;
    },
    get touring() {
      return touring;
    },
  };
}

// The cards a checklist stands for: hidden while every application waiting on them has its
// own list, so nothing is asked twice and every open item is in one place.
export function coveredCards(items) {
  const reviewed = new Set(items.filter((i) => i.type === "review").map((i) => i.applicationId));
  const ids = new Set();
  for (const item of items)
    if (
      [
        "question",
        "confirm",
        "declaration",
        "manual_upload",
        "manual_page",
        "validation",
        "parked",
      ].includes(item.type) &&
      item.members?.length &&
      item.members.every((m) => reviewed.has(m.applicationId))
    )
      ids.add(item.id);
  return ids;
}
