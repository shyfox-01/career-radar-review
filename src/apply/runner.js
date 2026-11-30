import {
  createApplication,
  transitionApplication,
  recordResumeUpload,
  updateLoginProgress,
  SELF_APPLIED,
} from "./application.js";
import {
  emptyAnswerBank,
  putFact,
  markFactUsed,
  selectPreference,
  normalizeOrg,
  putReference,
} from "./answer-bank.js";
import {
  normalizeQuestion,
  sectionCategory,
  resolutionSignature,
  explanationSignature,
} from "./field.js";
import { createHash } from "node:crypto";
import { applicationFields } from "./reuse.js";
import { matchQuestion, matchOptions, recordFactFits } from "./match.js";
import { answerTodo, buildTodo, siteKey, sitePlatform } from "./todo.js";
import { createEntryResolver, applicationUrl, boardSite } from "./entry.js";
import { appliedList, directSendCaption, neverPress } from "./page/platforms.js";
import { COMMON_QUESTIONS, commonQuestion } from "./common-questions.js";
import {
  choiceContext,
  valueHash,
  rememberChoice,
  recallChoice,
  entryAllowed,
  boardPage,
  fieldAllowed,
  optionAllowed,
  otherOption,
} from "./choices.js";
import { createApplyLogin, enqueueLogin } from "../desktop/apply-login.js";
import {
  draftAllowed,
  fitOptionAllowed,
  fitWithoutModel,
  identifyByRules,
  oneOffField,
  sourceDraftAllowed,
  templateAnswer,
  templateUse,
  typeInfo,
} from "./drafts.js";
import { factLines, lexicalWords } from "./retrieve.js";
import { runAgentOnPage, waitReasonFor } from "./agent/session.js";
import { SELF_FACTS, fitDate, fitPhone, idValue, personLine, refereeField } from "./agent/lines.js";
import { classifyQuestion } from "./question-kinds.js";
import { APPLICATION_LIMITS, extendOnce } from "./agent/limits.js";
import { accountResponseFor, pageStateFor, recognizePageState } from "./page-state.js";
import {
  ROUTE_NOTICES,
  accountKeyFor,
  accountRecordContent,
  accountScope,
  routeAccount,
  routeAfterResponse,
} from "./account-route.js";
import { recordId } from "./memory/records.js";
import { createPendingDrafts } from "./pending-drafts.js";
import {
  buildReviewList,
  checkDecisions,
  nextStats,
  openRow,
  reviewNeeded,
  rowKey,
  saveKind,
  sensitiveQuestion,
  UNDO_MS,
} from "./review-list.js";
import { validationItems } from "./site-errors.js";
import {
  createMemoryQuestionTypes,
  emptyQuestionTypes,
  migrateQuestionTypes,
  proposalFrom,
} from "./question-types.js";
import { createMemoryStore } from "./memory/store.js";
import { buildJobContext, createJobContextStore } from "./job-context.js";
import { createSerial } from "../../public/serial.js";
import {
  formKeyOf,
  formMemoryFrom,
  formMemoryId,
  planFromMemory,
  prefillAllowed,
  previewRows,
} from "./form-memory.js";

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Why the agent could not run, in plain words: the real reason, never "waiting for a stronger
// model" (must-fix 9).
const AGENT_ERRORS = {
  ai_rate_limited: "AI 服务限流，稍后再试",
  ai_unreachable: "连不上 AI 服务",
  ai_cli_missing: "没找到 AI 命令行工具",
  ai_auth_failed: "AI 账号未登录或已过期",
  ai_cancelled: "AI 调用被取消",
  local_model_unavailable: "本机模型没有运行",
  ai_budget_short: "今天的 AI 额度不够",
  ai_timeout: "AI 回答超时",
  timeout: "AI 回答超时",
  ai_unavailable: "AI 现在用不了",
  wallet_paused: "AI 额度已暂停",
};
export const agentErrorText = (code) =>
  code ? (AGENT_ERRORS[code] ?? "AI 会话出错") : "AI 现在用不了";
// The kind of answer an agent's suggestion must be: yes/no options (or a lone checkbox) take
// a yes or a no; other options take what the answer says, fitted to one of them afterwards.
const YES_NO_LEAD = /^(yes|no|y|n|true|false|是|否)(?![\p{L}\p{N}])/iu;
function proposalForm(field, options, info) {
  const real = options.filter((o) => !otherOption(o));
  if (real.length && real.every((o) => YES_NO_LEAD.test(o.trim()))) return "yes_no";
  if (!real.length && field.type === "checkbox") return "yes_no";
  if (real.length) return ["date", "number"].includes(info?.form) ? info.form : "short_text";
  return info?.form ?? "short_text";
}
const clone = (value) => structuredClone(value);
const approvalDigest = (app) =>
  createHash("sha256")
    .update(
      JSON.stringify([app.answers, app.resumeSha256, app.pathFields ?? app.observedFields ?? []]),
    )
    .digest("hex");
const terminal = new Set(["submitted", "submit_unknown", "withdrawn", "blocked", "failed"]);
const pageKey = (page) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        page.route ?? "entry",
        normalizeQuestion(page.step),
        page.fields
          .map((f) =>
            JSON.stringify([
              normalizeQuestion(f.question),
              f.type,
              sectionCategory(f),
              normalizeQuestion(f.context),
              f.sectionType ?? null,
            ]),
          )
          .sort(),
      ]),
    )
    .digest("hex");
const resumeField = (field) =>
  field.type === "file" && /resume|curriculum|\bcv\b|简历/iu.test(field.question);
const forwardButtons = (page) =>
  ["submit", "review", "next"].flatMap((kind) =>
    (page.navigation?.[kind]?.buttons ?? []).map((button) => ({
      ...button,
      kind,
      ambiguous: page.navigation[kind].ambiguous,
    })),
  );
// Workday names every step, "Review" included, on every page; only its active step counts.
// Elsewhere the reader leaves a progress bar's step names out of the page's text (mainText).
const reviewPage = (page) =>
  page.platform === "workday"
    ? page.pageKind === "review"
    : /review|summary|confirm|preview|verify|submit|确认|核对|预览|检查|提交/iu.test(
        [page.step, page.title, page.mainText, page.text].filter(Boolean).join(" "),
      ) ||
      (!page.fields.some((f) => !f.disabled && !f.readOnly) && forwardButtons(page).length === 1);
// A page with a submit or review button, or with a field that holds a value, is a form under
// way: the model layer never picks a control to click there (only a way into an application).
const holdsValue = (value) =>
  Array.isArray(value)
    ? value.length > 0
    : value !== null && value !== undefined && value !== false && String(value).trim() !== "";
const formUnderWay = (page) =>
  Boolean(page.navigation?.submit?.buttons?.length || page.navigation?.review?.buttons?.length) ||
  (page.fields ?? []).some((f) => !f.disabled && holdsValue(f.value));
// A search menu without this exact choice, or a choice that opens another level, is the person's.
const CONTROL_HINTS = ["searchable", "dialCode", "dialCodeSeparate", "composite"];
const HANDOVER = new Set(["option_not_found", "hierarchical_option", "ambiguous_option"]);
// Field types that can be typed into with keys when a script-set value does not hold.
const TYPED = new Set(["text", "textarea", "email", "tel", "number"]);
const emptyValue = (value) =>
  value === "" || value == null || value === false || (Array.isArray(value) && !value.length);
// Whether what the site kept is the written value in its own form, not another value: the
// same letters and digits (case, spaces, punctuation aside), the same number without its
// country code (+65 9000 0001 → 90000001), or the same date written another way. A box that
// cut or changed the words (a search box keeping "Ad" of "Ada") is not.
function sameInOtherForm(written, site) {
  const fold = (v) =>
    String(v ?? "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "");
  const a = fold(written);
  const b = fold(site);
  if (!a || !b) return false;
  if (a === b) return true;
  if (/^\d{6,}$/u.test(b) && /^\+?[\d\s()-]+$/u.test(String(written).trim()) && a.endsWith(b))
    return true;
  const parts = (v) => {
    const t = String(v ?? "").trim();
    let m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/u);
    if (m) return [m[1], Number(m[2]), Number(m[3])].join("-");
    m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/u);
    return m ? [m[3], Number(m[2]), Number(m[1])].join("-") : null;
  };
  return parts(written) !== null && parts(written) === parts(site);
}
// What an optional field left empty (留空) holds: what it holds now when that is empty.
const emptyFor = (field) =>
  emptyValue(field.value)
    ? structuredClone(field.value ?? "")
    : field.type === "checkbox"
      ? false
      : ["checkboxgroup", "multiselect"].includes(field.type)
        ? []
        : "";
const unreadKey = (page) =>
  JSON.stringify([normalizeQuestion(page.step), [...(page.unreadable ?? [])].sort()]);
// "+65 9123 4567" for a page with its own country-code control.
const splitPhone = (value) => {
  const match = String(value)
    .trim()
    .match(/^\+(\d{1,4})[\s-]+(\d[\d\s-]*)$/u);
  return match ? { code: match[1], number: match[2].trim() } : null;
};
const digits = (value) => String(value ?? "").replace(/\D/gu, "");
// Compare rendered controls as well as the step: two identical forms may be separate
// pages, but a rejected Next must never manufacture another applicant occurrence.
const navigationIdentity = (page) =>
  JSON.stringify([
    pageKey({ ...page, route: "document" }),
    page.fields.map((f) => [f.key, f.value]),
    page.navigation ?? {},
    page.entries ?? [],
  ]);
export const initialApplyState = () => ({
  version: 1,
  applications: [],
  bank: emptyAnswerBank(),
  logins: [],
  // Login preparation: entries are found and sign-ins are asked for before any filling.
  loginPrep: { status: "idle", resolved: 0, total: 0 },
  // Per account (siteKey): an account that exists and a session that is still valid are separate facts.
  sites: {},
  replacements: [],
  resume: null,
});
const ATS = ["greenhouse", "lever", "ashby", "workday", "oracle", "successfactors", "taleo"];
// The agent's own way to the form: at most this many steps and minutes per application.
const ENTRY_STEPS = 15;
const ENTRY_MINUTES = 3;
const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};
// The sites an application passed through, in order, each once (hosts, never page text).
const mergeRoute = (route = [], more = []) => {
  const out = [...(route ?? [])];
  for (const host of more) if (host && !out.includes(host)) out.push(host);
  return out.slice(0, 6);
};
// What a page shows that stops an application for good, in the order they are named.
const PAGE_STOPS = [
  ["directSubmitEntry", "direct_submit_entry"],
  ["applicationLimit", "application_limit"],
  ["closed", "closed"],
];
// Only our own error codes are recorded; a site's exception text can hold input values.
const RUNTIME_CODES = new Set([
  "page_timeout",
  "script_timeout",
  "navigation_blocked",
  "site_outage",
]);

export function fillPlan(field, locator, value) {
  const item = { locator, question: field.question, type: field.type };
  if (field.type === "checkbox") item.checked = value;
  else if (Array.isArray(value)) item.options = value;
  else if (["radio", "select", "combobox"].includes(field.type)) item.option = value;
  else item.value = value;
  if (field.dialCode) item.dialCode = true;
  return item;
}

export function missingPathAnswers(fields, answers) {
  return fields
    .filter(
      (field) =>
        !answers.some(
          (answer) =>
            answer.fieldKey === field.key &&
            answer.signature === resolutionSignature(field) &&
            equal(answer.answer, field.value),
        ),
    )
    .map((field) => field.question);
}

// How a job came into the application list (shown as a tag beside each application).
export const ORIGINS = Object.freeze(["shortlist", "saved", "jobs", "import"]);

// No Electron objects, page scripts, plans or locators are persisted or logged here.
export function createApplyRunner({
  repository,
  driverFactory,
  resolveEntry = createEntryResolver(),
  hashResume,
  markApplied = async () => {},
  // Opens a LinkedIn or job-board page in that site's search window (where the person is
  // signed in).
  openSourcePage = null,
  // A job board where applying is one press (BOSS直聘 立即沟通, 前程无忧 申请职位): with the
  // person's approval, boardApply(app, { expected, beforeClick }) presses it once in the board's
  // signed-in session and reports what the page then showed (src/desktop/board-click.js).
  // openBoardHome(sourceId) shows the board's site, where the person checks their online
  // resume. Without boardApply, a board's job is the person's to apply for (自己去投).
  boardApply = null,
  openBoardHome = null,
  // Trials only: told each step name as the runner takes it (names, never page text).
  trace = null,
  // Between two presses on one board, and at most this many presses on a board a day.
  boardGapMs = 20_000,
  boardDailyCap = 30,
  getWorkspace = async () => ({}),
  getExplanations = async () => [],
  // True while a search reads the site this application's entry is on: the application waits
  // for the search, so the site never sees a search and an application at the same time.
  siteBusy = () => false,
  // A Workday job page can draw its Apply button some time after the page has loaded.
  entryWaitMs = 1000,
  // Workday's Review page can stay on screen for some seconds after Submit.
  submitRereadMs = 1000,
  now = () => new Date().toISOString(),
  maxRounds = 4,
  maxPages = 30,
  // The model layer (createModelChooser in choices.js): asked only when the rules cannot
  // settle something. Without it, what the rules cannot settle goes to the person.
  chooser = null,
  // At most this many model questions per page read, so one odd page cannot run long.
  maxChoicesPerPage = 12,
  // Drafts answers for the cards the rules cannot answer (createDraftModel in drafts.js), on
  // the local model only; and the person's own question types and templates
  // (createQuestionTypes in question-types.js). Without a drafter cards carry no draft.
  drafter = null,
  questionTypes = null,
  // The helper's memory store (createMemoryStore in memory/store.js). The answer bank and the
  // confirmed choices below are its views; runtime.json keeps a mirror of them. Without one, a
  // store in memory only.
  memory = null,
  // Each application's job description, cut into sections (job-context.js).
  jobContexts = null,
  // Cuts the confirmed resume into chunks for the memory store, once the person confirms the
  // resume review: async ({ workspace, resume }) => chunkResume result (resume-chunks.js).
  resumeChunker = null,
  // The application agent (agent/session.js): { models: { session, ask, available }
  // limits: async () => caps, tiers: async () => { floor, ceiling } }. It gets only what the
  // rules leave open on a page; pages the rules settle never reach a model. Without it, the
  // batch-1 model layer (chooser) is asked as before.
  agent = null,
  // The hand-fill window (去填写): the field is read every handPollMs while the window is
  // open; a value still there handStableMs later is ticked off, and can be taken back for
  // undoMs. clock() is real time (now() may be fixed in tests).
  clock = () => Date.now(),
  handPollMs = 1000,
  handStableMs = 2000,
  undoMs = UNDO_MS,
  // Out-of-sight windows kept for applications waiting on the person (their answers, their
  // approval): at most windowLimit, none unused for windowIdleMs. One closed is opened and
  // filled again from the saved answers when the application goes on.
  windowLimit = 3,
  windowIdleMs = 20 * 60_000,
}) {
  const typeStore = questionTypes ?? createMemoryQuestionTypes();
  // One watcher per application whose window the person fills in, and the one application
  // whose window is shown for that (one hand-fill window at a time).
  const watchers = new Map();
  let handWindow = null;
  const memoryStore = memory ?? createMemoryStore();
  const contextStore = jobContexts ?? createJobContextStore();
  // Job descriptions of the applications this run has looked at (working memory, by id).
  const jobContextCache = new Map();
  // Who changed the answer bank since the last save: the person (a card, the answer list)
  // or the program (usage marks, a resume review waiting). See memory/records.js WRITERS.
  let bankBy = "program";
  // Applications that ended since the last save; their episode is written at the next save.
  const ending = new Set();
  const ENDED = new Set(["ready_for_approval", "blocked", "withdrawn", "submitted"]);
  // The person's own question types and confirmed templates, as last loaded.
  let types = emptyQuestionTypes();
  // Drafts live here, in memory only: never in the saved state, the step log or a parked record.
  const pendingDrafts = drafter ? createPendingDrafts({ drafter, now }) : null;
  let data;
  let paused = true;
  // Set the moment the person starts the login batch, before the command queue reaches it.
  // Only applications to the sites still waiting for a sign-in are held (A-19): the others
  // keep filling, a page at a time, so the login windows never wait for a whole application.
  let holding = false;
  const heldSite = (app) =>
    holding && Boolean(app?.siteKey) && data.logins.some((l) => l.siteKey === app.siteKey);
  const searchingSite = (app) => {
    try {
      return Boolean(siteBusy(new URL(app.entryUrl).hostname));
    } catch {
      return false;
    }
  };
  // The person pressed 暂停. Paused at start-up is not this: automatic filling may start then,
  // but never after the person paused it, until they press 开始处理 again.
  let heldByPerson = false;
  function setHeld(value) {
    if (heldByPerson === value) return;
    heldByPerson = value;
    if (!data) return;
    data.personPaused = value;
    void serial(() => save()).catch(() => {});
  }
  // Nothing has been filled yet: the application can be taken back without losing work.
  const notStarted = (app) =>
    ["queued", "resolving_entry", "needs_login"].includes(app.state) &&
    !app.answers?.length &&
    !app.approval &&
    !selfOpen(app);
  const activeApp = () =>
    activeId ? (data?.applications.find((a) => a.id === activeId) ?? null) : null;
  const stopped = () => paused || heldSite(activeApp());
  // While a login batch runs, each application yields after every page it finishes, so a
  // sign-in the person completes is taken in between pages. Where to go on from (in memory).
  const resumeAt = new Map();
  const continuing = new Set();
  const yieldPages = () => holding || login.isActive();
  // Lets one login window open for "自己去投" while a prepared batch waits for its start.
  let selfLogin = false;
  // The person is applying by themselves ("自己去投"): the program leaves the application alone.
  const selfOpen = (app) => ["open", "login"].includes(app.selfApply?.status);
  // The current driver step, recorded when a runtime error happens. Names and field types only.
  let step = null;
  const at = (name, extra = {}) => {
    step = { name, ...extra };
    trace?.(name);
  };
  let activeId = null;
  const queue = createSerial();
  let running = null;
  let requested = false;
  let explanations = [];
  let runToken = 0;
  const drivers = new Map();
  const locators = new Map();
  // Systems added after 0.11.0; their earlier "not supported" stops are retried on load.
  const NEWLY_SUPPORTED = new Set(["workday"]);
  const ADAPTER_LEVEL = 1;
  async function init() {
    if (data) return;
    const loaded = await repository.load();
    // The memory store is opened against runtime.json as it was read: on first use the answer
    // bank, the confirmed choices and the question types move in (a backup is kept), and from
    // then on they are the store's views. A mirror an older version changed is taken back in.
    await memoryStore.open({ runtime: loaded });
    // Half a year unused: put away (not deleted), on every start.
    await memoryStore.archiveSweep({ today: now() });
    if (memoryStore.isOpen) {
      const bank = memoryStore.bankView();
      const choices = memoryStore.choicesView();
      if (bank !== undefined) loaded.bank = bank;
      if (choices !== undefined) loaded.choiceMemory = choices;
    }
    try {
      types = await typeStore.load();
    } catch {
      // Saved by a newer version, or unreadable: no templates are used, and none is lost.
      types = emptyQuestionTypes();
    }
    data = loaded;
    // The person's 暂停 holds across a restart: automatic filling does not start by itself.
    heldByPerson = data.personPaused === true;
    data.sites ??= {};
    data.loginPrep ??= { status: "idle", resolved: 0, total: 0 };
    // Model decisions confirmed on a page before (no values): see choices.js.
    data.choiceMemory ??= [];
    // Windows do not survive a restart: an unfinished preparation or batch waits for the person.
    if (data.loginPrep.status === "resolving") data.loginPrep.status = "idle";
    if (data.loginPrep.status === "logging_in") data.loginPrep.status = "awaiting_start";
    if (data.loginPrep.status === "awaiting_start" && !data.logins.length)
      data.loginPrep.status = "idle";
    for (const item of data.logins) if (item.status === "open") item.status = "pending";
    // An application stopped only because its system was not supported yet starts again,
    // from login preparation, once: on the first load by a version that supports it.
    if ((data.adapterLevel ?? 0) < ADAPTER_LEVEL) {
      for (let i = 0; i < data.applications.length; i++) {
        const app = data.applications[i];
        if (
          app.state === "blocked" &&
          app.reason === "needs_adapter" &&
          NEWLY_SUPPORTED.has(sitePlatform(app.siteKey))
        )
          data.applications[i] = {
            ...transitionApplication(app, "queued", { at: now(), reason: "adapter_added" }),
            detail: null,
            entryCheck: null,
          };
      }
      data.adapterLevel = ADAPTER_LEVEL;
    }
    // Per job board: the day's presses, the last one, a stop the board asked for, and when
    // the person looked over their online resume there.
    data.boards ??= {};
    // A board's job set aside for the person (自己去投) before the program could press its
    // button waits for approval with the others now, unless the person is on it already.
    if (boardApply)
      for (let i = 0; i < data.applications.length; i++) {
        const app = data.applications[i];
        if (app.state === "blocked" && app.reason === "on_board" && !selfOpen(app))
          data.applications[i] = transitionApplication(app, "queued", { at: now() });
      }
    // A model changed while the program was closed: stopped applications go on.
    await resumeParked();
    // A process death anywhere after the durable submit intent is uncertain, never retryable.
    for (let i = 0; i < data.applications.length; i++) {
      const app = data.applications[i];
      if (app.state === "submitting")
        data.applications[i] = transitionApplication(app, "submit_unknown", {
          at: now(),
          reason: "interrupted_submission",
        });
    }
    await save();
  }
  // runtime.json first (the mirror), then the memory records: if the app stops between the
  // two, the mirror is the later one and the next start takes it back in.
  async function save() {
    const by = bankBy;
    // A change the writer may not make is refused before anything is written.
    memoryStore.checkBank?.(data.bank, { by });
    await repository.update(() => clone(data));
    bankBy = "program";
    await memoryStore.syncBank(data.bank, { by });
    await memoryStore.syncChoices(data.choiceMemory);
    for (const id of [...ending]) {
      ending.delete(id);
      const app = data.applications.find((a) => a.id === id);
      if (app) await endWorkingMemory(app);
    }
  }
  // An application ended: its episode goes into long-term memory (what it asked and where
  // each answer came from, no values; one more use for each saved answer it wrote), and its
  // job description, kept for this application only, is deleted.
  async function endWorkingMemory(app) {
    await memoryStore.consolidate(app, { usedFactIds: app.memoryUsed ?? [] });
    jobContextCache.delete(app.id);
    await contextStore.remove(app.id);
  }
  // A job the search kept no description of: its job page's text (read with no form on it)
  // becomes the application's job description. A saved or kept description is never replaced.
  async function keepJobPage(app, page) {
    const text = String(page?.jobText ?? "").slice(0, 8000);
    // A sign-in, check or error page is no job description; a few words are none either.
    const blockers = page?.blockers ?? {};
    if (blockers.loginRequired || blockers.captcha || blockers.closed || page?.humanRequired)
      return;
    if (text.trim().length < 40 || (await jobContextFor(app))) return;
    const context = buildJobContext({ app, pageText: text });
    if (!context) return;
    await contextStore.save(app.id, context).catch(() => {});
    jobContextCache.set(app.id, context);
  }
  // This application's job description, cut into sections: from the saved job, or kept from
  // when it was queued. Null when the search kept none.
  async function jobContextFor(app) {
    if (jobContextCache.has(app.id)) return jobContextCache.get(app.id);
    let context = await contextStore.load(app.id);
    if (!context && app.workspaceId && app.jobId) {
      try {
        const workspace = await getWorkspace(app.workspaceId);
        const job = (workspace?.jobs ?? []).find((j) => j.id === app.jobId);
        context = buildJobContext({ app, job });
        if (context) await contextStore.save(app.id, context);
      } catch {
        context = null;
      }
    }
    jobContextCache.set(app.id, context ?? null);
    return context ?? null;
  }
  // Every task starts from loaded data and the latest explanations, inside the queue.
  const serial = (fn) =>
    queue(async () => {
      await init();
      explanations = await getExplanations();
      return fn();
    });
  const find = (id) => {
    const app = data.applications.find((value) => value.id === id);
    if (!app) throw new RangeError("Unknown application / 未找到申请");
    return app;
  };
  function move(app, state, options = {}) {
    Object.assign(app, transitionApplication(app, state, { at: now(), ...options }));
    if (ENDED.has(state)) ending.add(app.id);
  }
  // Each application keeps a short record of what the program did on the page: step names
  // and fixed outcome words only, never page text or a value.
  // Each entry: when, what was done (name), on which page of this application (a number),
  // which layer decided it (rules, model or person) and a fixed outcome code.
  const STEP_WORDS = {
    kind: new Set(["entry", "control", "next", "review", "submit", "tool"]),
    change: new Set(["navigated", "changed", "none", "unknown"]),
    covered: new Set(["cookie", "sign_in", "other"]),
    // floor and ceiling: the agent's two model tiers (ai/tiers.js).
    layer: new Set(["rules", "model", "person", "floor", "ceiling"]),
    outcome: new Set([
      // The agent's tool results and stops (agent/tools.js, agent/session.js).
      "ok",
      "left",
      "proposed",
      "refused",
      "window",
      "readback_failed",
      "not_kept",
      "added",
      "several",
      "unknown_tool",
      "backstop",
      "error",
      "ended",
      "escalated",
      "left_to_person",
      "budget_limit",
      "wallet_paused",
      "bad_format",
      "filled",
      "clicked",
      "opened",
      "direct",
      "entry_needs_person",
      "chosen",
      "remembered",
      "template",
      "user_only",
      "none",
      "rejected",
      "no_answer",
      "model_unavailable",
      "no_model",
      "failed",
      "entry_not_found",
      "field_unknown",
      "option_unmatched",
      "no_progress",
      "forward_not_found",
      "model_changed",
      "ready_for_approval",
      // Why the application waits for the person (waitAt's reasons).
      ...[
        "questions",
        "validation",
        "manual_page",
        "verification",
        "manual_upload",
        "upload_failed",
        "fill_failed",
        "readback_mismatch",
        "page_changed",
        "page_limit",
        "resume_changed",
        "dependent_fields_limit",
      ],
    ]),
  };
  function logStep(app, name, extra = {}) {
    if (!app) return;
    const entry = { at: now(), name: String(name).slice(0, 40) };
    if (Number.isInteger(app.pageNumber)) entry.page = app.pageNumber;
    for (const [key, words] of Object.entries(STEP_WORDS))
      if (words.has(extra?.[key])) entry[key] = extra[key];
    app.steps = [...(app.steps ?? []), entry].slice(-80);
  }
  // When each application's window was last used, and the windows the person was shown (what
  // they did there may be on the page only, so those are closed last).
  const usedAt = new Map();
  const personSaw = new Set();
  function keepsWindow(app) {
    if (!app || app.id === activeId || app.id === handWindow || selfOpen(app)) return true;
    const driver = drivers.get(app.id);
    if (!driver || driver.isClosed?.() || login.ownsDriver(driver) || driver.shown) return true;
    // On its way to the site, or partly sent there already: never opened afresh by the program.
    return ["approved", "submitting"].includes(app.state) || Boolean(app.sentPages?.length);
  }
  async function trimWindows() {
    if (!data) return;
    const clockNow = clock();
    const idle = data.applications
      .filter((app) => drivers.has(app.id) && !keepsWindow(app))
      .sort(
        (a, b) =>
          Number(personSaw.has(b.id)) - Number(personSaw.has(a.id)) ||
          (usedAt.get(b.id) ?? 0) - (usedAt.get(a.id) ?? 0),
      );
    let kept = 0;
    for (const app of idle) {
      // A finished application's window has nothing left to do (one whose sending is not
      // known stays a while, for the person to look at what the site showed).
      const done = terminal.has(app.state) && app.state !== "submit_unknown";
      if (
        !done &&
        kept < windowLimit &&
        clockNow - (usedAt.get(app.id) ?? clockNow) < windowIdleMs
      ) {
        kept++;
        continue;
      }
      const driver = drivers.get(app.id);
      drivers.delete(app.id);
      locators.delete(app.id);
      usedAt.delete(app.id);
      personSaw.delete(app.id);
      // A new window starts again from the entry (driverFor) when the application goes on.
      logStep(app, "window_closed", { layer: "rules" });
      try {
        await driver.close();
      } catch {
        /* Already gone. */
      }
    }
  }
  async function driverFor(app) {
    usedAt.set(app.id, clock());
    let driver = drivers.get(app.id);
    if (!driver || driver.isClosed?.()) {
      at("open_page");
      driver = await driverFactory({ ...app, loginHosts: data.loginHosts?.[app.siteKey] ?? [] });
      const id = app.id;
      // The page's own steps (a cookie notice declined, a click and what it changed).
      driver.onStep?.((name, extra) =>
        logStep(
          data.applications.find((a) => a.id === id),
          name,
          {
            ...extra,
            layer: extra?.kind === "control" ? "model" : "rules",
          },
        ),
      );
      drivers.set(app.id, driver);
      driver.beginRun?.(runToken);
      try {
        await driver.load(app.entryUrl);
      } catch (error) {
        // A page that could not load is not kept as this application's window.
        if (drivers.get(app.id) === driver) drivers.delete(app.id);
        try {
          await driver.close();
        } catch {
          /* Already gone. */
        }
        throw error;
      }
      app.pageRoute = "entry";
      app.pathFields = [];
      app.clickedPages = [];
    }
    return driver;
  }
  const show = (driver) => {
    at("show_window");
    for (const [id, open] of drivers) if (open === driver) personSaw.add(id);
    return driver.show();
  };
  const hide = (driver) => {
    at("hide_window");
    return driver.hide();
  };
  function rememberSite(key, facts) {
    if (!key) return;
    const previous = data.sites[key] ?? {};
    data.sites[key] = {
      platform: sitePlatform(key) ?? previous.platform ?? null,
      accountCreated: previous.accountCreated === true || facts.accountCreated === true,
      sessionValid: facts.sessionValid ?? previous.sessionValid ?? false,
      checkedAt: now(),
    };
  }
  // Opens the next waiting login window when one may open. A site whose window cannot be
  // shown waits for the next preparation; whatever happened, a batch with no open window
  // ends, so filling is never left on hold.
  async function openNextLogin() {
    try {
      await login.openFollowing();
    } catch {
      // A site's exception text is never passed on.
    } finally {
      await drained();
    }
  }
  async function drained() {
    // A waiting batch whose sites all left the queue (withdrawn, or signed in from
    // "自己去投") has nothing to start, and must not keep later login windows closed.
    if (data.loginPrep.status === "awaiting_start" && !data.logins.length) {
      data.loginPrep = { ...data.loginPrep, status: "idle" };
      await save();
      return;
    }
    if (data.loginPrep.status !== "logging_in" || login.isActive()) return;
    data.loginPrep = { ...data.loginPrep, status: "idle", finishedAt: now() };
    holding = false;
    await save();
    kick();
  }
  const login = createApplyLogin({
    getDriver: driverFor,
    getApplication: find,
    queue: () => data.logins,
    save,
    // A prepared batch waits for the person's "start"; only then do login windows open.
    canOpen: () => selfLogin || data.loginPrep.status !== "awaiting_start",
    onDrained: () => drained(),
    onDetected: (key) => {
      void serial(async () => {
        if (!data.logins.some((l) => l.siteKey === key && l.status === "open")) return;
        const result = await login.detect(key);
        if (result.ok) await continueSelfApply();
        if (result.ok) kick();
      }).catch(() => {});
    },
    onOpened: (item, driver) => helpAccountPage(item, driver),
    onUnverified: (item, driver, page) => readAccountResponse(item, driver, page),
    onComplete: async (ids, { hosts = [], activeApplicationId, route, existedBefore } = {}) => {
      for (const id of ids) {
        const app = find(id);
        (data.loginHosts ??= {})[app.siteKey] = [
          ...new Set([...(data.loginHosts[app.siteKey] ?? []), ...hosts]),
        ];
        Object.assign(app, updateLoginProgress(app, { accountCreated: true, sessionValid: true }));
        rememberSite(app.siteKey, { accountCreated: true, sessionValid: true });
        if (id === ids[0]) await rememberAccount(app, { route, existedBefore });
        app.loginPending = false;
        if (app.state === "needs_login") move(app, "filling");
        const driver = drivers.get(id);
        if (id !== activeApplicationId && driver && !driver.isClosed?.()) {
          // Best effort: a sibling window that cannot reload is closed, and the application
          // opens a new one when it is filled next. The sign-in itself stands.
          try {
            await driver.load(app.entryUrl);
          } catch {
            if (drivers.get(id) === driver) drivers.delete(id);
            locators.delete(id);
            try {
              await driver.close();
            } catch {
              /* Already gone. */
            }
          }
          app.pageRoute = "entry";
          app.pathFields = [];
          app.clickedPages = [];
        }
      }
    },
  });
  // The fields of a sign-up or e-mail-first page that the person's confirmed e-mail and name
  // answer, filled when empty. Never a password (the page reader never lists one), never a
  // click: the person presses the site's own button.
  const ACCOUNT_FACTS = new Set([
    "email",
    "full_name",
    "first_name",
    "last_name",
    "preferred_name",
  ]);
  const REGISTER_WORDS =
    /^(?:create (?:an |your |new )?account|sign up|register(?: now| here)?|new user\??|注册|立即注册|新用户注册|创建账号)$/iu;
  async function helpAccountPage(item, driver) {
    const route = item.route ?? "login";
    if (["register", "follow_site"].includes(route)) {
      let page = await driver.read();
      let state = recognizePageState(page);
      // A sign-in page with a "create account" link: the link is opened by loading its address
      // (the batch-1 rule for a model's way in), never clicked; a button stays the person's.
      if (route === "register" && state === "login_form" && typeof driver.controls === "function") {
        const words = ((await driver.controls()) ?? []).map((c) => c.text);
        const link = words.find((text) => REGISTER_WORDS.test(String(text ?? "").trim()));
        if (link && (await driver.click("control", link))?.ok) {
          page = await driver.read();
          state = recognizePageState(page);
        }
      }
      if (["register_form", "email_first"].includes(state)) {
        const app = data.applications.find((a) => a.id === item.applicationIds[0]);
        for (const field of page.fields ?? []) {
          if (!field.locator || field.disabled || field.readOnly || !emptyValue(field.value))
            continue;
          if (
            state === "email_first" &&
            field.type !== "email" &&
            !/e-?mail|邮箱/iu.test(field.question)
          )
            continue;
          const result = matchQuestion(field, data.bank, {
            applicationId: app?.id,
            org: app?.org,
            now: now(),
          });
          if (result.status !== "fill" || !ACCOUNT_FACTS.has(result.fact?.commonId)) continue;
          at("fill_field", { fieldType: field.type });
          await driver.fill([fillPlan(field, field.locator, result.value)]);
        }
      }
    }
    driver.notice?.(ROUTE_NOTICES[route] ?? ROUTE_NOTICES.login);
  }
  // What the site said after the person pressed its button: "already registered" turns the
  // registration into a sign-in, "check your e-mail" is passed on. Each page is read once.
  const responsesSeen = new Map();
  async function readAccountResponse(item, driver, page) {
    const seen = createHash("sha256")
      .update(JSON.stringify([page.title, page.step, page.mainText, page.errors]))
      .digest("hex");
    if (responsesSeen.get(item.siteKey) === seen) return;
    responsesSeen.set(item.siteKey, seen);
    const app = data.applications.find((a) => a.id === item.applicationIds[0]);
    const { response } = await accountResponseFor(page, { ask: app ? floorAsk(app) : null });
    const next = routeAfterResponse(item.route ?? "login", response);
    if (!next.notice) return;
    item.route = next.route;
    if (next.existedBefore) item.existedBefore = true;
    driver.notice?.(ROUTE_NOTICES[next.notice]);
    await save();
  }
  // A sign-in the program saw: which account it is and how it came about. No password and no
  // e-mail value.
  async function rememberAccount(app, { route, existedBefore }) {
    if (!memoryStore.isOpen) return;
    const platform = sitePlatform(app.siteKey) ?? null;
    const scope = accountScope(platform);
    const accountKey = accountKeyFor({ siteKey: app.siteKey, platform, scope });
    if (!accountKey) return;
    const id = recordId("procedure/account", accountKey);
    const prior = memoryStore.get(id)?.content;
    const registeredVia = existedBefore
      ? "existed_before"
      : route === "register"
        ? "this_app"
        : (prior?.registeredVia ?? "unknown");
    try {
      await memoryStore.put(
        {
          id,
          type: "procedure",
          subtype: "account",
          content: {
            ...accountRecordContent({ platform, scope, accountKey, registeredVia, at: now() }),
            verifiedAt: prior?.verifiedAt ?? now(),
          },
          scope: { site: app.siteKey },
          source: { kind: "program", applicationId: app.id },
        },
        { by: "program" },
      );
    } catch {
      // The sign-in stands without the record.
    }
  }
  function todos() {
    const diagnostics = [];
    // The person is applying to these by themselves; the program asks nothing about them.
    const items = buildTodo(
      data.applications.filter((a) => !selfOpen(a)),
      data.bank,
      {
        diagnostics,
        now: now(),
        explanations,
        // Filled from a template the person confirmed: no card.
        templated: (app, field) => templateValue(app, field) !== undefined,
      },
    );
    for (const item of items)
      if (item.type === "approval") {
        const app = find(item.members[0].applicationId);
        item.approvalDigest = approvalDigest(app);
        // A job board's one press: its own group (在招聘网站上投递), by board.
        if (app.board)
          Object.assign(item, {
            id: `board:${app.id}`,
            type: "board",
            board: clone(app.board),
            reason: app.reason ?? null,
            members: item.members.map((m) => ({ ...m, title: app.title })),
          });
      }
    const subset = (item, members) => ({
      ...item,
      members,
      waiting: [...new Set(members.map((m) => m.applicationId))],
      waitingCount: new Set(members.map((m) => m.applicationId)).size,
    });
    data.replacements = data.replacements.flatMap((r) => {
      const original = items.find((item) => item.id === r.originalId);
      const members = r.item.members.filter(
        (m) =>
          original?.members.some(
            (v) =>
              v.applicationId === m.applicationId &&
              resolutionSignature(v.field) === resolutionSignature(m.field),
          ) && ["waiting_answers", "filling"].includes(find(m.applicationId).state),
      );
      return members.length ? [{ ...r, item: subset(r.item, members) }] : [];
    });
    const replacements = data.replacements;
    const pendingItems = [
      ...items.flatMap((item) => {
        const members = (item.members ?? []).filter(
          (m) =>
            !replacements.some(
              (r) =>
                r.originalId === item.id &&
                r.item.members.some((v) => v.applicationId === m.applicationId),
            ),
        );
        return members.length || item.type === "resume_review" ? [subset(item, members)] : [];
      }),
      ...replacements.map((r) => r.item),
    ];
    for (const app of data.applications) {
      if (selfOpen(app)) {
        pendingItems.push({
          id: `self_apply:${app.id}`,
          type: "self_apply",
          applicationId: app.id,
          status: app.selfApply.status,
          filled: app.selfApply.filled ?? 0,
          linkedin: app.selfApply.linkedin === true,
          ...(app.selfApply.board ? { board: app.selfApply.board } : {}),
          waiting: [app.id],
          waitingCount: 1,
          members: [{ applicationId: app.id, org: app.org, title: app.title }],
        });
        continue;
      }
      if (!["waiting_answers", "filling"].includes(app.state)) continue;
      const task =
        app.manualTask ?? (app.errors?.length ? { type: "validation", errors: app.errors } : null);
      if (task)
        pendingItems.push({
          ...task,
          id: `${task.type}:${app.id}`,
          applicationId: app.id,
          waiting: [app.id],
          waitingCount: 1,
          members: [{ applicationId: app.id, org: app.org }],
        });
    }
    // Applications stopped because neither the rules nor the model could settle a step: one
    // card for all of them, each with what was not settled (questions only, never a value).
    const parked = data.applications.filter(
      (a) => a.state === "waiting_answers" && a.reason === "needs_stronger_model" && !selfOpen(a),
    );
    if (parked.length)
      pendingItems.push({
        id: "parked",
        type: "parked",
        count: parked.length,
        members: parked.map((app) => ({
          applicationId: app.id,
          org: app.org,
          title: app.title,
          kind: app.parked?.kind ?? null,
          questions: clone(app.parked?.questions ?? []),
          modelState: app.parked?.modelState ?? null,
          windowOpen: Boolean(drivers.get(app.id) && !drivers.get(app.id).isClosed?.()),
        })),
        waiting: parked.map((app) => app.id),
        waitingCount: parked.length,
      });
    // Applications the agent stopped (a cap, a wallet at its line, going round in circles):
    // one card each, with the reason code and whether one more try is left.
    for (const app of data.applications) {
      if (app.state !== "waiting_answers" || !AGENT_STOPS.has(app.reason) || selfOpen(app))
        continue;
      pendingItems.push({
        id: `agent_stop:${app.id}`,
        type: "agent_stop",
        applicationId: app.id,
        reason: app.reason,
        stop: app.agent?.stop?.reason ?? null,
        canRetry: app.reason !== "wallet_paused" && app.agent?.limits?.extended !== true,
        windowOpen: Boolean(drivers.get(app.id) && !drivers.get(app.id).isClosed?.()),
        waiting: [app.id],
        waitingCount: 1,
        members: [{ applicationId: app.id, org: app.org, title: app.title }],
      });
    }
    // Expired sessions keep the application state but still need a visible login card.
    for (const login of data.logins) {
      if (pendingItems.some((item) => item.type === "login" && item.site === login.siteKey))
        continue;
      const members = login.applicationIds
        .map(find)
        .map((app) => ({ applicationId: app.id, org: app.org }));
      pendingItems.push({
        id: `login:${login.siteKey}`,
        type: "login",
        site: login.siteKey,
        members,
        waitingCount: members.length,
      });
    }
    const batch = loginBatch();
    if (batch) pendingItems.unshift(batch);
    // The agent's suggestions for a question, until the person answers it (in memory only).
    // Each is kept for the application it was made for: it stood on that application's job
    // and company, and another application waiting on the same card may have had its own
    // agent leave the question to the person.
    for (const item of pendingItems) {
      if (item.type !== "question" || !proposals.size) continue;
      for (const member of item.members ?? []) {
        const app = data.applications.find((a) => a.id === member.applicationId);
        const found = app && member.field ? proposals.get(proposalKey(app, member.field)) : null;
        if (!found?.text) continue;
        (item.agentSuggestions ??= {})[app.id] = {
          text: found.text,
          basis: [...found.refs],
          tier: found.tier ?? "floor",
          ...(found.escalation ? { escalation: found.escalation } : {}),
        };
      }
    }
    // Each question card gets the draft worked out for it so far; never waits for the model.
    pendingDrafts?.decorate(pendingItems, {
      bank: data.bank,
      types,
      now: now(),
      sources: {
        chunks: memoryStore.isOpen
          ? memoryStore.resumeChunks({ resumeSha256: data.resume?.sha256 })
          : [],
        jobFor: (id) => jobContextCache.get(id) ?? null,
      },
    });
    return {
      items: pendingItems,
      diagnostics,
    };
  }
  // --- The review list (review-list.js): one per application, built over its cards ---------
  // How often the person changed a suggestion, per kind of question (procedure/review_stats).
  function reviewStats() {
    if (!memoryStore.isOpen) return {};
    const out = {};
    for (const record of memoryStore.query({
      types: ["procedure"],
      subtypes: ["review_stats"],
      limit: 1000,
    }))
      if (record.content?.typeId) out[record.content.typeId] = clone(record.content);
    return out;
  }
  // The fields the program knows for an application, for a row's options when it is edited.
  const knownFields = (app) => [
    ...(app.fields ?? []),
    ...(app.observedFields ?? []),
    ...(app.pathFields ?? []),
  ];
  function reviewOf(app, items) {
    const own = items.filter(
      (item) =>
        ["question", "confirm", "declaration"].includes(item.type) &&
        item.members?.some((m) => m.applicationId === app.id),
    );
    const org = normalizeOrg(app.org ?? "");
    const references = data.bank.references ?? [];
    const review = buildReviewList(app, own, {
      stats: reviewStats(),
      fields: knownFields(app),
      left: new Set(app.agentWork?.left ?? []),
      agentFills: app.agentFills ?? [],
      hand: app.state === "waiting_answers" ? (app.handItems ?? []) : [],
      ticks: app.handTicks ?? {},
      savedFor: (field) => savedAnswer(app, field),
      now: clock(),
      // The last answer the person gave to the same wording at another company.
      previousFor: (answer) =>
        [...references]
          .reverse()
          .find(
            (r) =>
              r.org !== org &&
              normalizeQuestion(r.text ?? "") === normalizeQuestion(answer.question ?? ""),
          ) ?? null,
    });
    // The same form filled before on this site: shown before anything is prefilled from it.
    const plan = app.formPlan;
    if (plan && app.formPreviewConfirmed?.[plan.formKey] !== plan.digest)
      review.formPreview = { digest: plan.digest, rows: previewRows(plan, data.bank) };
    // Why the application stopped, when the agent could not run: the real reason.
    if (app.agentError && app.state === "waiting_answers") review.notice = app.agentError;
    review.windowOpen = Boolean(drivers.get(app.id) && !drivers.get(app.id).isClosed?.());
    review.watching = watchers.get(app.id)?.key ?? null;
    return review;
  }
  // An answer the person gave before and the library kept without letting it fill by itself
  // (decision 2): offered as a yellow draft the next time the same question is asked.
  function savedAnswer(app, field) {
    if (saveKind(field, app.org) !== "library") return null;
    const known = commonQuestion(field.question ?? "", field)?.common.id ?? null;
    const asked = normalizeQuestion(field.question ?? "");
    const fact = [...(data.bank.facts ?? [])]
      .reverse()
      .find(
        (f) =>
          f.confirmedAt &&
          f.source === "user" &&
          (f.reuse ?? "never") === "never" &&
          ((known && f.commonId === known) ||
            (f.phrasings ?? []).some((p) => p.normalized === asked)),
      );
    if (!fact) return null;
    const value = fact.value;
    if (value && typeof value === "object" && !Array.isArray(value)) return null;
    if (["select", "radio", "combobox"].includes(field.type) && !matchOptions(value, field).ok)
      return null;
    return { value: clone(value) };
  }
  const reviewable = (app) =>
    ["filling", "waiting_answers", "ready_for_approval"].includes(app.state) &&
    !selfOpen(app) &&
    !AGENT_STOPS.has(app.reason);
  function reviewItems(items) {
    return data.applications
      .filter(reviewable)
      .map((app) => reviewOf(app, items))
      .filter((review) => reviewNeeded(review) || review.formPreview);
  }
  // Whether anything in an application's checklist is still open: it is not approvable then.
  const reviewOpen = (app, items) => reviewOf(app, items).rows.some(openRow);
  // A written answer the person changed in the list: this application only, from the person,
  // written again (a page already left is reached by filling the form again from its start).
  function editWritten(id, row, value) {
    return serial(async () => {
      const app = find(id);
      const answer = app.answers.find(
        (a) => rowKey(a.fieldKey, a.signature) === row.key && a.type !== "file",
      );
      if (!answer) throw new RangeError("Stale pending item / 待办已更新");
      app.resolved = [
        ...(app.resolved ?? []).filter(
          (r) =>
            !(
              r.applicationId === app.id &&
              r.fieldKey === answer.fieldKey &&
              r.signature === answer.signature
            ),
        ),
        { applicationId: app.id, fieldKey: answer.fieldKey, signature: answer.signature, value },
      ];
      await invalidate(app, (a) => a === answer);
      if (app.state === "waiting_answers" && !AGENT_STOPS.has(app.reason)) move(app, "filling");
      await save();
    });
  }
  // The list is the agent's way of asking (PRD 9.10); without the agent the cards stay as they
  // were in batch 1.
  async function reviewOn() {
    return agentEnabled();
  }
  // One summary card for the whole batch, labelled by the companies waiting on each account.
  function loginBatch() {
    const { status } = data.loginPrep;
    if (!["awaiting_start", "logging_in"].includes(status)) return null;
    const keys =
      status === "logging_in"
        ? [...new Set([...(data.loginPrep.sites ?? []), ...data.logins.map((l) => l.siteKey)])]
        : // A sign-in that "自己去投" asked for is not part of the prepared batch.
          data.logins.filter((l) => l.reason !== "self_apply").map((l) => l.siteKey);
    const sites = keys.map((key) => {
      const item = data.logins.find((l) => l.siteKey === key);
      const apps = data.applications.filter(
        (a) => item?.applicationIds.includes(a.id) || (!item && a.siteKey === key),
      );
      return {
        siteKey: key,
        orgs: [...new Set(apps.map((a) => a.org))],
        system: sitePlatform(key),
        count: item ? item.applicationIds.length : apps.length,
        status: !item
          ? "done"
          : item.status === "open"
            ? "open"
            : item.status === "deferred"
              ? status === "logging_in"
                ? "skipped"
                : "pending"
              : "pending",
      };
    });
    if (!sites.length) return null;
    const current = sites.findIndex((site) => site.status === "open");
    const members = data.logins
      .filter((l) => keys.includes(l.siteKey))
      .flatMap((l) => l.applicationIds)
      .map((id) => data.applications.find((a) => a.id === id))
      .filter(Boolean)
      .map((app) => ({ applicationId: app.id, org: app.org }));
    return {
      id: "login_batch",
      type: "login_batch",
      status,
      sites,
      total: sites.length,
      position:
        current < 0 ? null : sites.filter((v) => ["done", "skipped"].includes(v.status)).length + 1,
      current: current < 0 ? null : sites[current].siteKey,
      members,
      waiting: [...new Set(members.map((m) => m.applicationId))],
      waitingCount: new Set(members.map((m) => m.applicationId)).size,
    };
  }
  // Register or sign in (account-route.js): from this computer's records and the page's own
  // signals; a model only names the page when the rules cannot, and its label is checked.
  function accountKnown(app) {
    const platform = sitePlatform(app.siteKey);
    const key = accountKeyFor({ siteKey: app.siteKey, platform, scope: accountScope(platform) });
    return (
      data.sites[app.siteKey]?.accountCreated === true ||
      Boolean(key && memoryStore.isOpen && memoryStore.get(recordId("procedure/account", key)))
    );
  }
  const floorAsk = (app) =>
    agentActive && !agentDown
      ? (input) =>
          agent.models.ask({ tier: "floor", kind: "page_state", applicationId: app.id, ...input })
      : null;
  function routeFor(app, pageState) {
    const route = routeAccount({
      scope: accountScope(sitePlatform(app.siteKey) ?? null),
      account: { exists: accountKnown(app) },
      session: { valid: data.sites[app.siteKey]?.sessionValid === true },
      pageState,
    });
    // The page asks for an account whatever the platform usually does.
    return ["no_account", "signed_in"].includes(route) ? "login" : route;
  }
  async function needLogin(app, driver, reason, page = null) {
    // After the sign-in the way in is looked for afresh: its steps and minutes start again.
    delete app.entryWalk;
    delete app.lastEntryStep;
    Object.assign(app, updateLoginProgress(app, { sessionValid: false }));
    rememberSite(app.siteKey, { sessionValid: false });
    app.loginPending = true;
    if (app.state === "resolving_entry") move(app, "needs_login");
    const pageState = page ? (await pageStateFor(page, { ask: floorAsk(app) })).state : "unknown";
    enqueueLogin(data.logins, app, reason, routeFor(app, pageState));
    await hide(driver);
    await save();
    at("login_window");
    await openNextLogin();
  }
  async function guard(app, page, driver) {
    const blockers = page.blockers ?? {};
    if (page.confirmation?.text && app.state !== "submitting") {
      move(app, "submit_unknown", { reason: "possibly_submitted" });
      return true;
    }
    for (const [key, reason] of PAGE_STOPS) {
      if (blockers[key]) {
        if (app.state === "approved") move(app, "ready_for_approval");
        move(app, "blocked", { reason });
        return true;
      }
    }
    if (blockers.captcha) {
      if (app.state === "approved") move(app, "ready_for_approval");
      if (app.state === "ready_for_approval") move(app, "filling");
      app.manualTask = { type: "verification" };
      await waitAt(app, driver, "verification");
      return true;
    }
    // A system this program cannot fill is never worth a sign-in (the person can 自己去投).
    if (page.supported === false) {
      if (app.state === "approved") move(app, "ready_for_approval");
      move(app, "blocked", { reason: "needs_adapter" });
      return true;
    }
    if (blockers.loginRequired || page.humanRequired) {
      await needLogin(
        app,
        driver,
        page.emailConfirmation
          ? "email_confirmation"
          : blockers.captcha
            ? "captcha"
            : "login_required",
        page,
      );
      return true;
    }
    if (blockers.unsupportedFrames || blockers.closedShadowRoots) {
      if (app.state === "approved") move(app, "ready_for_approval");
      move(app, "blocked", { reason: "needs_adapter" });
      return true;
    }
    return false;
  }
  function expectedFor(app, field, page) {
    if (field.type === "file" && !resumeField(field))
      return !field.required || field.value?.length
        ? {
            status: "fill",
            value: field.value ?? [],
            source: field.value?.length ? "website" : "skipped",
          }
        : { status: "ask", reason: "manual_upload" };
    const signature = resolutionSignature(field);
    // ID numbers and secrets are never typed by the program, whoever gave the value.
    const line = personLine(field);
    if (line && ["secret", "id_number"].includes(line.code))
      return { status: "user_only", reason: line.code };
    // What the person filled in the window stands only while the page still shows it.
    const typed = app.windowAnswers?.find(
      (w) => w.fieldKey === field.key && w.signature === signature,
    );
    if (typed)
      return equal(field.value, typed.value)
        ? { status: "fill", value: clone(typed.value), source: "window" }
        : { status: "ask", reason: "manual_field" };
    if (app.windowFields?.some((w) => w.fieldKey === field.key && w.signature === signature))
      return { status: "ask", reason: "manual_field" };
    const resolved = app.resolved?.find(
      (r) => r.applicationId === app.id && r.fieldKey === field.key && r.signature === signature,
    );
    // An optional field the person chose to leave empty (留空): nothing goes in.
    if (resolved?.skipped) return { status: "fill", value: emptyFor(field), source: "skipped" };
    if (resolved) {
      let value = resolved.value;
      // A search box shows its choices only for typed words: the person's words are typed and
      // only the suggestion that says exactly them is clicked (decision 4).
      const searched = field.searchable === true && !field.options?.length;
      if (
        ["select", "radio", "combobox"].includes(field.type) &&
        !Array.isArray(value) &&
        !searched
      ) {
        const mapped = matchOptions(value, field);
        if (!mapped.ok) return { status: "ask", reason: mapped.reason };
        value = mapped.value;
      }
      if (field.type === "number" && typeof value === "number") value = String(value);
      return { status: "fill", value, source: "person" };
    }
    // Signatures, consents and sensitive questions in wordings the question kinds miss: the
    // person's own answer (above) stands, and nothing else fills them.
    if (line) return { status: "user_only", reason: line.code };
    // What the agent wrote with its tools (read back when written): a library value, or its own
    // text marked for the person's approval. The rules keep it and do not count it as open.
    const byAgent = app.agentFills?.find(
      (r) => r.fieldKey === field.key && r.signature === signature,
    );
    if (byAgent)
      return {
        status: "fill",
        value: clone(byAgent.value),
        source: byAgent.how === "library" ? "agent" : "agent_text",
        ...(byAgent.how === "library" ? {} : { basis: byAgent.basis ?? null }),
        ...(byAgent.factId ? { fact: data.bank.facts.find((f) => f.id === byAgent.factId) } : {}),
      };
    const previous = app.answers.find((a) => a.fieldKey === field.key && a.signature === signature);
    // A replay may use only an answer actually read back for this application.
    if (previous && !(previous.source === "resume" && data.bank.resumeReview))
      return { status: "fill", value: previous.answer, source: previous.source };
    const result = matchQuestion(field, data.bank, {
      applicationId: app.id,
      org: app.org,
      type: app.type,
      market: app.market,
      now: now(),
      kindGuess: explanations.find(
        (e) =>
          e.id ===
          createHash("sha256")
            .update(`explain-v1:${explanationSignature(field)}`)
            .digest("hex"),
      )?.kind_guess,
      searchOptions: field.searchable === true,
      ...choiceContext(app, field),
    });
    if (result.status === "fill" && field.type === "number" && typeof result.value === "number")
      result.value = String(result.value);
    // A referee's fields never take the person's own name or contact details, and no field
    // takes an NRIC-shaped value from the library.
    if (
      result.status === "fill" &&
      ((refereeField(field) && SELF_FACTS.has(result.fact?.commonId)) || idValue(result.value))
    )
      return { status: "ask", reason: "no_match" };
    // A saved date in the form a text box's label spells out (DD/MM/YYYY).
    if (result.status === "fill" && result.fact) {
      const common = COMMON_QUESTIONS.find((c) => c.id === result.fact.commonId);
      const spelled =
        common?.valueType === "date" || result.fact.valueType === "date"
          ? fitDate(field, result.fact.value)
          : null;
      if (spelled) result.value = spelled;
    }
    // A phone box next to its own country-code control, or one that wants digits only.
    if (result.status === "fill" && !field.dialCodeSeparate) {
      const phone = fitPhone(field, result.value, page?.fields ?? []);
      // Until the code control shows the person's code, the local number would be wrong.
      if (phone?.codeDiffers) return { status: "ask", reason: "dial_code_separate" };
      if (phone) result.value = phone.value;
    }
    const source = /^resume/u.test(result.fact?.source ?? "") ? "resume" : "answer_bank";
    const offered = result.status === "fill" || result.reason === "prefilled_conflict";
    // Workday's country-code control already holds "+65"; the number field takes the rest.
    if (
      field.dialCodeSeparate &&
      offered &&
      typeof result.value === "string" &&
      result.value.trim().startsWith("+")
    ) {
      const phone = splitPhone(result.value);
      const code = page?.fields?.find((f) => f.dialCode);
      if (
        !phone ||
        (code && !emptyValue(code.value) && !String(code.value).endsWith(`(+${phone.code})`))
      )
        return { status: "ask", reason: "dial_code_separate" };
      if (result.status === "fill") return { ...result, value: phone.number, source };
      if (digits(field.value) === digits(phone.number))
        return { ...result, status: "fill", value: clone(field.value), source: "website" };
    }
    if (
      field.dialCode &&
      result.reason === "prefilled_conflict" &&
      /^\+\d{1,4}$/u.test(String(result.value).trim()) &&
      String(field.value).endsWith(`(${String(result.value).trim()})`)
    )
      return { ...result, status: "fill", value: clone(field.value), source: "website" };
    // After "Autofill with Resume", Workday's own reading of the resume stands for past
    // jobs and schools the answer bank does not know; a contradiction still goes to the person.
    if (
      app.autofilled &&
      field.prefilled &&
      result.status === "ask" &&
      result.reason === "no_match" &&
      ["education", "employment"].includes(sectionCategory(field))
    )
      return { status: "fill", value: clone(field.value), source: "website" };
    // The person's template for this question's type (D-5): nobody is asked again.
    if (result.status === "ask" && result.reason === "no_match") {
      const value = templateValue(app, field);
      if (value !== undefined) return { status: "fill", value, source: "template" };
    }
    return { ...result, source };
  }
  // The value of the template this field was matched to, as this form takes it; undefined
  // when there is none or it no longer fits (the template changed, the option went away).
  function templateValue(app, field) {
    const signature = resolutionSignature(field);
    const choice = (app.choices ?? []).find(
      (c) => c.kind === "template" && c.fieldKey === field.key && c.signature === signature,
    );
    if (!choice) return undefined;
    // The same checks as when it was applied: still this wording's type by the rules, of this
    // market or kind of job, and standing on the same facts.
    if (identifyByRules(field, { types }) !== choice.typeId || oneOffField(field, [app.org]))
      return undefined;
    const use = templateUse(types, choice.typeId, field, { by: "rules", ...templateContext(app) });
    if (!use || valueHash(use.answer) !== choice.answerHash) return undefined;
    if (choice.option != null)
      return (field.options ?? []).includes(choice.option) ? choice.option : undefined;
    const fitted = fitWithoutModel(field, use.answer, typeInfo(choice.typeId, { types })?.form);
    return fitted?.ok ? fitted.value : undefined;
  }
  // Fields the person fills in the window: search menus without a known exact answer,
  // date parts, and every field of a Workday disclosure or self-identification step.
  function needsWindow(app, field, page) {
    const signature = resolutionSignature(field);
    return (
      (field.searchable === true && !field.options?.length) ||
      field.composite === true ||
      // A number whose country code cannot be split off (or differs from the code control)
      // is typed by the person; the to-do list would see a plain phone answer and ask nothing.
      (field.dialCodeSeparate === true &&
        expectedFor(app, field, page).reason === "dial_code_separate") ||
      (page.platform === "workday" && page.pageKind === "voluntary") ||
      // A menu the site draws whose choices could not be read: picked in the window.
      (field.type === "combobox" &&
        !field.options?.length &&
        Array.isArray(app.menuOptions?.[menuKey(field)]) &&
        !app.menuOptions[menuKey(field)].length) ||
      [...(app.windowFields ?? []), ...(app.windowAnswers ?? [])].some(
        (w) => w.fieldKey === field.key && w.signature === signature,
      )
    );
  }
  const pendingUnreadable = (app, page) =>
    page.unreadable?.length && !(app.seenUnreadable ?? []).includes(unreadKey(page))
      ? page.unreadable
      : [];
  const resumeName = () =>
    String(data.resume?.filename || data.resume?.path || "")
      .split(/[\\/]/u)
      .pop();
  function fieldsForPage(app, page, preceding = []) {
    const history = app.observedFields ?? [];
    const identity = pageKey(page);
    // Some readers expose no step label. A final page that brings back verified
    // answers from multiple pages is a review; a submit button alone is not proof.
    const combinedReview =
      (page.navigation?.submit?.buttons?.length || page.navigation?.review?.buttons?.length) &&
      new Set(app.answers.map((a) => a.page)).size > 1 &&
      app.answers.every((a) =>
        page.fields.some(
          (f) =>
            f.key === a.fieldKey &&
            f.type === a.type &&
            f.question === a.question &&
            equal(f.value, a.answer),
        ),
      );
    const review = reviewPage(page) || combinedReview;
    const origins = (app.pageFieldOrigins ??= {});
    const aliases = (origins[identity] ??= {});
    return applicationFields(
      page.fields.map((raw) => {
        const sameField = (f) =>
          f.key === raw.key &&
          explanationSignature(f) ===
            explanationSignature({ ...raw, repeatIndex: raw.repeatIndex ?? f.repeatIndex });
        // Dependent controls can change the page signature within a fill round.
        // Retained controls keep their origin; new controls get the new page identity.
        const retained = preceding.find(sameField);
        // Alias only a unique, verified review answer, never just a same-label control.
        const reviewed = review
          ? history.filter(
              (f) =>
                sameField(f) &&
                app.answers.some(
                  (a) =>
                    a.fieldKey === f.key &&
                    a.signature === resolutionSignature(f) &&
                    equal(a.answer, raw.value),
                ),
            )
          : [];
        const prior = history.find((f) => sameField(f) && f.pageIdentity === identity);
        const origin =
          prior?.pageIdentity ??
          aliases[raw.key] ??
          retained?.pageIdentity ??
          (reviewed.length === 1 ? reviewed[0].pageIdentity : identity);
        aliases[raw.key] = origin;
        return { ...raw, pageIdentity: origin };
      }),
      history,
    ).map((normalized) => {
      // The reader's control hints (search menu, dialling code) are not part of the field contract.
      const raw = page.fields.find((f) => f.key === normalized.key);
      const field = { ...normalized };
      for (const flag of CONTROL_HINTS) if (raw?.[flag] === true) field[flag] = true;
      const own = app.writtenFields?.find(
        (f) => f.fieldKey === field.key && f.signature === resolutionSignature(field),
      );
      return own && equal(own.value, field.value) ? { ...field, prefilled: false } : field;
    });
  }
  function wrote(app, field, value) {
    const signature = resolutionSignature(field);
    app.writtenFields = [
      ...(app.writtenFields ?? []).filter(
        (f) => !(f.fieldKey === field.key && f.signature === signature),
      ),
      { fieldKey: field.key, signature, value: clone(value) },
    ];
  }
  function remember(app, field, page, expected) {
    const signature = resolutionSignature(field);
    const id = `${field.pageIdentity}:${field.key}`;
    const answer = {
      id,
      page: field.pageIdentity,
      fieldKey: field.key,
      signature,
      question: field.question,
      type: field.type,
      answer: clone(expected.value),
      readback: clone(field.value),
      source: expected.source,
      ...(expected.source === "agent_text" ? { basis: expected.basis ?? null } : {}),
    };
    app.answers = [
      ...app.answers.filter(
        (a) => a.id !== id && !(a.fieldKey === field.key && a.signature === signature),
      ),
      answer,
    ];
    // Which saved answers this application wrote (ids only): their use counts, and form memory.
    if (expected.fact) {
      app.memoryUsed = [...new Set([...(app.memoryUsed ?? []), expected.fact.id])];
      app.memoryRefs = {
        ...app.memoryRefs,
        [`${field.key}\u0000${signature}`]: {
          factId: expected.fact.id,
          commonId: expected.fact.commonId ?? null,
        },
      };
    }
    if (expected.fact)
      data.bank = markFactUsed(data.bank, expected.fact.id, {
        value:
          expected.fact.kind === "preference"
            ? selectPreference(expected.fact, app).value
            : expected.fact.value,
        org: app.org,
        type: app.type,
        at: now(),
      });
  }
  async function waitAt(app, driver, reason, errors = []) {
    if (app.state === "filling") move(app, "waiting_answers", { reason });
    app.errors = errors;
    logStep(app, "wait", { layer: "person", outcome: reason });
    // The window stays out of sight: the checklist says what to do and opens it only when
    // the person chooses to work in it. A verification is done nowhere else, so it shows.
    if (reason === "verification") await show(driver);
  }
  // --- The model layer: asked only for what the rules could not settle (spec 2.1) ---------
  // Set when the model could not be reached during this run, so it is not asked again.
  let modelDown = false;
  let lateAnswers = 0;
  const modelIdentity = async () => (chooser ? await chooser.identity() : null);
  const placeOf = (page) => {
    if (page.platform) return page.platform;
    try {
      return new URL(page.url).hostname;
    } catch {
      return "";
    }
  };
  const sameChoice = (a, b) =>
    a.kind === b.kind &&
    a.fieldKey === b.fieldKey &&
    a.signature === b.signature &&
    (a.valueHash ?? null) === (b.valueHash ?? null);
  // A decision about one field: the answer-bank item it asks for, or the option a saved
  // answer stands for. Answer-bank ids and option words only, never the saved value itself.
  function keepChoice(app, entry) {
    app.choices = [...(app.choices ?? []).filter((c) => !sameChoice(c, entry)), entry].slice(-200);
  }
  const choiceFor = (app, entry) => (app.choices ?? []).find((c) => sameChoice(c, entry));
  // Settled already: a positive answer, or this same model's "cannot decide". A model that
  // could not be reached is asked again on the next run.
  const settled = (prior, identity) =>
    Boolean(prior) &&
    (Boolean(prior.commonId || prior.option || prior.code === "user_only") ||
      (prior.model === identity && prior.code !== "model_unavailable"));
  async function askModel(app, kind, question) {
    if (!chooser) return { ok: false, code: "no_model" };
    if (modelDown) return { ok: false, code: "model_unavailable" };
    at(`choose_${kind}`);
    const answer = await chooser[kind](question);
    // Unreachable at once, or a second answer that did not come in time: the rest of this
    // application is not held up asking it (a first late answer can be a model still loading).
    if (answer.code === "model_unavailable" && (!answer.late || ++lateAnswers >= 2))
      modelDown = true;
    logStep(app, `choose_${kind}`, {
      layer: "model",
      outcome: answer.ok ? (answer.code === "user_only" ? "user_only" : "chosen") : answer.code,
    });
    return answer;
  }
  // Before a page is filled: each field the rules do not know, and each saved answer with no
  // option of exactly its words, becomes one multiple-choice question. Remembered decisions
  // (confirmed on a page before) are used first.
  async function consultModel(app, page, { ask = true } = {}) {
    let asked = 0;
    const identity = await modelIdentity();
    for (const field of app.fields ?? []) {
      if (stopped() || asked >= maxChoicesPerPage) return;
      if (field.type === "file" || field.windowOnly || needsWindow(app, field, page)) continue;
      const signature = resolutionSignature(field);
      const result = expectedFor(app, field, page);
      if (
        result.status === "ask" &&
        result.reason === "no_match" &&
        !commonQuestion(field.question, field)
      ) {
        const key = { kind: "field", fieldKey: field.key, signature };
        if (settled(choiceFor(app, key), identity)) continue;
        const remembered = recallChoice(data.choiceMemory, {
          kind: "field",
          place: placeOf(page),
          step: page.step,
          question: field.question,
          type: field.type,
        });
        if (remembered && fieldAllowed(remembered, field) === remembered) {
          keepChoice(app, { ...key, commonId: remembered, layer: "memory", at: now() });
          logStep(app, "choose_field", { layer: "model", outcome: "remembered" });
          continue;
        }
        if (!ask) continue;
        if (chooser && !modelDown) asked++;
        const answer = await askModel(app, "field", field);
        keepChoice(app, {
          ...key,
          commonId: answer.ok && answer.item !== "user_only" ? answer.item : null,
          code: answer.ok ? (answer.code ?? "chosen") : answer.code,
          model: identity,
          layer: "model",
          at: now(),
        });
        continue;
      }
      if (
        result.status === "confirm" &&
        result.reason === "option_missing" &&
        typeof result.optionValue === "string" &&
        field.options?.length
      ) {
        const key = {
          kind: "option",
          fieldKey: field.key,
          signature,
          valueHash: valueHash(result.optionValue),
        };
        if (settled(choiceFor(app, key), identity)) continue;
        if (!ask) continue;
        if (chooser && !modelDown) asked++;
        const answer = await askModel(app, "option", {
          value: result.optionValue,
          options: field.options,
        });
        keepChoice(app, {
          ...key,
          option: answer.ok ? answer.option : null,
          code: answer.ok ? "chosen" : answer.code,
          model: identity,
          layer: "model",
          at: now(),
        });
      }
    }
  }
  // Before a page is filled: a question the rules and the batch-1 choices left open, worded
  // exactly as a type the person confirmed a template for (a catalog wording, or a wording the
  // person confirmed for that type on a card), is answered from the template, fitted to this
  // form: the text itself, or exactly one of the page's options meaning the same (checked in
  // code). Only the rules identify here: a type the model guessed is shown on a card with the
  // template as its draft, and the person's "用这个" teaches the rules that wording. The choice
  // keeps the type id and option words only; the template's text stays in the person's types.
  async function applyTemplates(app, page) {
    if (!pendingDrafts || !types.templates.length) return;
    let asked = 0;
    for (const field of app.fields ?? []) {
      if (stopped() || asked >= maxChoicesPerPage) return;
      if (field.type === "file" || field.windowOnly || needsWindow(app, field, page)) continue;
      // A referee's details, one record among several, a repeated copy or a question about
      // this company: an answer for here only, never a template's.
      if (oneOffField(field, [app.org])) continue;
      const signature = resolutionSignature(field);
      const result = expectedFor(app, field, page);
      if (result.status !== "ask" || result.reason !== "no_match") continue;
      const typeId = identifyByRules(field, { types });
      if (!typeId || ["user_only", "essay"].includes(typeId)) continue;
      const use = templateUse(types, typeId, field, { by: "rules", ...templateContext(app) });
      if (!use) continue;
      const form = typeInfo(typeId, { types })?.form;
      let fitted = fitWithoutModel(field, use.answer, form);
      if (!fitted) {
        if (modelDown) continue;
        asked++;
        at("fit_template");
        fitted = await drafter.fit({ field, answer: use.answer, form });
        if (fitted.code === "model_unavailable") modelDown = true;
      }
      if (!fitted.ok) continue;
      keepChoice(app, {
        kind: "template",
        fieldKey: field.key,
        signature,
        typeId,
        answerHash: valueHash(use.answer),
        option: fitted.option ?? null,
        layer: fitted.by === "model" ? "model" : "rules",
        at: now(),
      });
      logStep(app, "apply_template", {
        layer: fitted.by === "model" ? "model" : "rules",
        outcome: "template",
      });
    }
  }
  // Form memory (form-memory.js): after a page was read back in full, what each field was
  // filled from (saved-answer ids, "typed in the window"), never a value.
  async function rememberForm(app, page) {
    if (!memoryStore.isOpen || !app.siteKey) return;
    const filled = [];
    for (const field of app.fields ?? []) {
      if (field.type === "file") continue;
      const signature = resolutionSignature(field);
      const answer = app.answers.find((a) => a.fieldKey === field.key && a.signature === signature);
      const ref = app.memoryRefs?.[`${field.key}\u0000${signature}`];
      if (answer && ref) filled.push({ field, source: "memory", ...ref });
      else if (answer?.source === "person") filled.push({ field, source: "person" });
      else if (
        (app.windowAnswers ?? []).some((w) => w.fieldKey === field.key && w.signature === signature)
      )
        filled.push({ field, source: "window" });
    }
    if (!filled.length) return;
    const content = formMemoryFrom({ siteKey: app.siteKey, page, filled, at: now() });
    const id = formMemoryId(app.siteKey, content.formKey);
    const prior = memoryStore.get(id)?.content;
    const counted = prior?.lastApplicationId === app.id;
    try {
      await memoryStore.put(
        {
          id,
          type: "procedure",
          subtype: "form_memory",
          content: {
            ...content,
            applications: (prior?.applications ?? 0) + (counted ? 0 : 1),
            lastApplicationId: app.id,
          },
          scope: { site: app.siteKey },
          source: { kind: "program", applicationId: app.id },
        },
        { by: "program" },
      );
    } catch {
      // Form memory is a help, never a reason to stop filling.
    }
  }
  // The same form filled before on this site: its plan (sources only) is kept on the
  // application for the preview. Once the person confirmed that very plan, a field the rules
  // do not know is filled from the saved answer it was filled from then, and read back.
  async function applyFormMemory(app, page) {
    if (!memoryStore.isOpen || !app.siteKey) return;
    const record = memoryStore.get(formMemoryId(app.siteKey, formKeyOf(page)));
    const plan = planFromMemory(record?.content, page);
    if (!plan.usable || record.content.lastApplicationId === app.id) return;
    app.formPlan = { formKey: plan.formKey, digest: plan.digest, fields: plan.fields };
    if (!prefillAllowed(plan, app.formPreviewConfirmed?.[plan.formKey])) return;
    for (const entry of plan.fields) {
      if (entry.source !== "memory" || !entry.commonId) continue;
      const field = (app.fields ?? []).find((f) => f.key === entry.fieldKey);
      if (!field) continue;
      const result = expectedFor(app, field, page);
      if (result.status !== "ask" || result.reason !== "no_match") continue;
      keepChoice(app, {
        kind: "field",
        fieldKey: field.key,
        signature: resolutionSignature(field),
        commonId: entry.commonId,
        layer: "memory",
        at: now(),
      });
      logStep(app, "choose_field", { layer: "rules", outcome: "remembered" });
    }
  }
  // --- The agent (agent/session.js): it drives each page with its tools (agent/tools.js) --
  // Set when no model could run the agent in this run; the batch-1 layer takes over.
  let agentDown = false;
  // Whether the agent is on for this application's turn (agent.enabled, read per turn).
  let agentActive = false;
  // What the agent suggested for a field (text and the ids it stands on), shown on the card
  // until the person answers. In memory only: never saved, logged or written into a page.
  const proposals = new Map();
  const proposalKey = (app, field) =>
    `${app.id}\u0000${field.key}\u0000${resolutionSignature(field)}`;
  const AGENT_STOPS = new Set(["budget_limit", "wallet_paused", "no_progress"]);
  async function agentEnabled() {
    if (!agent?.models) return false;
    if (typeof agent.enabled !== "function") return true;
    try {
      return (await agent.enabled()) === true;
    } catch {
      return false;
    }
  }
  const agentLimits = async () => {
    try {
      return (await agent?.limits?.()) ?? APPLICATION_LIMITS;
    } catch {
      return APPLICATION_LIMITS;
    }
  };
  // The person's own contact values, cut out of anything sent to a plan model.
  const contactValues = () =>
    data.bank.facts
      .filter((f) =>
        ["email", "phone", "address", "address_line2", "postal_code"].includes(f.commonId),
      )
      .map((f) => String(f.value ?? ""))
      .filter(Boolean);
  const PERSON_WORDS = {
    declaration: "a declaration",
    consent: "a consent",
    voluntary: "a voluntary or sensitive disclosure",
  };
  // Whose question a field is, as the program recognises it: the person's (declarations,
  // consents however worded, voluntary and sensitive questions), or null. The agent should
  // judge and leave these itself; this is the tools' backstop.
  function personOnly(app, field, page) {
    const line = personLine(field);
    if (line) return line.words;
    const result = expectedFor(app, field, page);
    if (result.status === "user_only")
      return PERSON_WORDS[result.reason] ?? "the person's own question";
    const kind = classifyQuestion(field);
    if (PERSON_WORDS[kind]) return PERSON_WORDS[kind];
    if (field.type === "consent") return PERSON_WORDS.consent;
    if (
      identifyByRules(field, { types }) === "user_only" ||
      fieldAllowed("none", field) === "user_only"
    )
      return "a declaration, consent or personal question";
    if (sensitiveQuestion(field.question))
      return "a sensitive question (criminal record, conflicts of interest, relatives at the company)";
    return null;
  }
  // The resume and the job description as the agent's tools show them, by short ids.
  function agentResume(query = "") {
    if (!memoryStore.isOpen) return [];
    const asked = lexicalWords(query);
    return memoryStore
      .resumeChunks({ resumeSha256: data.resume?.sha256 })
      .filter((r) => r.content?.kind !== "contact")
      .map((r, order) => {
        let score = 0;
        for (const w of lexicalWords(`${r.content.heading ?? ""} ${r.content.text ?? ""}`))
          if (asked.has(w)) score++;
        return { r, order, score };
      })
      .filter((x) => !query || x.score > 0)
      .sort((a, b) => b.score - a.score || a.order - b.order)
      .slice(0, query ? 6 : 20)
      .map(({ r }) => ({
        id: `r_${r.content.index ?? r.order}`,
        line: `r_${r.content.index ?? r.order} · ${r.content.heading || r.content.kind || "section"} · ${String(
          r.content.text ?? "",
        )
          .replace(/\s+/gu, " ")
          .slice(0, 600)}`,
      }));
  }
  async function agentJob(app) {
    const context = jobContextCache.get(app.id) ?? (await jobContextFor(app));
    return (context?.sections ?? []).slice(0, 8).map((s, i) => ({
      id: `j_${i + 1}`,
      line: `j_${i + 1} · ${s.kind} · ${String(s.text).slice(0, 600)}`,
    }));
  }
  function agentTemplates(app) {
    return (types.templates ?? [])
      .filter(
        (t) =>
          typeof t?.answer === "string" &&
          (!t.market || t.market === app.market) &&
          (!t.jobType || t.jobType === app.type),
      )
      .map((t) => ({ typeId: t.typeId, answer: t.answer }));
  }
  // What the tools need from the runner for one page (agent/tools.js createPageTools).
  function agentContext(app, driver, page, { entry = null, tier = "floor" } = {}) {
    return {
      app,
      tier,
      entry: entry ? entry.map((c) => ({ text: c.text })) : null,
      today: String(now()).slice(0, 10),
      observe: async () => {
        // The page as it is now: what the agent wrote is read back with the rest.
        if (!entry) {
          const fresh = withMenus(app, await driver.read());
          fresh.route = app.pageRoute ?? "entry";
          if (normalizeQuestion(fresh.step) === normalizeQuestion(page.step)) {
            Object.assign(page, fresh);
            locators.set(app.id, new Map(page.fields.map((f) => [f.key, f.locator])));
            // Controls that were there keep their identity; a box a choice revealed is new.
            app.fields = fieldsForPage(app, page, app.fields ?? []);
          }
        }
        // A page with no form: read as it is now, with every control on it, each named by what
        // it looks like (a way in, one that sends at once, one in a dialog).
        if (entry) {
          const fresh = await driver.read();
          Object.assign(page, fresh);
          const board = boardPage(page.url);
          const controls = ((await driver.controls?.()) ?? []).slice(0, 40);
          const place = String(page.url ?? "").replace(/[?#].*$/u, "");
          const tried = new Set(
            (app.sendingControls ?? []).filter((c) => c.place === place).map((c) => c.text),
          );
          return {
            url: page.url,
            // "sends": never pressed (the clearest one-click words, or tried here and it sent);
            // "maybe": words that often send (a hint; a press of it is held like any other).
            buttons: controls.map((c, i) => ({
              no: i + 1,
              text: c.text,
              kind:
                directSendCaption(c.text, { board }) || tried.has(c.text)
                  ? "sends"
                  : neverPress(c.text, { board })
                    ? "maybe"
                    : entryAllowed(c.text, { board })
                      ? "entry"
                      : c.inDialog
                        ? "dialog"
                        : "control",
            })),
            adds: [],
            errors: page.errors ?? [],
            text: String(page.jobText || page.mainText || "").slice(0, 900),
            dialog: controls.some((c) => c.inDialog),
            sites: app.route ?? [],
            // What controls did on this site before: a hint only (another job may differ).
            hints: (data.entryHints?.[hostOf(page.url)] ?? []).slice(-6),
          };
        }
        return {
          url: page.url,
          buttons: entry
            ? entry.map((c, i) => ({ no: i + 1, text: c.text, kind: "control" }))
            : (page.navigation?.next?.buttons ?? []).map((b, i) => ({
                no: i + 1,
                text: b.text,
                kind: "next",
              })),
          adds: entry
            ? []
            : (page.adds ?? []).map((a, i) => ({ no: i + 1, text: a.text, section: a.section })),
          errors: page.errors ?? [],
        };
      },
      expectedFor: (field) => expectedFor(app, field, page),
      personOnly: (field) => personOnly(app, field, page),
      needsWindow: (field) => needsWindow(app, field, page),
      write: async (field, value) => {
        const written = await writeField(
          app,
          driver,
          page,
          field,
          { status: "fill", value },
          { agent: true },
        );
        if (written.code === "ok") wrote(app, field, value);
        return {
          code: ["ok", "window", "not_kept"].includes(written.code) ? written.code : "failed",
          ...(written.offered ? { offered: written.offered } : {}),
          ...(written.site !== undefined ? { site: written.site } : {}),
        };
      },
      // The page's fields as last read (for a phone box next to its code control).
      pageFields: () => page.fields ?? [],
      // One more block in a repeating section, with the page's own Add control (A# from
      // observe). The page is read again by the caller.
      addEntry: async (no) => {
        const add = (page.adds ?? [])[Number(no) - 1];
        if (!add || typeof driver.addEntry !== "function") return { code: "not_found" };
        if (stopped()) return { code: "stopped" };
        at("add_entry");
        const result = await driver.addEntry(add.text, add.locator?.target ?? null);
        logStep(app, "add_entry", { layer: tier, outcome: result?.ok ? "added" : "refused" });
        return result?.ok
          ? { code: "ok" }
          : { code: result?.reason === "page_changed" ? "page_changed" : "refused" };
      },
      bank: () => data.bank,
      templates: () => agentTemplates(app),
      resume: async (query) => agentResume(query),
      job: () => agentJob(app),
      propose: (field, { text, refs }) =>
        proposals.set(proposalKey(app, field), { text, refs, tier, at: now() }),
      // Only the one forward button the rules recognise; the rules then press it.
      forward: async (text) => {
        const next = page.navigation?.next;
        const ok =
          next?.buttons?.length === 1 &&
          !next.ambiguous &&
          !next.buttons[0].disabled &&
          next.buttons[0].text === text;
        return { code: ok ? "ok" : "not_forward" };
      },
      // A control the GET-link policy allows, opened by loading its link (never clicked). The
      // result says what really happened, so the agent is told the true reason.
      // The clearest one-click words are never tried at all (a send by loading an address looks
      // like any page to the window); any other control is tried with its sends held.
      openEntry: async (text) => {
        if (!entry || directSendCaption(text, { board: boardPage(page.url) }))
          return { code: "not_entry", why: "it sends at once; the person decides on it" };
        // A link is loaded, which no hold can stop: one that reads as sending, withdrawing,
        // cancelling or signing out is not followed.
        if (neverPress(text, { board: boardPage(page.url) }) || appliedList(text))
          return {
            code: "not_entry",
            why: "it is a link that reads as sending, confirming, withdrawing or signing out; a link cannot be held, so the program does not follow it",
          };
        const place = placeOf(page);
        const step = page.step;
        const result = await entryMove(app, driver, () => driver.click("control", text), {
          text,
          how: "link",
        });
        if (result.code === "advanced")
          data.choiceMemory = rememberChoice(
            data.choiceMemory,
            { kind: "entry", place, step, answer: text },
            now(),
          );
        return result;
      },
      // The rules' way in, for the agent to take or not: a single Apply / Apply manually /
      // Autofill with resume, or the control chosen on this place before.
      suggestEntry: async () => ruleEntry(page),
      pressControl: async (text) => {
        if (!entry || directSendCaption(text, { board: boardPage(page.url) }))
          return { code: "refused", why: "it sends at once; the person decides on it" };
        const place = placeOf(page);
        const step = page.step;
        const autofill = ruleEntryOf(page)?.kind === "resume" && ruleEntryOf(page)?.text === text;
        const result = await entryMove(app, driver, () => driver.click("press", text), { text });
        if (result.code === "advanced" && autofill) app.autofilled = true;
        if (result.code === "advanced")
          data.choiceMemory = rememberChoice(
            data.choiceMemory,
            { kind: "entry", place, step, answer: text },
            now(),
          );
        return result;
      },
      goBack: async () =>
        typeof driver.back === "function"
          ? entryMove(app, driver, () => driver.back())
          : { code: "refused", why: "this window cannot go back" },
      closeDialog: async () =>
        typeof driver.closeDialog === "function"
          ? entryMove(app, driver, () => driver.closeDialog())
          : { code: "refused", why: "this window cannot close dialogs" },
      waitPage: async () => {
        await driver.wait?.();
        return { code: "moved" };
      },
      step: () => null,
      log: (tool, code) => logStep(app, tool, { kind: "tool", layer: tier, outcome: code }),
    };
  }
  // What happened after an entry link was followed and the form did not come up, in words.
  function entryOutcome(app) {
    const words = {
      needs_adapter:
        "the link opened, and the next page is on an application system this program cannot fill; the person applies there themselves (自己去投).",
      direct_submit_entry:
        "it sends a stored profile at once, so the program did not follow it; the person decides.",
      entry_needs_person:
        "it is not a link the program may follow (a button that runs the site's own script, or a link to another site); the person opens it.",
      no_progress: "the link led back to the same page; the person opens the application.",
      login_required: "the next page asks the person to sign in first; they are asked to.",
      verification: "the next page asks for a verification only the person can do.",
      closed: "the next page says the job is closed.",
    };
    // A sign-in found while filling keeps the state and queues the sign-in.
    if (app.loginPending && !words[app.reason]) return words.login_required;
    return (
      words[app.reason] ??
      `the application now waits (${app.state}${app.reason ? `: ${app.reason}` : ""}).`
    );
  }
  async function agentTiers() {
    try {
      return (await agent?.tiers?.()) ?? null;
    } catch {
      return null;
    }
  }
  // Runs the agent on a page. "none" (nothing open: no model at all), "again" (it wrote
  // something: read the page again), "go" (the rules go on), "advanced" (an entry opened the
  // form), "stop" (stopped here), "unavailable" (no model could run it).
  async function agentPass(app, driver, page, { entry = null } = {}) {
    if (!entry && !agentWorkLeft(app, page)) return "none";
    const limits = await agentLimits();
    const tiers = await agentTiers();
    const before = JSON.stringify([app.agentFills ?? [], app.agentWork ?? null]);
    let outcome;
    try {
      outcome = await runAgentOnPage({
        app,
        // An entry page is told apart by its address too: each page on the way gets its own turns.
        pageKey: `${pageKey(page)}${entry ? `:entry:${String(page.url ?? "").replace(/[?#].*$/u, "")}` : ""}`,
        models: agent.models,
        limits,
        tiers,
        entry: Boolean(entry),
        // fill_section (a helper session per repeating section): off unless switched on.
        sections: agent?.sectionHelper === true,
        now: () => Date.parse(now()),
        privateValues: contactValues(),
        tools: (tier) => agentContext(app, driver, page, { entry, tier }),
      });
    } catch (error) {
      // Something in the agent itself failed: the rules and the person go on as before.
      outcome = { status: "unavailable", error: error?.code ?? null };
    }
    if (outcome.status === "unavailable") {
      agentDown = true;
      // The real reason, in plain words, for the checklist and the paused card.
      app.agentError = agentErrorText(outcome.error);
      return "unavailable";
    }
    delete app.agentError;
    if (outcome.status === "stopped") {
      await agentStop(app, outcome.reason);
      return "stop";
    }
    if (outcome.status === "handled" || stopped()) return "stop";
    if (outcome.status === "entry") return "advanced";
    // What the agent passed over on this page is the person's now; it is not offered again.
    if (!entry) {
      const work = (app.agentWork ??= { left: [], proposed: [], done: [] });
      if ((page.adds ?? []).length && !(work.adds ??= []).includes(addsKey(page)))
        work.adds.push(addsKey(page));
      for (const field of app.fields ?? []) {
        const key = `${field.key}\u0000${resolutionSignature(field)}`;
        if (work.done.includes(key) || field.type === "file") continue;
        if (expectedFor(app, field, page).status === "fill" || personOnly(app, field, page))
          continue;
        work.done.push(key);
        if (!work.left.includes(key)) work.left.push(key);
      }
    }
    const changed = before !== JSON.stringify([app.agentFills ?? [], app.agentWork ?? null]);
    return changed ? "again" : "go";
  }
  // Whether the page has a field the agent has not handled yet: open (the rules did not fill
  // it), not the person's, not a file, not left, proposed or written by the agent here.
  // A page's Add controls (another job, school, language) are the agent's work once per step,
  // before the rules press the page's forward button: the rules never add blocks themselves.
  const addsKey = (page) =>
    JSON.stringify([
      normalizeQuestion(page.step),
      (page.adds ?? []).map((a) => normalizeQuestion(a.section || a.text)),
    ]);
  function agentWorkLeft(app, page) {
    if ((page.adds ?? []).length && !(app.agentWork?.adds ?? []).includes(addsKey(page)))
      return true;
    const done = new Set(app.agentWork?.done ?? []);
    return (app.fields ?? []).some((field) => {
      if (field.type === "file" || field.windowOnly || needsWindow(app, field, page)) return false;
      if (done.has(`${field.key}\u0000${resolutionSignature(field)}`)) return false;
      const result = expectedFor(app, field, page);
      if (result.status === "fill") return false;
      return !personOnly(app, field, page);
    });
  }
  // The agent stopped (a backstop cap, a wallet at its line): the application waits with its
  // progress kept and a fixed reason; the card says what the person can do.
  async function agentStop(app, reason) {
    const wait = waitReasonFor(reason);
    if (app.state === "filling") move(app, "waiting_answers", { reason: wait });
    app.errors = [];
    logStep(app, "agent_stop", { layer: "rules", outcome: wait });
  }
  // Agent-written text (write_text, its own choices) waiting for the person's OK in the
  // review list. Until then the application cannot be approved, and the text is not in the
  // library.
  const agentPending = (app) =>
    (app.agentFills ?? []).some((f) => f.how !== "library" && !f.approved);
  // The person approved (or corrected) a text the agent wrote: it enters the library as this
  // company's answer to that question.
  async function approveAgentText(id, row, value, edited) {
    await serial(async () => {
      const app = find(id);
      const entry = (app.agentFills ?? []).find(
        (f) => rowKey(f.fieldKey, f.signature) === row.key && f.how !== "library",
      );
      if (!entry) throw new RangeError("Stale pending item / 待办已更新");
      const field = knownFields(app).find(
        (f) => f.key === entry.fieldKey && resolutionSignature(f) === entry.signature,
      ) ?? { key: entry.fieldKey, question: entry.question, type: row.fieldType };
      entry.approved = true;
      entry.approvedAt = now();
      if (edited) entry.value = clone(value);
      if (app.org)
        data.bank = putReference(data.bank, {
          org: app.org,
          text: entry.question,
          kind: classifyQuestion(field),
          field,
          value: clone(value),
          at: now(),
          applicationId: app.id,
        });
      bankBy = "person";
      await save();
    });
  }
  // A row the site or the window decides (HAND_KINDS), answered in the list:
  //   readback "site": the site's own form of the value is this application's answer
  //   readback / validation "edit", validation "use": the value is written again and, for a
  //     site error, Next is pressed once more
  //   window "done": a field the program cannot read, filled in the window
  async function decideHand(id, row, decision) {
    await serial(async () => {
      const app = find(id);
      const item = (app.handItems ?? []).find((i) => i.key === row.key);
      if (!item || app.state !== "waiting_answers")
        throw new RangeError("Stale pending item / 待办已更新");
      if (decision.action === "done") {
        if (item.unreadKey)
          app.seenUnreadable = [...new Set([...(app.seenUnreadable ?? []), item.unreadKey])];
        tick(app, item, null);
      } else {
        const value =
          decision.action === "edit"
            ? decision.value
            : item.kind === "readback"
              ? item.site
              : item.fix;
        if (value === undefined || !item.fieldKey)
          throw new TypeError("This one needs your answer / 这一项需要你来答");
        app.resolved = [
          ...(app.resolved ?? []).filter(
            (r) =>
              !(
                r.applicationId === app.id &&
                r.fieldKey === item.fieldKey &&
                r.signature === item.signature
              ),
          ),
          { applicationId: app.id, fieldKey: item.fieldKey, signature: item.signature, value },
        ];
        app.windowFields = (app.windowFields ?? []).filter(
          (w) => !(w.fieldKey === item.fieldKey && w.signature === item.signature),
        );
        app.windowAnswers = (app.windowAnswers ?? []).filter(
          (w) => !(w.fieldKey === item.fieldKey && w.signature === item.signature),
        );
        if (item.kind === "validation")
          app.retryNext = normalizeQuestion(app.currentPage?.step ?? "");
        // The site's form of a saved answer: that saved answer was used here.
        if (item.kind === "readback" && item.factId) {
          const fact = data.bank.facts.find((f) => f.id === item.factId);
          try {
            if (fact && fact.kind !== "preference")
              data.bank = markFactUsed(data.bank, fact.id, {
                value: fact.value,
                org: app.org,
                type: app.type,
                at: now(),
              });
          } catch {
            // Only the library's "last used" line; the answer stands without it.
          }
        }
        tick(app, item, clone(value), { inWindow: false });
      }
      if (!openHand(app).length) {
        delete app.manualTask;
        app.errors = [];
        stopWatch(app.id);
        move(app, "filling");
      }
      await save();
    });
  }
  // 留空: an optional field the person leaves empty, for this application only; nothing is
  // kept in the library. A required field is never left empty this way.
  async function skipField(id, row) {
    await serial(async () => {
      const app = find(id);
      const item = (app.handItems ?? []).find((i) => i.key === row.key) ?? null;
      const field = item
        ? knownFields(app).find(
            (f) => f.key === item.fieldKey && resolutionSignature(f) === item.signature,
          )
        : knownFields(app).find((f) => rowKey(f.key, resolutionSignature(f)) === row.key);
      if (!field || field.required === true)
        throw new TypeError("A required field cannot be left empty / 必填项不能留空");
      const signature = resolutionSignature(field);
      const same = (r) => r.fieldKey === field.key && r.signature === signature;
      app.resolved = [
        ...(app.resolved ?? []).filter((r) => !(r.applicationId === app.id && same(r))),
        {
          applicationId: app.id,
          fieldKey: field.key,
          signature,
          value: emptyFor(field),
          skipped: true,
        },
      ];
      app.windowFields = (app.windowFields ?? []).filter((w) => !same(w));
      app.windowAnswers = (app.windowAnswers ?? []).filter((w) => !same(w));
      if (item) tick(app, item, null, { inWindow: false });
      if (app.state === "waiting_answers" && !selfOpen(app) && !openHand(app).length) {
        delete app.manualTask;
        app.errors = [];
        stopWatch(app.id);
        move(app, "filling");
      }
      await save();
    });
  }
  // Ticks the agent set, seen by the person ("用这个" on the row): no longer asked about.
  async function seenTicks(id, row) {
    await serial(async () => {
      const app = find(id);
      for (const entry of app.agentFills ?? [])
        if (rowKey(entry.fieldKey, entry.signature) === row.key) entry.seen = true;
      await save();
    });
  }
  // Decision 2: an answer given in the checklist for the first time is offered (yellow) next
  // time, never filled by itself, even where its kind of question (a country, a start date)
  // lets a fact the person set up in the library fill silently. Saved facts keep their reuse.
  // before: the fact ids the library held before the checklist was confirmed.
  function offerOnly(before) {
    return serial(async () => {
      const fresh = (data.bank.facts ?? []).filter(
        (f) => !before.has(f.id) && f.source === "user" && (f.reuse ?? "never") !== "never",
      );
      if (!fresh.length) return;
      data.bank = {
        ...data.bank,
        facts: data.bank.facts.map((f) => (fresh.includes(f) ? { ...f, reuse: "never" } : f)),
      };
      bankBy = "person";
      await save();
    });
  }
  // An answer the person gave, kept as the row said (decision 2): "library" in the answer
  // library, offered (yellow) next time and never filled by itself; "sensitive" is kept with the
  // card's own reference (red each time); nothing else is kept. { library: true } updates the
  // saved fact a filled row came from.
  async function keepAnswer(id, row, value, { library = false } = {}) {
    if (value === undefined || value === null || value === "") return;
    await serial(async () => {
      const app = find(id);
      const field = knownFields(app).find(
        (f) => rowKey(f.key, resolutionSignature(f)) === row.key,
      ) ?? {
        question: row.question,
        type: row.fieldType,
      };
      if (!library && saveKind(field, app.org) !== "library") return;
      const known = commonQuestion(field.question ?? "", field);
      const common = known?.common ?? null;
      const valueType =
        typeof value === "boolean"
          ? "boolean"
          : Array.isArray(value)
            ? "list"
            : common?.valueType && !["money", "boolean", "list"].includes(common.valueType)
              ? common.valueType
              : "text";
      const prior = (data.bank.facts ?? []).find(
        (f) =>
          f.scope === "global" &&
          f.valueType === valueType &&
          ((common && f.commonId === common.id) ||
            (f.phrasings ?? []).some((p) => p.normalized === normalizeQuestion(field.question))),
      );
      // A new answer only offers itself next time (yellow, decision 2), whatever its kind of
      // question: a start date or a country typed once is not yet a fact to fill silently.
      // A saved fact the person changed keeps the reuse it had.
      const reuse = "never";
      try {
        data.bank = putFact(
          data.bank,
          {
            id:
              prior?.id ??
              `answer:${createHash("sha256")
                .update(
                  JSON.stringify([common?.id ?? normalizeQuestion(field.question), valueType]),
                )
                .digest("hex")
                .slice(0, 16)}`,
            kind: prior?.kind ?? (common?.kind && common.kind !== "ask" ? common.kind : "fact"),
            valueType,
            value: clone(value),
            ...(common ? { commonId: common.id } : {}),
            scope: "global",
            reuse: prior?.reuse ?? reuse,
            phrasings: [{ text: field.question, confirmed: true }],
            source: "user",
          },
          { at: now(), lastUsed: { org: normalizeOrg(app.org ?? "") } },
        );
        bankBy = "person";
        await save();
      } catch {
        // A value the library cannot hold in this form stays this application's answer.
      }
    });
  }
  // The confirmed resume in chunks, in the background (the rules at once; the local model only
  // when the rules' split fails the fixed check). Written to the memory store.
  const chunks = createSerial();
  function chunkConfirmedResume(workspace) {
    if (!resumeChunker || !memoryStore.isOpen || !data.resume) return;
    const resume = clone(data.resume);
    void chunks(async () => {
      const result = await resumeChunker({ workspace, resume });
      if (!Array.isArray(result?.chunks)) return;
      await memoryStore.setResumeChunks({
        resumeSha256: resume.sha256,
        chunks: result.chunks,
        layoutUncertain: Boolean(result.layoutUncertain),
        method: result.method ?? null,
      });
    }).catch(() => {});
  }
  // What a template is checked against for one application: its market and kind of job, and
  // the person's confirmed facts today.
  function templateContext(app) {
    return { market: app.market ?? null, jobType: app.type ?? null, bank: data.bank, now: now() };
  }
  // The person's answer on a drafted card as their template for the type: the draft's own
  // form-free answer when they took it as it is, else what they gave (one short line). A
  // type the model proposed is confirmed first, in the person's words when they corrected
  // what it asks; a catalog type the model identified learns this wording, so the rules know
  // it next time. Never for a one-off field, and a market or job-type answer only for the one
  // market or kind of job of the applications it answers. `bank` is the answer bank after
  // this answer. Returns the type id, or null when no template could be kept; the answer
  // itself stands either way.
  async function keepTemplate(item, answer, bank) {
    const draft = item.draft;
    if (!draft?.template || draft.against) return null;
    const members = (item.members ?? []).filter(
      (m) =>
        !Array.isArray(answer.applicationIds) || answer.applicationIds.includes(m.applicationId),
    );
    if (
      !members.length ||
      oneOffField(
        item.field,
        members.map((m) => m.org),
      )
    )
      return null;
    const text = templateAnswer(answer.value, draft);
    if (!text) return null;
    const only = (values) => {
      const unique = [...new Set(values.map((v) => v ?? null))];
      return unique.length === 1 ? unique[0] : null;
    };
    const market = only(members.map((m) => find(m.applicationId)?.market ?? m.market));
    const jobType = only(members.map((m) => find(m.applicationId)?.type ?? m.type));
    let typeId = draft.typeId;
    try {
      if (typeId === "new") {
        const about = typeof answer.about === "string" ? answer.about.trim() : "";
        const shown = draft.proposal?.aboutZh || draft.proposal?.about;
        const proposal =
          about && about !== shown ? { ...draft.proposal, about, aboutZh: about } : draft.proposal;
        typeId = (
          await typeStore.confirmType(proposal, { at: now(), question: item.field.question })
        ).type.id;
      } else if (String(typeId).startsWith("custom:"))
        await typeStore.addPhrasing(typeId, item.field.question);
      else if (!draft.byRules)
        await typeStore.addWording(typeId, item.field.question, { at: now() });
      const same = text === draft.answer;
      types = migrateQuestionTypes(
        await typeStore.confirmTemplate({
          typeId,
          answer: text,
          evidence: same ? draft.evidence : "",
          basis: same ? (draft.basis ?? []) : [],
          market,
          jobType,
          bank,
          now: now(),
          at: now(),
        }),
      );
    } catch {
      types = await typeStore.load().catch(() => types);
      return null;
    }
    return typeId;
  }
  // A field the rules and the model could not settle: a question nobody knows, or a saved
  // answer with no option of the same meaning. Null when it is settled or simply the person's.
  function undecided(app, field, page) {
    const signature = resolutionSignature(field);
    const result = expectedFor(app, field, page);
    if (result.status === "fill") return null;
    // The agent had this field and left it: the person's question, not one for a model.
    if (app.agentWork?.done?.includes(`${field.key}\u0000${signature}`)) return null;
    const own = (app.choices ?? []).filter(
      (c) => c.fieldKey === field.key && c.signature === signature,
    );
    const fieldChoice = own.find((c) => c.kind === "field");
    if (result.reason === "no_match" && fieldChoice && !fieldChoice.commonId)
      return fieldChoice.code === "user_only" ? null : { kind: "field", code: fieldChoice.code };
    if (result.reason === "option_missing" && typeof result.optionValue === "string") {
      const pick = own.find(
        (c) => c.kind === "option" && c.valueHash === valueHash(result.optionValue),
      );
      if (pick && !pick.option) return { kind: "option", code: pick.code };
    }
    return null;
  }
  const PARK_OUTCOMES = {
    entry: "entry_not_found",
    fields: "field_unknown",
    option: "option_unmatched",
    no_progress: "no_progress",
    no_forward: "forward_not_found",
  };
  // Stuck (spec 2.1): the application stays on this page, its window hidden and kept, with
  // the reason and a list of the questions that could not be settled (questions only, never
  // a value). It goes on by itself when the model changes, or when the person acts on it.
  async function park(app, kind, { questions = [], modelState } = {}) {
    if (app.state === "filling") move(app, "waiting_answers", { reason: "needs_stronger_model" });
    if (app.state !== "waiting_answers") return;
    app.reason = "needs_stronger_model";
    app.parked = {
      kind,
      at: now(),
      questions: [...new Set(questions.filter(Boolean).map((q) => String(q).slice(0, 200)))].slice(
        0,
        8,
      ),
      model: await modelIdentity(),
      modelState: modelState ?? (!chooser ? "no_model" : modelDown ? "unavailable" : "undecided"),
      ...(app.agentError ? { error: app.agentError } : {}),
    };
    app.errors = [];
    logStep(app, "park", { layer: "person", outcome: PARK_OUTCOMES[kind] });
  }
  // The model's way in cannot be opened safely: the person applies by themselves (自己去投).
  // A stronger model would meet the same rule, so the application does not wait for one.
  async function entryForPerson(app, driver, reason, layer = "model") {
    move(app, "blocked", { reason });
    logStep(app, "entry", {
      layer,
      outcome: reason === "direct_submit_entry" ? "direct" : "entry_needs_person",
    });
    void driver;
  }
  // No way into the application by the rules: the model picks one of the page's controls,
  // and the program opens it only if its words are an application's way in and it is a link
  // to this site or a known application system; the program never clicks it.
  async function chooseEntry(app, driver, page) {
    if (typeof driver.controls !== "function") return chooser ? "undecided" : "no_model";
    at("list_controls");
    const controls = (await driver.controls()) ?? [];
    const place = placeOf(page);
    const remembered = recallChoice(data.choiceMemory, { kind: "entry", place, step: page.step });
    let text = null;
    if (
      remembered &&
      entryAllowed(remembered, { board: boardPage(page.url) }) &&
      controls.some((c) => c.text === remembered)
    ) {
      text = remembered;
      logStep(app, "choose_entry", { layer: "model", outcome: "remembered" });
    } else {
      let host = "";
      try {
        host = new URL(page.url).hostname;
      } catch {}
      const answer = await askModel(app, "entry", { host, controls });
      // The model's pick sends a stored profile at once: never opened, whatever model asks.
      if (answer.code === "direct") {
        await entryForPerson(app, driver, "direct_submit_entry");
        return "stopped";
      }
      if (!answer.ok)
        return answer.code === "model_unavailable"
          ? "unavailable"
          : answer.code === "no_model"
            ? "no_model"
            : "undecided";
      text = answer.text;
    }
    if (stopped()) return "stopped";
    if (!(await advance(app, driver, page, "control", text))) return "stopped";
    data.choiceMemory = rememberChoice(
      data.choiceMemory,
      { kind: "entry", place, step: page.step, answer: text },
      now(),
    );
    logStep(app, "entry", { layer: "model", outcome: "opened" });
    return "advanced";
  }
  // After a value was read back on the page, the model's mapping for that question is kept.
  function confirmChoice(app, field, page) {
    const choice = choiceFor(app, {
      kind: "field",
      fieldKey: field.key,
      signature: resolutionSignature(field),
    });
    if (!choice?.commonId || choice.layer !== "model") return;
    data.choiceMemory = rememberChoice(
      data.choiceMemory,
      {
        kind: "field",
        place: placeOf(page),
        step: page.step,
        question: field.question,
        type: field.type,
        answer: choice.commonId,
      },
      now(),
    );
    choice.layer = "memory";
  }
  // When the person's model choice changed, applications stopped for the model go on from
  // the page they stopped at (or from their start, if that window was closed).
  async function resumeParked() {
    if (!chooser) return 0;
    const identity = await modelIdentity();
    // A model choice that cannot be read right now is not a change.
    if (identity === null) return 0;
    let resumed = 0;
    for (const app of data.applications) {
      if (app.state !== "waiting_answers" || app.reason !== "needs_stronger_model") continue;
      if ((app.parked?.model ?? null) === identity || selfOpen(app)) continue;
      move(app, "filling", { reason: "model_changed" });
      delete app.parked;
      // The new model gets its own try on the page the last one could not get past.
      app.clickedPages = [];
      logStep(app, "resume", { layer: "model", outcome: "model_changed" });
      resumed++;
    }
    return resumed;
  }
  function observePath(app, fields, before = []) {
    app.pathFields = [
      ...(app.pathFields ?? []).filter(
        (f) =>
          !before.some((b) => b.pageIdentity === f.pageIdentity && b.key === f.key) &&
          !fields.some((v) => v.pageIdentity === f.pageIdentity && v.key === f.key),
      ),
      ...clone(fields),
    ];
  }
  // An approved application whose window was closed, filled again: approved once more by the
  // program only when it ends on the same page with exactly the approved answers, the same
  // resume and nothing open on its checklist. Anything else waits for the person's approval.
  async function approveRefill(app) {
    const refill = app.approvedRefill;
    delete app.approvedRefill;
    if (!refill || app.state !== "ready_for_approval") return;
    if (!equal(app.answers, refill.answers) || app.reviewControlCount !== refill.controlCount)
      return;
    if (agentPending(app)) return;
    if ((await reviewOn()) && reviewOpen(app, todos().items)) return;
    const hash = await hashResume(data.resume);
    if (hash !== refill.resumeSha256 || hash !== app.resumeSha256) return;
    move(app, "approved", { currentResumeSha256: hash });
    if (app.state !== "approved") return;
    app.approvedAnswers = clone(app.answers);
    app.approvedControlCount = app.reviewControlCount;
    logStep(app, "refilled_as_approved", { layer: "rules" });
  }
  async function replay(app) {
    delete app.approvedRefill;
    await drivers.get(app.id)?.close();
    drivers.delete(app.id);
    locators.delete(app.id);
    app.pageRoute = "entry";
    app.pathFields = [];
    app.clickedPages = [];
    delete app.manualTask;
    // From the start again: every answer is looked for again, a step sent before included.
    delete app.sentPages;
    delete app.stepSend;
    app.sendingSteps = [];
  }
  async function invalidate(app, predicate) {
    const removed = app.answers.filter(predicate);
    if (!removed.length) return;
    delete app.approvedRefill;
    app.answers = app.answers.filter((a) => !predicate(a));
    // The window the person is applying in stays as it is; the program re-reads it later.
    if (selfOpen(app)) {
      delete app.approvedAnswers;
      return;
    }
    if (app.state === "approved") move(app, "ready_for_approval");
    if (["waiting_answers", "ready_for_approval"].includes(app.state)) move(app, "filling");
    delete app.approvedAnswers;
    const current = app.fields ?? [];
    if (
      removed.some(
        (a) => !current.some((f) => f.key === a.fieldKey && resolutionSignature(f) === a.signature),
      )
    )
      await replay(app);
  }
  async function syncJob(app) {
    try {
      await markApplied(app);
      app.jobStatusSynced = true;
    } catch {
      app.jobStatusSynced = false;
    }
  }
  // --- The checklist's rows for the window and for what the site decided ------------------
  const menuKey = (field) => `${field.key}\u0000${normalizeQuestion(field.question)}`;
  // A menu the site draws itself with no choices read: opened once (reading, nothing sent) and
  // its choices kept for this application, so every later read of the page shows them.
  async function readMenus(app, driver, page) {
    if (typeof driver.menuOptions === "function")
      for (const field of page.fields ?? []) {
        if (field.type !== "combobox" || field.searchable === true || field.options?.length)
          continue;
        const key = menuKey(field);
        if (Object.hasOwn(app.menuOptions ?? {}, key)) continue;
        at("read_menu");
        const options = await driver.menuOptions(field.locator).catch(() => []);
        (app.menuOptions ??= {})[key] = Array.isArray(options)
          ? options.filter((o) => typeof o === "string" && o.trim()).slice(0, 60)
          : [];
      }
    withMenus(app, page);
  }
  function withMenus(app, page) {
    for (const field of page.fields ?? []) {
      const options = app.menuOptions?.[menuKey(field)];
      if (field.type === "combobox" && !field.options?.length && options?.length) {
        field.options = [...options];
        field.optionsComplete = true;
      }
    }
    return page;
  }
  // One checklist row for a field done in the window or decided by the site.
  // Its key is apart from the field's own answer row: the same field can have both.
  const handItem = (kind, field, extra = {}) => ({
    key: rowKey(`${kind}:${field.key}`, resolutionSignature(field)),
    kind,
    fieldKey: field.key,
    signature: resolutionSignature(field),
    question: String(field.question ?? "").slice(0, 300),
    required: field.required === true,
    fieldType: field.type,
    page: field.pageIdentity ?? null,
    ...extra,
  });
  // A search box (choices shown only for typed words) can be answered in the list too: the
  // program types the words and clicks only the suggestion that says exactly them
  // (decision 4). Typed before and not offered: one plain clause says so.
  function searchItem(app, field) {
    if (field.searchable !== true || field.options?.length) return {};
    const tried = app.resolved?.find(
      (r) =>
        r.applicationId === app.id &&
        r.fieldKey === field.key &&
        r.signature === resolutionSignature(field) &&
        !r.skipped,
    );
    return {
      searchable: true,
      ...(typeof tried?.value === "string"
        ? { note: `没有与“${tried.value.slice(0, 60)}”一致的选项` }
        : {}),
    };
  }
  // The site said no after "Next": each error in one plain line, with the fix the program can
  // propose for the field it names. The person confirms the fix (the program writes it and
  // presses Next again) or fixes it in the window, which the program sees by itself.
  async function waitAtErrors(app, driver, page) {
    const items = validationItems(page.errors ?? [], app.fields ?? [], (field) => {
      const written = app.answers.find(
        (a) => a.fieldKey === field.key && a.signature === resolutionSignature(field),
      );
      return written?.answer ?? field.value ?? null;
    });
    app.handItems = items.map((item, i) =>
      item.field
        ? handItem("validation", item.field, {
            note: item.note,
            error: item.error,
            ...(item.fix != null ? { fix: item.fix } : {}),
            ...(item.written !== undefined ? { written: item.written } : {}),
          })
        : {
            key: rowKey(`error:${i}`, item.error),
            kind: "validation",
            question: item.note,
            note: item.note,
            error: item.error,
            required: true,
            fieldType: "text",
            page: null,
          },
    );
    await waitAt(app, driver, "validation", page.errors);
  }
  // --- 去填写: the one hand-fill window, read back by the program ---------------------------
  function stopWatch(id) {
    const watch = watchers.get(id);
    if (!watch) return;
    clearInterval(watch.timer);
    clearTimeout(watch.resume);
    watchers.delete(id);
  }
  const openHand = (app) =>
    (app.handItems ?? []).filter((item) => !app.handTicks?.[item.key] && item.kind !== "readback");
  function startWatch(id, key) {
    const existing = watchers.get(id);
    if (existing) {
      existing.key = key;
      return;
    }
    const watch = { key, seen: new Map(), busy: false, resume: null };
    watch.timer = setInterval(() => {
      if (watch.busy) return;
      watch.busy = true;
      serial(() => checkHand(id))
        .catch(() => {})
        .finally(() => {
          watch.busy = false;
        });
    }, handPollMs);
    watch.timer.unref?.();
    watchers.set(id, watch);
  }
  // One read of the window: a field the person filled (not empty, still there a moment later,
  // no site error about it) or a site error that went away is ticked off by itself.
  async function checkHand(id) {
    const app = data.applications.find((a) => a.id === id);
    const watch = watchers.get(id);
    const driver = drivers.get(id);
    if (!app || !watch || app.state !== "waiting_answers" || !driver || driver.isClosed?.())
      return stopWatch(id);
    const open = openHand(app).filter((item) => item.readable !== false);
    if (!open.length) return;
    at("read_page");
    const page = withMenus(app, await driver.read());
    // The same route the fill pass gave this page, or a field on page 2 or later never has the
    // page identity (and so the signature) its row was made with.
    page.route = app.pageRoute ?? "entry";
    const fields = fieldsForPage(app, page);
    const moved =
      normalizeQuestion(page.step) !== normalizeQuestion(app.currentPage?.step) ||
      (app.currentPage?.url && page.url && page.url !== app.currentPage.url);
    const errors = (page.errors ?? []).map((e) => String(e));
    let ticked = false;
    for (const item of open) {
      const field = item.fieldKey
        ? fields.find((f) => f.key === item.fieldKey && resolutionSignature(f) === item.signature)
        : null;
      if (item.kind === "validation") {
        const still = !moved && errors.some((e) => e.replace(/\s+/gu, " ").trim() === item.error);
        if (still) continue;
        tick(app, item, field ? clone(field.value) : null);
        ticked = true;
        continue;
      }
      if (!field || emptyValue(field.value)) {
        watch.seen.delete(item.key);
        continue;
      }
      if (equal(app.handUndone?.[item.key], field.value)) continue;
      const named = errors.some((e) =>
        normalizeQuestion(e).includes(normalizeQuestion(item.question)),
      );
      const seen = watch.seen.get(item.key);
      if (named || !seen || !equal(seen.value, field.value)) {
        watch.seen.set(item.key, { value: clone(field.value), at: clock() });
        continue;
      }
      if (clock() - seen.at < handStableMs) continue;
      tick(app, item, clone(field.value));
      ticked = true;
    }
    if (!ticked) return;
    // The frame moves on to the next field the person fills; none left, the window goes.
    const next = openHand(app).find(
      (item) => item.readable !== false && item.kind !== "validation",
    );
    const locator = next?.fieldKey ? locators.get(app.id)?.get(next.fieldKey) : null;
    if (next && locator) {
      watch.key = next.key;
      await driver.mark?.(locator, handNote(next));
    } else if (!openHand(app).length) {
      await driver.mark?.(null);
      await hide(driver);
      if (handWindow === app.id) handWindow = null;
    }
    await save();
    scheduleResume(app);
  }
  const handNote = (item) =>
    `Career Radar · ${item.kind === "upload" ? "待上传" : "待填"}：${item.question}`.slice(0, 120);
  // inWindow: read from the window (the person's own value there), not decided in the list.
  function tick(app, item, value, { inWindow = true } = {}) {
    (app.handTicks ??= {})[item.key] = { at: new Date(clock()).toISOString(), value };
    // What the person put in the window is theirs (for a site error: their fix, when the page
    // still shows the field).
    if (
      inWindow &&
      item.fieldKey &&
      (item.kind !== "validation" || (value !== null && value !== undefined))
    ) {
      app.windowAnswers = [
        ...(app.windowAnswers ?? []).filter(
          (w) => !(w.fieldKey === item.fieldKey && w.signature === item.signature),
        ),
        { fieldKey: item.fieldKey, signature: item.signature, value: clone(value) },
      ];
      app.windowFields = (app.windowFields ?? []).filter(
        (w) => !(w.fieldKey === item.fieldKey && w.signature === item.signature),
      );
    }
    if (item.kind === "upload" && app.manualTask?.type === "manual_upload") delete app.manualTask;
  }
  // Everything in the window done and no other row open: once the undo time has passed, the
  // application goes on by itself.
  function scheduleResume(app) {
    const watch = watchers.get(app.id);
    if (openHand(app).length) return;
    const run = () =>
      serial(async () => {
        const live = data.applications.find((a) => a.id === app.id);
        if (!live || live.state !== "waiting_answers" || openHand(live).length) return;
        if (Object.values(live.handTicks ?? {}).some((t) => Date.parse(t.at) + undoMs > clock()))
          return scheduleResume(live);
        stopWatch(live.id);
        const others = reviewOf(live, todos().items).rows.filter(
          (r) => openRow(r) && !HAND_ROW.has(r.kind),
        );
        if (others.length) return;
        if (live.manualTask?.type === "manual_page" && live.seenUnreadable === undefined)
          live.seenUnreadable = [];
        delete live.manualTask;
        live.errors = [];
        move(live, "filling");
        await save();
        kick();
      }).catch(() => {});
    if (watch) {
      clearTimeout(watch.resume);
      watch.resume = setTimeout(run, undoMs + 20);
      watch.resume.unref?.();
    } else setTimeout(run, undoMs + 20).unref?.();
  }
  const HAND_ROW = new Set(["upload", "window", "menu", "validation", "readback"]);
  // What an application waits on in its checklist (not a sign-in or a verification).
  const CHECKLIST_WAITS = new Set([
    "questions",
    "manual_page",
    "manual_upload",
    "readback_mismatch",
    "validation",
  ]);

  // The person confirmed a fix for a site error on this page: Next is pressed once more.
  const retryNext = (app, page) =>
    Boolean(app.retryNext) && app.retryNext === normalizeQuestion(page.step);

  // A form's Next that made the page try to send (held, nothing went out): the person approves
  // it like a final Submit. After it, a further step of the form is filled as usual (submit).
  async function stepForApproval(app, driver, page) {
    if (app.resumeUploadRequired) {
      await waitAt(app, driver, "resume_changed");
      return;
    }
    move(app, "ready_for_approval", { reason: "step_sends" });
    app.stepSend = true;
    app.reviewControlCount = page.fields.length;
    logStep(app, "ready", { layer: "rules", outcome: "step_sends" });
    app.summary = clone(app.answers);
  }
  async function advance(app, driver, page, kind, text, { hold = false } = {}) {
    const identity = pageKey(page);
    if (kind === "next" && retryNext(app, page)) {
      app.clickedPages = (app.clickedPages ?? []).filter((p) => p !== identity);
      delete app.retryNext;
    }
    // The same page a second time: the click did not lead anywhere (spec 2.1, stuck).
    if ((app.clickedPages ?? []).includes(identity)) {
      await park(app, "no_progress");
      return false;
    }
    const entryPlace = String(page.url ?? "").replace(/[?#].*$/u, "");
    if (["entry", "control"].includes(kind) && sendsHere(app, entryPlace, text)) {
      logStep(app, "entry_held", {
        layer: kind === "control" ? "model" : "rules",
        outcome: "known",
      });
      await entryForPerson(
        app,
        driver,
        "direct_submit_entry",
        kind === "control" ? "model" : "rules",
      );
      return false;
    }
    (app.clickedPages ??= []).push(identity);
    await save();
    at("navigate", { kind });
    let result;
    try {
      result = hold
        ? await driver.click(kind, text, { hold: true })
        : await driver.click(kind, text);
    } catch (error) {
      if (hold) driver.holdSends(false);
      // The model's link did not load (the site timed out or is down): like an entry page that
      // did not load, this window is not kept, so the retry starts again from the entry page
      // instead of reading this page as one the click did not get past.
      if (kind === "control") {
        app.clickedPages = app.clickedPages.filter((page) => page !== identity);
        if (drivers.get(app.id) === driver) drivers.delete(app.id);
        try {
          await driver.close();
        } catch {
          /* Already gone. */
        }
      }
      throw error;
    }
    // The rules' way in (or the model's link) made the page try to send something, at once or
    // while it settled: the window held it and nothing went out. It sends at once, so it is the
    // person's (自己去投).
    if (["entry", "control"].includes(kind) && !result?.held && result?.ok) {
      const late = driver.heldSincePress?.();
      if (late) Object.assign(result, late);
    }
    if (result?.held && ["entry", "control"].includes(kind)) {
      rememberSending(app, entryPlace, text);
      logStep(app, "entry_held", {
        layer: kind === "control" ? "model" : "rules",
        outcome: "held",
      });
      await entryForPerson(
        app,
        driver,
        "direct_submit_entry",
        kind === "control" ? "model" : "rules",
      );
      return false;
    }
    at("read_page");
    const after = await driver.read();
    after.route = app.pageRoute ?? "entry";
    // A held Next: the page tried to send, at once or while it settled. Nothing went out; this
    // step waits for the person's approval. A page that moved on meanwhile is opened again
    // where the press was, to be filled again up to this Next.
    if (hold) {
      const sent = result?.held ? result : result?.ok ? driver.heldSincePress?.() : null;
      driver.holdSends(false);
      if (sent) {
        app.clickedPages = app.clickedPages.filter((p) => p !== identity);
        app.sendingSteps = [...new Set([...(app.sendingSteps ?? []), identity])].slice(-20);
        logStep(app, "step_held", { layer: "program", outcome: "held" });
        if (navigationIdentity(page) !== navigationIdentity(after)) {
          await driver.load(page.url).catch(() => {});
          return true;
        }
        await stepForApproval(app, driver, after);
        return false;
      }
    }
    if (["entry", "control"].includes(kind) && result?.ok && driver.heldSincePress?.()) {
      rememberSending(app, entryPlace, text);
      logStep(app, "entry_held", {
        layer: kind === "control" ? "model" : "rules",
        outcome: "held",
      });
      await entryForPerson(
        app,
        driver,
        "direct_submit_entry",
        kind === "control" ? "model" : "rules",
      );
      return false;
    }
    if (await guard(app, after, driver)) return false;
    // A sign-in dialog drawn over the button: nothing was clicked; the person signs in.
    if (result?.ok === false && result.covered === "sign_in") {
      logStep(app, "click_covered", { kind, covered: "sign_in" });
      await needLogin(app, driver, "login_required");
      return false;
    }
    // The model's control was not opened: it sends at once, it is not a link to another page
    // of this site or a known application system, or it is a control that is never an entry.
    // The rules' way in refused for the same reasons (its click would send a form or tick a
    // box) is the person's too: a stronger model would meet the same refusal.
    if (
      result?.ok === false &&
      ((kind === "control" && result.reason !== "not_found") ||
        (kind === "entry" && ["unsafe_entry", "direct"].includes(result.reason)))
    ) {
      await entryForPerson(
        app,
        driver,
        result.reason === "direct" ? "direct_submit_entry" : "entry_needs_person",
        kind === "control" ? "model" : "rules",
      );
      return false;
    }
    if (after.errors?.length) {
      app.fields = fieldsForPage(app, withMenus(app, after));
      await waitAtErrors(app, driver, after);
      return false;
    }
    if (result?.ok === false || navigationIdentity(page) === navigationIdentity(after)) {
      logStep(app, "click", {
        kind,
        layer: kind === "control" ? "model" : "rules",
        outcome: "failed",
      });
      await park(app, "no_progress");
      return false;
    }
    app.pageRoute = identity;
    app.errors = [];
    return true;
  }
  // One step of the agent's own way to the application form (open a link, press a control, go
  // back, close a dialog). The window holds anything the page tries to send until the form is
  // open (desktop/apply-sessions.js holdSends): a step whose page tried to send something was
  // a control that sends at once. Nothing went out; the page is opened again, clean, and that
  // control on this job is never pressed again (the person decides on it). A step that leads
  // nowhere is the agent's to answer (it tries another way); only what the page then shows
  // moves the application (sign-in, closed, possibly sent). At most ENTRY_STEPS steps and
  // ENTRY_MINUTES per application. text: the control's words (none for back, close).
  async function entryMove(app, driver, act, { text = null, how = "press" } = {}) {
    if (stopped()) return { code: "refused", why: "the person stopped the helper" };
    // The application moved on (a sign-in, a closed job, a page that may show it sent): the
    // program does nothing more on this page, whatever the agent asks.
    if (app.state !== "filling" || app.loginPending)
      return { code: "handled", why: entryOutcome(app) };
    // A send the last step's page made a moment after it (a lookup first, then the send) is
    // that step's: held all the same, and told before anything else is done.
    const late = app.lastEntryStep ? driver.heldSincePress?.() : null;
    if (late) {
      const previous = app.lastEntryStep;
      delete app.lastEntryStep;
      return heldStep(app, driver, previous, late);
    }
    const startUrl = (await driver.currentUrl?.().catch?.(() => null)) ?? null;
    const place = String(startUrl ?? "").replace(/[?#].*$/u, "");
    if (text && (app.sendingControls ?? []).some((c) => c.place === place && c.text === text))
      return {
        code: "refused",
        why: "it was tried on this page already and would send something at once; the person decides on it",
      };
    // A new attempt (a retry, a sign-in done, a later run) starts its own count.
    if (
      app.entryWalk &&
      Date.parse(now()) - Date.parse(app.entryWalk.startedAt) >= 10 * 60_000 &&
      !app.entryWalk.limit
    )
      delete app.entryWalk;
    const walk = (app.entryWalk ??= { steps: 0, startedAt: now() });
    if (
      walk.steps >= ENTRY_STEPS ||
      Date.parse(now()) - Date.parse(walk.startedAt) >= ENTRY_MINUTES * 60_000
    ) {
      walk.limit = true;
      return { code: "refused", why: "the steps allowed for finding the way in are used up" };
    }
    walk.steps++;
    driver.holdSends?.(true);
    let result;
    try {
      result = await act();
    } catch {
      return { code: "refused", why: "the page did not respond" };
    }
    // It tried to send: held, nothing went out. Remembered for this job, the page reopened.
    const step = { text, place, startUrl };
    if (result?.held) return heldStep(app, driver, step, result);
    delete app.lastEntryStep;
    if (result?.ok === false && result.covered === "sign_in") {
      await needLogin(app, driver, "login_required");
      return { code: "handled", why: entryOutcome(app) };
    }
    if (result?.ok === false)
      return {
        code: "refused",
        why:
          {
            unsafe_control: "the program does not press it (it would tick or press something else)",
            direct: "it sends a stored profile at once; the person decides on it",
            unsafe_entry: "it is a step or final button, never a way in",
            ambiguous: "several controls read the same; pick another",
            not_found: "it is not on the page any more; read_page again",
            site_limit: "it leads to a fifth site; the program stops at four",
            entry_needs_person: "it is not a link the program can follow",
            no_history: "there is no page to go back to",
            no_close: "the dialog has no close control",
            sign_in: "it is a sign-in dialog; the program asks the person",
            cookie: "it is a cookie notice; the program declines those itself",
          }[result.reason] ?? "the page did not take it",
      };
    at("read_page");
    const after = await driver.read();
    after.route = app.pageRoute ?? "entry";
    const settledSend = text ? driver.heldSincePress?.() : null;
    if (settledSend) {
      delete app.lastEntryStep;
      return heldStep(app, driver, step, settledSend);
    }
    if (await guard(app, after, driver)) return { code: "handled", why: entryOutcome(app) };
    // Another site, or a form: the program reads it and goes on (a new site gets its own window).
    const sitesNow = driver.route?.() ?? [];
    if (sitesNow.length) app.route = mergeRoute(app.route, sitesNow);
    if ((after.fields ?? []).some((f) => !f.disabled && !f.readOnly)) {
      noteEntryHint(startUrl, text, "form");
      return { code: "advanced" };
    }
    let moved = false;
    try {
      moved = siteKey(after.url) !== app.siteKey;
    } catch {}
    if (moved) {
      noteEntryHint(startUrl, text, `another site (${hostOf(after.url)})`);
      return { code: "advanced" };
    }
    if (text) noteEntryHint(startUrl, text, how === "link" ? "opened a page" : "page changed");
    // Still on the way in: a send this page makes a moment later is this step's.
    if (text) app.lastEntryStep = step;
    return { code: "moved" };
  }
  // A step whose page tried to send something: nothing went out (the window held it). The
  // control is remembered as sending at once on this job, the page is opened again, clean, and
  // the agent is told so it looks for another way in.
  async function heldStep(app, driver, step, held) {
    delete app.lastEntryStep;
    const to = held.heldTo?.host ? ` to ${held.heldTo.host}` : "";
    if (step?.text) rememberSending(app, step.place, step.text);
    noteEntryHint(step?.startUrl, step?.text, "sends");
    logStep(app, "entry_held", { layer: "program", outcome: "held" });
    if (step?.startUrl) await driver.load(step.startUrl).catch(() => {});
    return {
      code: "refused",
      // The page was opened again: the agent reads it afresh (its buttons may be others now).
      reloaded: Boolean(step?.startUrl),
      why: `pressing ${step?.text ? JSON.stringify(step.text) : "it"} made the page try to send something${to}; the program held it and nothing went out. It sends at once, so the program will not press it; the person decides on it. Look for another way in (for example the company's own site), or finish`,
    };
  }
  // A control found sending at once on this job's page: once, at most 30 kept.
  function rememberSending(app, place, text) {
    const words = String(text).slice(0, 80);
    const list = (app.sendingControls ?? []).filter(
      (c) => !(c.place === place && c.text === words),
    );
    list.push({ place, text: words, at: now() });
    app.sendingControls = list.slice(-30);
  }
  const sendsHere = (app, place, text) =>
    (app.sendingControls ?? []).some(
      (c) => c.place === place && c.text === String(text).slice(0, 80),
    );
  // What a control did on a site before, for the agent's read_page: a hint only. Another job on
  // the same site may do otherwise, so nothing is ever pressed because of it, and every press is
  // held all the same. At most 12 per site, words and outcome only.
  function noteEntryHint(url, text, outcome) {
    const host = hostOf(url);
    if (!host || !text) return;
    data.entryHints ??= {};
    const list = (data.entryHints[host] ??= []).filter((h) => h.text !== text);
    list.push({ text: String(text).slice(0, 80), outcome, at: now() });
    data.entryHints[host] = list.slice(-12);
  }
  // Writes one field's expected value: by script, then typed with keys once when the site did
  // not keep it, then left for the person to fill in the window. { code: "ok" | "window" |
  // "failed", method }. Used by the rules and by the agent's fill and choose (agent/tools.js).
  async function writeField(app, driver, page, field, result, { agent = false } = {}) {
    at("fill_field", { fieldType: field.type });
    const results = await driver.fill(
      [fillPlan(field, locators.get(app.id).get(field.key), result.value)],
      // Workday's search menus load their choices after typing.
      ...(page.platform === "workday" ? [{ optionTimeoutMs: 4000 }] : []),
    );
    let outcome = results?.[0];
    let keysTried = false;
    // What the site turned a typed value into (a phone without its +65), read back after the
    // value was also typed with keys: not a value it refused.
    let siteForm;
    const rewrittenTo = (value) =>
      typeof value === "string" &&
      value.trim() &&
      !equal(value, result.value) &&
      sameInOtherForm(result.value, value)
        ? value
        : undefined;
    // A site that ignores a value set by script gets the same value typed with keys, once.
    if (
      outcome?.reason === "readback_mismatch" &&
      TYPED.has(field.type) &&
      typeof result.value === "string" &&
      driver.type
    ) {
      keysTried = true;
      at("type_field", { fieldType: field.type });
      const typed = await driver.type(locators.get(app.id).get(field.key), result.value);
      logStep(app, typed?.ok ? "typed" : "type_failed");
      if (typed?.ok) {
        const check = await driver.read();
        const now = check.fields?.find((f) => f.key === field.key);
        if (now && equal(now.value, result.value)) outcome = { ok: true };
        else if (now) siteForm = rewrittenTo(now.value);
      }
    }
    const method = keysTried ? "keys" : "script";
    // Written, and the site keeps its own form of it: the row shows both (写的 → 网站的) with
    // 用网站的, instead of sending the person to the window for a value already there.
    if (siteForm !== undefined && !field.searchable) {
      const signature = resolutionSignature(field);
      app.siteForms = [
        ...(app.siteForms ?? []).filter(
          (w) => !(w.fieldKey === field.key && w.signature === signature),
        ),
        { fieldKey: field.key, signature, written: clone(result.value), site: clone(siteForm) },
      ];
      app.windowFields = (app.windowFields ?? []).filter(
        (w) => !(w.fieldKey === field.key && w.signature === signature),
      );
      wrote(app, field, result.value);
      logStep(app, "fill_field", { layer: "rules", outcome: "site_form" });
      return { code: "ok", method, site: clone(siteForm) };
    }
    // The site cleared the value a moment later (a box that takes only its own format or a
    // picked suggestion). The agent is told and may write it in another form; for the rules
    // the field is the person's to fill in the window, not a stuck application.
    if (outcome?.reason === "not_kept") {
      if (agent) return { code: "not_kept", method };
      const signature = resolutionSignature(field);
      app.windowFields = [
        ...(app.windowFields ?? []).filter(
          (w) => !(w.fieldKey === field.key && w.signature === signature),
        ),
        { fieldKey: field.key, signature },
      ];
      return { code: "window", method };
    }
    if (!outcome?.ok) {
      // No exact choice: nothing is picked, and the person chooses in the window. A box
      // that keeps rewriting what is typed into it (a location search) is left the same
      // way, for the person to type in the window, instead of stopping the application.
      if ((field.searchable && HANDOVER.has(outcome?.reason)) || keysTried) {
        const signature = resolutionSignature(field);
        app.windowFields = [
          ...(app.windowFields ?? []).filter(
            (w) => !(w.fieldKey === field.key && w.signature === signature),
          ),
          { fieldKey: field.key, signature },
        ];
        return { code: "window", method };
      }
      return {
        code: "failed",
        method,
        ...(agent && Array.isArray(outcome?.offered) ? { offered: outcome.offered } : {}),
      };
    }
    if (typeof outcome.chosen === "string") result.value = outcome.chosen;
    wrote(app, field, result.value);
    logStep(app, "fill_field", {
      layer:
        result.source === "window"
          ? "person"
          : (app.choices ?? []).some(
                (c) =>
                  c.fieldKey === field.key &&
                  c.signature === resolutionSignature(field) &&
                  (c.commonId || c.option),
              )
            ? "model"
            : "rules",
      outcome: "filled",
    });
    return { code: "ok", method };
  }
  async function fill(app, driver) {
    app.entryWaits = 0;
    await jobContextFor(app);
    delete app.parked;
    // The checklist's window and site rows are worked out again on every pass.
    delete app.handItems;
    delete app.handTicks;
    stopWatch(app.id);
    // Going on after a yield between pages (yieldPages), on the page the window shows.
    const from = resumeAt.get(app.id) ?? 0;
    resumeAt.delete(app.id);
    for (let pageNumber = from; pageNumber < maxPages && !stopped(); pageNumber++) {
      app.pageNumber = pageNumber + 1;
      let page;
      let stable = false;
      let agentRounds = 0;
      for (let round = 0; round < maxRounds && !stopped(); round++) {
        at("read_page");
        page = await driver.read();
        page.route = app.pageRoute ?? "entry";
        // Until the application form is open, the page may send nothing (the window holds it);
        // on the form the site's own requests go as before, and the program's writes are held.
        // Once the form has started, a step drawn without fields for a moment stays unheld.
        const editable = (page.fields ?? []).some((f) => !f.disabled && !f.readOnly);
        if (editable) app.formStarted = true;
        driver.holdSends?.(!editable && !app.formStarted);
        if (pageNumber === 0 && round === 0) await keepJobPage(app, page);
        // On another site now: a known application system, or a site the window followed the
        // job to (a company's careers site, Moka …). Each one gets its own window.
        const followed = (driver.route?.() ?? []).slice(1).includes(hostOf(page.url));
        if (ATS.includes(page.platform) || followed) {
          const destinationKey = siteKey(page.url);
          if (destinationKey !== app.siteKey) {
            if ((app.entryRebinds ?? 0) >= 3) {
              move(app, "blocked", { reason: followed ? "entry_limit" : "needs_adapter" });
              return;
            }
            app.route = mergeRoute(app.route ?? [hostOf(app.entryUrl)], [hostOf(page.url)]);
            // Another site: its own way in, held until its form starts.
            delete app.formStarted;
            // A company landing page can lead to an ATS. Start its canonical partition
            // before login/filling so another application to that tenant reuses cookies.
            app.entryRebinds = (app.entryRebinds ?? 0) + 1;
            app.siteKey = destinationKey;
            app.entryUrl = page.url;
            await driver.close();
            drivers.delete(app.id);
            await save();
            if (!stopped()) await fill(app, await driverFor(app));
            return;
          }
        }
        if (await guard(app, page, driver)) return;
        // Menus the site draws itself are opened once to read their choices (nothing sent).
        await readMenus(app, driver, page);
        app.currentPage = { url: page.url, step: page.step };
        locators.set(app.id, new Map(page.fields.map((f) => [f.key, f.locator])));
        app.fields = fieldsForPage(app, page);
        observePath(app, app.fields);
        app.observedFields = [
          ...(app.observedFields ?? []).filter(
            (f) => !app.fields.some((v) => v.key === f.key && v.pageIdentity === f.pageIdentity),
          ),
          ...app.fields,
        ];
        // The same form on this site, filled before: once the person confirmed its preview, a
        // field the rules do not know is filled from the saved answer it was filled from then.
        await applyFormMemory(app, page);
        const agentOn = agentActive && !agentDown;
        // What the rules cannot settle becomes the model's multiple-choice question; with the
        // agent, only decisions remembered from before are used here, and the agent asks.
        await consultModel(app, page, { ask: !agentOn });
        if (stopped()) return;
        // A question whose type has the person's template is answered from it.
        await applyTemplates(app, page);
        if (stopped()) return;
        if (agentOn) {
          const outcome = await agentPass(app, driver, page);
          if (outcome === "stop" || stopped()) return;
          // The agent wrote or mapped something: the page is read again (not counted as one of
          // the rules' rounds, a few times per page) so the rules check and keep it.
          if (outcome === "again" && agentRounds++ < 3) {
            round--;
            continue;
          }
          if (outcome === "unavailable") await consultModel(app, page);
          if (stopped()) return;
        }
        const before = app.fields;
        const expected = new Map();
        // Everything the person does on this page, gathered and shown at once.
        const uploads = [];
        const rewritten = [];
        for (const field of before) {
          if (stopped()) return;
          if (resumeField(field)) {
            at("check_resume");
            const hash = await hashResume(data.resume);
            if (stopped()) return;
            if (hash !== (app.pendingResumeSha256 ?? app.resumeSha256)) {
              app.pendingResumeSha256 = hash;
              app.resumeUploadRequired = true;
            }
            // Already on the page from this application: a second copy would make Workday
            // read the resume again and add its jobs and schools a second time.
            if (
              !app.resumeUploadRequired &&
              app.uploadedResume === hash &&
              hash === app.resumeSha256 &&
              Array.isArray(field.value) &&
              field.value.includes(resumeName())
            ) {
              expected.set(field.key, { value: clone(field.value), source: "resume" });
              continue;
            }
            at("upload_resume");
            const result = await driver.upload(locators.get(app.id).get(field.key), {
              ...data.resume,
              sha256: hash,
            });
            if (!result?.ok) {
              await waitAt(app, driver, "upload_failed");
              return;
            }
            Object.assign(app, recordResumeUpload(app, hash));
            app.uploadedResume = hash;
            wrote(app, field, result.readback);
            expected.set(field.key, { value: result.readback, source: "resume" });
            continue;
          }
          if (field.type === "file") {
            if (field.required && !field.value?.length) {
              uploads.push(field);
              continue;
            }
            expected.set(field.key, expectedFor(app, field, page));
            continue;
          }
          const result = expectedFor(app, field, page);
          if (result.status !== "fill") continue;
          // What the person put in the window stays theirs, not the website's.
          if (field.prefilled && equal(field.value, result.value) && result.source !== "window")
            result.source = "website";
          expected.set(field.key, result);
          if (equal(field.value, result.value)) continue;
          // Already written and kept in the site's own form: the read-back below lists it.
          if (
            (app.siteForms ?? []).some(
              (w) =>
                w.fieldKey === field.key &&
                w.signature === resolutionSignature(field) &&
                equal(w.written, result.value) &&
                equal(w.site, field.value),
            )
          )
            continue;
          const written = await writeField(app, driver, page, field, result);
          if (written.code === "window") {
            expected.delete(field.key);
            continue;
          }
          if (written.code !== "ok") {
            await waitAt(app, driver, "fill_failed");
            return;
          }
        }
        if (stopped()) return;
        at("read_back");
        const after = await driver.read();
        withMenus(app, after);
        after.route = app.pageRoute ?? "entry";
        if (await guard(app, after, driver)) return;
        if (normalizeQuestion(page.step) !== normalizeQuestion(after.step)) {
          await waitAt(app, driver, "page_changed");
          return;
        }
        const fields = fieldsForPage(app, after, before);
        let changed = pageKey(page) !== pageKey(after);
        for (const field of fields) {
          const original = before.find(
            (f) => f.key === field.key && resolutionSignature(f) === resolutionSignature(field),
          );
          if (!original) {
            changed = true;
            continue;
          }
          const result = expected.get(field.key);
          if (result) {
            // Emptied since it was written: the site did not keep it, and the person fills it
            // in the window. Any other value differs from what was written: stop.
            if (!equal(field.value, result.value) && emptyValue(field.value)) {
              const signature = resolutionSignature(field);
              app.windowFields = [
                ...(app.windowFields ?? []).filter(
                  (w) => !(w.fieldKey === field.key && w.signature === signature),
                ),
                { fieldKey: field.key, signature },
              ];
              app.agentFills = (app.agentFills ?? []).filter(
                (r) => !(r.fieldKey === field.key && r.signature === signature),
              );
              continue;
            }
            if (!equal(field.value, result.value)) {
              // The site rewrote what was written (a phone without its +65): the person sees
              // both and decides, with everything else on the page.
              rewritten.push({
                field,
                written: clone(result.value),
                site: clone(field.value),
                factId: result.fact?.id ?? null,
              });
              continue;
            }
            remember(app, field, after, result);
            confirmChoice(app, field, after);
          }
        }
        // Disappeared dependent fields are no longer answers to this page.
        app.answers = app.answers.filter(
          (a) =>
            !before.some((f) => f.pageIdentity === a.page && f.key === a.fieldKey) ||
            fields.some((f) => f.key === a.fieldKey),
        );
        app.fields = fields.filter((f) => f.type !== "file");
        observePath(app, fields, before);
        app.observedFields = [
          ...(app.observedFields ?? []).filter(
            (f) => !fields.some((v) => v.key === f.key && v.pageIdentity === f.pageIdentity),
          ),
          ...fields,
        ];
        page = after;
        await save();
        if (changed) continue;
        if (rewritten.length) {
          app.handItems = rewritten.map(({ field, written, site, factId }) =>
            handItem("readback", field, { written, site, ...(factId ? { factId } : {}) }),
          );
          await waitAt(app, driver, "readback_mismatch");
          return;
        }
        if (page.errors?.length && !retryNext(app, page)) {
          await waitAtErrors(app, driver, page);
          return;
        }
        // Files were settled above: the resume is uploaded by the program and any other
        // required file waits in the window, so neither is a question or a reason to park.
        const unresolved = app.fields.filter(
          (field) => field.type !== "file" && expectedFor(app, field, page).status !== "fill",
        );
        // These cannot be answered on the to-do list; they never appear there.
        const byWindow = unresolved.filter((field) => needsWindow(app, field, page));
        if (byWindow.length)
          app.fields = app.fields.map((f) =>
            byWindow.includes(f) ? { ...f, windowOnly: true } : f,
          );
        const unread = pendingUnreadable(app, page);
        // One checklist holds every open item of the page: what is done in the window is
        // listed with the questions, not after them.
        const handNow = [
          ...uploads.map((f) => handItem("upload", f)),
          ...byWindow.map((f) => handItem("window", f, searchItem(app, f))),
          ...unread.map((question) => ({
            key: rowKey(`unread:${question}`, normalizeQuestion(page.step)),
            kind: "window",
            question,
            required: true,
            fieldType: "text",
            page: null,
            readable: false,
            unreadKey: unreadKey(page),
          })),
        ];
        if (handNow.length) app.handItems = handNow;
        if (unresolved.length > byWindow.length) {
          // A required field neither the rules nor the model could settle: stuck (spec 2.1).
          // The questions stay on the to-do list for the person as well.
          const stuck = unresolved
            .filter((field) => !byWindow.includes(field) && field.required)
            .map((field) => ({ field, why: undecided(app, field, page) }))
            .filter(({ why }) => why);
          if (stuck.length) {
            await park(app, stuck.every(({ why }) => why.kind === "option") ? "option" : "fields", {
              questions: stuck.map(({ field }) => field.question),
              modelState: stuck.some(({ why }) => why.code === "model_unavailable")
                ? "unavailable"
                : stuck.some(({ why }) => why.code === "no_model")
                  ? "no_model"
                  : "undecided",
            });
            return;
          }
          await waitAt(app, driver, "questions");
          return;
        }
        if (uploads.length && !byWindow.length && !unread.length && uploads.length === 1) {
          app.manualTask = { type: "manual_upload", field: clone(uploads[0]) };
          app.fields = app.fields.filter((f) => f.type !== "file");
          await waitAt(app, driver, "manual_upload");
          return;
        }
        if (uploads.length || byWindow.length || unread.length) {
          // Field labels only, never what is in them.
          app.manualTask = {
            type: "manual_page",
            step: page.step || null,
            fields: [
              ...uploads.map((f) => ({ question: f.question })),
              ...byWindow.map((f) => ({ question: f.question })),
              ...unread.map((question) => ({ question })),
            ].slice(0, 8),
          };
          await waitAt(app, driver, "manual_page");
          return;
        }
        if (page.errors?.length && !retryNext(app, page)) {
          await waitAtErrors(app, driver, page);
          return;
        }
        stable = true;
        break;
      }
      if (stopped()) return;
      if (!stable) {
        await waitAt(app, driver, "dependent_fields_limit");
        return;
      }
      // Every field on this page was read back as written: what each was filled from.
      await rememberForm(app, page);
      const submit = page.navigation?.submit;
      const review = page.navigation?.review;
      if (
        reviewPage(page) ||
        (page.platform !== "workday" && (submit?.buttons?.length || review?.buttons?.length))
      ) {
        if (app.resumeUploadRequired) {
          await waitAt(app, driver, "resume_changed");
          return;
        }
        move(app, "ready_for_approval");
        delete app.stepSend;
        app.reviewControlCount = page.fields.length;
        logStep(app, "ready", { layer: "rules", outcome: "ready_for_approval" });
        app.summary = clone(app.answers);
        await approveRefill(app);
        return;
      }
      const next = page.navigation?.next;
      if (next?.buttons?.length === 1 && !next.ambiguous && !next.buttons[0].disabled) {
        if (stopped()) return;
        // A Next with no later step shown may send the application (prd-apply-entry-agent
        // 3.2 item 7): it is pressed with what the page sends held. One that made the page try
        // to send waits for the person's approval like a final Submit, on this page and on
        // this page again. Workday's step button is known by its progress bar.
        const unsure =
          page.platform !== "workday" &&
          page.stepsAhead !== true &&
          typeof driver.holdSends === "function";
        if (unsure && (app.sendingSteps ?? []).includes(pageKey(page))) {
          await stepForApproval(app, driver, page);
          return;
        }
        if (!(await advance(app, driver, page, "next", next.buttons[0].text, { hold: unsure })))
          return;
        if (yieldAfterPage(app, pageNumber)) return;
        continue;
      }
      // A page with no form: the agent finds its own way to the application form, with the
      // rules' pick as one of its tools (suggest_entry). The rules go on where it found none.
      let agentTried = false;
      if (
        !page.fields.length &&
        agentActive &&
        !agentDown &&
        !formUnderWay(page) &&
        !(page.platform === "workday" && !(page.entries ?? []).length && (app.entryWaits ?? 0) < 2)
      ) {
        agentTried = true;
        const jobPage = page.url;
        const chosen = await agentEntry(app, driver, page);
        if (chosen === "advanced") {
          if (yieldAfterPage(app, pageNumber)) return;
          continue;
        }
        if (chosen === "stopped") return;
        if (app.entryWalk?.limit) {
          // Every step allowed is used: the person applies by themselves (自己去投).
          move(app, "blocked", { reason: "entry_limit" });
          return;
        }
        if (app.state !== "filling") return;
        // The agent may have left the window on another page (a similar job, a tab): the rules
        // look at this job's own page again.
        at("read_page");
        if ((await driver.currentUrl?.()) && (await driver.currentUrl()) !== jobPage)
          await driver.load?.(jobPage).catch(() => {});
        Object.assign(page, await driver.read());
      }
      // "Autofill with Resume" first (Workday then fills past jobs and schools from the
      // resume), then "Apply Manually", then a plain Apply. Each must be the only one of its kind.
      const entry = ruleEntryOf(page);
      if (!page.fields.length && entry) {
        logStep(app, "entry", { layer: "rules", outcome: "chosen" });
        if (await advance(app, driver, page, "entry", entry.text)) {
          if (entry.kind === "resume") app.autofilled = true;
          if (yieldAfterPage(app, pageNumber)) return;
          continue;
        }
        return;
      }
      // No field and no way in yet: on Workday the Apply button may still be drawing, and some
      // pages draw it only once the window is shown. Read again for a while before giving up.
      if (
        page.platform === "workday" &&
        !page.fields.length &&
        !(page.entries ?? []).length &&
        (app.entryWaits ?? 0) < 2
      ) {
        app.entryWaits = (app.entryWaits ?? 0) + 1;
        for (let wait = 0; wait < 8 && !stopped(); wait++) {
          await new Promise((resolve) => setTimeout(resolve, entryWaitMs));
          at("read_page");
          const again = await driver.read();
          if (again.fields.length || (again.entries ?? []).length) break;
        }
        if (stopped()) return;
        pageNumber--;
        continue;
      }
      // A form under way with no forward button the rules know: its own last button ("Send my
      // application", a bare "Apply") could send it, so the model is not asked to pick one.
      if (formUnderWay(page)) {
        await park(app, "no_forward", { modelState: "undecided" });
        return;
      }
      // No way in by the rules: the model picks a control, or the application stops here.
      let chosen =
        agentActive && !agentDown && !agentTried ? await agentEntry(app, driver, page) : null;
      if (chosen === null || chosen === "unavailable")
        chosen = await chooseEntry(app, driver, page);
      if (chosen === "advanced") continue;
      if (chosen === "stopped") return;
      await park(app, "entry", {
        modelState: { unavailable: "unavailable", no_model: "no_model" }[chosen] ?? "undecided",
      });
      return;
    }
    if (!stopped()) await waitAt(app, driver, "page_limit");
  }
  // A login batch is running: the application gives the command queue back after this page
  // and goes on from the next one in its next turn.
  function yieldAfterPage(app, pageNumber) {
    if (!yieldPages() || stopped()) return false;
    resumeAt.set(app.id, pageNumber + 1);
    continuing.add(app.id);
    return true;
  }
  // The rules' way in on a page with no form: "Autofill with Resume" first, then "Apply
  // Manually", then a plain Apply, each only when it is the one of its kind and sends nothing.
  function ruleEntryOf(page) {
    const entries = (page.entries ?? []).filter(
      (entry) =>
        ["resume", "manual", "apply"].includes(entry.kind) &&
        !entry.directSubmit &&
        !entry.disabled,
    );
    for (const kind of data.resume ? ["resume", "manual", "apply"] : ["manual", "apply"]) {
      const matches = entries.filter((e) => e.kind === kind);
      if (matches.length) return matches.length === 1 ? matches[0] : null;
    }
    return null;
  }
  // The same, or the control chosen on this place before, for the agent's suggest_entry.
  function ruleEntry(page) {
    const entry = ruleEntryOf(page);
    if (entry) return { text: entry.text, why: `the rules' ${entry.kind} entry` };
    const remembered = recallChoice(data.choiceMemory, {
      kind: "entry",
      place: placeOf(page),
      step: page.step,
    });
    return remembered ? { text: remembered, why: "chosen on this page before" } : null;
  }
  // The agent's own way to the form on a page with no form (agent/tools.js ENTRY_TOOLS).
  async function agentEntry(app, driver, page) {
    if (typeof driver.controls !== "function") return null;
    at("list_controls");
    // Every control on the page: read_page names each (a way in, one that sends at once …)
    // and the program checks every step the agent takes.
    const controls = ((await driver.controls()) ?? []).slice(0, 40);
    // Nothing to press or follow (a blank or browser error page): no session for it.
    if (!controls.length || /^chrome-error:/u.test(String(page.url ?? ""))) return null;
    const outcome = await agentPass(app, driver, page, { entry: controls });
    if (outcome === "advanced") return "advanced";
    if (outcome === "stop") return "stopped";
    if (outcome === "unavailable") return "unavailable";
    return "undecided";
  }
  async function submit(app, driver) {
    const hash = await hashResume(data.resume);
    if (hash !== app.resumeSha256 || hash !== app.approval.resumeSha256) {
      move(app, "submitting", { currentResumeSha256: hash }); // Core redirects mismatches to filling.
      await replay(app);
      return;
    }
    // The person approved this application: nothing of its sending is held.
    driver.holdSends?.(false);
    at("read_page");
    const page = await driver.read();
    page.route = app.pageRoute ?? "entry";
    if (await guard(app, page, driver)) return;
    const changed = [];
    const fields = fieldsForPage(app, page);
    const approved = app.approvedAnswers ?? [];
    // Steps the person already approved and sent (step_sends) are behind: their answers are
    // not looked for on this page.
    const sent = new Set(app.sentPages ?? []);
    changed.push(
      ...missingPathAnswers(
        (app.pathFields ?? app.observedFields ?? []).filter((f) => !sent.has(f.pageIdentity)),
        approved,
      ),
    );
    for (const answer of approved.filter((a) => !sent.has(a.page))) {
      // Current review pages must expose every approved answer. Missing evidence is not equality.
      const candidates = fields.filter(
        (f) => f.key === answer.fieldKey && resolutionSignature(f) === answer.signature,
      );
      // A read-only summary may expose no controls at all. Its approved path still
      // needs a complete per-field readback; partially missing form fields fail closed.
      const summaryEvidence =
        app.approvedControlCount === 0 &&
        !fields.length &&
        reviewPage(page) &&
        (app.pathFields ?? []).some(
          (f) =>
            f.key === answer.fieldKey &&
            resolutionSignature(f) === answer.signature &&
            equal(f.value, answer.answer),
        );
      if (
        !summaryEvidence &&
        (candidates.length !== 1 || !equal(candidates[0].value, answer.answer))
      )
        changed.push(answer.question);
    }
    if (
      !equal(app.answers, app.approvedAnswers) ||
      fields.some(
        (f) =>
          !app.approvedAnswers.some(
            (a) => a.fieldKey === f.key && a.signature === resolutionSignature(f),
          ),
      )
    )
      changed.push("Answer set changed / 答案已变化");
    const buttons = forwardButtons(page);
    const button = buttons.length === 1 ? buttons[0] : null;
    if (changed.length || page.errors?.length || !button || button.ambiguous || button.disabled) {
      move(app, "ready_for_approval", {
        reason: changed.length ? "answers_changed" : "submission_not_ready",
      });
      app.errors = [...changed, ...(page.errors ?? [])];
      return;
    }
    if (stopped()) return;
    const finalHash = await hashResume(data.resume);
    if (stopped()) return;
    move(app, "submitting", { currentResumeSha256: finalHash });
    if (app.state !== "submitting") {
      await replay(app);
      return;
    }
    await save();
    // From this durable intent to outcome classification, pause/withdraw/shutdown cannot interrupt.
    try {
      const click = await driver.click(button.kind, button.text, { submitting: true });
      if (click?.ok === false) {
        move(app, "failed", { evidence: "confirmed_not_submitted", reason: "submit_not_clicked" });
        move(app, "resolving_entry");
        move(app, "filling");
        move(app, "ready_for_approval");
        app.errors = ["Submit was not clicked / 未点击提交"];
        return;
      }
      let result = await driver.read();
      // Workday can keep its Review page, Submit button included, on screen for some seconds
      // after the click; read again for a while before calling the outcome unknown.
      for (
        let wait = 0;
        wait < 8 &&
        result.platform === "workday" &&
        !result.errors?.length &&
        !result.confirmation?.text &&
        !result.completedApplication &&
        result.navigation?.submit?.buttons?.length;
        wait++
      ) {
        await new Promise((resolve) => setTimeout(resolve, submitRereadMs));
        result = await driver.read();
      }
      // Workday's "completed" address is a receipt only here, right after the approved submit.
      const completed = result.platform === "workday" && result.completedApplication === true;
      // An approved Next that sent this step (step_sends) and led to a further step of the
      // form: nothing says the application was sent; that step is filled as usual and its own
      // last button waits for approval again.
      const furtherStep =
        app.stepSend &&
        button.kind === "next" &&
        !result.errors?.length &&
        !result.confirmation?.text &&
        !completed &&
        (result.fields ?? []).some((f) => !f.disabled && !f.readOnly) &&
        pageKey({ ...result, route: page.route }) !== pageKey(page);
      if (furtherStep) {
        delete app.stepSend;
        // What the person approved was sent with this step: those pages are behind.
        app.sentPages = [
          ...new Set([...(app.sentPages ?? []), ...approved.map((a) => a.page)]),
        ].slice(-50);
        app.clickedPages = [...(app.clickedPages ?? []), pageKey(page)];
        app.pageRoute = pageKey(page);
        move(app, "filling");
        logStep(app, "step_sent", { layer: "rules", outcome: "next_step" });
        return;
      }
      // Errors outrank generic thank-you copy. A reliable rejected response is supplied by the driver.
      if (result.errors?.length && result.submissionRejected === true) {
        move(app, "failed", { evidence: "confirmed_not_submitted", reason: "submission_rejected" });
        move(app, "resolving_entry");
        move(app, "filling");
        move(app, "ready_for_approval");
        app.errors = result.errors;
      } else if (
        !result.errors?.length &&
        (result.confirmation?.text || completed) &&
        !result.fields?.length &&
        !result.navigation?.submit?.buttons?.length
      ) {
        const receipt = {
          url: await driver.currentUrl(),
          title: result.title,
          text: (result.confirmation?.text ?? "Workday 显示申请已完成").slice(0, 200),
        };
        move(app, "submitted", { evidence: receipt });
        app.receipt = receipt;
        app.jobStatusSynced = false;
        await save();
        await syncJob(app);
      } else move(app, "submit_unknown", { reason: "unrecognized_result" });
    } catch {
      if (app.state === "submitting")
        move(app, "submit_unknown", { reason: "submission_interrupted" });
    }
  }
  function beginBatch() {
    // Skipped sites are asked again at the next preparation (PRD 7).
    for (const item of data.logins)
      if (item.status === "deferred") {
        item.status = "pending";
        for (const id of item.applicationIds) {
          const app = data.applications.find((a) => a.id === id);
          if (app?.reason === "login_skipped") app.reason = null;
        }
      }
    data.loginPrep = {
      ...data.loginPrep,
      status: "logging_in",
      sites: data.logins.map((l) => l.siteKey),
      startedAt: now(),
    };
  }
  function runtimeIssue(app, error) {
    // Do not persist site exception text: it can contain input values or script arguments.
    app.runtimeIssue = "runtime_unavailable";
    app.runtimeStep = {
      ...(step ?? { name: "unknown" }),
      code: RUNTIME_CODES.has(error?.message) ? error.message : "other",
      at: now(),
    };
  }
  function clearRuntimeIssue(app) {
    delete app.runtimeIssue;
    delete app.runtimeStep;
  }
  // Returns false when the entry is blocked. Nothing on the site is filled here.
  async function resolveApplication(app) {
    at("resolve_entry");
    const entry = await resolveEntry(app);
    // A job board's one-press application waits for the person's approval with the others
    // ("在招聘网站上投递"); nothing on the board is opened before.
    if (entry.blocked === "on_board" && entry.board && boardApply) {
      app.board = {
        sourceId: entry.board.sourceId,
        name: entry.board.name,
        action: entry.board.action ?? "",
        // The board's own send words the approval names; no other control is ever pressed.
        captions: entry.board.captions ?? [],
        url: entry.board.url ?? app.entryUrl,
      };
      delete app.detail;
      move(app, "filling");
      move(app, "ready_for_approval");
      return false;
    }
    if (entry.blocked) {
      move(app, "blocked", { reason: entry.blocked });
      app.detail = entry.reason;
      // How many apply controls were seen, never their text, so a blocked entry can be checked.
      if (Number.isInteger(entry.seen)) app.entryCheck = { seen: entry.seen };
      return false;
    }
    let key;
    try {
      key = siteKey(entry.url);
    } catch {
      move(app, "blocked", { reason: "needs_adapter" });
      app.detail = "The site's account could not be identified / 无法识别此网站的账号";
      return false;
    }
    // Where the job was found, then where its application is (LinkedIn → the company's site).
    app.route = mergeRoute(app.route ?? [hostOf(app.entryUrl)], [hostOf(entry.url)]);
    app.entryUrl = entry.url;
    app.siteKey = key;
    move(app, "filling");
    return true;
  }
  // Workday accounts are per company and its pages show no password field until sign-in,
  // so only a signed-in marker, or a session this program saw succeed, counts as signed in.
  function loginDecision(app, page) {
    const blockers = page.blockers ?? {};
    if (page.supported === false) return { login: false };
    const route = routeFor(app, recognizePageState(page) ?? "unknown");
    if (blockers.loginRequired || page.humanRequired) return { login: true, route };
    const signedIn = page.signedIn === true || page.accountMarker === true;
    if ((page.platform ?? sitePlatform(app.siteKey)) === "workday")
      return signedIn || data.sites[app.siteKey]?.sessionValid === true
        ? { login: false, signedIn: true }
        : { login: true, route };
    return { login: false, signedIn };
  }
  function applyDecision(app, decision) {
    if (decision.login) {
      Object.assign(app, updateLoginProgress(app, { sessionValid: false }));
      rememberSite(app.siteKey, { sessionValid: false });
      app.loginPending = true;
      move(app, "needs_login");
      enqueueLogin(data.logins, app, "prepared", decision.route);
      return;
    }
    if (decision.signedIn) {
      Object.assign(app, updateLoginProgress(app, { accountCreated: true, sessionValid: true }));
      rememberSite(app.siteKey, { accountCreated: true, sessionValid: true });
    }
  }
  // Opens and reads the entry page only: no field is filled and nothing is clicked.
  // The application's own hidden window is reused later by filling or by its login.
  async function probeLogin(app, decisions) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const known = decisions.get(app.siteKey);
      if (known) return applyDecision(app, known);
      const driver = await driverFor(app);
      at("read_page");
      const page = await driver.read();
      if (ATS.includes(page.platform)) {
        let destination = app.siteKey;
        try {
          destination = siteKey(page.url);
        } catch {}
        if (destination !== app.siteKey && (app.entryRebinds ?? 0) < 3) {
          app.entryRebinds = (app.entryRebinds ?? 0) + 1;
          app.route = mergeRoute(app.route ?? [hostOf(app.entryUrl)], [hostOf(page.url)]);
          app.siteKey = destination;
          app.entryUrl = page.url;
          await driver.close();
          drivers.delete(app.id);
          continue;
        }
      }
      await keepJobPage(app, page);
      // An entry that sends at once, a closed job or a used-up limit is never worth a sign-in:
      // the application stops here, before one is asked for (the page's own, not the site's).
      const stop = PAGE_STOPS.find(([key]) => page.blockers?.[key]);
      if (stop) {
        move(app, "blocked", { reason: stop[1] });
        await driver.close();
        drivers.delete(app.id);
        return;
      }
      const decision = loginDecision(app, page);
      decisions.set(app.siteKey, decision);
      return applyDecision(app, decision);
    }
  }
  async function prepareOne(app, decisions) {
    if (app.state !== "queued") return;
    activeId = app.id;
    step = null;
    try {
      move(app, "resolving_entry");
      if (await resolveApplication(app)) await probeLogin(app, decisions);
      clearRuntimeIssue(app);
    } catch (error) {
      // Filling retries the entry; preparation never shows a window for a failed probe.
      runtimeIssue(app, error);
    } finally {
      activeId = null;
      step = null;
      data.loginPrep.resolved++;
      await save();
    }
  }
  async function prepare() {
    // An application on a site a search is reading waits there: not even its entry is opened.
    const ids = await serial(() =>
      data.applications.filter((a) => a.state === "queued" && !searchingSite(a)).map((a) => a.id),
    );
    if (!ids.length) return [];
    // During a login batch new applications are resolved too (A-19), and the batch's own
    // progress is left as it is.
    const duringBatch = await serial(() => data.loginPrep.status === "logging_in");
    await serial(async () => {
      if (duringBatch) return;
      data.loginPrep = {
        ...data.loginPrep,
        status: "resolving",
        resolved: 0,
        total: ids.length,
        startedAt: now(),
      };
      await save();
    });
    const decisions = new Map();
    try {
      for (const id of ids) {
        if (stopped()) break;
        await serial(() => prepareOne(find(id), decisions));
      }
    } finally {
      await serial(async () => {
        if (data.loginPrep.status !== "resolving") return;
        data.loginPrep = {
          ...data.loginPrep,
          status: data.logins.length && !login.isActive() ? "awaiting_start" : "idle",
        };
        await save();
      });
    }
    return ids.filter((id) => data.applications.find((a) => a.id === id)?.runtimeIssue);
  }
  // Job boards: one record per board (data.boards[sourceId]). A day is the local calendar day.
  const dayOf = (iso) => {
    const d = new Date(iso);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const boardRecord = (sourceId) => (data.boards[sourceId] ??= {});
  const boardSentToday = (record) => (record.day === dayOf(now()) ? (record.sent ?? 0) : 0);
  // How long an approved board application still waits: 0 now, Infinity until the person acts
  // (the board asked to stop) or until tomorrow (the day's presses are used up).
  function boardWait(app) {
    const record = boardRecord(app.board.sourceId);
    if (record.stopped) return Infinity;
    if (boardSentToday(record) >= boardDailyCap) return Infinity;
    if (!record.lastAt) return 0;
    return Math.max(0, Date.parse(record.lastAt) + boardGapMs - Date.parse(now()));
  }
  // The board said stop (a check, "操作过于频繁", a sign-in): every approved application of it
  // goes back to 待批准, unpressed, and nothing more is pressed there until the person approves
  // again.
  function stopBoard(sourceId, reason, text = "") {
    boardRecord(sourceId).stopped = { reason, at: now(), ...(text ? { text } : {}) };
    for (const other of data.applications)
      if (other.board?.sourceId === sourceId && other.state === "approved")
        move(other, "ready_for_approval", {
          reason: reason === "signin" ? "board_signin" : "board_stopped",
        });
  }
  async function boardSubmit(app) {
    if (boardWait(app) > 0) return;
    const record = boardRecord(app.board.sourceId);
    let pressed = false;
    at("board_click");
    const result =
      (await boardApply(clone({ ...app, boardUrl: app.board.url }), {
        // Only the board's own send words the approval named (立即沟通 on BOSS直聘 …).
        expected: app.board.captions?.length
          ? app.board.captions
          : (boardSite(app.board.url)?.captions ?? []),
        // The durable intent comes first: a crash after this is "结果未知", never a retry. A
        // 暂停 pressed while the page loaded, or an approval taken back, means no press.
        beforeClick: async () => {
          if (stopped() || app.state !== "approved") return false;
          move(app, "submitting", { currentResumeSha256: app.resumeSha256 });
          pressed = true;
          const day = dayOf(now());
          if (record.day !== day) Object.assign(record, { day, sent: 0 });
          record.sent = (record.sent ?? 0) + 1;
          record.lastAt = now();
          await save();
          return true;
        },
      })) ?? {};
    const page = result.page ?? {};
    const receipt = {
      url: page.url ?? app.board.url,
      title: String(page.title ?? "").slice(0, 120),
      text: String(page.sentText || (result.outcome === "already" ? "之前已投递" : "")).slice(
        0,
        200,
      ),
    };
    if (result.outcome === "busy") {
      record.busyAt = now();
      return;
    }
    delete record.busyAt;
    if (result.outcome === "stopped") return;
    // Pressed nothing after all (the page changed between the read and the press): back to the
    // approval list, the day's count given back.
    if (pressed && result.clicked === false) {
      record.sent = Math.max(0, (record.sent ?? 1) - 1);
      move(app, "failed", { evidence: "confirmed_not_submitted" });
      move(app, "resolving_entry");
      await resolveApplication(app);
      if (app.state === "ready_for_approval") app.reason = "board_changed";
      return;
    }
    if (["sent", "already"].includes(result.outcome)) {
      if (app.state === "approved")
        move(app, "submitting", { currentResumeSha256: app.resumeSha256 });
      move(app, "submitted", { evidence: receipt });
      app.receipt = receipt;
      app.jobStatusSynced = false;
      await syncJob(app);
      return;
    }
    if (pressed) {
      // Pressed, and the page shows no clear answer or asks for more: the person checks.
      move(app, "submit_unknown", {
        reason:
          result.outcome === "needs_person"
            ? "board_needs_person"
            : result.outcome === "signin"
              ? "board_signin"
              : "board_unknown",
      });
      if (result.outcome === "stop") stopBoard(app.board.sourceId, result.stop ?? "risk");
      if (result.outcome === "signin") stopBoard(app.board.sourceId, "signin");
      return;
    }
    // A chat with this recruiter is there already (继续沟通): the person looks at it.
    if (result.outcome === "chatted") {
      move(app, "ready_for_approval", { reason: "board_chatted" });
      return;
    }
    if (result.outcome === "closed") {
      move(app, "ready_for_approval");
      move(app, "blocked", { reason: "closed" });
      return;
    }
    if (result.outcome === "stop" || result.outcome === "signin") {
      stopBoard(
        app.board.sourceId,
        result.outcome === "signin" ? "signin" : (result.stop ?? "risk"),
      );
      return;
    }
    // The button was not the one approved, or the page did not load: nothing was pressed.
    move(app, "ready_for_approval", {
      reason: result.outcome === "mismatch" ? "board_changed" : "board_failed",
    });
  }
  async function process(app) {
    if (terminal.has(app.state) || app.loginPending || selfOpen(app)) return;
    activeId = app.id;
    step = null;
    modelDown = false;
    agentDown = false;
    agentActive = await agentEnabled();
    lateAnswers = 0;
    try {
      if (app.state === "queued") move(app, "resolving_entry");
      if (app.state === "resolving_entry" && !(await resolveApplication(app))) return;
      if (stopped()) return;
      // An approved application on a job board: its one button, in the board's own session.
      if (app.board) {
        if (app.state === "approved") await boardSubmit(app);
        return;
      }
      if (app.state === "approved" && (!drivers.has(app.id) || drivers.get(app.id).isClosed?.())) {
        // Its window was closed (too many waiting, unused too long, a restart): the form is
        // filled again, and the same answers as approved go on to Submit without a second
        // approval. Submit still checks every answer on the page. Steps already sent to the
        // site are never sent again, so such an application is approved again by the person.
        const refill =
          app.approvedAnswers && !app.sentPages?.length
            ? {
                answers: clone(app.approvedAnswers),
                controlCount: app.approvedControlCount,
                resumeSha256: app.approval?.resumeSha256 ?? null,
              }
            : null;
        move(app, "ready_for_approval", { reason: "window_lost" });
        move(app, "filling");
        if (refill) app.approvedRefill = refill;
      }
      const driver = await driverFor(app);
      await hide(driver);
      if (app.state === "approved") await submit(app, driver);
      const filling = app.state === "filling";
      if (filling)
        await fill(
          app,
          drivers.get(app.id) === driver && !driver.isClosed?.() ? driver : await driverFor(app),
        );
      // Filled again with exactly what was approved (above): sent as approved.
      if (filling && app.state === "approved" && !stopped())
        await submit(app, await driverFor(app));
      clearRuntimeIssue(app);
    } catch (error) {
      // The card says what went wrong; the window opens only when the person asks for it.
      runtimeIssue(app, error);
    } finally {
      activeId = null;
      step = null;
      await trimWindows().catch(() => {});
      await save();
    }
  }
  // "自己去投": an application the program cannot finish is applied for by the person, in the
  // program's own window. The program fills, once, the empty fields the answer bank can answer on
  // the page that is open; it never clicks, navigates or submits, and declarations, disclosures
  // and self-identification stay the person's. Only the person's "我已投递" marks it applied.
  function selfApplicable(app) {
    return (
      ["blocked", "failed"].includes(app.state) ||
      (app.state === "waiting_answers" &&
        (app.manualTask?.type === "manual_page" ||
          app.reason === "needs_stronger_model" ||
          AGENT_STOPS.has(app.reason)))
    );
  }
  // A declaration, consent or disclosure; a field that cannot be classified counts as one.
  const personalOnly = (field, app) => {
    try {
      return (
        matchQuestion(field, emptyAnswerBank(), app ? choiceContext(app, field) : {}).status ===
        "user_only"
      );
    } catch {
      return true;
    }
  };
  async function selfFill(app, driver) {
    at("read_page");
    const page = await driver.read({ cookies: false });
    const blockers = page.blockers ?? {};
    if (
      blockers.captcha ||
      blockers.loginRequired ||
      page.humanRequired ||
      (page.platform === "workday" && page.pageKind === "voluntary")
    )
      return 0;
    const raws = new Map(page.fields.map((f) => [f.key, f]));
    const fields = applicationFields(
      page.fields.map((f) => ({ ...f, pageIdentity: "self_apply" })),
      [],
    ).map((normalized) => {
      const field = { ...normalized };
      for (const flag of CONTROL_HINTS)
        if (raws.get(field.key)?.[flag] === true) field[flag] = true;
      return field;
    });
    const filled = [];
    for (const field of fields) {
      const raw = raws.get(field.key);
      if (
        !raw?.locator ||
        raw.disabled ||
        raw.readOnly ||
        field.type === "file" ||
        field.type === "password" ||
        ["voluntary", "declaration", "consent"].includes(field.sectionType) ||
        !emptyValue(field.value) ||
        // A declaration, consent or disclosure stays the person's here, even one answered before.
        personalOnly(field, app)
      )
        continue;
      const expected = expectedFor(app, field, page);
      if (expected.status !== "fill" || emptyValue(expected.value)) continue;
      at("fill_field", { fieldType: field.type });
      const outcome = (
        await driver.fill(
          [fillPlan(field, raw.locator, expected.value)],
          ...(page.platform === "workday" ? [{ optionTimeoutMs: 4000 }] : []),
        )
      )?.[0];
      if (outcome?.ok) filled.push(field.key);
    }
    if (!filled.length) return 0;
    // Count only what the page now shows.
    at("read_back");
    const after = await driver.read({ cookies: false });
    return filled.filter((key) => !emptyValue(after.fields?.find((f) => f.key === key)?.value))
      .length;
  }
  // Fields this program already filled on the page it stopped on ("请你在窗口里填").
  async function ownFilled(app, driver) {
    at("read_page");
    const page = await driver.read({ cookies: false });
    return page.fields.filter(
      (f) =>
        !emptyValue(f.value) &&
        (app.writtenFields ?? []).some((w) => w.fieldKey === f.key && equal(w.value, f.value)),
    ).length;
  }
  const onLinkedIn = (url) => {
    try {
      return /(^|\.)linkedin\.com$/iu.test(new URL(url).hostname);
    } catch {
      return false;
    }
  };
  const selfNotice = (filled) =>
    filled
      ? `已代填 ${filled} 栏 · 投递后回 Career Radar 点「我已投递」`
      : "手动投递 · 投递后回 Career Radar 点「我已投递」";
  async function openSelf(app) {
    // A LinkedIn job page (Easy Apply, or no company link found) or a job board's page (where
    // 投递 sends the board's resume) is only opened, never filled.
    const board = boardSite(app.entryUrl);
    if (onLinkedIn(app.entryUrl) || board) {
      at("open_page");
      if (openSourcePage) await openSourcePage(clone(app));
      else await show(await driverFor(app));
      app.selfApply = board
        ? { status: "open", filled: 0, board: board.name, at: now() }
        : { status: "open", filled: 0, linkedin: true, at: now() };
      return;
    }
    if (!app.siteKey)
      try {
        app.siteKey = siteKey(app.entryUrl);
      } catch {
        throw new TypeError("This address cannot be opened / 无法打开申请网址，请到网站手动投递");
      }
    const current = drivers.get(app.id);
    // A page the program stopped on keeps what was filled; anything else starts from the entry.
    const reused =
      app.state === "waiting_answers" &&
      Boolean(current && !current.isClosed?.()) &&
      !login.ownsDriver(current);
    if (!reused) {
      if (current && !current.isClosed?.() && !login.ownsDriver(current)) await current.close();
      drivers.delete(app.id);
      locators.delete(app.id);
    }
    const driver = await driverFor(app);
    if (!reused) {
      at("read_page");
      // The person's own window: never clicked in, not even a cookie notice.
      const page = await driver.read({ cookies: false });
      if (loginDecision(app, page).login) {
        // Sign in first, in the login window; the application page opens after it.
        Object.assign(app, updateLoginProgress(app, { sessionValid: false }));
        enqueueLogin(data.logins, app, "self_apply");
        app.selfApply = { status: "login", filled: 0, reused: false, at: now() };
        await save();
        at("login_window");
        selfLogin = true;
        try {
          await login.action(app.siteKey, { action: "open" });
        } finally {
          selfLogin = false;
          // A batch window this replaced, and none opened: filling is not left on hold.
          await drained();
        }
        return;
      }
    }
    const filled = (reused ? await ownFilled(app, driver) : 0) + (await selfFill(app, driver));
    app.selfApply = { status: "open", filled, reused, at: now() };
    driver.notice?.(selfNotice(filled));
    await show(driver);
  }
  // After a sign-in that "自己去投" asked for, open the application page itself.
  async function continueSelfApply() {
    for (const app of data.applications) {
      if (
        app.selfApply?.status !== "login" ||
        data.logins.some((l) => l.applicationIds.includes(app.id))
      )
        continue;
      try {
        await openSelf(app);
      } catch {
        // The card stays; "自己去投" can be pressed again.
        app.selfApply = { status: "open", filled: 0, at: now() };
      }
      await save();
    }
  }
  async function endSelf(app, { submitted }) {
    const linkedin = app.selfApply?.linkedin === true;
    const reused = app.selfApply?.reused === true;
    data.logins = data.logins
      .map((l) => ({ ...l, applicationIds: l.applicationIds.filter((v) => v !== app.id) }))
      .filter((l) => l.applicationIds.length);
    try {
      await login.closeIfRemoved();
    } catch {
      /* The login window is already gone. */
    }
    // A batch whose open sign-in was this one goes on to its next site, or ends. The logins
    // already changed, so a window that cannot open does not undo 我已投递 / 没投，先关掉.
    await openNextLogin();
    const driver = drivers.get(app.id);
    if (driver && !driver.isClosed?.() && !login.ownsDriver(driver)) {
      driver.notice?.(null);
      // The program's own stopped page stays for its "继续"; any other window is closed.
      if (reused && !submitted) await hide(driver);
      else {
        await driver.close();
        drivers.delete(app.id);
        locators.delete(app.id);
      }
    }
    // A stopped application whose page was not kept starts again from its entry next run.
    if (!submitted && !reused && app.state === "waiting_answers") {
      await replay(app);
      app.errors = [];
      move(app, "filling");
    }
  }
  function kick() {
    if (stopped()) return;
    requested = true;
    if (running) return;
    running = (async () => {
      do {
        requested = false;
        const visited = new Set();
        // Turns in this pass: an application that yielded after a page goes behind the others.
        const turns = new Map();
        while (!stopped()) {
          // Every new application's entry is found, and its sign-in asked for, before filling.
          // A failed entry or probe waits for the next run instead of being retried at once.
          for (const id of await prepare()) visited.add(id);
          if (stopped()) break;
          const id = await serial(
            () =>
              data.applications
                .filter(
                  (a) =>
                    !visited.has(a.id) &&
                    !a.loginPending &&
                    !selfOpen(a) &&
                    !heldSite(a) &&
                    !searchingSite(a) &&
                    !(a.board && a.state === "approved" && boardWait(a) > 0) &&
                    ["resolving_entry", "filling", "approved"].includes(a.state),
                )
                .sort((a, b) => (turns.get(a.id) ?? 0) - (turns.get(b.id) ?? 0))[0]?.id,
          );
          if (!id) break;
          visited.add(id);
          await serial(() => process(find(id)));
          turns.set(id, (turns.get(id) ?? 0) + 1);
          if (continuing.delete(id)) visited.delete(id);
        }
      } while (requested && !stopped());
    })()
      .catch(() => {
        paused = true;
      })
      .finally(() => {
        running = null;
        scheduleBoard();
        void serial(trimWindows).catch(() => {});
      });
  }
  // Windows left unused are closed even while nothing runs.
  const windowTimer = setInterval(
    () => void serial(trimWindows).catch(() => {}),
    Math.max(1000, Math.min(60_000, windowIdleMs)),
  );
  windowTimer.unref?.();
  // The next press on a board comes when its gap is over: one timer, for the soonest.
  let boardTimer = null;
  function scheduleBoard() {
    if (boardTimer || stopped() || !data) return;
    const waiting = data.applications.filter((a) => a.board && a.state === "approved");
    const waits = waiting.map(boardWait).filter((ms) => ms > 0 && Number.isFinite(ms));
    // A board at its day's cap goes on after local midnight; one a search held, in a minute.
    const clock = new Date(now());
    const midnight =
      new Date(clock.getFullYear(), clock.getMonth(), clock.getDate() + 1).getTime() -
      clock.getTime();
    for (const app of waiting) {
      const record = boardRecord(app.board.sourceId);
      if (!record.stopped && boardSentToday(record) >= boardDailyCap) waits.push(midnight);
      else if (record.busyAt) waits.push(60_000);
    }
    if (!waits.length) return;
    boardTimer = setTimeout(
      () => {
        boardTimer = null;
        kick();
      },
      Math.min(...waits) + 50,
    );
    boardTimer.unref?.();
  }
  const api = {
    state: () =>
      serial(async () => {
        const review = await reviewOn();
        const listed = todos();
        const reviews = review ? reviewItems(listed.items) : [];
        // An application whose checklist is not done is not offered for approval.
        const open = new Set(
          reviews.filter((r) => r.rows.some(openRow)).map((r) => r.applicationId),
        );
        const items = listed.items.filter(
          (item) =>
            item.type !== "approval" ||
            !(item.members ?? []).some((m) => open.has(m.applicationId)),
        );
        return {
          applications: clone(data.applications),
          todo: clone([...items, ...reviews]),
          diagnostics: listed.diagnostics,
          loginQueue: clone(data.logins),
          loginPrep: clone(data.loginPrep),
          // Per job board: the online resume looked over, today's presses, a stop it asked for.
          boards: Object.fromEntries(
            Object.entries(data.boards ?? {}).map(([id, record]) => [
              id,
              {
                resumeConfirmed: Boolean(record.resumeConfirmedAt),
                sentToday: boardSentToday(record),
                dailyCap: boardDailyCap,
                stopped: record.stopped ? clone(record.stopped) : null,
              },
            ]),
          ),
          runtime: { paused, running: Boolean(running), activeId, held: heldByPerson },
          answerBank: {
            factCount: data.bank.facts.length,
            resumeReview: data.bank.resumeReview ?? null,
          },
          resume: data.resume
            ? { filename: data.resume.filename, sha256: data.resume.sha256 }
            : null,
          ...(memoryStore.notice() ? { memoryNotice: memoryStore.notice() } : {}),
        };
      }),
    // The preview of a form filled before on the same site: each field, where its answer
    // comes from, and the saved answer's value (shown, never stored with the form memory).
    formPreview: (id) =>
      serial(() => {
        const app = find(id);
        if (!app.formPlan) return null;
        return {
          formKey: app.formPlan.formKey,
          digest: app.formPlan.digest,
          rows: previewRows(app.formPlan, data.bank),
        };
      }),
    // The person saw this preview: fields the rules do not know may be filled from it.
    confirmFormPreview: (id, digest) =>
      serial(async () => {
        const app = find(id);
        if (!app.formPlan || app.formPlan.digest !== digest)
          throw new TypeError("Form preview is stale / 预览已变化，请重新查看");
        app.formPreviewConfirmed = { ...app.formPreviewConfirmed, [app.formPlan.formKey]: digest };
        if (app.state === "waiting_answers" && !selfOpen(app)) move(app, "filling");
        await save();
        kick();
        return { ok: true };
      }),
    // The review list's confirm button (POST /api/apply/review/:id). Each decision goes through
    // the same answer path as a card's "用这个" / "改一下", so templates, types and references
    // are kept as before. It only answers questions and edits written answers: the
    // application goes back to filling, never to approved.
    // 去填写: the application's window is shown (the one hand-fill window: another shown for
    // this is hidden), scrolled to the field with a frame, and read every second until the
    // field is filled; the row is then ticked off by itself (with UNDO_MS to take it back).
    handFill: (id, key) =>
      serial(async () => {
        const app = find(id);
        const item = (app.handItems ?? []).find((i) => i.key === key);
        if (!item || app.state !== "waiting_answers")
          throw new RangeError("Stale pending item / 待办已更新");
        const driver = drivers.get(app.id);
        if (!driver || driver.isClosed?.())
          throw new TypeError("Window unavailable / 申请窗口已关闭，请重新开始这份申请");
        if (handWindow && handWindow !== app.id) {
          const other = drivers.get(handWindow);
          if (other && !other.isClosed?.()) {
            await other.mark?.(null);
            await hide(other);
          }
        }
        handWindow = app.id;
        if (app.handUndone) delete app.handUndone[key];
        await show(driver);
        const locator = item.fieldKey ? locators.get(app.id)?.get(item.fieldKey) : null;
        if (locator) await driver.mark?.(locator, handNote(item));
        if (item.readable !== false) startWatch(app.id, key);
        await save();
        return { ok: true, readable: item.readable !== false };
      }),
    // 撤销 within UNDO_MS of a tick: the row is open again and the same value is not ticked
    // off a second time by itself.
    undoHand: (id, key) =>
      serial(async () => {
        const app = find(id);
        const tickNow = app.handTicks?.[key];
        if (!tickNow || Date.parse(tickNow.at) + undoMs < clock())
          throw new RangeError("Too late to undo / 已超过撤销时限");
        const item = (app.handItems ?? []).find((i) => i.key === key);
        delete app.handTicks[key];
        (app.handUndone ??= {})[key] = clone(tickNow.value);
        if (item?.fieldKey)
          app.windowAnswers = (app.windowAnswers ?? []).filter(
            (w) => !(w.fieldKey === item.fieldKey && w.signature === item.signature),
          );
        const watch = watchers.get(app.id);
        if (watch) clearTimeout(watch.resume);
        await save();
        return { ok: true };
      }),
    confirmReview: async (id, { digest, decisions = [] } = {}) => {
      const { review, checked } = await serial(async () => {
        const app = find(id);
        if (!reviewable(app)) throw new TypeError("Nothing to review / 暂无待办");
        const review = reviewOf(app, todos().items);
        if (review.digest !== digest)
          throw new RangeError("Review changed / 待办已更新，请重新查看");
        return { review, checked: checkDecisions(review, decisions) };
      });
      const factsBefore = await serial(() => new Set((data.bank.facts ?? []).map((f) => f.id)));
      const results = [];
      const keep = [];
      for (const row of review.rows) {
        const decision = checked.get(row.key);
        if (!decision) continue;
        try {
          if (decision.action === "skip") await skipField(id, row);
          else if (HAND_ROW.has(row.kind)) await decideHand(id, row, decision);
          else if (row.kind === "filled" && row.source === "agent_written") {
            const value = decision.action === "edit" ? decision.value : row.value;
            const edited = decision.action === "edit" && !equal(decision.value, row.value);
            if (edited) await editWritten(id, row, decision.value);
            await approveAgentText(id, row, value, edited);
            if (decision.save) keep.push([row, value]);
          } else if (row.kind === "filled") {
            if (decision.action === "edit") {
              await editWritten(id, row, decision.value);
              // From the library and changed here: the library too only when asked.
              if (decision.library) keep.push([row, decision.value, { library: true }]);
            }
            await seenTicks(id, row);
          } else {
            const only = decision.applicationIds
              ? { applicationIds: [id, ...decision.applicationIds] }
              : decision.others
                ? {}
                : { applicationIds: [id] };
            const value = decision.action === "edit" ? decision.value : row.value;
            if (decision.save && row.kind !== "confirm") keep.push([row, value]);
            if (row.kind === "confirm" && decision.action === "use")
              await api.answer(row.todoId, { same: true, polarity: "same", ...only });
            else if (row.kind === "confirm") {
              // Not what the saved answer means here: it becomes a question of its own first.
              await api.answer(row.todoId, { same: false, applicationIds: [id] });
              const replaced = await serial(
                () =>
                  data.replacements.find(
                    (r) =>
                      r.originalId === row.todoId &&
                      r.item.members.some((m) => m.applicationId === id),
                  )?.item.id ?? null,
              );
              if (!replaced) throw new RangeError("Stale pending item / 待办已更新");
              await api.answer(replaced, { value, applicationIds: [id] });
            } else await api.answer(row.todoId, { value, ...only });
          }
          await offerOnly(factsBefore);
          results.push({ key: row.key, ok: true });
        } catch (error) {
          results.push({ key: row.key, ok: false, message: String(error?.message ?? error) });
        }
      }
      // Kept in the library after every answer went in: a new fact can change how the other
      // questions match, and with them the cards those answers went to.
      for (const [row, value, options] of keep)
        if (results.find((r) => r.key === row.key)?.ok) await keepAnswer(id, row, value, options);
      await offerOnly(factsBefore);
      // The last open row decided here (a draft taken with 用这个) after the window rows were
      // ticked: nothing else would start the application again, so it goes on now.
      await serial(async () => {
        const app = data.applications.find((a) => a.id === id);
        if (
          !app ||
          app.state !== "waiting_answers" ||
          !CHECKLIST_WAITS.has(app.reason) ||
          selfOpen(app) ||
          openHand(app).length ||
          reviewOpen(app, todos().items)
        )
          return;
        stopWatch(app.id);
        if (app.manualTask?.type === "manual_page" && app.seenUnreadable === undefined)
          app.seenUnreadable = [];
        delete app.manualTask;
        app.errors = [];
        move(app, "filling");
        await save();
      });
      await serial(async () => {
        if (!memoryStore.isOpen) return;
        const before = reviewStats();
        const after = nextStats(before, review, checked, now());
        for (const [typeId, content] of Object.entries(after)) {
          if (JSON.stringify(before[typeId] ?? null) === JSON.stringify(content)) continue;
          try {
            await memoryStore.put(
              {
                id: recordId("procedure/review_stats", typeId),
                type: "procedure",
                subtype: "review_stats",
                content,
                source: { kind: "program", applicationId: id },
              },
              { by: "program" },
            );
          } catch {
            // The counts only tune the yellow marks; the answers stand without them.
          }
        }
      });
      kick();
      return { ok: true, results, answered: results.filter((r) => r.ok).length };
    },
    // `origin` says how the job came in: shortlist (投递清单), saved (已收藏), jobs (职位页) or
    // import (表格). A job the person withdrew before is left out and named in `removedBefore`,
    // unless `readd` says they confirmed adding it again.
    queue: (applications, { readd = false } = {}) =>
      serial(async () => {
        if (!data.resume) throw new TypeError("Choose a resume first / 请先选择简历文件");
        if (!Array.isArray(applications) || !applications.length)
          throw new TypeError("Applications required / 请选择申请");
        const hash = await hashResume(data.resume);
        // The job's description, for this application's working memory only (job-context.js).
        const jobs = new Map(applications.map((input) => [input.id, input.job ?? null]));
        const candidates = applications.map((input) => ({
          ...createApplication({
            ...input,
            entryUrl: applicationUrl(input.entryUrl),
            resumeSha256: hash,
          }),
          workspaceId: input.workspaceId,
          jobId: input.jobId,
          sourceId: input.sourceId,
          title: input.title,
          origin: ORIGINS.includes(input.origin) ? input.origin : "jobs",
          // Added by 自动填写申请: only such applications are taken back automatically.
          ...(input.auto === true ? { auto: true } : {}),
          resolved: [],
        }));
        const removedBefore = [];
        if (readd) {
          const again = new Set(candidates.map((app) => app.id));
          data.applications = data.applications.filter(
            (a) => !(again.has(a.id) && a.state === "withdrawn"),
          );
        }
        const known = new Map(data.applications.map((a) => [a.id, a]));
        const ids = new Set(known.keys());
        const additions = candidates.filter((app) => {
          if (known.get(app.id)?.state === "withdrawn") removedBefore.push(app.id);
          if (ids.has(app.id)) return false;
          ids.add(app.id);
          return true;
        });
        data.applications.push(...additions);
        for (const app of additions) {
          const context = buildJobContext({ app, job: jobs.get(app.id) });
          if (!context) continue;
          await contextStore.save(app.id, context).catch(() => {});
          jobContextCache.set(app.id, context);
        }
        await save();
        kick();
        return { ok: true, added: additions.length, removedBefore };
      }),
    // Takes back applications that were added automatically but never started: only those
    // still waiting in the queue, so nothing the program or the person did is lost.
    drop: (ids) =>
      serial(async () => {
        const wanted = new Set(Array.isArray(ids) ? ids : []);
        const gone = data.applications.filter(
          (a) => wanted.has(a.id) && a.id !== activeId && notStarted(a),
        );
        if (!gone.length) return { ok: true, dropped: 0 };
        const goneIds = new Set(gone.map((a) => a.id));
        for (const id of goneIds) {
          if (!login.ownsDriver(drivers.get(id))) await drivers.get(id)?.close();
          drivers.delete(id);
          locators.delete(id);
        }
        data.applications = data.applications.filter((a) => !goneIds.has(a.id));
        data.logins = data.logins
          .map((l) => ({ ...l, applicationIds: l.applicationIds.filter((v) => !goneIds.has(v)) }))
          .filter((l) => l.applicationIds.length);
        await login.closeIfRemoved();
        await save();
        return { ok: true, dropped: goneIds.size };
      }),
    // Automatic filling starts here. It never overrides the person's own 暂停, unless the person
    // has just turned 自动填写申请 on (resume), which is their own go-ahead.
    autoRun: async ({ resume = false } = {}) => {
      if (resume) setHeld(false);
      return api.run({ automatic: true });
    },
    // A search ended: applications that waited for its site go on.
    siteFreed: () => {
      if (!paused) kick();
    },
    answer: (id, answer) =>
      serial(async () => {
        const item = todos().items.find((t) => t.id === id);
        if (!item) throw new RangeError("Stale pending item / 待办已更新");
        if (item.type === "login_batch")
          throw new TypeError("Use the login actions / 请用登录卡片上的按钮");
        if (item.type === "self_apply")
          throw new TypeError(
            "Use the card's buttons / 请用卡片上的「我已投递」或「未投递，关闭」",
          );
        if (item.type === "parked" || item.type === "agent_stop")
          throw new TypeError("Use the card's buttons / 请用卡片上的「手动投递」或「查看窗口」");
        if (item.type === "manual_page") {
          // "继续": read what the person filled in the window and go on from this page.
          const app = find(item.applicationId);
          const driver = drivers.get(app.id);
          if (!driver || driver.isClosed?.())
            throw new TypeError("Window unavailable / 请重新打开申请窗口");
          const page = await driver.read();
          page.route = app.pageRoute ?? "entry";
          if (normalizeQuestion(page.step) !== normalizeQuestion(app.currentPage?.step))
            throw new TypeError(
              "The window shows another page / 窗口已切换页面，请返回原页面后再点「继续」",
            );
          const fields = fieldsForPage(app, page);
          const captured = [];
          for (const wanted of (app.fields ?? []).filter((f) => f.windowOnly)) {
            const signature = resolutionSignature(wanted);
            const field = fields.find(
              (f) => f.key === wanted.key && resolutionSignature(f) === signature,
            );
            if (!field)
              throw new TypeError(
                "The window shows another page / 窗口已切换页面，请返回原页面后再点「继续」",
              );
            if (field.required && emptyValue(field.value))
              throw new TypeError("Required field empty / 还有必填项未填写");
            captured.push({ fieldKey: field.key, signature, value: clone(field.value) });
          }
          app.windowAnswers = [
            ...(app.windowAnswers ?? []).filter(
              (w) =>
                !captured.some((c) => c.fieldKey === w.fieldKey && c.signature === w.signature),
            ),
            ...captured,
          ];
          if (page.unreadable?.length)
            app.seenUnreadable = [...new Set([...(app.seenUnreadable ?? []), unreadKey(page)])];
          delete app.manualTask;
          app.errors = [];
          if (app.state === "waiting_answers" && !selfOpen(app)) move(app, "filling");
          await save();
          kick();
          return { ok: true };
        }
        if (["verification", "manual_upload", "validation"].includes(item.type)) {
          const app = find(item.applicationId);
          const driver = drivers.get(app.id);
          if (!driver || driver.isClosed?.())
            throw new TypeError("Window unavailable / 请重新打开申请窗口");
          const page = await driver.read();
          if (item.type === "verification" && page.blockers?.captcha)
            throw new TypeError("Verification still required / 请先在窗口中完成验证");
          if (
            item.type === "manual_upload" &&
            !page.fields.some(
              (f) => f.key === item.field.key && f.type === "file" && f.value?.length,
            )
          )
            throw new TypeError("Upload still required / 请先在窗口中上传文件");
          delete app.manualTask;
          app.errors = [];
          if (app.state === "waiting_answers" && !selfOpen(app)) move(app, "filling");
          await save();
          kick();
          return { ok: true };
        }
        const workspace = await getWorkspace(
          item.workspaceId ??
            data.resume?.workspaceId ??
            data.applications.find((a) => item.waiting?.includes(a.id))?.workspaceId,
        );
        if (item.type === "resume_review" && data.resume)
          workspace.resume = { ...workspace.resume, sha256: await hashResume(data.resume) };
        const result = answerTodo(item, answer, data.bank, { at: now(), workspace });
        for (const resolution of result.resolved ?? []) {
          const field = item.members?.find(
            (m) =>
              m.applicationId === resolution.applicationId && m.field.key === resolution.fieldKey,
          )?.field;
          if (!field) continue;
          if (
            ["select", "radio", "combobox"].includes(field.type) &&
            !Array.isArray(resolution.value) &&
            !matchOptions(resolution.value, field).ok
          )
            throw new TypeError("Answer must match a visible option / 请选择页面上的选项");
          if (field.type === "checkbox" && typeof resolution.value !== "boolean")
            throw new TypeError("Checkbox answer must be boolean / 勾选题只能选是或否");
          if (
            ["text", "textarea", "email", "tel", "date", "month"].includes(field.type) &&
            typeof resolution.value !== "string"
          )
            throw new TypeError("Text answer required / 请填写文字答案");
        }
        // "以后同类题都用这个" on a card with a draft: the answer becomes the person's template
        // for the question's type, and a type the model proposed joins their list.
        const templated =
          item.type === "question" && answer.template === true && item.draft?.template
            ? await keepTemplate(item, answer, result.bank)
            : null;
        const bankChanged = !equal(data.bank.facts, result.bank.facts);
        data.bank = result.bank;
        bankBy = "person";
        if (item.type === "resume_review") chunkConfirmedResume(workspace);
        // A shared answer can change applications outside this card's membership,
        // including ones already approved. They must be filled and approved again.
        if (bankChanged) {
          for (const app of data.applications) {
            if (terminal.has(app.state)) continue;
            await invalidate(
              app,
              (a) => a.source === "answer_bank" || (a.source === "resume" && a.type !== "file"),
            );
          }
        }
        const previous = data.replacements.find((r) => r.item.id === id);
        data.replacements = data.replacements.filter((r) => r.item.id !== id);
        if (result.item) {
          const members = result.item.members;
          result.item.id += `:${[...new Set(members.map((m) => m.applicationId))].sort().join(",")}`;
          data.replacements.push({ originalId: previous?.originalId ?? id, item: result.item });
        }
        const affected =
          item.type === "resume_review"
            ? data.applications.filter((app) => !terminal.has(app.state)).map((app) => app.id)
            : (result.affected ?? []);
        for (const id of affected) {
          const app = find(id);
          const resolved = (result.resolved ?? []).filter((r) => r.applicationId === id);
          app.resolved = [
            ...(app.resolved ?? []).filter(
              (r) =>
                !resolved.some((v) => v.fieldKey === r.fieldKey && v.signature === r.signature),
            ),
            ...resolved,
          ];
          // Re-match ordinary facts, but retain per-application explicit decisions.
          await invalidate(
            app,
            (a) =>
              (item.type === "resume_review" && a.source === "resume" && a.type !== "file") ||
              item.members?.some(
                (m) =>
                  m.applicationId === id &&
                  m.field.key === a.fieldKey &&
                  resolutionSignature(m.field) === a.signature,
              ),
          );
          // The person is applying to it by themselves: it stays as it is until they close it.
          if (selfOpen(app)) continue;
          if (app.state === "approved") move(app, "ready_for_approval");
          if (["waiting_answers", "ready_for_approval"].includes(app.state)) move(app, "filling");
        }
        // A new template can answer questions other applications wait on: they look again.
        if (templated)
          for (const app of data.applications)
            if (app.state === "waiting_answers" && app.reason === "questions" && !selfOpen(app))
              move(app, "filling");
        await save();
        kick();
        return {
          ok: true,
          affected: result.affected ?? [],
          item: result.item ?? null,
          rejected: result.rejected ?? [],
          ...(templated ? { template: templated } : {}),
        };
      }),
    approve: (ids, digests) =>
      serial(async () => {
        if (
          !Array.isArray(ids) ||
          !ids.length ||
          ids.some((id) => find(id).state !== "ready_for_approval")
        )
          throw new TypeError("Applications must be ready / 申请尚未准备好");
        if (ids.some((id) => agentPending(find(id))))
          throw new TypeError(
            "Some answers the assistant wrote wait for your OK in the review list / 还有代填答案待确认",
          );
        // Nothing may be approved while its checklist has an open item (must-fix 2).
        if (await reviewOn()) {
          const items = todos().items;
          if (ids.some((id) => reviewOpen(find(id), items)))
            throw new TypeError("Checklist not done / 还有待办，完成后才能批准");
        }
        if (digests && ids.some((id) => digests[id] !== approvalDigest(find(id))))
          throw new TypeError("Approval summary changed / 内容已变化，请重新查看");
        const hash = await hashResume(data.resume);
        const results = [];
        for (const id of new Set(ids)) {
          const app = find(id);
          // A board sends the resume kept there, not the file: approved once the person has
          // looked over that resume on this board. A new approval lifts a stop the board asked for.
          if (app.board) {
            const record = boardRecord(app.board.sourceId);
            if (!record.resumeConfirmedAt) {
              results.push({ id, approved: false, state: app.state, reason: "board_resume" });
              continue;
            }
            delete record.stopped;
            move(app, "approved", { currentResumeSha256: app.resumeSha256 });
            results.push({
              id,
              approved: app.state === "approved",
              state: app.state,
              reason: null,
            });
            continue;
          }
          move(app, "approved", { currentResumeSha256: hash });
          if (app.state === "approved") {
            app.approvedAnswers = clone(app.answers);
            app.approvedControlCount = app.reviewControlCount;
          } else if (app.state === "filling" && app.resumeUploadRequired) await replay(app);
          results.push({
            id,
            approved: app.state === "approved",
            state: app.state,
            reason: app.reason,
          });
        }
        await save();
        kick();
        return { ok: true, results, approved: results.filter((r) => r.approved).map((r) => r.id) };
      }),
    run: async ({ automatic = false } = {}) => {
      if (!automatic) setHeld(false);
      let started = true;
      await serial(async () => {
        // Checked in turn: a 暂停 pressed while this waited is kept.
        if (automatic && heldByPerson) {
          started = false;
          return;
        }
        paused = false;
        runToken++;
        for (const driver of drivers.values()) driver.beginRun?.(runToken);
        for (const app of data.applications)
          if (app.state === "submitted" && app.jobStatusSynced === false) await syncJob(app);
        // Only the person's 开始处理 tries stopped applications again; an automatic start
        // (after every search) never does, so nothing is retried over and over.
        if (!automatic)
          for (const app of data.applications)
            if (
              app.state === "waiting_answers" &&
              app.reason !== "questions" &&
              // Stopped by a cap or a loop rule: only the person's "再给它一次机会" goes on.
              !AGENT_STOPS.has(app.reason) &&
              !app.manualTask &&
              !selfOpen(app) &&
              (app.reason !== "needs_stronger_model" || app.parked?.modelState === "unavailable")
            )
              move(app, "filling");
        await save();
      });
      if (started) kick();
      return { ok: true, started };
    },
    // The person changed the AI connection or model: applications stopped for the model go on.
    // Only an actual change counts; the same model never re-queues what it could not settle.
    aiChanged: () =>
      serial(async () => {
        // Drafts and types the last model worked out are not kept for the new one.
        pendingDrafts?.clear();
        agentDown = false;
        let resumed = await resumeParked();
        // A wallet resumed or the tiers changed: applications that stopped at the wallet's line
        // go on (they stop again at their next model call if it still holds).
        for (const app of data.applications)
          if (app.state === "waiting_answers" && app.reason === "wallet_paused" && !selfOpen(app)) {
            move(app, "filling", { reason: "wallet_resumed" });
            resumed++;
          }
        if (resumed) {
          await save();
          kick();
        }
        return { ok: true, resumed };
      }),
    // "再给它一次机会": an application the agent stopped gets its caps raised by half, once.
    retryAgent: (id) =>
      serial(async () => {
        const app = find(id);
        if (
          app.state !== "waiting_answers" ||
          !["budget_limit", "no_progress"].includes(app.reason)
        )
          throw new TypeError("Nothing to retry / 无需重试");
        if (!app.agent?.limits || !extendOnce(app.agent.limits))
          throw new TypeError("Already retried once / 已重试过一次，可手动投递");
        for (const page of Object.values(app.agent.pages ?? {})) page.sessions = 0;
        app.agent.stop = null;
        move(app, "filling", { reason: "retry" });
        await save();
        kick();
        return { ok: true };
      }),
    pause: ({ byPerson = true } = {}) => {
      paused = true;
      if (byPerson) setHeld(true);
      return { ok: true, stopping: Boolean(activeId) };
    },
    login: (key, action) => {
      // Opening one site from its own card starts the waiting batch from that site.
      const starting = action?.action === "open" && data?.loginPrep?.status === "awaiting_start";
      if (starting) holding = true;
      return serial(async () => {
        if (starting) beginBatch();
        const item = data.logins.find((l) => l.siteKey === key);
        let result;
        try {
          result = await login.action(key, action);
        } catch (error) {
          if (action?.action === "open" && item && !login.isActive()) {
            if (starting) {
              // The batch never started: it waits for the person's start again, and filling
              // is not held meanwhile.
              const { finishedAt, ...prep } = data.loginPrep;
              data.loginPrep = { ...prep, status: "awaiting_start" };
              holding = false;
              await save();
              kick();
            } else if (data.loginPrep.status === "logging_in" && data.logins.includes(item)) {
              // Mid-batch: this site waits for the next preparation and the batch goes on.
              item.status = "deferred";
              item.reason = "window_unavailable";
              data.logins.splice(data.logins.indexOf(item), 1);
              data.logins.push(item);
              await save();
              await openNextLogin();
            }
          }
          // The program's own messages go back as they are; a site's exception text never.
          if (error instanceof RangeError || error instanceof TypeError) throw error;
          throw new TypeError("Login window unavailable / 登录窗口无法打开，请稍后重试");
        } finally {
          // A batch that opened no window must not keep filling on hold, whatever the action.
          await drained();
        }
        if (action?.action === "skip" && item)
          for (const id of item.applicationIds) {
            const app = data.applications.find((a) => a.id === id);
            if (app?.state === "needs_login") app.reason = "login_skipped";
          }
        if (action?.action === "skip") await save();
        await continueSelfApply();
        kick();
        return result;
      });
    },
    // The person's "start": one login window at a time, filling held until the batch ends.
    startLogins: () => {
      holding = true;
      return serial(async () => {
        if (!data.logins.length) {
          holding = false;
          data.loginPrep = { ...data.loginPrep, status: "idle" };
          await save();
          kick();
          return { ok: true, sites: 0 };
        }
        beginBatch();
        await save();
        let opened = false;
        try {
          await login.openNext();
          opened = true;
        } catch {
          // A site's exception text is never passed on.
        } finally {
          // Whatever happened, filling is not left on hold.
          await drained();
        }
        if (!opened) {
          // No window opened: the batch waits for the person's start again.
          const { finishedAt, ...prep } = data.loginPrep;
          data.loginPrep = { ...prep, status: "awaiting_start" };
          await save();
          throw new TypeError("Login window unavailable / 登录窗口无法打开，请稍后重试");
        }
        return { ok: true, sites: data.loginPrep.sites.length };
      });
    },
    withdraw: (id) =>
      serial(async () => {
        const app = find(id);
        move(app, "withdrawn");
        delete app.selfApply;
        if (!login.ownsDriver(drivers.get(id))) await drivers.get(id)?.close();
        data.logins = data.logins
          .map((l) => ({ ...l, applicationIds: l.applicationIds.filter((v) => v !== id) }))
          .filter((l) => l.applicationIds.length);
        await login.closeIfRemoved();
        data.replacements = data.replacements.flatMap((r) => {
          const members = r.item.members.filter((m) => m.applicationId !== id);
          return members.length
            ? [
                {
                  ...r,
                  item: {
                    ...r.item,
                    members,
                    waiting: [...new Set(members.map((m) => m.applicationId))],
                    waitingCount: new Set(members.map((m) => m.applicationId)).size,
                  },
                },
              ]
            : [];
        });
        await save();
        await openNextLogin();
        return { ok: true };
      }),
    getAnswerBank: () =>
      serial(() => ({
        ...clone(data.bank),
        facts: data.bank.facts.map((fact) => ({
          ...clone(fact),
          labelZh: COMMON_QUESTIONS.find((c) => c.id === fact.commonId)?.labelZh,
        })),
      })),
    showWindow: (id) =>
      serial(async () => {
        const app = find(id);
        const driver = drivers.get(id);
        // A stopped application whose window was closed (a restart) opens at its start page.
        if (
          (!driver || driver.isClosed?.()) &&
          app.state === "waiting_answers" &&
          (app.reason === "needs_stronger_model" || AGENT_STOPS.has(app.reason)) &&
          !selfOpen(app)
        ) {
          await show(await driverFor(app));
          await save();
          return { ok: true };
        }
        // Showing a lost window must not replay an uncertain submit entry.
        if (!driver || driver.isClosed?.())
          throw new TypeError("Window unavailable / 申请窗口已关闭，请到网站核实");
        await show(driver);
        return { ok: true };
      }),
    recordOutcome: (id, { submitted } = {}) =>
      serial(async () => {
        const app = find(id);
        if (app.state !== "submit_unknown" || typeof submitted !== "boolean")
          throw new TypeError("Unknown outcome required / 仅结果未知的申请可核查");
        app.userOutcome = { submitted, at: now() };
        move(app, submitted ? "submitted" : "failed", {
          evidence: submitted ? "user_confirmed_submitted" : "confirmed_not_submitted",
        });
        if (submitted) app.jobStatusSynced = false;
        await save();
        if (submitted) {
          await syncJob(app);
          await save();
        }
        // This is a ledger conclusion, not permission to reopen or retry the application.
        return { ok: true };
      }),
    // Job boards. key is a board (its sourceId) or, for "open", an application:
    // "resume" shows the board's site, where the person looks over their online resume there;
    // "confirm" records that they did (approvals on that board go through from then on);
    // "dismiss" puts away a stop the board asked for; "open" shows an application's job page on
    // its board, for one whose result the person checks. Nothing on a board is pressed here.
    board: (key, { action } = {}) =>
      serial(async () => {
        if (action === "open") {
          const app = find(key);
          if (!app.board) throw new TypeError("Not a job-board application / 不是招聘网站上的申请");
          if (!openSourcePage) throw new TypeError("Window unavailable / 窗口暂不可用");
          await openSourcePage(clone({ ...app, entryUrl: app.board.url }));
          return { ok: true };
        }
        if (!/^[a-z]{2}-[a-z0-9-]+$/u.test(String(key)))
          throw new TypeError("Unknown job board / 未知的招聘网站");
        const record = boardRecord(key);
        if (action === "resume") {
          if (!openBoardHome) throw new TypeError("Window unavailable / 窗口暂不可用");
          await openBoardHome(key);
          return { ok: true };
        }
        if (action === "confirm") record.resumeConfirmedAt = now();
        else if (action === "dismiss") delete record.stopped;
        else throw new TypeError("Unknown action / 未知操作");
        await save();
        return { ok: true };
      }),
    // action: "open" (自己去投), "submitted" (我已投递) or "close" (没投，先关掉).
    selfApply: (id, { action = "open" } = {}) =>
      serial(async () => {
        const app = find(id);
        if (!["open", "submitted", "close"].includes(action))
          throw new TypeError("Invalid action / 操作无效");
        if (action === "open") {
          if (!selfOpen(app) && !selfApplicable(app))
            throw new TypeError(
              "The program is still handling this application / 这份申请仍在处理中",
            );
          const driver = drivers.get(app.id);
          if (app.selfApply?.status === "open" && driver && !driver.isClosed?.()) {
            await show(driver);
            return { ok: true, ...clone(app.selfApply) };
          }
          step = null;
          try {
            await openSelf(app);
          } catch (error) {
            // A site's exception text is never passed on.
            if (error instanceof TypeError && /[㐀-鿿]/u.test(error.message)) throw error;
            throw new TypeError("Window unavailable / 申请窗口无法打开，请稍后重试");
          } finally {
            step = null;
            await save();
          }
          return { ok: true, ...clone(app.selfApply) };
        }
        if (!selfOpen(app)) throw new TypeError("Open it first / 请先点「手动投递」");
        if (action === "close") {
          await endSelf(app, { submitted: false });
          delete app.selfApply;
          // A model change made while the person had it open was skipped for it; it counts now.
          await resumeParked();
          await save();
          kick();
          return { ok: true };
        }
        // Checked before the window closes: a refusal leaves the person's window and card as
        // they were.
        try {
          transitionApplication(app, "submitted", {
            at: now(),
            reason: "self_applied",
            evidence: SELF_APPLIED,
          });
        } catch {
          throw new TypeError(
            "This application cannot be marked as applied now / 暂不能标记为已投递，请先点「未投递，关闭」",
          );
        }
        await endSelf(app, { submitted: true });
        delete app.manualTask;
        app.errors = [];
        // Kept apart from the program's own submissions: no receipt, only the person's word.
        move(app, "submitted", { reason: "self_applied", evidence: SELF_APPLIED });
        app.selfApply = { ...app.selfApply, status: "submitted", at: now() };
        app.jobStatusSynced = false;
        await save();
        await syncJob(app);
        await save();
        return { ok: true };
      }),
    putAnswerBank: (facts, deleteIds = []) =>
      serial(async () => {
        if (!Array.isArray(facts)) throw new TypeError("Facts must be an array / 数据格式无效");
        if (!Array.isArray(deleteIds) || deleteIds.some((id) => typeof id !== "string"))
          throw new TypeError("Invalid deletion / 删除项目无效");
        let bank = {
          ...data.bank,
          facts: data.bank.facts.filter((fact) => !deleteIds.includes(fact.id)),
        };
        for (const fact of facts)
          bank = putFact(bank, { ...fact, confirmedAt: now(), source: "user" }, { at: now() });
        data.bank = bank;
        bankBy = "person";
        for (const application of data.applications) {
          if (terminal.has(application.state)) continue;
          await invalidate(application, (answer) => answer.source === "answer_bank");
          if (application.state === "waiting_answers" && !selfOpen(application))
            move(application, "filling");
        }
        await save();
        kick();
        return clone(bank);
      }),
    setResume: (resume) =>
      serial(async () => {
        data.resume = { ...resume, sha256: await hashResume(resume) };
        await save();
        return { filename: data.resume.filename, sha256: data.resume.sha256 };
      }),
    prepareResume: async (prepare) => {
      const snapshot = await serial(() => ({ bank: clone(data.bank), resume: clone(data.resume) }));
      const result = await prepare(clone(snapshot.bank), clone(snapshot.resume));
      return serial(async () => {
        if (!equal(data.bank, snapshot.bank) || !equal(data.resume, snapshot.resume))
          throw new TypeError(
            "Resume preparation became stale / 简历或答案已变化，请重新生成简历信息",
          );
        data.bank = result.bank;
        await save();
        return result.review ?? null;
      });
    },
    async waitIdle() {
      while (running) await running;
      await queue.idle();
    },
    // Resolves once the resume chunks asked for are in the memory store.
    async waitMemory() {
      await chunks.idle();
      await memoryStore.idle();
    },
    // Resolves once the drafts already asked for are worked out (they never hold up filling).
    async waitDrafts() {
      await pendingDrafts?.idle();
    },
    async shutdown() {
      paused = true;
      clearTimeout(boardTimer);
      boardTimer = null;
      clearInterval(windowTimer);
      for (const id of [...watchers.keys()]) stopWatch(id);
      await api.waitIdle();
      await login.close();
      for (const driver of drivers.values()) await driver.close();
    },
  };
  return api;
}
