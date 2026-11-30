// The review list: one per application, every question it asks with what goes in, marked red
// (the person must answer), yellow (worth a look) or not at all (as before). It is built from
// the application's written answers and the to-do cards that wait for it, so the same input
// always gives the same rows and the same digest. Confirming it only answers those cards
// (runner.confirmReview); it never approves or sends an application.
import { createHash } from "node:crypto";
import { resolutionSignature } from "./field.js";
import { commonQuestion } from "./match.js";
import { classifyQuestion, saveKind, sensitiveQuestion } from "./question-kinds.js";

export { sensitiveQuestion, saveKind };

export const RED_REASONS = Object.freeze([
  "no_basis",
  "sensitive_first",
  "sensitive_saved",
  "declaration",
  "consent",
  "voluntary",
  "left_to_person",
  "upload",
  "window_only",
  "menu",
  "site_error",
  "search",
]);
export const YELLOW_REASONS = Object.freeze([
  "agent_written",
  "agent_ticked",
  "from_library",
  "readback",
  "first_wording",
  "model_identified",
  "escalated",
  "changed_from_last",
  "jd_written",
  "often_edited",
]);
// The rows the person does in the application window or that the site decided: each is one
// row of the same list (design: one checklist per application holds every open item).
export const HAND_KINDS = Object.freeze(["upload", "window", "menu", "validation", "readback"]);
// After a field filled in the window is read back, the tick can be taken back for this long.
export const UNDO_MS = 5_000;
// Fields whose answer is a set of ticks: shown as their own rows, never folded away.
const MULTI = new Set(["checkbox", "checkboxgroup", "multiselect"]);
// How the person's edits move the yellow line (design §6.4). Red never moves.
export const OFTEN_EDITED = Object.freeze({ minShown: 3, share: 0.2 });
export const NEVER_EDITED = Object.freeze({ minShown: 10 });

const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const rowKey = (fieldKey, signature) => hash([fieldKey, signature]).slice(0, 16);
const LONG_TYPES = new Set(["textarea"]);

// Which kind of question a row is, for the edit counts: the question type the draft used,
// else the catalog type, else the broad kind of question.
export function categoryOf(field, item = null) {
  const typeId = item?.draft?.typeId;
  if (typeId && typeId !== "new") return typeId;
  const common = commonQuestion(field?.question ?? "", field ?? {});
  if (common?.common?.id) return common.common.id;
  return `kind:${classifyQuestion(field ?? { question: "" })}`;
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const fold = (value) =>
  typeof value === "string" ? value.trim().toLowerCase().replace(/\s+/gu, " ") : value;

// The answer the person gave last time to a question of this kind elsewhere, when it differs.
function changed(previous, value) {
  if (!previous || previous.value === undefined || value === undefined) return null;
  if (same(fold(previous.value), fold(value))) return null;
  return {
    value: structuredClone(previous.value),
    org: previous.company ?? previous.org ?? null,
    at: previous.at ?? null,
  };
}

// Adds the yellow reasons the person's own edit history asks for, and drops the two that a
// kind of question the person never corrects no longer needs.
export function applyStats(reasons, stats) {
  const s = stats ?? {};
  const shown = s.shown ?? 0;
  const edited = s.edited ?? 0;
  let out = [...reasons];
  if (shown >= NEVER_EDITED.minShown && edited === 0)
    out = out.filter((r) => r !== "first_wording" && r !== "model_identified");
  if (shown >= OFTEN_EDITED.minShown && edited / shown >= OFTEN_EDITED.share)
    out.push("often_edited");
  return [...new Set(out)];
}

// The escalation an agent's suggestion answered, when the ceiling made it.
const agentEscalation = (item, app) => {
  const own = item.agentSuggestions?.[app.id];
  return own?.tier === "ceiling" && typeof own.escalation === "string" ? own.escalation : null;
};

// Declarations, consents, voluntary and sensitive questions are the person's: a row of one
// with an answer already on the page is red.
function personOnlyReasons(field) {
  const kind = classifyQuestion(field);
  if (["declaration", "consent", "voluntary"].includes(kind)) return [kind];
  return sensitiveQuestion(field.question) ? ["sensitive_first"] : [];
}

const markOf = (reasons) =>
  reasons.some((r) => RED_REASONS.includes(r))
    ? "red"
    : reasons.some((r) => YELLOW_REASONS.includes(r))
      ? "yellow"
      : null;

const FILLED_SOURCES = {
  answer_bank: "confirmed",
  // What the preview's 来源 column says: who gave the answer, not where it is kept.
  resume: "resume",
  template: "confirmed",
  person: "person_done",
  user: "person_done",
  agent_text: "agent_done",
  memory: "form_memory",
  // The agent filled it from the person's library (a saved fact, an approved answer).
  agent: "library",
  website: "website",
  prefilled: "website",
  window: "window",
  // The person left an optional field empty (留空).
  skipped: "skipped",
};

// app: the application; items: the to-do cards (question, confirm, declaration) with a member
// for this application. Options:
//   stats: { [category]: { shown, edited } } from procedure/review_stats
//   known(field, category): whether this wording was confirmed before (default: the catalog
//     or the person's own types know it)
//   previousFor(answer): the last answer to the same question at another company
//   left: Set of `${fieldKey}\u0000${signature}` the agent or the program left to the person
//   fields: the fields the program knows for this application (options for edits)
//   agentFills: what the agent wrote (app.agentFills): its own text waits for approval
//   hand: what is done in the window or what the site decided (app.handItems, HAND_KINDS)
//   ticks: { [row key]: { at, value } } hand rows read back as done (app.handTicks)
//   savedFor(field): an answer the person gave before and the library kept for this question,
//     offered next time ({ value }), never filled by itself
//   now: ms, for the undo window of a tick
export function buildReviewList(
  app,
  items = [],
  {
    stats = {},
    known = null,
    previousFor = () => null,
    left = new Set(),
    fields = [],
    agentFills = [],
    hand = app.handItems ?? [],
    ticks = app.handTicks ?? {},
    savedFor = () => null,
    now = Date.now(),
  } = {},
) {
  const org = app.org ?? null;
  const rows = [];
  const pages = [];
  const pageOf = (identity) => {
    const id = identity ?? "current";
    if (!pages.includes(id)) pages.push(id);
    return pages.indexOf(id) + 1;
  };
  const knownField = (field) =>
    fields.find((f) => f.key === field.fieldKey && resolutionSignature(f) === field.signature);
  for (const answer of app.answers ?? []) {
    if (answer.type === "file") continue;
    // The site said no to it or rewrote it: that row says it, not a second 已填 one.
    if (hand.some((i) => i.fieldKey === answer.fieldKey && i.signature === answer.signature))
      continue;
    const field = knownField(answer);
    const category = categoryOf({ question: answer.question, type: answer.type });
    const previous = changed(previousFor(answer), answer.answer);
    // Text the agent wrote itself: on the page already, waiting for the person's OK, with
    // what it stands on. Approved, it is the person's answer like any other.
    const own = agentFills.find(
      (f) =>
        f.fieldKey === answer.fieldKey && f.signature === answer.signature && f.how !== "library",
    );
    const written = answer.source === "agent_text" && own && !own.approved;
    // Ticks the agent set (skills, languages, a multi-select): each its own row to look at.
    const anyOwn = agentFills.find(
      (f) => f.fieldKey === answer.fieldKey && f.signature === answer.signature,
    );
    const ticked =
      !written &&
      MULTI.has(field?.type ?? answer.type) &&
      ["agent", "agent_text"].includes(answer.source) &&
      anyOwn &&
      !anyOwn.seen;
    // The person's own answer from before, which the library only offers (decision 2): the
    // agent put it on the page, and it waits for 用这个 like any other offered answer.
    const offered =
      !written && !ticked && anyOwn?.how === "library" && anyOwn.offered === true && !anyOwn.seen;
    const marks = [
      ...(written ? ["agent_written"] : []),
      ...(ticked ? ["agent_ticked"] : []),
      ...(offered ? ["from_library"] : []),
      ...(previous ? ["changed_from_last"] : []),
      // A person's own question the agent put an answer to: red, so the person decides.
      ...(["agent", "agent_text"].includes(answer.source)
        ? personOnlyReasons({ question: answer.question, type: answer.type, ...(field ?? {}) })
        : []),
    ];
    const reasons = applyStats(marks, stats[category]);
    rows.push({
      key: rowKey(answer.fieldKey, answer.signature),
      todoId: null,
      kind: "filled",
      page: pageOf(answer.page),
      question: answer.question ?? "",
      required: field?.required === true,
      fieldType: field?.type ?? answer.type ?? "text",
      options: [...(field?.options ?? [])],
      maxLength: field?.maxLength ?? null,
      state: written || ticked || offered ? "pending" : "filled",
      source: written ? "agent_written" : (FILLED_SOURCES[answer.source] ?? "confirmed"),
      saves: written
        ? saveKind({ question: answer.question, type: answer.type, ...(field ?? {}) }, org)
        : "kept",
      value: structuredClone(answer.answer),
      previous,
      category,
      reasons,
      mark: markOf(reasons),
      by:
        answer.source === "website"
          ? "website"
          : ["agent", "agent_text"].includes(answer.source)
            ? "agent"
            : "rules",
      ...(written ? { onPage: true, evidence: own.basis ?? null } : {}),
      also: [],
      othersDefault: !written,
      editable: true,
    });
  }
  for (const item of items) {
    const member = (item.members ?? []).find((m) => m.applicationId === app.id);
    if (!member) continue;
    const field = member.field ?? item.field;
    const signature = resolutionSignature(field);
    const category = categoryOf(field, item);
    const isKnown = known
      ? known(field, category)
      : item.draft?.byRules === true || Boolean(commonQuestion(field.question ?? "", field));
    const also = (item.members ?? [])
      .filter((m) => m.applicationId !== app.id)
      .map((m) => ({ applicationId: m.applicationId, org: m.org ?? null }))
      .filter((m, i, all) => all.findIndex((x) => x.applicationId === m.applicationId) === i);
    let state, source, value, by, evidence;
    const reasons = [];
    if (item.type === "declaration") {
      state = "needs_answer";
      source = "person";
      value = undefined;
      by = null;
      reasons.push(
        ["declaration", "consent", "voluntary"].includes(item.result?.reason)
          ? item.result.reason
          : "declaration",
      );
      // A sensitive question answered before comes with that answer, still red: the person
      // clicks it each time. Declarations and consents are never kept, so never offered.
      const before = saveKind(field, org) === "sensitive" ? item.reference : null;
      if (before && before.value !== undefined && before.value !== null) {
        state = "pending";
        value = before.value;
        reasons.push("sensitive_saved");
      }
    } else if (item.type === "confirm") {
      state = "pending";
      source = "suggested";
      value = item.candidateAnswer;
      by = item.result?.reason === "ai_suggestion" ? "model" : "rules";
      if (item.result?.reason === "ai_suggestion") reasons.push("model_identified");
      if (!isKnown || ["similar_question", "ai_suggestion"].includes(item.result?.reason))
        reasons.push("first_wording");
    } else {
      const draft = ["suggested", "template"].includes(item.draft?.status) ? item.draft : null;
      // Only this application's own suggestion: one made for another application on the same
      // card stood on that one's job and company.
      const own = item.agentSuggestions?.[app.id];
      const agent = own?.text ? own : null;
      if (agent || draft) {
        state = "pending";
        source = "suggested";
        value = agent ? agent.text : draft.value;
        by = agent ? "agent" : draft.byRules === false ? "model" : "rules";
        evidence = draft?.evidence ?? null;
        if (by !== "rules") reasons.push("model_identified");
        if (!isKnown) reasons.push("first_wording");
        if (agent && LONG_TYPES.has(field.type)) reasons.push("jd_written");
        if (agent?.tier === "ceiling") reasons.push("escalated");
      } else if (savedFor(field)?.value !== undefined) {
        // The person's own answer from before, kept in the library: offered, never assumed.
        state = "pending";
        source = "library";
        value = savedFor(field).value;
        by = "person";
        reasons.push("from_library");
      } else {
        state = "needs_answer";
        source = "person";
        value = undefined;
        by = null;
        reasons.push("no_basis");
      }
      // The agent keeps a field it proposed an answer for in its "left" set too (the person
      // confirms it); only a field with nothing suggested is red for being left.
      if (state === "needs_answer" && left.has(`${field.key}\u0000${signature}`))
        reasons.push("left_to_person");
    }
    if (item.type !== "declaration" && !isKnown && sensitiveQuestion(field.question))
      reasons.push("sensitive_first");
    const previous = changed(item.reference, value);
    if (previous) reasons.push("changed_from_last");
    const marked = applyStats(reasons, stats[category]);
    rows.push({
      key: rowKey(field.key, signature),
      todoId: item.id,
      kind: item.type,
      page: pageOf(field.pageIdentity),
      question: field.question ?? "",
      required: field.required === true,
      fieldType: field.type ?? "text",
      options: [...(field.options ?? [])],
      maxLength: field.maxLength ?? null,
      state,
      source,
      value: value === undefined ? undefined : structuredClone(value),
      previous,
      category,
      reasons: marked,
      mark: markOf(marked),
      by,
      ...(evidence ? { evidence } : {}),
      ...(by === "agent" && agentEscalation(item, app)
        ? { escalation: agentEscalation(item, app) }
        : {}),
      also,
      // "同样用于另外 N 份申请" starts ticked for the person's own answers; an agent's
      // suggestion was written for this application, so it goes to the others only when the
      // person ticks it.
      othersDefault: by !== "agent",
      editable: true,
      saves: saveKind(field, org),
    });
  }
  // What is done in the window, or what the site decided: uploads, fields the program cannot
  // set, menus the site draws, a site error after Next, a value the site rewrote.
  for (const item of hand) {
    const tick = ticks[item.key] ?? null;
    const options = [...(item.options ?? [])];
    const reason =
      item.kind === "upload"
        ? "upload"
        : item.kind === "menu"
          ? options.length
            ? "menu"
            : "window_only"
          : item.kind === "validation"
            ? "site_error"
            : item.kind === "readback"
              ? "readback"
              : item.searchable === true
                ? "search"
                : "window_only";
    const state = tick
      ? "ticked"
      : item.kind === "readback" || (item.kind === "validation" && item.fix != null)
        ? "pending"
        : item.kind === "menu" && options.length
          ? "needs_answer"
          : "needs_window";
    rows.push({
      key: item.key,
      todoId: null,
      kind: item.kind,
      page: pageOf(item.page),
      question: item.question ?? "",
      required: item.required === true,
      fieldType: item.fieldType ?? (item.kind === "upload" ? "file" : "text"),
      options,
      maxLength: null,
      state,
      source: tick ? "window" : item.kind === "readback" ? "website" : "person",
      value: tick
        ? structuredClone(tick.value ?? null)
        : item.kind === "readback"
          ? structuredClone(item.site)
          : item.kind === "validation" && item.fix != null
            ? structuredClone(item.fix)
            : undefined,
      ...(item.written !== undefined ? { written: structuredClone(item.written) } : {}),
      ...(item.note ? { note: String(item.note) } : {}),
      previous: null,
      category: `hand:${item.kind}`,
      reasons: tick ? [] : [reason],
      mark: tick ? null : item.kind === "readback" ? "yellow" : "red",
      by: null,
      also: [],
      othersDefault: false,
      editable: item.kind === "validation" || item.kind === "readback" || item.searchable === true,
      // A search box: answered in the list too, typed and picked only on an exact suggestion.
      ...(item.searchable === true ? { searchable: true } : {}),
      // Whether the program can read this field back by itself; if not, "已填好" is offered.
      readable: item.readable !== false,
      saves:
        item.kind === "upload" || item.kind === "readback" || item.kind === "validation"
          ? "kept"
          : saveKind(item, org),
      ...(tick ? { tickedAt: tick.at, undoUntil: Date.parse(tick.at) + UNDO_MS } : {}),
      ...(tick && Date.parse(tick.at) + UNDO_MS > now ? { undo: true } : {}),
    });
  }
  // Red first, then yellow, then the rest; within each, the order of the form.
  const rank = { red: 0, yellow: 1 };
  rows.sort((a, b) => (rank[a.mark] ?? 2) - (rank[b.mark] ?? 2));
  const counts = {
    red: rows.filter((r) => r.mark === "red").length,
    yellow: rows.filter((r) => r.mark === "yellow").length,
    plain: rows.filter((r) => !r.mark).length,
    pending: rows.filter((r) => r.state === "pending").length,
    needsAnswer: rows.filter((r) => r.state === "needs_answer").length,
    window: rows.filter((r) => r.state === "needs_window").length,
    open: rows.filter(openRow).length,
    done: rows.filter((r) => !openRow(r)).length,
  };
  return {
    type: "review",
    id: `review:${app.id}`,
    applicationId: app.id,
    org: app.org ?? null,
    title: app.title ?? null,
    stage:
      app.state === "ready_for_approval"
        ? "ready"
        : app.state === "filling"
          ? "filling"
          : "waiting",
    pages: pages.length,
    rows,
    counts,
    canConfirm: counts.red === 0,
    // Approval only when nothing in the list is open (must-fix 2).
    canApprove: counts.open === 0,
    digest: reviewDigest(app, rows),
    members: [{ applicationId: app.id, org: app.org ?? null, title: app.title ?? null }],
    waiting: [app.id],
    waitingCount: 1,
  };
}

export function reviewDigest(app, rows) {
  return hash([app.id, rows.map((r) => [r.key, r.todoId, r.state, r.value ?? null, r.mark])]).slice(
    0,
    32,
  );
}

// A row still waiting for the person: an answer, a look, a field in the window. A red row the
// program filled (a declaration the agent touched) waits for the person's click too.
export const openRow = (r) => !["filled", "ticked"].includes(r.state) || r.mark === "red";

// Whether a row may be left empty (留空): an optional question or window field still open.
// Uploads, site errors and values the site rewrote are decided another way.
const SKIPPABLE = new Set(["question", "declaration", "confirm", "window", "menu"]);
export const skippable = (r) => r.required !== true && SKIPPABLE.has(r.kind) && openRow(r);

// Whether a list is worth showing: something waits for the person or for their look, or a
// tick from the window can still be taken back.
export const reviewNeeded = (review) => review.rows.some((r) => openRow(r) || r.undo);

// The checked decisions for a confirm: { key → { action, value? } }. Red rows need the
// person's own decision; "use" on a row without a value is refused. A pending row the person
// did not decide stays open (decision 6: every draft is accepted one by one; there is no
// confirm-all), so the list sends only what the person decided. "site" takes the value the
// site rewrote (a readback row); "done" says a field the program cannot read was filled in the
// window. Throws a TypeError whose message is "English / 中文".
export function checkDecisions(review, decisions = []) {
  if (!Array.isArray(decisions)) throw new TypeError("Decisions required / 缺少处理结果");
  const byKey = new Map(review.rows.map((r) => [r.key, r]));
  const out = new Map();
  for (const d of decisions) {
    const row = byKey.get(d?.key);
    if (!row) throw new TypeError("Unknown row / 待办中无此项");
    if (!["use", "edit", "site", "done", "skip"].includes(d.action))
      throw new TypeError("Unknown decision / 未知的操作");
    if (d.action === "skip" && !skippable(row))
      throw new TypeError("A required field cannot be left empty / 必填项不能留空");
    if (d.action === "site" && row.kind !== "readback")
      throw new TypeError("Unknown decision / 未知的操作");
    if (d.action === "done" && (row.state !== "needs_window" || row.readable !== false))
      throw new TypeError("The program reads this field itself / 此栏会自动读取");
    if (d.action === "edit" && (d.value === undefined || d.value === "" || d.value === null))
      throw new TypeError("Answer required / 答案不能为空");
    if (d.action === "use" && row.value === undefined)
      throw new TypeError("This one needs your answer / 此项需你填写");
    if (d.action === "edit" && row.options.length && !["checkboxgroup"].includes(row.fieldType)) {
      const values = Array.isArray(d.value) ? d.value : [d.value];
      if (
        typeof d.value !== "boolean" &&
        values.some((v) => !row.options.some((o) => fold(o) === fold(v)))
      )
        throw new TypeError("Answer must match a visible option / 请选择页面上的选项");
    }
    if (row.maxLength != null && d.action === "edit" && String(d.value).length > row.maxLength)
      throw new TypeError("Answer too long / 答案超出字数限制");
    out.set(row.key, {
      action: d.action,
      ...(d.action === "edit" ? { value: structuredClone(d.value) } : {}),
      // "同样用于另外 N 份申请": as the row starts unless the person changed it.
      others: d.others === undefined ? row.othersDefault !== false : d.others !== false,
      // Whether the answer is kept (decision 2): as the row says unless the person took the
      // tick off; never for a row whose answer is never kept.
      save: ["library", "sensitive"].includes(row.saves) && d.save !== false,
      // A row filled from the library, changed here: this application only, unless the person
      // chose to update the library too ("只改这份 / 同时更新答案库").
      library: d.library === true,
      // The same question answered once for the applications the person ticked.
      ...(Array.isArray(d.applicationIds)
        ? {
            applicationIds: d.applicationIds.filter((id) =>
              row.also.some((a) => a.applicationId === id),
            ),
          }
        : {}),
    });
  }
  if (!out.size) throw new TypeError("Nothing decided / 尚未处理任何一项");
  return out;
}

// What a confirm does to procedure/review_stats: every row shown counts once, a row the person
// changed counts as edited.
export function nextStats(stats, review, decisions, at) {
  const out = structuredClone(stats ?? {});
  for (const row of review.rows) {
    const entry = (out[row.category] ??= { typeId: row.category, shown: 0, edited: 0 });
    entry.shown += 1;
    const d = decisions.get(row.key);
    if (d?.action === "edit" && row.value !== undefined && !same(fold(d.value), fold(row.value))) {
      entry.edited += 1;
      entry.lastEditedAt = at;
    }
  }
  return out;
}
