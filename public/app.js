// First, so the interface language is set before anything else draws on the page.
import { LANG as INTERFACE_LANGUAGE } from "./i18n.js";
import { runSearchBatches } from "./search-runner.js";
import {
  collapsedByAvailability,
  trackedJob,
  visibleJob,
  filterJobs,
  showTypeFilter,
  collapsedByPreference,
  normalizeCompany,
  companyKey,
  filterCompany,
  jobsForMode,
  shortlistSummaryText,
  shortlistWhyText,
  roleChangeText,
  statedStartText,
  placeText,
  payText,
  placePayFoldText,
} from "./job-visibility.js";
import { waitForReadableSource } from "./login-resume.js";
import { go, goBack, onViewChange, previousWorkView } from "./workflow.js";
import { createApplyView } from "./apply-ui.js";
import { ringState, ringSvg, usageCard } from "./usage-ring.js";
import { createBudgetSettings } from "./budget-settings.js";
import { createPlacePaySettings } from "./place-pay.js";
import {
  FIT_LABELS,
  JOB_STATUSES,
  JOB_STATUS_LABELS,
  JOB_TYPE_LABELS,
  MARKET_LABELS,
  UNKNOWN_TYPE_LABEL,
  labelFor,
} from "./job-labels.js";

const WORKSPACE_ID = "default";
const API = `/api/workspaces/${WORKSPACE_ID}`;
const SVG_NS = "http://www.w3.org/2000/svg";
const STATUSES = JOB_STATUSES;
const STATUS_LABELS = JOB_STATUS_LABELS;
// The same notes as the Excel export (src/domain/xlsx.js), in Chinese; unknown codes show as is.
const NOTE_LABELS = {
  title_role_evidence: "职位名称与岗位相符",
  description_skill_evidence: "职位描述提到相关技能",
  adjacent_role_evidence: "相关岗位",
  limited_role_evidence: "直接依据较少",
  source_company_normalized: "公司名已按网站原文整理",
  source_company_unresolved: "网站未给出可用的公司名",
};
const FOLD_LABELS = {
  not_named: "标题不含目标岗位",
  too_old: "发布超过 3 周",
  timing: "开始时间不符",
  duplicate: "重复",
  tracked_copy: "与已收藏/已投递重复",
  full_time_before_graduation: "毕业前的全职岗位",
  company_cap: "超出每家公司上限",
  beyond_size: "排在名额后",
  city: "城市不符",
  pay: "工资偏低",
};
const WHY_LABELS = {
  start_fits: "开始时间合适",
  early_title: "标题注明应届或初级",
  fresh: "一周内发布",
  recent: "两周内发布",
  specific: "标题含目标岗位",
  several_roles: "标题含多个目标岗位",
  preferred_company: "关注的公司",
  same_family: "相近岗位",
};
const RULE_LABELS = {
  senior_title: "标题要求资深经验",
  experience: "经验要求不合适",
  excluded_company: "不看的公司",
};
const STOP_REASONS = {
  running: "正在读取",
  last_page: "已到末页",
  page_limit: "达到本批上限，可继续",
  scroll_limit: "达到滚动上限，可继续",
  cancelled: "已暂停",
  pagination_unavailable: "无法翻页",
  page_incomplete: "本页未加载完整",
  pagination_loop: "页面重复",
  sign_in_required: "需要登录",
  challenge_required: "需要安全验证",
  authentication_unknown: "需要确认登录状态",
  job_results_not_ready: "网站暂未显示职位",
  results_stopped: "没有更多结果",
  not_started: "尚未开始",
  provider_results_unverified: "AI 已筛选",
  provider_search_failed: "AI 不可用",
  provider_source_unsupported: "AI 无法搜索该渠道",
  applicant_not_eligible: "身份不符，已跳过",
  local_model_failed: "本地模型出错",
  source_api_unreachable: "网站无法连接",
  source_api_failed: "网站搜索失败",
  source_run_failed: "搜索中断",
  ai_limit_reached: "已到 AI 用量上限",
  ai_stopped: "AI 已停止",
  ai_quota_exhausted: "AI 额度已用完",
  ai_auth_failed: "AI 未登录或 API key 无效",
  ai_failed: "AI 调用失败",
  ai_bad_output: "AI 返回格式错误",
};
// The role suggester's evidence phrases (src/domain/roles.js), in Chinese.
const ROLE_EVIDENCE = [
  ["Stated preference: ", "意向："],
  ["Resume evidence: ", "简历："],
  ["Skill emphasis: ", "技能："],
  ["Industry alignment: ", "行业："],
  ["Posting sample support: ", "职位样本："],
  ["Possible exclusion overlap: ", "可能属于不考虑的方向："],
  ["AI: ", "AI 依据："],
];
const roleEvidence = (text) => {
  const found = ROLE_EVIDENCE.find(([english]) => text.startsWith(english));
  return found ? `${found[1]}${text.slice(found[0].length)}` : text;
};
const FIT_BARS = { strong: "f3", adjacent: "f2", broad: "f1" };
const MARKET_NAMES = MARKET_LABELS;
// Searches offer only these two types.
const EMPLOYMENT_NAMES = {
  internship: JOB_TYPE_LABELS.internship,
  full_time: JOB_TYPE_LABELS.full_time,
};
// Display names for the AI connections; the server's names are kept for the rest.
// Shorter names for the top bar and status card.
const SHORT_NAMES = { ollama: "Ollama", dify: "Dify" };
const PROVIDER_NAMES = {
  ollama: "Ollama（本机）",
  dify: "Dify 工作流（自托管）",
  anthropic: "Anthropic API（Claude）",
  qwen: "阿里云通义千问 API",
  custom: "其他 OpenAI 兼容服务",
  "codex-cli": "Codex CLI（ChatGPT 会员）",
  "claude-cli": "Claude Code CLI（Claude 会员）",
};

let workspace = { profile: {}, searchPlan: [], jobs: [] };
let sourceCatalog = [];
let sourceConnections = [];
let localModelStatus = null;
let scanRunning = false;
let notesWriting = false;
let scanPollBusy = false;
let scanPauseRequested = false;
let aiView = null;
// The connection shown in the form; it takes effect when saved.
let aiDraftProvider = null;
// True from a first launch until the user saves an AI choice.
let firstRun = false;
let fitFilter = "all";
let jobMode = "shortlist";
let companyFilter = null;
// 只看：未入清单, from 从搜索结果添加 → 去职位页挑 on the 申请 page: 全部 without the 投递清单.
let outsideOnly = false;
let typeFilter = "all";
let statusFilter = null;
let criteriaRestored = false;
let roleRequest = null;
let updatePreparing = false;
const openJobs = new Set();
const pendingCompanies = new Set();
// Whole-form saves and company deltas must see the preceding write's response.
let preferenceWrites = Promise.resolve();
function queuePreferenceWrite(save) {
  const result = preferenceWrites.then(save);
  preferenceWrites = result.catch(() => {});
  return result;
}

const COMPANY_DONE = {
  follow: (name) => `已关注「${name}」，其职位将优先显示。`,
  unfollow: (name) => `已取消关注「${name}」。`,
  restore: (name) => `已恢复显示「${name}」的职位。`,
};

// Follow, skip or restore a company. Skipping hides its jobs at once, so the toast says how
// many went away and offers undo; restoring is otherwise only reachable through hidden jobs.
async function setCompanyPreference(company, action) {
  const key = normalizeCompany(company);
  if (pendingCompanies.has(key)) return;
  pendingCompanies.add(key);
  renderJobs();
  try {
    await queuePreferenceWrite(async () => {
      const previous = workspace.preferences;
      workspace = await request(API + "/company-preference", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ company, action }),
      });
      const form = byId("preferences-form");
      for (const name of ["preferredCompanies", "excludedCompanies"])
        if (form.elements[name].value === (previous?.[name] ?? []).join("\n"))
          form.elements[name].value = (workspace.preferences?.[name] ?? []).join("\n");
    });
    renderNav();
    renderRoleSuggestions();
    if (action === "exclude") {
      const hidden = (workspace.jobs ?? []).filter(
        (other) =>
          normalizeCompany(other.company) === key &&
          collapsedByPreference(other, workspace.preferences),
      ).length;
      toast(`已不看「${company}」` + (hidden ? `，已收起 ${hidden} 个职位。` : "。"), false, {
        label: "撤销",
        run: () => setCompanyPreference(company, "restore"),
      });
    } else toast(COMPANY_DONE[action](company));
  } catch (error) {
    const reason = zh(error.message);
    toast(`保存失败：${CJK.test(reason) ? reason : "请稍后重试"}`, true);
  } finally {
    pendingCompanies.delete(key);
    renderJobs();
  }
}

const byId = (id) => document.getElementById(id);
const noteLabel = (code) => NOTE_LABELS[code] ?? code;
const CJK = /[㐀-鿿]/u;

// Server messages are "English / 中文"; the interface shows the Chinese half, or the
// English half when the interface is in English (i18n.js sets the page's lang). A detail in
// full-width brackets can itself be bilingual and is shortened the same way.
function zh(text) {
  const value = String(text ?? "");
  let index = value.indexOf(" / ");
  while (index >= 0 && !CJK.test(value.slice(index + 3, index + 40)))
    index = value.indexOf(" / ", index + 3);
  if (globalThis.document?.documentElement?.lang === "en")
    return index >= 0 ? value.slice(0, index) : value;
  const tail = index >= 0 ? value.slice(index + 3) : value;
  return tail.replace(/（([^（）]*)）/gu, (_, inner) => `（${zh(inner)}）`);
}

function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") element.className = value;
    else if (key === "text") element.textContent = value;
    else if (key.startsWith("on")) element.addEventListener(key.slice(2), value);
    else element.setAttribute(key, value === true ? "" : String(value));
  }
  element.append(...children.flat().filter((child) => child !== null && child !== undefined));
  return element;
}

function icon(name, className = "i") {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(SVG_NS, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

// Experimental features. The application helper is off until the person turns it on, on its
// own page or the resume page. While off, its page says what it does and offers 开启; its other
// controls stay hidden and it loads nothing.
let features = { applyHelper: false };
let featuresReady = false;

function syncApplyVisibility() {
  const on = features.applyHelper && document.body.dataset.view === "apply" && !document.hidden;
  if (on) getApplyUi().setVisible(true);
  else applyUi?.setVisible(false);
}

function showFeatures() {
  for (const element of document.querySelectorAll('[data-feature="apply-helper"]'))
    element.hidden = !features.applyHelper;
  byId("feature-apply-helper").checked = features.applyHelper;
  byId("feature-apply-helper-state").textContent = features.applyHelper ? "已开启" : "已关闭";
  byId("auto-apply").checked = features.autoApply === true;
  byId("apply-intro").hidden = !featuresReady || features.applyHelper;
  byId("apply-content").hidden = !features.applyHelper;
  syncApplyVisibility();
  renderJobs();
}

async function loadFeatures() {
  try {
    features = await request("/api/features");
  } catch {
    features = { applyHelper: false };
  }
  featuresReady = true;
  showFeatures();
  if (features.applyHelper) void getApplyUi().refresh();
  void loadWalletStatus().then(scheduleWalletStatus);
}

let applyUi;
function getApplyUi() {
  return (applyUi ??= createApplyView({
    h,
    request,
    toast,
    go,
    document,
    window,
    root: byId("apply-content"),
    count: byId("nav-apply-count"),
    changed: () => renderJobs(),
    wallet: { resume: resumeWallet, settings: openBudgetSettings },
    pickOthers: () => pickOutsideJobs(),
    importTable: (file) => importJobsFile(file),
    jobOf: (id) => (workspace.jobs ?? []).find((job) => job.id === id) ?? null,
  }));
}

// ---- The application helper's usage ring (public/usage-ring.js) ----
// Read every 10 seconds while the helper is on, and whenever its card opens.
let walletStatus = null;
let walletTimer = null;
let walletNumbersOpen = false;
async function loadWalletStatus() {
  if (!features.applyHelper) walletStatus = null;
  else
    try {
      walletStatus = await request("/api/ai/wallet-status");
    } catch {
      walletStatus = null;
    }
  renderWalletRing();
  applyUi?.setWallet(walletStatus);
  return walletStatus;
}
function scheduleWalletStatus() {
  if (walletTimer) window.clearTimeout(walletTimer);
  walletTimer = null;
  if (!features.applyHelper) return;
  walletTimer = window.setTimeout(async () => {
    if (!document.hidden) await loadWalletStatus();
    scheduleWalletStatus();
  }, 10_000);
}
async function resumeWallet(id, mode) {
  walletStatus = await request(`/api/ai/wallets/${encodeURIComponent(id)}/resume`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mode }),
  });
  renderWalletRing();
  applyUi?.setWallet(walletStatus);
}
function openBudgetSettings() {
  setAiPopover(false);
  go("ai");
  const panel = byId("apply-budget-panel");
  panel.hidden = false;
  void budgetSettings.load();
  window.setTimeout(() => {
    panel.scrollIntoView?.({ block: "start" });
    byId("apply-budget-title").focus?.({ preventScroll: true });
  }, 0);
}
const budgetSettings = createBudgetSettings({
  h,
  request,
  toast,
  root: byId("apply-budget"),
  saved: () => void loadWalletStatus(),
});
// With the helper on and a wallet to show, the chip is the ring; otherwise it stays the dot
// for the AI that screens jobs.
function renderWalletRing() {
  const ring = ringState(walletStatus);
  const pill = byId("account-pill");
  pill.classList.toggle("ring-mode", Boolean(ring));
  byId("ai-ring").hidden = !ring;
  byId("ai-pop-wallet").hidden = !ring;
  byId("ai-pop-budget").hidden = !ring;
  byId("ai-pop-label").textContent = ring ? "职位筛选 AI" : "当前 AI";
  if (!ring) {
    if (localModelStatus) renderLocalModel();
    return;
  }
  byId("ai-ring").replaceChildren(ringSvg(document, ring));
  byId("ai-pill-label").textContent = ring.name;
  byId("ai-pill-usage").textContent = ring.usage;
  byId("ai-pill-usage").classList.toggle("low", ring.mode === "low");
  byId("ai-pill-usage").classList.toggle("paused", ring.mode === "paused");
  pill.title = ring.title;
  byId("ai-pop-wallet").replaceChildren(
    h("span", { class: "pop-label", text: "申请助手额度" }),
    ...usageCard(h, walletStatus, {
      open: walletNumbersOpen,
      onToggle: (open) => {
        walletNumbersOpen = open;
      },
    }),
  );
}

async function request(url, options = {}) {
  const response = await fetch(url, options);
  const type = response.headers.get("content-type") ?? "";
  const body = type.includes("json") ? await response.json() : await response.text();
  if (!response.ok) throw new Error(zh(body.error ?? `请求失败（${response.status}）`));
  return body;
}

let toastSequence = 0;
let activeToast = null;
function toast(message, error = false, action = null) {
  const element = byId("toast");
  activeToast?.hide();
  const sequence = ++toastSequence;
  let remaining = action ? 12000 : 3600;
  let started = 0,
    timer = null,
    hovered = false,
    focused = false;
  const current = () => activeToast?.sequence === sequence;
  const hide = () => {
    if (!current()) return;
    window.clearTimeout(timer);
    element.classList.remove("show");
    element.replaceChildren();
    activeToast = null;
  };
  const schedule = () => {
    if (!current()) return;
    if (timer !== null) {
      window.clearTimeout(timer);
      remaining -= Date.now() - started;
      timer = null;
    }
    if (!hovered && !focused) {
      started = Date.now();
      timer = window.setTimeout(hide, Math.max(0, remaining));
    }
  };
  activeToast = {
    sequence,
    hide,
    hover(value) {
      if (hovered !== value) {
        hovered = value;
        schedule();
      }
    },
    focus(value) {
      focused = value;
      schedule();
    },
  };
  element.textContent = message;
  let button;
  if (action) {
    button = h("button", { type: "button", class: "toast-action", text: action.label });
    button.addEventListener("click", async () => {
      if (!current()) return;
      button.disabled = true;
      hide();
      await action.run();
    });
    element.append(button);
  }
  element.classList.toggle("error", error);
  element.classList.add("show");
  schedule();
  if (action?.focus) {
    button.focus();
    activeToast.focus(true);
  }
}

window.careerRadarDesktop?.onExportSaved(({ id, path }) => {
  toast(`已保存到 ${path}`, false, {
    label: "打开所在文件夹",
    run: () => window.careerRadarDesktop.showExportInFolder(id),
  });
});
window.careerRadarDesktop?.onExportError((message) => toast(message, true));

byId("toast").addEventListener("focusin", () => activeToast?.focus(true));
byId("toast").addEventListener("focusout", (event) =>
  activeToast?.focus(byId("toast").contains(event.relatedTarget)),
);
// The notice itself is click-through, so observe the pointer on the document instead.
document.addEventListener("pointermove", (event) => {
  if (!activeToast) return;
  const rect = byId("toast").getBoundingClientRect();
  activeToast.hover(
    event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom,
  );
});
document.addEventListener("pointerleave", () => activeToast?.hover(false));

function selected(form, name) {
  return [...form.querySelectorAll(`input[name="${name}"]:checked`)].map((input) => input.value);
}

function safeExternalUrl(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function sourceName(id) {
  return sourceCatalog.find((source) => source.id === id)?.name ?? id;
}

function sourceNames(ids) {
  return ids.map(sourceName);
}

// The person's status in Singapore and the sources it rules out; the same rule as
// applicantBlock in src/sources/catalog.js.
const RESIDENCY_LABELS = {
  citizen: "新加坡公民",
  pr: "永久居民（PR）",
  pass: "持准证",
  none: "没有新加坡身份或准证",
};
const residency = () => workspace.preferences?.singaporeResidency ?? null;
function applicantBlocked(source) {
  const allowed = source?.applicants?.singaporeResidency;
  return Boolean(allowed && residency() && !allowed.includes(residency()));
}
const sourceRuleText = (source, blocked) =>
  blocked ? `${zh(source.applicants.reason)}，你的身份不符，已跳过` : zh(source.applicants.reason);

// A change of status updates the source rows in place, so unsaved ticks stay as they are. A
// source the status allows again goes back to the saved choice.
function applyApplicantRules() {
  const saved = workspace.profile?.selectedSourceIds;
  for (const input of document.querySelectorAll('input[name="sources"]')) {
    const source = sourceCatalog.find((item) => item.id === input.value);
    if (!source?.applicants) continue;
    const blocked = applicantBlocked(source);
    if (blocked) input.checked = false;
    else if (input.disabled)
      input.checked = Array.isArray(saved) ? saved.includes(source.id) : source.defaultEnabled;
    input.disabled = blocked;
    input.closest(".source-item")?.classList.toggle("blocked", blocked);
    const rule = input.closest(".source-option")?.querySelector(".source-rule");
    if (rule) rule.textContent = sourceRuleText(source, blocked);
  }
}

// Preferences the person filled in; the Singapore status alone does not count.
const hasPreferences = () =>
  Object.entries(workspace.preferences ?? {}).some(([name, value]) =>
    [
      "singaporeResidency",
      "shortlistSize",
      "companyCap",
      "fullTimeBeforeGraduation",
      "chinaCities",
      "minMonthlyPay",
    ].includes(name)
      ? false
      : Array.isArray(value)
        ? value.length
        : Boolean(value),
  );
const singaporeChosen = () => selected(byId("criteria-form"), "markets").includes("SG");

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function joinValues(values) {
  return Array.isArray(values) ? values.join(", ") : "";
}

function splitValues(value) {
  return [
    ...new Set(
      String(value ?? "")
        .split(/[,，;；\n]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

function sameSet(left, right) {
  const a = [...new Set(left ?? [])].sort();
  const b = [...new Set(right ?? [])].sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

// The routes were built from the roles, markets, employment types and sources saved with
// them; once any of those changes, the routes must be generated again before searching.
function planStale() {
  if (!workspace.searchPlan?.length) return false;
  const saved = workspace.profile ?? {};
  const form = byId("criteria-form");
  const markets = selected(form, "markets");
  if (
    workspace.searchMode !== "update" &&
    !sameSet(workspace.approvedRoles?.slice(0, 12), saved.roleTitles)
  )
    return true;
  if (Array.isArray(saved.markets) && !sameSet(markets, saved.markets)) return true;
  if (
    Array.isArray(saved.employmentTypes) &&
    !sameSet(selected(form, "employment"), saved.employmentTypes)
  )
    return true;
  if (sourceCatalog.length && Array.isArray(saved.selectedSourceIds)) {
    const chosen = [...document.querySelectorAll('input[name="sources"]:checked')]
      .map((input) => input.value)
      .filter((id) => markets.includes(sourceCatalog.find((source) => source.id === id)?.market));
    if (!sameSet(chosen, saved.selectedSourceIds)) return true;
  }
  return false;
}

const setupState = () => ({
  profile: Boolean(workspace.resume),
  targets: Boolean(workspace.approvedRoles?.length) && !(singaporeChosen() && !residency()),
  sources: Boolean(workspace.searchPlan?.length) && !planStale(),
});

function firstIncompleteView() {
  const done = setupState();
  if (!done.profile) return "profile";
  if (!done.targets) return "targets";
  if (!done.sources) return "sources";
  return "jobs";
}

// ---------- Search progress ----------

function renderScanProgress() {
  const scan = workspace.scanProgress;
  const chip = byId("run-chip");
  if (scanRunning) {
    chip.hidden = false;
    chip.className = "run-chip running";
    chip.textContent = "正在搜索";
  } else if (scan) {
    const reason = scan.stopReason;
    const state =
      reason === "results_stopped"
        ? ["", STOP_REASONS[reason]]
        : ["last_page", "provider_results_unverified"].includes(reason)
          ? ["done", reason === "last_page" ? "已到末页" : "AI 已筛选"]
          : ["page_limit", "scroll_limit"].includes(reason)
            ? ["", "本批已达上限"]
            : reason === "cancelled"
              ? ["", "已暂停"]
              : reason === "running"
                ? ["running", "正在读取"]
                : ["blocked", STOP_REASONS[reason] ?? "需要处理"];
    chip.hidden = false;
    chip.className = `run-chip ${state[0]}`.trim();
    chip.textContent = state[1];
  } else chip.hidden = true;
  if (!scan) {
    byId("scan-progress").textContent = workspace.lastDiscoveryAt
      ? `上次搜索 ${formatTime(workspace.lastDiscoveryAt)}`
      : "尚未搜索";
    return;
  }
  const when = scan.updatedAt ? `上次搜索 ${formatTime(scan.updatedAt)} · ` : "";
  byId("scan-progress").textContent =
    `${when}${sourceName(scan.sourceId ?? "")} · ${scan.pagesRead ?? 0} 页 · ${scan.uniqueJobs ?? 0} 个职位`;
}

function renderQueue() {
  const queue = workspace.searchQueue;
  const failures = workspace.lastSourceAdapterRun?.failedTasks ?? [];
  let text = "暂无搜索任务";
  if (queue) {
    const waiting = queue.executeIds.length + queue.queuedIds.length;
    text = waiting ? `${waiting} 个任务待搜索 · 每批最多 ${queue.limit} 个` : "搜索任务已全部完成";
  } else if (workspace.searchPlan?.length) text = `${workspace.searchPlan.length} 个任务待搜索`;
  byId("queue-state").textContent = failures.length
    ? `${text} · ${failures.length} 个任务需要处理`
    : text;
  renderDiscoverButton();
}

// The search button's label; notes that tell the user to press it quote the same words.
function discoverLabel() {
  const started = Boolean(workspace.scanProgress || workspace.lastDiscoveryAt);
  const remaining =
    (workspace.searchQueue?.executeIds?.length ?? 0) +
    (workspace.searchQueue?.queuedIds?.length ?? 0);
  return started && remaining ? "继续搜索" : "开始搜索";
}

function renderDiscoverButton() {
  if (scanRunning) return;
  byId("discover-label").textContent = discoverLabel();
}

// A search that found nothing must say why: a missing desktop reader and a failed AI
// call are different problems with different fixes.
function renderSearchDiagnostics() {
  const box = byId("search-diagnostics");
  const run = workspace.lastSourceAdapterRun;
  const lines = [];
  const unsupported = run?.unsupportedTaskIds ?? [];
  if (unsupported.length) {
    const names = [...new Set(unsupported.map((id) => sourceName(id.split(":")[1])))];
    lines.push(
      `${unsupported.length} 个任务需在桌面版中搜索：${names.join(globalThis.document?.documentElement?.lang === "en" ? ", " : "、")}`,
    );
  }
  if (run?.providerFailure) lines.push(`AI 搜索不可用：${zh(run.providerFailure.message)}`);
  // Tasks already reported as needing the desktop app are not listed a second time.
  const notSearched = (run?.providerUnsupportedTaskIds ?? []).filter(
    (id) => !unsupported.includes(id),
  );
  if (notSearched.length) {
    const names = [...new Set(sourceNames(notSearched.map((id) => id.split(":")[1])))];
    lines.push(
      `${notSearched.length} 个任务未搜索，以下渠道暂不支持：${names.join(globalThis.document?.documentElement?.lang === "en" ? ", " : "、")}`,
    );
  }
  if (run?.readerScreeningFailure)
    lines.push(
      `部分职位未完成 AI 筛选：${zh(run.readerScreeningFailure.message)}。职位已保存，下次搜索时再筛选。`,
    );
  const failedSearches = run?.providerFailedTasks ?? [];
  if (failedSearches.length)
    lines.push(
      `${failedSearches.length} 个 AI 任务失败：${[...new Set(failedSearches.map((failure) => zh(failure.message)))].join("；")}`,
    );
  const skipped = run?.skippedTasks ?? [];
  if (skipped.length)
    lines.push(
      `${skipped.length} 个任务因身份不符已跳过：${[...new Set(skipped.map((task) => zh(task.message)))].join("；")}`,
    );
  if (planStale()) lines.push("方向或渠道已修改，请到“渠道”重新生成搜索路线。");
  const blockedSources = workspace.searchContinuation?.blockedSourceIds ?? [];
  const loginSources = [];
  for (const id of blockedSources) {
    const connection = sourceConnections.find((item) => item.sourceId === id);
    // Older workspaces only saved task errors; those remain useful until the next search.
    const code =
      workspace.searchContinuation?.blockedSourceReasons?.[id] ??
      connection?.lastFailure?.code ??
      (workspace.searchPlan ?? [])
        .filter(
          (task) =>
            task.sourceId === id &&
            workspace.searchContinuation?.blockedTaskIds?.includes(task.id) &&
            !workspace.sourceCheckpoints?.[task.id]?.complete,
        )
        .map((task) => workspace.sourceCheckpoints?.[task.id]?.stopReason)
        .find(
          (reason) =>
            reason &&
            ![
              "not_started",
              "page_limit",
              "scroll_limit",
              "running",
              "last_page",
              "results_stopped",
              "finished",
              "cancelled",
            ].includes(reason),
        );
    if (
      ["sign_in_required", "challenge_required", "authentication_unknown"].includes(code) ||
      ["signed_out", "challenge"].includes(connection?.authentication)
    ) {
      loginSources.push(sourceName(id));
    } else if (code === "job_results_not_ready") {
      lines.push(
        `${sourceName(id)} ${connection?.authentication === "signed_in" ? "已登录，但" : "网站"}暂未显示搜索结果，可能访问过于频繁，请稍后点“继续搜索”。`,
      );
    } else {
      const message = [
        ...(run?.failedTasks ?? []).filter((task) => task.sourceId === id && task.code === code),
        ...(connection?.lastFailure && connection.lastFailure.code === code
          ? [connection.lastFailure]
          : []),
      ]
        .map((failure) => zh(failure.message))
        .find((text) => /[\u3400-\u9fff]/u.test(text) && !/[a-z]+(?:_[a-z0-9]+)+/iu.test(text));
      lines.push(
        `${sourceName(id)} 已暂停搜索：${STOP_REASONS[code] ?? message ?? "暂时无法搜索"}，请稍后点“继续搜索”。`,
      );
    }
  }
  if (loginSources.length)
    lines.push(
      `以下渠道需登录或完成验证后继续：${loginSources.join(globalThis.document?.documentElement?.lang === "en" ? ", " : "、")}`,
    );
  box.textContent = lines.join("　");
  box.hidden = lines.length === 0;
  renderAiScreening();
}

// How many of the listings the model judged it kept, site by site.
function siteKeeps(run) {
  return Object.entries(run.bySource ?? {})
    .filter(([, counts]) => counts.judged)
    .map(([site, counts]) => `${site} ${counts.kept}/${counts.judged}`)
    .join(" · ");
}

// What the AI did in the last search: how many listings it judged and which it left
// out, so a wrong call can be found and the job added by hand.
function renderAiScreening() {
  const box = byId("ai-screening");
  const run = workspace.lastAiScreening;
  if (!run?.listings && !run?.notSent && !run?.notSentExcluded) {
    box.hidden = true;
    return;
  }
  const reused = [
    run.known ? `已在列表 ${run.known} 个` : null,
    run.remembered ? `沿用上次结果 ${run.remembered} 个` : null,
  ].filter(Boolean);
  byId("ai-screening-summary").textContent = [
    `AI 筛选：本次 ${run.listings} 个职位`,
    run.screened ? `新筛选 ${run.screened} 个，保留 ${run.kept} 个` : null,
    reused.length ? reused.join("，") : null,
    run.ruled ? `规则排除 ${run.ruled} 个（未用 AI）` : null,
    run.notSent ? `标题不含目标岗位 ${run.notSent} 个（未用 AI）` : null,
    run.notSentExcluded ? `不看的公司 ${run.notSentExcluded} 个（未用 AI）` : null,
    run.droppedCount ? `不匹配 ${run.droppedCount} 个` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  byId("ai-screening-note").textContent = [
    run.calls
      ? `调用 ${run.calls} 次，约 ${(run.inputTokens + run.outputTokens).toLocaleString()} token。`
      : null,
    run.truncated ? `${run.truncated} 次回复过长被截断，已分批重试。` : null,
    run.reasked ? `${run.reasked} 次回复格式有误，已分批重试。` : null,
    run.retried ? `AI 服务暂时异常，已自动重试 ${run.retried} 次。` : null,
    siteKeeps(run) ? `各渠道保留：${siteKeeps(run)}。` : null,
    run.failed ? `${run.failed} 个职位筛选失败，下次搜索时重试。` : null,
    run.unjudged ? `${run.unjudged} 个职位未完成筛选，已保存，下次搜索时再筛选。` : null,
    run.droppedCount
      ? "不匹配的职位未删除，默认收起，打开“显示不匹配”可查看；MyCareersFuture 的不匹配职位不进入列表，如有误判可用“添加职位”手动加入。"
      : "本次没有不匹配的职位。",
  ]
    .filter(Boolean)
    .join("");
  const items = (run.dropped ?? []).map((job) => {
    const href = safeExternalUrl(job.url);
    const label = `${job.title} · ${job.company}`;
    return h(
      "li",
      {},
      href
        ? h("a", {
            class: "text-link",
            href,
            target: "_blank",
            rel: "noopener noreferrer",
            text: label,
          })
        : h("span", { text: label }),
      job.reason ? h("span", { class: "tag", text: zh(job.reason) }) : null,
      job.titleFits ? h("span", { class: "tag", text: "标题对口" }) : null,
      job.remembered ? h("span", { class: "tag", text: "沿用上次" }) : null,
      job.collapsed ? h("span", { class: "tag", text: "已收起" }) : null,
    );
  });
  const unlisted = (run.droppedCount ?? 0) - items.length;
  if (unlisted > 0) items.push(h("li", { class: "more", text: `另有 ${unlisted} 个未列出` }));
  byId("ai-screening-list").replaceChildren(...items);
  byId("ai-screening-list").hidden = items.length === 0;
  // A model that answers every call can still judge badly; when it turned down many jobs
  // whose title names the role searched for, the box opens on that warning.
  const alert = run.alert?.code === "title_fit_dropped" ? run.alert : null;
  byId("ai-screening-alert").hidden = !alert;
  byId("ai-screening-alert").textContent = alert
    ? `注意：${alert.dropped} 个标题对口的职位被 AI 判为不匹配（占此类职位 ${Math.round((alert.dropped / alert.judged) * 100)}%），可能有误判。打开“显示不匹配”，查看标有“标题对口”的职位，误判的可手动加回。`
    : "";
  if (alert && box.dataset.alertShown !== run.updatedAt) {
    box.open = true;
    box.dataset.alertShown = run.updatedAt ?? "";
  }
  box.hidden = false;
}

// ---------- Overview ----------

function renderMetrics() {
  const jobs = workspace.jobs ?? [];
  const plan = workspace.searchPlan ?? [];
  byId("metric-plan").textContent = plan.length;
  const routeSources = new Set(plan.map((task) => task.sourceId)).size;
  byId("metric-plan-meta").textContent = plan.length ? `${routeSources} 个渠道` : "";
  byId("metric-jobs").textContent = jobs.length;
  const fresh = jobs.filter((job) => (job.status ?? "new") === "new").length;
  byId("metric-jobs-meta").replaceChildren(
    ...(fresh ? [h("span", { class: "dot", "aria-hidden": "true" }), `${fresh} 个新职位`] : []),
  );
  const applied = jobs.filter((job) => ["applied", "interview", "offer"].includes(job.status));
  byId("metric-applied").textContent = applied.length;
  const interviews = jobs.filter((job) => job.status === "interview").length;
  byId("metric-applied-meta").textContent = interviews ? `${interviews} 个面试中` : "";
  const verified = jobs.filter((job) => job.verification === "source_checked").length;
  byId("metric-verified").textContent = verified;
  const share = jobs.length ? Math.round((verified / jobs.length) * 100) : 0;
  byId("metric-verified-meta").replaceChildren(
    ...(jobs.length
      ? [
          h(
            "span",
            { class: "mini-meter", "aria-hidden": "true" },
            h("i", { style: `width:${share}%` }),
          ),
          `${share}%`,
        ]
      : []),
  );
}

function renderIncrementalState() {
  const latestImport = (workspace.importHistory ?? []).at(-1);
  const parts = [];
  if (latestImport)
    parts.push(
      `${latestImport.filename}：导入 ${latestImport.accepted ?? 0}、整理 ${latestImport.normalized ?? 0}、合并 ${latestImport.merged ?? 0}、异常 ${latestImport.quarantined ?? 0}`,
    );
  if (workspace.lastDiscoveryAt)
    parts.push(`下次搜索从 ${formatTime(workspace.lastDiscoveryAt)} 前 48 小时起`);
  byId("incremental-state").textContent = parts.length
    ? parts.join(" · ")
    : "已自动保存 · 重复职位自动合并，保留投递状态";
  byId("import-audit-link").hidden = !workspace.latestImportAudit;
}

// Each step in the sidebar says where it stands, so the whole flow is visible at once.
function renderNav() {
  const done = setupState();
  const next = firstIncompleteView();
  for (const step of ["profile", "targets", "sources"]) {
    const item = byId(`step-${step}`);
    item.classList.toggle("done", done[step]);
    item.classList.toggle("next", step === next);
  }
  const resume = workspace.resume;
  const hidden = resume?.redactionFindings?.length ?? 0;
  byId("nav-profile").textContent = resume ? resume.originalFilename : "未导入";
  byId("nav-profile-note").textContent = resume ? `已隐藏 ${hidden} 处联系方式` : "";
  byId("resume-pill-name").textContent = resume ? resume.originalFilename : "未导入简历";
  byId("resume-pill-meta").textContent = resume ? `已隐藏 ${hidden} 处` : "点击导入";

  const profile = workspace.profile ?? {};
  const markets =
    Array.isArray(profile.markets) && profile.markets.length
      ? profile.markets
      : selected(byId("criteria-form"), "markets");
  const employment =
    Array.isArray(profile.employmentTypes) && profile.employmentTypes.length
      ? profile.employmentTypes
      : selected(byId("criteria-form"), "employment");
  const roles = workspace.approvedRoles ?? [];
  byId("nav-targets").textContent = roles.length
    ? [
        markets.map((code) => MARKET_NAMES[code] ?? code).join("、"),
        employment.map((type) => EMPLOYMENT_NAMES[type] ?? type).join("、"),
      ]
        .filter(Boolean)
        .join(" · ")
    : "未确认岗位";
  if (singaporeChosen() && !residency()) byId("nav-targets").textContent += " · 未选新加坡身份";
  byId("nav-targets-roles").textContent = roles.length
    ? roles.length > 3
      ? `${roles.slice(0, 3).join("、")} 等 ${roles.length} 个`
      : roles.join("、")
    : "";

  const plan = workspace.searchPlan ?? [];
  const checked = document.querySelectorAll('input[name="sources"]:checked').length;
  byId("nav-sources").textContent =
    plan.length && planStale()
      ? "方向或渠道已改，需要重新生成路线"
      : plan.length
        ? `${new Set(plan.map((task) => task.sourceId)).size} 个渠道 · ${plan.length} 条搜索路线`
        : sourceCatalog.length
          ? `已选 ${checked} 个渠道，未生成路线`
          : "未生成路线";
  byId("nav-jobs").textContent = scanRunning
    ? "正在搜索…"
    : `${workspace.jobs?.length ?? 0} 个职位`;
  byId("setup-progress").textContent = `${Object.values(done).filter(Boolean).length} / 3 完成`;

  const counts = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  for (const job of listedJobs()) counts[job.status ?? "new"] += 1;
  for (const element of document.querySelectorAll("[data-count]"))
    element.textContent = counts[element.dataset.count] ?? 0;

  // Once setup is complete, a step's button returns to the daily page.
  const complete = Object.values(done).every(Boolean);
  for (const [id, target, label] of [
    ["profile-next", "targets", "下一步：方向"],
    ["targets-next", "sources", "下一步：渠道"],
  ]) {
    const link = byId(id);
    link.href = complete ? "#/jobs" : `#/${target}`;
    link.querySelector(".step-next-label").textContent = complete ? "完成" : label;
  }
  document.body.classList.toggle("scan-running", scanRunning);
}

// ---------- Step 1: resume and preferences ----------

function renderResume() {
  const resume = workspace.resume;
  byId("resume-state").textContent = resume
    ? `${resume.originalFilename} · 已隐藏 ${resume.redactionFindings.length} 处联系方式`
    : "未导入";
  byId("resume-preview").textContent = resume?.redactedPreview ?? "尚未导入任何内容。";
  renderNav();
}

function renderPreferences() {
  const form = byId("preferences-form");
  const preferences = workspace.preferences ?? {};
  for (const name of ["graduationDate", "internshipAvailableFrom", "careerNote"])
    form.elements[name].value = preferences[name] ?? "";
  for (const name of ["industries", "roleInterests", "emphasizedSkills", "excludedWork"])
    form.elements[name].value = joinValues(preferences[name]);
  for (const name of ["preferredCompanies", "excludedCompanies"])
    form.elements[name].value = (preferences[name] ?? []).join("\n");
  for (const [name, fallback] of [
    ["shortlistSize", 100],
    ["companyCap", 3],
    ["fullTimeBeforeGraduation", "graduate_only"],
  ])
    form.elements[name].value = preferences[name] ?? fallback;
  const meaningful = hasPreferences();
  const state = byId("preferences-state");
  state.textContent = meaningful ? "已保存" : "可选";
  state.classList.toggle("ok", meaningful);
}

// ---------- Step 2: targets ----------

// Choosing Singapore asks for the person's status there. It is saved as soon as it is
// picked, because it decides which sources a search may use.
function renderResidency() {
  const group = byId("residency-group");
  group.hidden = !singaporeChosen();
  const status = residency();
  for (const input of group.querySelectorAll('input[name="singaporeResidency"]'))
    input.checked = input.value === status;
  const skipped = sourceCatalog.filter(
    (source) => source.market === "SG" && applicantBlocked(source),
  );
  const state = byId("residency-state");
  state.textContent = !status
    ? "选择身份后才能生成新加坡搜索路线。"
    : skipped.length
      ? `已保存：${RESIDENCY_LABELS[status]}。${skipped.map((source) => zh(source.applicants.reason)).join("；")}，搜索时会跳过。`
      : `已保存：${RESIDENCY_LABELS[status]}。`;
  state.classList.toggle("warn", !status);
}

const placePay = createPlacePaySettings({
  h,
  icon,
  byId,
  preferences: () => workspace.preferences ?? {},
  markets: () => selected(byId("criteria-form"), "markets"),
  save: async (change) => {
    try {
      await queuePreferenceWrite(async () => {
        workspace = await request(`${API}/preferences`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...workspace.preferences, ...change }),
        });
      });
    } catch (error) {
      toast(`保存失败：${zh(error.message)}`, true);
    }
    placePay.render();
    renderJobs();
    renderNav();
  },
});

// The form starts from the last saved choice, once; later renders keep unsaved edits.
function restoreCriteria() {
  if (criteriaRestored) return;
  criteriaRestored = true;
  const profile = workspace.profile ?? {};
  for (const [name, saved] of [
    ["markets", profile.markets],
    ["employment", profile.employmentTypes],
  ]) {
    if (!Array.isArray(saved) || !saved.length) continue;
    for (const input of document.querySelectorAll(`#criteria-form input[name="${name}"]`))
      input.checked = saved.includes(input.value);
  }
}

const roleKey = (value) =>
  String(value).normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("en");

function renderSearchedRoles() {
  const container = byId("searched-roles");
  container.replaceChildren();
  const when = (entry) => Date.parse(entry.lastSearchedAt ?? entry.lastAttemptAt) || 0;
  const history = Object.values(workspace.roleSearchHistory ?? {}).sort(
    (a, b) => when(b) - when(a),
  );
  if (!history.length) {
    container.textContent = "还没有搜索记录。";
    return;
  }
  for (const entry of history) {
    const button = h("button", {
      type: "button",
      class: "btn btn-outline sm",
      text: "加入本次搜索",
    });
    button.addEventListener("click", () => {
      const checked = [...document.querySelectorAll('input[name="suggestedRoles"]:checked')].map(
        (input) => input.value,
      );
      const custom = splitValues(byId("custom-roles").value);
      const keys = new Set([...checked, ...custom].map(roleKey));
      if (keys.has(roleKey(entry.title))) return toast("本次选择已包含这个岗位。");
      if (keys.size >= 12) return toast("每次搜索最多 12 个岗位，请先减少本次选择。", true);
      byId("custom-roles").value = [...custom, entry.title].join(", ");
      toast("已加入本次选择，请点“确认所选岗位”。");
    });
    container.append(
      h(
        "div",
        { class: "searched-role" },
        h(
          "span",
          {},
          h("strong", { text: entry.title }),
          h("small", {
            // A role whose searches all stopped at a sign-in or an error has no search date yet.
            text: entry.lastSearchedAt
              ? `最后搜索 ${new Date(entry.lastSearchedAt).toLocaleDateString("zh-CN")} · 已找到 ${entry.jobCount ?? 0} 个职位`
              : `最后尝试 ${new Date(entry.lastAttemptAt).toLocaleDateString("zh-CN")} · 未成功`,
          }),
        ),
        button,
      ),
    );
  }
}

function currentUpdateCriteria() {
  const form = byId("criteria-form");
  const markets = selected(form, "markets");
  return {
    markets,
    employmentTypes: selected(form, "employment"),
    selectedSourceIds: [...document.querySelectorAll('input[name="sources"]:checked')]
      .map((input) => input.value)
      .filter((id) => markets.includes(sourceCatalog.find((source) => source.id === id)?.market)),
  };
}

function updateCriteriaError(criteria) {
  if (!criteria.markets.length) return "请至少选择一个目标地区。";
  if (!criteria.employmentTypes.length) return "请至少选择一种工作类型。";
  if (
    criteria.markets.some(
      (market) =>
        !criteria.selectedSourceIds.some(
          (id) => sourceCatalog.find((source) => source.id === id)?.market === market,
        ),
    )
  )
    return "每个目标地区至少勾选一个招聘渠道。";
  return null;
}

function renderUpdates() {
  const roles = Object.values(workspace.roleSearchHistory ?? {});
  const criteria = currentUpdateCriteria();
  const sources = criteria.selectedSourceIds.filter(
    (id) => !applicantBlocked(sourceCatalog.find((source) => source.id === id)),
  );
  byId("update-search-count").textContent =
    `本次 ${Math.min(12, roles.length)} 个岗位 · ${sources.length} 个渠道（最久未更新的优先）`;
  const criteriaError = updateCriteriaError(criteria);
  const disabled =
    scanRunning || updatePreparing || !roles.length || !sources.length || Boolean(criteriaError);
  byId("update-search").disabled = byId("update-reminder-search").disabled = disabled;
  byId("update-search").title = byId("update-reminder-search").title = criteriaError ?? "";
  byId("update-reminder-days").value = String(workspace.updateReminderDays ?? 3);
  const reminder = workspace.updateReminder ?? { count: 0, days: 3 };
  byId("update-reminder").hidden = !reminder.count;
  byId("update-reminder-text").textContent =
    `有 ${reminder.count} 个岗位超过 ${reminder.days} 天没更新`;
  byId("search-plan-notice").hidden = !workspace.searchPlanNotice;
  byId("search-plan-notice").textContent = zh(workspace.searchPlanNotice ?? "");
}

byId("update-reminder-days").addEventListener("change", async (event) => {
  try {
    workspace = await request(`${API}/update-settings`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ days: Number(event.target.value) }),
    });
    renderUpdates();
  } catch (error) {
    toast(`保存提醒失败：${error.message}`, true);
    renderUpdates();
  }
});
byId("show-unavailable").addEventListener("change", () => {
  if (byId("show-unavailable").checked) jobMode = "all";
  renderJobs();
  renderNav();
});
byId("criteria-form").addEventListener("change", () => renderUpdates());

function searchedRoleKeys() {
  return new Set(
    Object.values(workspace.roleSearchHistory ?? {}).map((role) => roleKey(role.title)),
  );
}

function refreshableRoleInputs() {
  const searched = searchedRoleKeys();
  return [...document.querySelectorAll('input[name="suggestedRoles"]')].filter(
    (input) => !searched.has(roleKey(input.value)),
  );
}

function updateRoleButtons() {
  const inputs = [...document.querySelectorAll('input[name="suggestedRoles"]')];
  const available = refreshableRoleInputs();
  const checked = available.filter((input) => input.checked).length;
  const regenerate = !available.length || workspace.roleSuggestionInfo?.stale;
  const all = available.length > 0 && checked === available.length;
  const count = inputs.length - checked;
  const generate = byId("suggest-roles");
  const selectAll = byId("select-all-roles");
  const refreshButton = byId("refresh-roles");
  generate.hidden = !regenerate;
  selectAll.hidden = refreshButton.hidden = Boolean(regenerate);
  generate.disabled = selectAll.disabled = Boolean(roleRequest);
  refreshButton.disabled = Boolean(roleRequest) || count === 0;
  refreshButton.title = count === 0 ? "已全部勾选，没有要刷新的。" : "";
  generate.querySelector("span").textContent =
    roleRequest === "generate" ? "正在生成…" : "生成岗位建议";
  selectAll.querySelector("span").textContent = all ? "取消全选" : "全选";
  selectAll.querySelector("use").setAttribute("href", all ? "#i-minus" : "#i-check");
  refreshButton.querySelector("span").textContent =
    roleRequest === "refresh" ? "正在刷新…" : "刷新未勾选";
  refreshButton.querySelector("small").textContent = roleRequest === "refresh" ? "" : `· ${count}`;
  refreshButton.classList.toggle("is-refreshing", roleRequest === "refresh");
  byId("approve-roles").disabled = Boolean(roleRequest);
  byId("role-suggestions").setAttribute("aria-busy", String(Boolean(roleRequest)));
  const searched = searchedRoleKeys();
  for (const input of inputs)
    input.disabled = Boolean(roleRequest) || searched.has(roleKey(input.value));
  const restart = byId("restart-roles");
  if (restart) restart.disabled = Boolean(roleRequest);
}

function renderRoleSuggestions({ resetSelection = false, animate = false } = {}) {
  renderSearchedRoles();
  if (roleRequest) return;
  const container = byId("role-suggestions");
  const suggestions = workspace.roleSuggestions ?? [];
  const searched = searchedRoleKeys();
  const oldCards = new Map(
    [...container.querySelectorAll(".role-card")].map((card) => [
      card.querySelector("input").value,
      card,
    ]),
  );
  const oldRects = new Map(
    [...oldCards].map(([title, card]) => [title, card.getBoundingClientRect()]),
  );
  const oldHeight = container.getBoundingClientRect().height;
  const info = workspace.roleSuggestionInfo;
  const approved = new Set(
    (workspace.approvedRoles ?? []).map((title) => title.toLocaleLowerCase("en")),
  );
  // Generation still restores confirmed choices; a refresh follows only the page's checks.
  const checkedRole = (role) =>
    !searched.has(roleKey(role.title)) &&
    Boolean(
      role.selected || (!info?.refreshed && approved.has(role.title.toLocaleLowerCase("en"))),
    );
  if (!oldCards.size) container.replaceChildren();
  container.classList.toggle("empty", suggestions.length === 0);
  if (!suggestions.length) {
    container.textContent = info
      ? "未从简历中识别出合适的岗位，请在下方“添加其他岗位”中填写。"
      : "导入简历或填写补充信息后，点「生成岗位建议」。";
  } else {
    let freshIndex = 0;
    for (const [index, role] of suggestions.entries()) {
      let card = oldCards.get(role.title);
      if (!card)
        card = h(
          "label",
          { class: "role-card" },
          h("input", {
            type: "checkbox",
            name: "suggestedRoles",
            value: role.title,
            checked: checkedRole(role),
          }),
          h(
            "span",
            {},
            h(
              "span",
              { class: "role-top" },
              h("strong", { text: role.title }),
              h("b", {
                class: "role-score",
                text: role.source === "ai" ? "AI 建议" : `匹配 ${role.score}`,
              }),
            ),
            h("small", { text: role.evidence.map(roleEvidence).join(" · ") }),
          ),
        );
      if (resetSelection || searched.has(roleKey(role.title)))
        card.querySelector("input").checked = checkedRole(role);
      card.querySelector(".role-score").textContent = searched.has(roleKey(role.title))
        ? "已搜索过"
        : role.source === "ai"
          ? "AI 建议"
          : `匹配 ${role.score}`;
      card.querySelector("small").textContent = role.evidence.map(roleEvidence).join(" · ");
      card.querySelector("small").title = card.querySelector("small").textContent;
      card.querySelector("strong").title = role.title;
      card.classList.remove("is-loading", "role-enter", "role-move");
      card.querySelector(".role-shimmer")?.remove();
      card.querySelector(".role-fresh")?.remove();
      if (role.fresh)
        card.querySelector(".role-top").append(h("b", { class: "role-fresh", text: "新" }));
      if (container.children[index] !== card)
        container.insertBefore(card, container.children[index] ?? null);
      if (animate && role.fresh) {
        card.style.setProperty("--role-delay", `${freshIndex++ * 40}ms`);
        card.classList.add("role-enter");
      }
    }
    const titles = new Set(suggestions.map((role) => role.title));
    for (const [title, card] of oldCards) if (!titles.has(title)) card.remove();
  }
  if (animate) {
    for (const card of container.querySelectorAll(".role-card")) {
      const before = oldRects.get(card.querySelector("input").value);
      if (!before) continue;
      const after = card.getBoundingClientRect();
      if (before.x === after.x && before.y === after.y) continue;
      card.style.setProperty("--role-x", `${before.x - after.x}px`);
      card.style.setProperty("--role-y", `${before.y - after.y}px`);
      card.classList.add("role-move");
    }
    const newHeight = container.getBoundingClientRect().height;
    if (oldHeight !== newHeight) {
      container.style.height = `${oldHeight}px`;
      void container.offsetHeight;
      container.style.height = `${newHeight}px`;
      setTimeout(() => {
        container.style.height = "";
      }, 240);
    }
  }
  const note = byId("role-suggestion-note");
  note.hidden = !info;
  note.classList.toggle("warn", Boolean(info?.detail));
  note.textContent = !info
    ? ""
    : info.by === "ai"
      ? `由 AI${info.model ? `（${info.model}）` : ""}根据简历建议，带“匹配”分数的来自常见岗位库。`
      : info.detail
        ? `AI 不可用：${zh(info.detail)}。以下为常见岗位建议，可能不全。`
        : "以下为常见岗位建议，可能不全。";
  if (info?.exhausted && !info.stale) {
    note.prepend(
      "没有更多新的建议了。",
      h("button", {
        id: "restart-roles",
        class: "role-restart",
        type: "button",
        text: "重新生成",
        onclick: () => requestRoleSuggestions(false),
      }),
      " ",
    );
  } else if (info?.refreshed && info.addedCount > 0 && suggestions.length < 12 && !info.stale) {
    note.prepend(`只找到 ${info.addedCount} 个新建议。`);
  }
  updateRoleButtons();
  byId("approved-roles-state").textContent = workspace.approvedRoles?.length
    ? `已确认 ${workspace.approvedRoles.length} 个岗位：${workspace.approvedRoles.join("、")}`
    : "未确认岗位";
  renderNav();
}

// ---------- Step 3: sources ----------

function renderSourceCatalog() {
  const container = byId("source-catalog");
  if (!sourceCatalog.length) return;
  const saved = workspace.profile?.selectedSourceIds;
  const selectedIds = new Set(
    Array.isArray(saved)
      ? saved
      : sourceCatalog.filter((source) => source.defaultEnabled).map((source) => source.id),
  );
  container.replaceChildren();
  container.classList.remove("empty");
  for (const market of ["SG", "CN", "HK"]) {
    const list = h("div", { class: "source-list" });
    for (const source of sourceCatalog.filter((item) => item.market === market)) {
      const blocked = applicantBlocked(source);
      const support =
        source.listingSupport === "tested"
          ? "自动搜索"
          : source.listingSupport === "experimental"
            ? "自动搜索（实验）"
            : localModelStatus?.capabilities?.sourceIds?.includes(source.id)
              ? "AI 可搜索"
              : "手动查看";
      const item = h(
        "div",
        { class: blocked ? "source-item blocked" : "source-item" },
        h(
          "label",
          { class: "source-option" },
          h("input", {
            type: "checkbox",
            name: "sources",
            value: source.id,
            checked: selectedIds.has(source.id) && !blocked,
            disabled: blocked,
          }),
          h(
            "span",
            {},
            h("strong", { text: source.name }),
            h("small", { text: support, title: source.readingEvidence || null }),
            source.applicants
              ? h("small", {
                  class: "source-rule",
                  text: sourceRuleText(source, blocked),
                  title: source.applicants.evidence,
                })
              : null,
            source.defaultEnabled ? h("b", { text: "默认" }) : null,
          ),
        ),
      );
      if (source.access === "login" || source.adapterId)
        item.append(createSourceConnection(source));
      list.append(item);
    }
    container.append(
      h(
        "section",
        { class: "source-group" },
        h("h3", {}, h("b", { text: market }), MARKET_NAMES[market]),
        list,
      ),
    );
  }
  // The status line names the sources it rules out, which are known only from here on.
  renderResidency();
  renderNav();
}

function sourceConnectionLabel(state) {
  return (
    {
      not_connected: "未连接",
      connected_unverified: "正在自动连接",
      connected: "已连接",
      expired: "登录已失效",
      needs_repair: "连接异常",
      desktop_required: "需要桌面版",
    }[state] ?? "未知"
  );
}

function actionButton(text, handler, className = "btn btn-outline sm") {
  return h("button", { type: "button", class: className, text, onclick: handler });
}

function createSourceConnection(source) {
  const connection = sourceConnections.find((item) => item.sourceId === source.id) ?? {
    state: "not_connected",
  };
  let text =
    connection.extraction === "ready"
      ? connection.authentication === "signed_in"
        ? "已连接"
        : "可用"
      : connection.authentication === "signed_in"
        ? "已登录 · 待验证"
        : sourceConnectionLabel(connection.state);
  let tone = connection.extraction === "ready" ? "ready" : connection.state;
  if (connection.authentication === "signed_out") {
    text = "未登录";
    tone = "attention";
  } else if (connection.authentication === "challenge") {
    text = "请完成网站安全验证";
    tone = "attention";
  } else if (connection.lastFailure && connection.extraction !== "ready") {
    text =
      connection.lastFailure.code === "job_results_not_ready"
        ? `${connection.authentication === "signed_in" ? "已登录 · " : ""}网站暂未显示职位`
        : "连接异常";
    tone = "attention";
  }
  const actions = h("div", { class: "connection-actions" });
  if (["not_connected", "expired", "needs_repair"].includes(connection.state)) {
    actions.append(
      actionButton(connection.authentication === "signed_in" ? "重试连接" : "登录", () =>
        connectSource(source.id),
      ),
    );
  } else if (connection.state === "connected_unverified") {
    if (source.adapterId && connection.lastFailure)
      actions.append(actionButton("重试连接", () => probeSource(source.id)));
    actions.append(actionButton("打开", () => openConnectedSource(source), "btn btn-ghost sm"));
    actions.append(actionButton("断开", () => disconnectSource(source.id), "btn btn-ghost sm"));
  } else if (connection.state === "connected") {
    actions.append(actionButton("打开", () => openConnectedSource(source)));
    actions.append(actionButton("断开", () => disconnectSource(source.id), "btn btn-ghost sm"));
  }
  const box = h(
    "div",
    { class: "source-connection", "data-source-id": source.id },
    h("span", { class: `connection-state ${tone}`, text }),
    actions,
  );
  if (connection.scan)
    box.append(
      h("small", {
        class: "connection-note",
        text: `已搜索 ${connection.scan.pagesRead} 页，${connection.scan.uniqueJobs} 个职位，${connection.scan.complete ? "已到末页" : "未搜完"}`,
      }),
    );
  if (connection.lastFailure?.message)
    box.append(
      h("small", {
        class: "connection-note",
        text:
          connection.lastFailure.code === "job_results_not_ready" &&
          connection.authentication === "signed_in"
            ? "已登录，但网站暂未显示职位，请稍后点“继续搜索”。"
            : (STOP_REASONS[connection.lastFailure.code] ?? zh(connection.lastFailure.message)),
      }),
    );
  return box;
}

async function loadSourceConnections(connectionOnly = false) {
  sourceConnections = await request("/api/source-connections");
  if (!connectionOnly) renderSourceCatalog();
  else {
    // Unsaved source selections stay as they are while the connection badges update.
    for (const box of document.querySelectorAll(".source-connection")) {
      const source = sourceCatalog.find((item) => item.id === box.dataset.sourceId);
      if (source) box.replaceWith(createSourceConnection(source));
    }
  }
}

async function connectSource(sourceId) {
  try {
    await request(`/api/source-connections/${encodeURIComponent(sourceId)}/connect`, {
      method: "POST",
    });
    await loadSourceConnections();
    toast("请在弹出的窗口中登录，登录后会自动连接。");
  } catch (error) {
    toast(`无法打开登录窗口：${error.message}`, true);
  }
}

async function probeSource(sourceId) {
  try {
    const result = await request(`/api/source-connections/${encodeURIComponent(sourceId)}/probe`, {
      method: "POST",
    });
    await loadSourceConnections();
    if (
      ["signed_in", "not_required"].includes(result.authentication) &&
      result.extraction === "ready"
    )
      toast(`连接成功，检测到 ${result.probeResultCount ?? 0} 个职位。点“开始搜索”搜索全部结果。`);
    else if (result.authentication === "signed_in")
      toast("已登录，但网站暂未显示职位。请保持职位列表页打开，再点“重试连接”。");
    else toast("连接失败，请在网站窗口中完成登录或安全验证。", true);
  } catch (error) {
    toast(`连接失败：${error.message}`, true);
  }
}

async function openConnectedSource(source) {
  try {
    await request(`/api/source-connections/${encodeURIComponent(source.id)}/open`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: source.exampleUrl }),
    });
    await loadSourceConnections();
  } catch (error) {
    toast(`打开失败：${error.message}`, true);
  }
}

async function disconnectSource(sourceId) {
  if (!window.confirm("断开后将清除 Career Radar 保存的该网站登录状态，是否继续？")) return;
  try {
    await request(`/api/source-connections/${encodeURIComponent(sourceId)}`, { method: "DELETE" });
    await loadSourceConnections();
    toast("已断开，登录状态已清除。");
  } catch (error) {
    toast(`断开失败：${error.message}`, true);
  }
}

function renderPlan() {
  const container = byId("search-plan");
  container.replaceChildren();
  const plan = workspace.searchPlan ?? [];
  container.classList.toggle("empty", plan.length === 0);
  if (!plan.length) {
    container.textContent = "暂无搜索路线";
    return;
  }
  for (const entry of plan) {
    const href = safeExternalUrl(entry.searchUrl);
    container.append(
      h(
        "article",
        { class: "route-card" },
        h("span", { class: "market", text: entry.market }),
        h("span", { class: "provider", text: entry.provider }),
        h("span", { class: "query", text: entry.query }),
        href
          ? h(
              "a",
              { class: "text-link", href, target: "_blank", rel: "noopener noreferrer" },
              "打开",
              icon("external", "i sm"),
            )
          : h("span", { class: "query", text: "—" }),
      ),
    );
  }
}

function renderCompanies() {
  const container = byId("company-list");
  const companies = workspace.companyWatchlist ?? [];
  container.replaceChildren();
  container.classList.toggle("empty", companies.length === 0);
  if (!companies.length) {
    container.textContent = "暂无企业官网";
    return;
  }
  for (const company of companies) {
    const name = company.careersUrl
      ? h("a", {
          class: "text-link",
          href: company.careersUrl,
          target: "_blank",
          rel: "noopener noreferrer",
          text: company.name,
        })
      : h("strong", { text: company.name });
    container.append(
      h(
        "article",
        { class: "company-card" },
        h("span", {
          class: "co-mark",
          "aria-hidden": "true",
          text: company.name.slice(0, 1).toUpperCase(),
        }),
        h(
          "div",
          {},
          name,
          h("small", {
            text: `${company.domain ?? "招聘官网待补充"} · ${company.markets.join(" / ")}`,
          }),
        ),
        h("span", {
          class: "badge",
          text: `${company.atsFamily === "unresolved" ? "官网待确认" : company.atsFamily} · 未核验`,
        }),
        h(
          "button",
          {
            type: "button",
            class: "btn btn-ghost sm btn-danger",
            "aria-label": `移除 ${company.name}`,
            onclick: () => removeCompany(company.id),
          },
          icon("trash"),
        ),
      ),
    );
  }
}

// ---------- Jobs ----------

// A job the AI judged worth seeing; a reader's card is judged without written reasons.
const keptByAi = (job) =>
  Boolean(
    job.matchReasons?.length || (job.selectedBy && job.selectedBy !== "rules" && !job.aiDropped),
  );

// A reader's job the AI turned down stays collapsed until the user acts on it.
const collapsedByAi = (job) =>
  !trackedJob(job) &&
  Boolean(job.aiDropped || job.ruledOut || collapsedByPreference(job, workspace.preferences));

// Jobs in needs review, and jobs the AI turned down, are listed only when the user asks.
function listedJobs() {
  const showReview = byId("show-needs-review").checked;
  const showDropped = byId("show-ai-dropped").checked;
  return (workspace.jobs ?? []).filter((job) =>
    visibleJob(job, {
      showReview,
      showDropped,
      preferences: workspace.preferences,
      showUnavailable: byId("show-unavailable").checked,
    }),
  );
}

function statusSelect(job) {
  const status = job.status ?? "new";
  const select = h("select", {
    class: `status-select st-${status}`,
    "aria-label": `${job.title} 的投递状态`,
    "data-focus": "status",
  });
  for (const value of STATUSES)
    select.append(h("option", { value, text: STATUS_LABELS[value], selected: value === status }));
  select.addEventListener("change", () => {
    select.className = `status-select st-${select.value}`;
    select.closest("tr")?.classList.toggle("unread", select.value === "new");
    void updateStatus(job.id, select.value);
  });
  return select;
}

function jobDetail(job) {
  const href = safeExternalUrl(job.url);
  const list = (items, mark, iconName) =>
    h(
      "ul",
      { class: "d-list" },
      items.map((item) =>
        h(
          "li",
          {},
          h("span", { class: `mark ${mark}`, "aria-hidden": "true" }, icon(iconName)),
          item,
        ),
      ),
    );
  const left = h("div", { class: "detail-col" });
  if (job.ruledOut || collapsedByPreference(job, workspace.preferences))
    left.append(
      h("p", {
        class: "d-label",
        text: collapsedByPreference(job, workspace.preferences)
          ? "不看的公司"
          : zh(job.ruledOut.reason || RULE_LABELS[job.ruledOut.rule] || "不匹配"),
      }),
    );
  if (job.matchReasons?.length)
    left.append(
      h(
        "div",
        {},
        h("div", { class: "d-label" }, icon("sparkle", "i sm ai"), "匹配理由（AI）"),
        list(job.matchReasons, "ok", "check"),
      ),
    );
  else if (job.aiNote?.fit && !job.aiDropped)
    left.append(
      h(
        "div",
        {},
        h("div", { class: "d-label" }, icon("sparkle", "i sm ai"), "适合之处（AI 建议）"),
        list([job.aiNote.fit], "ok", "check"),
        h("p", {
          class: "d-label",
          text: "建议在筛选决定之后才写，不影响是否入选和排名。",
        }),
      ),
    );
  else if (keptByAi(job))
    left.append(
      h(
        "div",
        {},
        h("div", { class: "d-label" }, icon("sparkle", "i sm ai"), "推荐（AI）"),
        h("p", {
          class: "d-label",
          text: "AI 仅根据标题、公司和简介推荐，暂无具体理由。",
        }),
      ),
    );
  if (job.fitReasons?.length)
    left.append(
      h(
        "div",
        {},
        h("div", { class: "d-label" }, "匹配依据"),
        list(job.fitReasons.map(noteLabel), "note", "check"),
      ),
    );
  if (job.aiDropped)
    left.prepend(
      h(
        "div",
        {},
        job.dropReason
          ? h("div", { class: "d-label" }, "不匹配")
          : h("div", { class: "d-label" }, icon("sparkle", "i sm ai"), "不匹配（AI）"),
        h("p", {
          class: "d-label",
          text: job.dropReason
            ? `${zh(job.dropReason)}（按规则排除）`
            : "AI 根据标题、公司和简介判断，与你的简历不太匹配。",
        }),
      ),
    );
  if (!left.children.length) left.append(h("p", { class: "d-label", text: "暂无 AI 分析。" }));

  const right = h("div", { class: "detail-col" });
  if (job.missingRequirements?.length)
    right.append(
      h(
        "div",
        {},
        h("div", { class: "d-label" }, "欠缺项（AI）"),
        list(job.missingRequirements, "gap", "minus"),
      ),
    );
  if (job.aiNote?.gap && !job.aiDropped)
    right.append(
      h(
        "div",
        {},
        h("div", { class: "d-label" }, icon("sparkle", "i sm ai"), "可以补强（AI 建议）"),
        list([job.aiNote.gap], "gap", "minus"),
      ),
    );
  if (job.dataWarnings?.length)
    right.append(
      h(
        "div",
        {
          title:
            job.rawCompany && job.rawCompany !== job.company
              ? `网站原文公司名：${job.rawCompany}`
              : null,
        },
        h("div", { class: "d-label" }, "数据提示"),
        list(job.dataWarnings.map(noteLabel), "gap", "info"),
      ),
    );
  if (job.aiHold)
    right.prepend(
      h(
        "div",
        {},
        h("div", { class: "d-label" }, "待人工判断"),
        h("p", {
          class: "d-label",
          text: `${zh(job.aiHold)}。筛选工作流没有替你做决定，请自己看一下这个职位。`,
        }),
      ),
    );
  if (job.reviewStatus === "needs_review")
    right.append(
      h(
        "div",
        {},
        h("div", { class: "d-label" }, "待复核原因"),
        list(job.reviewReasons?.length ? job.reviewReasons : ["quality_gate"], "gap", "info"),
      ),
    );
  const timeline = job.timeline?.status;
  // A start the title states is a date the job does give, so it must not read "日期未写明".
  const statedStart = statedStartText(job.shortlistEvidence?.start);
  right.append(
    h(
      "div",
      { class: "facts" },
      job.displayType
        ? h("span", {
            class: "fact",
            text: job.typeBasis === "listing" ? "类型已写明" : "类型待确认",
          })
        : null,
      h("span", {
        class: `fact ${job.verification === "source_checked" ? "ok" : ""}`.trim(),
        text: job.verification === "source_checked" ? "来源已核验" : "来源待核验",
      }),
      h("span", {
        class:
          `fact ${timeline === "eligible" ? "ok" : timeline === "advisory" ? "bad" : ""}`.trim(),
        text:
          timeline === "advisory"
            ? "开始日期待确认"
            : timeline === "eligible"
              ? "开始日期符合"
              : statedStart || "日期未写明",
        title:
          statedStart && timeline !== "advisory" && timeline !== "eligible"
            ? "职位标题里写明的开始时间"
            : (job.timeline?.reasons?.join(" · ") ?? "职位未提供足够日期信息"),
      }),
      job.timeline?.durationLabel
        ? h("span", { class: "fact", text: `实习时长：${job.timeline.durationLabel}` })
        : null,
      job.postedAt
        ? h("span", { class: "fact", text: `发布 ${String(job.postedAt).slice(0, 10)}` })
        : null,
    ),
  );

  const actions = h("div", { class: "d-actions" });
  const queued = applyUi?.inQueue(job.id);
  if (features.applyHelper)
    actions.append(
      h("button", {
        type: "button",
        class: "btn btn-primary sm",
        "data-feature": "apply-helper",
        text: queued ? "已加入申请" : "加入申请",
        disabled: queued,
        onclick: () => getApplyUi().queueJobs([job]),
      }),
    );
  for (const [field, addLabel, removeLabel, addAction, removeAction] of [
    ["preferredCompanies", "关注这家公司", "取消关注", "follow", "unfollow"],
    ["excludedCompanies", "不看这家公司", "恢复显示", "exclude", "restore"],
  ]) {
    const active = (workspace.preferences?.[field] ?? []).some(
      (name) => normalizeCompany(name) === normalizeCompany(job.company),
    );
    const button = h("button", {
      type: "button",
      class: "btn btn-outline sm",
      text: pendingCompanies.has(normalizeCompany(job.company))
        ? "保存中…"
        : active
          ? removeLabel
          : addLabel,
    });
    const full = !active && (workspace.preferences?.[field] ?? []).length >= 50;
    button.disabled =
      !normalizeCompany(job.company) || full || pendingCompanies.has(normalizeCompany(job.company));
    if (full) button.title = "最多保存 50 家公司，请先移除一家后再添加";
    button.addEventListener("click", () => {
      button.disabled = true;
      button.textContent = "保存中…";
      return setCompanyPreference(job.company, active ? removeAction : addAction);
    });
    actions.append(button);
  }
  const siblings = (workspace.jobs ?? []).filter(
    (other) =>
      other.id !== job.id &&
      other.shortlist?.fold === "company_cap" &&
      companyKey(other.company) === companyKey(job.company),
  );
  if (companyKey(job.company) && siblings.length) {
    const button = h("button", {
      type: "button",
      class: "btn btn-ghost sm",
      text: "这家公司还有 " + siblings.length + " 个职位",
    });
    button.addEventListener("click", () => {
      jobMode = "all";
      companyFilter = job.company;
      statusFilter = null;
      fitFilter = "all";
      typeFilter = "all";
      renderJobs();
    });
    actions.append(button);
  }
  if (href)
    actions.append(
      h(
        "a",
        {
          class: "btn btn-ghost sm",
          href,
          target: "_blank",
          rel: "noopener noreferrer",
          "data-focus": "open",
          onclick: () => markViewed(job.id),
          onauxclick: (event) => event.button === 1 && markViewed(job.id),
        },
        icon("external"),
        "打开原帖",
      ),
    );
  // Both shortcuts only move a job forward; one already applied to keeps its stage.
  const status = job.status ?? "new";
  if (["new", "viewed", "saved"].includes(status))
    actions.append(
      h(
        "button",
        {
          type: "button",
          class: "btn btn-outline sm",
          "data-focus": "applied",
          onclick: () => updateStatus(job.id, "applied"),
        },
        icon("send"),
        "标记已投递",
      ),
    );
  if (["new", "viewed"].includes(status))
    actions.append(
      h(
        "button",
        {
          type: "button",
          class: "icon-btn",
          "aria-label": "收藏",
          title: "收藏",
          "data-focus": "save",
          onclick: () => updateStatus(job.id, "saved"),
        },
        icon("bookmark"),
      ),
    );
  return h(
    "tr",
    { class: "job-details", "data-job-id": job.id },
    h("td", { colspan: "7" }, h("div", { class: "detail-card" }, left, right, actions)),
  );
}

// A mainland job's city comes from the server's reading of the site's place text.
const placeLine = (job) =>
  job.shortlistEvidence?.place
    ? placeText({ location: job.location, ...job.shortlistEvidence.place })
    : (job.location ?? "");

function jobRow(job) {
  const href = safeExternalUrl(job.url);
  const open = openJobs.has(job.id);
  const review = job.reviewStatus === "needs_review";
  const title = h(href ? "a" : "span", {
    class: "job-title",
    text: job.title,
    href: href ?? null,
    target: href ? "_blank" : null,
    rel: href ? "noopener noreferrer" : null,
    title: job.title,
    "data-focus": href ? "title" : null,
    onclick: href ? () => markViewed(job.id) : null,
    onauxclick: href ? (event) => event.button === 1 && markViewed(job.id) : null,
  });
  const fit = job.fitLevel;
  const toggle = h(
    "button",
    {
      type: "button",
      class: "row-toggle",
      "aria-label": open ? "收起详情" : "展开详情",
      "aria-expanded": String(open),
      "data-focus": "toggle",
    },
    icon("chev-right"),
  );
  toggle.addEventListener("click", () => {
    if (openJobs.has(job.id)) openJobs.delete(job.id);
    else openJobs.add(job.id);
    renderJobs();
  });
  const company = job.company || "公司待确认";
  return h(
    "tr",
    {
      "data-job-id": job.id,
      class: [
        "job-ledger-row",
        review ? "needs-review-row" : "",
        (job.status ?? "new") === "new" ? "unread" : "",
        open ? "is-open" : "",
      ]
        .filter(Boolean)
        .join(" "),
    },
    h(
      "td",
      {},
      h(
        "div",
        { class: "title-cell" },
        title,
        job.shortlist?.listed
          ? h("div", { class: "shortlist-why", text: shortlistWhyText(job, WHY_LABELS) })
          : null,
        job.ruledOut
          ? h("div", {
              class: "shortlist-why",
              text: zh(job.ruledOut.reason || RULE_LABELS[job.ruledOut.rule] || "不匹配"),
            })
          : null,
        collapsedByPreference(job, workspace.preferences)
          ? h("div", { class: "shortlist-why", text: "不看的公司" })
          : null,
        placePayFoldText(job)
          ? h("div", { class: "shortlist-why", text: placePayFoldText(job) })
          : null,
        job.availability
          ? h("span", {
              class: "review-flag",
              text: job.availability === "expired" ? "已截止" : "可能已下架",
            })
          : null,
        keptByAi(job) ? h("span", { class: "ai-flag", title: "AI 推荐" }, icon("sparkle")) : null,
        job.aiDropped
          ? h("span", {
              class: "review-flag",
              text: job.dropReason ? "不匹配" : "不匹配（AI）",
              ...(job.dropReason ? { title: zh(job.dropReason) } : {}),
            })
          : null,
        review ? h("span", { class: "review-flag", text: "待复核" }) : null,
        job.aiHold
          ? h("span", { class: "review-flag", text: "待人工判断", title: zh(job.aiHold) })
          : null,
      ),
    ),
    h(
      "td",
      {},
      h(
        "div",
        { class: "co" },
        h("span", {
          class: "co-mark",
          "aria-hidden": "true",
          text: company.slice(0, 1).toUpperCase(),
        }),
        h(
          "div",
          {},
          h("div", { class: "co-name", text: company, title: company }),
          h("div", {
            class: "co-loc",
            text: [placeLine(job) || "地点待确认", payText(job.salary)].filter(Boolean).join(" · "),
            title: [job.location, payText(job.salary)].filter(Boolean).join(" · ") || null,
          }),
        ),
      ),
    ),
    h(
      "td",
      {},
      h("span", {
        class: `job-type ${job.displayType ? job.typeBasis : "unknown"}`,
        text: labelFor(JOB_TYPE_LABELS, job.displayType) ?? UNKNOWN_TYPE_LABEL,
        title:
          job.typeBasis === "search"
            ? "职位没写明类型，按搜索条件归类，请自行确认"
            : job.typeBasis === "mixed_search"
              ? "实习和全职搜索中都有该职位"
              : null,
      }),
    ),
    h(
      "td",
      {},
      h(
        "span",
        { class: "src" },
        h("span", { text: job.source ?? job.sources?.join(", ") ?? "手动添加" }),
        job.verification === "source_checked" ? icon("shield") : null,
      ),
    ),
    h(
      "td",
      {},
      h(
        "span",
        {
          class: `fit ${FIT_BARS[fit] ?? "f0"}`,
          title: (job.fitReasons ?? []).map(noteLabel).join("、") || null,
        },
        h("span", { class: "bars", "aria-hidden": "true" }, h("i"), h("i"), h("i")),
        h("span", { class: "fit-label", text: FIT_LABELS[fit] ?? "未分类" }),
      ),
    ),
    h("td", {}, statusSelect(job)),
    h("td", {}, toggle),
  );
}

// Redrawing the list keeps keyboard focus on the same control of the same job, so a
// row can be opened, changed or closed without losing one's place.
function focusedJobControl() {
  const active = document.activeElement;
  const row = active?.closest?.("#jobs-body [data-job-id]");
  return row && active.dataset.focus
    ? { id: row.dataset.jobId, focus: active.dataset.focus }
    : null;
}

function restoreJobFocus(place) {
  if (!place) return;
  const rows = [...byId("jobs-body").querySelectorAll("[data-job-id]")].filter(
    (row) => row.dataset.jobId === place.id,
  );
  const target =
    rows.map((row) => row.querySelector(`[data-focus="${place.focus}"]`)).find(Boolean) ??
    rows.map((row) => row.querySelector('[data-focus="toggle"]')).find(Boolean);
  target?.focus({ preventScroll: true });
}

// Shown above the shortlist when most saved jobs came from roles no longer confirmed. It only
// explains; searching again stays the person's own click.
function renderRoleChangeNote() {
  const note = byId("role-change-note");
  const text =
    jobMode === "shortlist"
      ? roleChangeText(workspace.shortlistSummary?.roleChange, discoverLabel())
      : "";
  note.hidden = !text;
  if (!text) {
    note.replaceChildren();
    return;
  }
  const [before, after = ""] = text.split("「方向」");
  note.replaceChildren(before, h("a", { href: "#/targets", text: "「方向」" }), after);
}

function renderJobs() {
  const body = byId("jobs-body");
  const place = focusedJobControl();
  const jobs = workspace.jobs ?? [];
  const needsReview = jobs.filter((job) => job.reviewStatus === "needs_review");
  const turnedDown = jobs.filter(collapsedByAi);
  const unavailable = jobs.filter(collapsedByAvailability);
  byId("unavailable-toggle").hidden = !unavailable.length;
  byId("unavailable-count").textContent = `另有 ${unavailable.length} 个可能已下架`;
  const recommended = jobs.filter(
    (job) =>
      job.reviewStatus !== "needs_review" && !collapsedByAi(job) && !collapsedByAvailability(job),
  );
  byId("ai-dropped-toggle").hidden = !turnedDown.length;
  const allJobs = listedJobs();
  const applyJobs = allJobs.filter((job) => job.shortlist?.listed && !applyUi?.inQueue(job.id));
  byId("apply-shortlist").hidden = jobMode !== "shortlist" || !features.applyHelper;
  byId("apply-shortlist").textContent = `全部加入申请（${applyJobs.length}）`;
  byId("apply-shortlist").disabled = !applyJobs.length;
  // Suggestions are written after screening, 12 shortlisted jobs at a time.
  const unwritten = allJobs.filter((job) => job.shortlist?.listed && !job.aiNote).length;
  byId("ai-notes").hidden = jobMode !== "shortlist" || !aiView?.notes?.available;
  byId("ai-notes").disabled = notesWriting || scanRunning || !unwritten;
  byId("ai-notes-label").textContent = notesWriting
    ? "正在写建议…"
    : unwritten
      ? "为投递清单写建议"
      : "建议已写完";
  byId("mode-shortlist").textContent =
    `投递清单 ${allJobs.filter((job) => job.shortlist?.listed).length}`;
  byId("mode-all").textContent = `全部 ${allJobs.length}`;
  for (const button of document.querySelectorAll("[data-job-mode]"))
    button.setAttribute("aria-pressed", String(button.dataset.jobMode === jobMode));
  byId("shortlist-summary").textContent = shortlistSummaryText(workspace.shortlistSummary, {
    ...FOLD_LABELS,
    beyond_size: `排在 ${workspace.shortlistSummary?.size ?? 100} 名后`,
  });
  renderRoleChangeNote();
  byId("company-filter").hidden = !companyFilter;
  byId("company-filter").textContent = companyFilter ? `公司：${companyFilter} · 清除` : "";
  byId("outside-filter").hidden = !outsideOnly;
  const base = filterCompany(jobsForMode(allJobs, jobMode), companyFilter).filter(
    (job) => !outsideOnly || !job.shortlist?.listed,
  );
  const filtered = filterJobs(base, { fit: fitFilter, type: typeFilter, status: statusFilter });
  const count = (level) => filtered.fitCounts[level];
  for (const element of document.querySelectorAll("[data-fit-count]")) {
    const level = element.dataset.fitCount;
    element.textContent = filtered.fitCounts[level];
  }
  for (const button of document.querySelectorAll("#fit-filter [data-fit]"))
    button.setAttribute("aria-pressed", String(button.dataset.fit === fitFilter));
  for (const element of document.querySelectorAll("[data-type-count]"))
    element.textContent = filtered.typeCounts[element.dataset.typeCount];
  for (const button of document.querySelectorAll("#type-filter [data-type]")) {
    const type = button.dataset.type;
    button.setAttribute("aria-pressed", String(type === typeFilter));
    button.hidden = !showTypeFilter(type, filtered.typeCounts[type], typeFilter);
  }
  for (const button of document.querySelectorAll("#status-nav [data-status]"))
    button.setAttribute("aria-pressed", String(button.dataset.status === statusFilter));
  const chip = byId("status-filter");
  chip.hidden = !statusFilter;
  if (statusFilter) chip.replaceChildren(`只看：${STATUS_LABELS[statusFilter]}`, icon("x", "i sm"));

  const visible = filtered.jobs;
  const dataNotes = recommended.filter((job) => (job.dataWarnings ?? []).length).length;
  byId("job-quality-summary").textContent =
    `显示 ${visible.length} 个 · 强匹配 ${count("strong")} · 较匹配 ${count("adjacent")} · 可尝试 ${count("broad")} · 数据提示 ${dataNotes} · 待复核 ${needsReview.length}` +
    (turnedDown.length ? ` · 不匹配 ${turnedDown.length}` : "");

  body.replaceChildren();
  if (!visible.length) {
    const message = !jobs.length
      ? "还没有职位。可以开始搜索，或手动添加。"
      : jobMode === "shortlist" && !allJobs.some((job) => job.shortlist?.listed) && allJobs.length
        ? `投递清单暂时为空，点“全部”查看 ${allJobs.length} 个职位`
        : recommended.length === 0 && !byId("show-needs-review").checked && needsReview.length
          ? "暂无推荐职位。打开“显示待复核”即可查看。"
          : recommended.length === 0 && !byId("show-ai-dropped").checked && turnedDown.length
            ? "暂无推荐职位。打开“显示不匹配”即可查看。"
            : "没有符合筛选条件的职位。";
    body.append(h("tr", {}, h("td", { colspan: "7", class: "table-empty", text: message })));
    return;
  }
  for (const job of visible) {
    body.append(jobRow(job));
    if (openJobs.has(job.id)) body.append(jobDetail(job));
  }
  restoreJobFocus(place);
}

for (const button of document.querySelectorAll("[data-job-mode]"))
  button.addEventListener("click", () => {
    jobMode = button.dataset.jobMode;
    if (jobMode === "shortlist") outsideOnly = false;
    renderJobs();
  });
byId("ai-notes").addEventListener("click", async () => {
  notesWriting = true;
  renderJobs();
  try {
    const result = await request(`${API}/ai-notes`, { method: "POST" });
    workspace = result.workspace;
    toast(
      result.failed
        ? `已为 ${result.written} 个职位写建议，${result.failed} 个没有写成，可以再点一次。`
        : `已为 ${result.written} 个职位写建议。筛选结果和排序没有变化。`,
      Boolean(result.failed && !result.written),
    );
  } catch (error) {
    toast(`写建议失败：${error.message}`, true);
  } finally {
    notesWriting = false;
    renderJobs();
  }
});
byId("apply-shortlist").addEventListener("click", () =>
  getApplyUi().queueJobs(
    listedJobs().filter((job) => job.shortlist?.listed),
    true,
    "shortlist",
  ),
);
byId("company-filter").addEventListener("click", () => {
  companyFilter = null;
  renderJobs();
});
byId("outside-filter").addEventListener("click", () => {
  outsideOnly = false;
  renderJobs();
});
// 去职位页挑: 全部, only the jobs the 投递清单 left out.
function pickOutsideJobs() {
  outsideOnly = true;
  jobMode = "all";
  renderJobs();
  go("jobs");
}
for (const button of document.querySelectorAll("#fit-filter [data-fit]"))
  button.addEventListener("click", () => {
    fitFilter = button.dataset.fit;
    renderJobs();
  });
for (const button of document.querySelectorAll("#type-filter [data-type]"))
  button.addEventListener("click", () => {
    typeFilter = button.dataset.type;
    renderJobs();
  });
for (const button of document.querySelectorAll("#status-nav [data-status]"))
  button.addEventListener("click", () => {
    statusFilter = statusFilter === button.dataset.status ? null : button.dataset.status;
    if (statusFilter) jobMode = "all";
    renderJobs();
    go("jobs");
  });
byId("status-filter").addEventListener("click", () => {
  statusFilter = null;
  renderJobs();
});
for (const id of ["show-needs-review", "show-ai-dropped"])
  byId(id).addEventListener("change", () => {
    if (byId(id).checked) jobMode = "all";
    renderJobs();
    renderNav();
  });
// Changing markets, employment or sources can make the saved routes out of date.
function onCriteriaChange() {
  renderResidency();
  placePay.render();
  renderNav();
  renderSearchDiagnostics();
  renderUpdates();
}
byId("source-catalog").addEventListener("change", onCriteriaChange);
byId("criteria-form").addEventListener("change", onCriteriaChange);
byId("residency-group").addEventListener("change", async (event) => {
  if (event.target.name !== "singaporeResidency") return;
  // The form's own change handler would redraw the choice from the old status first.
  event.stopPropagation();
  const singaporeResidency = event.target.value;
  try {
    await queuePreferenceWrite(async () => {
      workspace = await request(`${API}/preferences`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...workspace.preferences, singaporeResidency }),
      });
    });
  } catch (error) {
    toast(`保存失败：${error.message}`, true);
  }
  renderResidency();
  applyApplicantRules();
  renderLocalModel();
  renderNav();
  renderSearchDiagnostics();
});

byId("add-job-toggle").addEventListener("click", (event) => {
  const panel = byId("manual-job-panel");
  panel.hidden = !panel.hidden;
  event.currentTarget.setAttribute("aria-expanded", String(!panel.hidden));
  if (!panel.hidden) byId("manual-job-form").elements.title.focus();
});

// ---------- AI connection ----------

const AI_GROUPS = [
  ["local", "本机"],
  ["workflow", "自托管工作流"],
  ["api", "自带 API key"],
  ["plan", "会员账号（实验）"],
];

function presetById(id) {
  return aiView?.presets.find((preset) => preset.id === id) ?? null;
}

function providerName(id, fallback) {
  return PROVIDER_NAMES[id] ?? presetById(id)?.name ?? fallback ?? id ?? "AI";
}

function modelStateLabel(model) {
  const local = model.mode === "local" || !model.mode;
  return (
    {
      missing: local ? "未运行" : "未设置",
      signed_out: model.mode === "cli" ? "未登录" : "未填 API key",
      incompatible: local ? "缺少可用模型" : "未填模型",
      ready: "可用",
    }[model.state] ?? "状态未知"
  );
}

function renderAiForm() {
  if (!aiView) return;
  const saved = presetById(aiView.settings.provider);
  const chosen = presetById(aiDraftProvider ?? aiView.settings.provider) ?? saved;
  const select = byId("ai-provider");
  select.replaceChildren(
    ...AI_GROUPS.map(([group, label]) => {
      const presets = aiView.presets.filter((preset) => preset.group === group);
      if (!presets.length) return null;
      return h(
        "optgroup",
        { label },
        presets.map((preset) => new Option(providerName(preset.id, preset.name), preset.id)),
      );
    }).filter(Boolean),
  );
  select.value = chosen.id;
  const model = byId("ai-model");
  const local = chosen.kind === "ollama";
  const workflow = chosen.kind === "dify";
  // The local model is picked automatically from what Ollama has installed; a Dify
  // workflow names its own model.
  model.disabled = local || workflow;
  model.value = local
    ? aiView.status.mode === "local"
      ? (aiView.status.model ?? "")
      : ""
    : (aiView.settings.models[chosen.id] ?? chosen.model ?? "");
  model.placeholder = local
    ? "自动选择"
    : workflow
      ? "在 Dify 工作流中设置"
      : chosen.kind === "cli"
        ? "留空使用默认模型"
        : "模型名称";
  if (workflow) model.value = "";
  const api = chosen.group === "api";
  byId("ai-key-field").hidden = !api && !workflow;
  const key = byId("ai-key");
  key.value = "";
  key.placeholder = aiView.keys[chosen.id]
    ? aiView.keysPersist
      ? "已加密保存，留空不变"
      : "重启后失效，留空不变"
    : chosen.id === "custom"
      ? "可不填"
      : workflow
        ? "粘贴 Dify 应用的 API 密钥"
        : "粘贴 API key";
  // The Dify connection can also name a notes workflow, which writes suggestions for the
  // shortlist after screening has decided.
  byId("ai-notes-key-field").hidden = !workflow;
  byId("ai-notes-key").value = "";
  byId("ai-notes-key").placeholder = aiView.notes?.hasKey
    ? aiView.keysPersist
      ? "已加密保存，留空不变"
      : "重启后失效，留空不变"
    : "为投递清单写建议时使用";
  byId("ai-base-field").hidden = !chosen.editableBaseUrl;
  byId("ai-base-url").value = aiView.settings.baseUrls[chosen.id] ?? "";
  byId("ai-base-url").placeholder = workflow
    ? "http://127.0.0.1:4329/v1"
    : "https://example.com/v1";
  byId("ai-mode-field").hidden = !local;
  byId("ai-ollama-mode").value = aiView.settings.ollamaMode;
  const link = byId("ai-key-link");
  link.hidden = !chosen.keyUrl;
  if (chosen.keyUrl) link.href = chosen.keyUrl;
  const note = byId("ai-note");
  note.textContent = [
    chosen.note ? zh(chosen.note) : null,
    api && !aiView.keysPersist ? "当前环境无法保存 API key，重启后需重新填写" : null,
  ]
    .filter(Boolean)
    .join("　");
  note.classList.toggle("warning", chosen.group === "plan");
  for (const [name, value] of Object.entries(aiView.settings.limits)) {
    const input = byId(`limit-${name}`);
    if (input) input.value = value;
  }
  const setup = !firstRun;
  byId("ai-onboarding").hidden = setup;
  byId("ai-view-head").hidden = !setup;
  byId("ai-save").textContent = setup ? "保存" : "保存并开始";
  const savedLocal = saved?.kind === "ollama";
  const savedName = providerName(saved?.id, saved?.name);
  byId("ai-intro").textContent = savedLocal
    ? "由本地 Ollama 模型判断职位是否匹配，不产生费用，简历不会上传。"
    : "AI 只用于判断职位是否匹配，已判断的职位不会重复发送。";
  byId("ai-privacy").textContent = savedLocal ? "不使用云端 AI" : `发送至：${savedName}`;
  byId("resume-preview-summary").textContent = savedLocal
    ? "预览发给本地模型的简历（已隐藏联系方式）"
    : `预览发给 ${savedName} 的简历（已隐藏联系方式）`;
  byId("resume-privacy-line").textContent = savedLocal
    ? "默认隐藏邮箱、电话、个人主页等联系方式。AI 筛选在本地完成，招聘网站只会收到搜索关键词。"
    : `默认隐藏邮箱、电话、个人主页等联系方式。筛选时，上方简历内容和职位摘要会发送给 ${savedName}；简历原件、搜索路线和职位记录仅存储在本地。`;
}

function renderLocalModel() {
  const model = localModelStatus;
  if (!model) return;
  const usage = aiView?.usage;
  const name = SHORT_NAMES[model.id] ?? providerName(model.id, model.name);
  const local = model.metered === false || model.mode === "local";
  const cost =
    model.mode === "local"
      ? "本机运行，不产生费用"
      : model.mode === "cli"
        ? "使用会员额度"
        : model.mode === "workflow"
          ? "在本机自托管的工作流上运行，不产生费用"
          : "按 API key 计费";
  const container = byId("provider-list");
  container.classList.remove("empty");
  container.replaceChildren(
    h(
      "article",
      { class: `provider-card${model.state === "ready" ? " ready" : ""}` },
      h("span", { class: "live", "aria-hidden": "true" }),
      h(
        "div",
        {},
        h("h3", { text: `${name}${model.model ? ` · ${model.model}` : ""}` }),
        h("p", {
          class: "provider-capabilities",
          text: [
            cost,
            `可搜索：${
              (model.capabilities?.sourceIds ?? [])
                .map((id) =>
                  applicantBlocked(sourceCatalog.find((source) => source.id === id))
                    ? `${sourceName(id)}（身份不符，跳过）`
                    : sourceName(id),
                )
                .join("、") || "—"
            }`,
            model.detail ? zh(model.detail) : null,
          ]
            .filter(Boolean)
            .join(" · "),
        }),
        usage
          ? h("p", {
              class: `provider-usage${usage.stopped ? " stopped" : ""}`,
              text: usage.stopped
                ? `AI 已停止：${zh(usage.stopped.reason)}`
                : local
                  ? localUsage(usage)
                  : `今日用量：${usage.today.calls} / ${usage.limits.perDayCalls} 次 · ${usage.today.tokens.toLocaleString()} / ${usage.limits.perDayTokens.toLocaleString()} token`,
            })
          : null,
      ),
      model.mode === "local" || !model.mode
        ? h(
            "a",
            {
              class: "text-link",
              href: "https://docs.ollama.com/",
              target: "_blank",
              rel: "noopener noreferrer",
            },
            "安装指引",
            icon("external", "i sm"),
          )
        : h("span", { class: "provider-state", text: modelStateLabel(model) }),
    ),
  );
  renderAiChip(model, cost, name);
}

// A model on this computer is free and has no limits, but what it used is still shown.
function localUsage(usage) {
  const calls = usage?.today?.localCalls ?? 0;
  return calls
    ? `本地模型今日 ${calls} 次 · ${(usage.today.localTokens ?? 0).toLocaleString()} token（免费，不计入上限）`
    : "本地模型不计入用量上限";
}

// The top bar always says which AI is in use; its panel shows today's usage and the
// stop switch, and links to the settings for changing it.
function renderAiChip(model, cost, name) {
  const usage = aiView?.usage;
  const local = model.metered === false || model.mode === "local";
  const pill = byId("account-pill");
  pill.classList.toggle("ready", model.state === "ready" && !usage?.stopped);
  pill.classList.toggle("stopped", Boolean(usage?.stopped));
  byId("ai-pill-label").textContent =
    model.state === "ready"
      ? `${name}${model.model ? ` · ${model.model}` : ""}`
      : `${name} · ${modelStateLabel(model)}`;
  byId("ai-pill-usage").textContent = usage?.stopped
    ? "已停止"
    : usage && !local
      ? `今日 ${usage.today.calls} / ${usage.limits.perDayCalls} 次`
      : local
        ? usage?.today?.localCalls
          ? `今日 ${usage.today.localCalls} 次 · 免费`
          : "免费"
        : "";
  byId("ai-pop-name").textContent = `${name}${model.model ? ` · ${model.model}` : ""}`;
  byId("ai-pop-detail").textContent = [
    modelStateLabel(model),
    cost,
    model.detail ? zh(model.detail) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  byId("ai-pop-usage").textContent = !usage
    ? ""
    : usage.stopped
      ? `AI 已停止：${zh(usage.stopped.reason)}`
      : local
        ? localUsage(usage)
        : `今日：${usage.today.calls} / ${usage.limits.perDayCalls} 次 · ${usage.today.tokens.toLocaleString()} / ${usage.limits.perDayTokens.toLocaleString()} token`;
  const label = usage?.stopped ? "恢复 AI" : "停止 AI";
  byId("ai-pop-stop").textContent = label;
  byId("ai-stop").textContent = label;
  if (ringState(walletStatus)) renderWalletRing();
}

function setAiPopover(open) {
  byId("ai-popover").hidden = !open;
  byId("account-pill").setAttribute("aria-expanded", String(open));
}

// Opened by a click it stays open; opened by hovering over the ring it closes when the pointer
// leaves the top bar's AI area.
let popoverByHover = false;
let hoverTimer = null;
byId("account-pill").addEventListener("click", (event) => {
  event.stopPropagation();
  const opening = byId("ai-popover").hidden || popoverByHover;
  popoverByHover = false;
  setAiPopover(opening);
  if (opening && walletStatus) void loadWalletStatus();
});
byId("account-pill").addEventListener("mouseenter", () => {
  if (!ringState(walletStatus) || !byId("ai-popover").hidden) return;
  window.clearTimeout(hoverTimer);
  hoverTimer = window.setTimeout(() => {
    popoverByHover = true;
    setAiPopover(true);
  }, 250);
});
document.querySelector(".topbar-ai").addEventListener("mouseleave", () => {
  window.clearTimeout(hoverTimer);
  if (popoverByHover)
    hoverTimer = window.setTimeout(() => {
      if (popoverByHover) setAiPopover(false);
      popoverByHover = false;
    }, 250);
});
document.querySelector(".topbar-ai").addEventListener("mouseenter", () => {
  if (popoverByHover) window.clearTimeout(hoverTimer);
});
byId("ai-pop-budget").addEventListener("click", openBudgetSettings);
document.addEventListener("click", (event) => {
  if (!byId("ai-popover").hidden && !event.target.closest(".topbar-ai")) setAiPopover(false);
  // The help panel in the sources step closes like a menu.
  const help = document.querySelector(".coverage-banner[open]");
  if (help && !event.target.closest(".coverage-banner")) help.open = false;
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!byId("ai-popover").hidden) {
    setAiPopover(false);
    byId("account-pill").focus();
  }
  const help = document.querySelector(".coverage-banner[open]");
  if (help) help.open = false;
});
document.querySelector(".topbar-ai").addEventListener("focusout", (event) => {
  if (!event.currentTarget.contains(event.relatedTarget)) setAiPopover(false);
});
byId("ai-pop-change").addEventListener("click", (event) => {
  event.preventDefault();
  setAiPopover(false);
  go("ai");
});

// ---------- Rendering ----------

function render() {
  renderMetrics();
  renderNav();
  renderIncrementalState();
  renderLocalModel();
  renderResume();
  renderPreferences();
  renderRoleSuggestions();
  renderSourceCatalog();
  renderResidency();
  placePay.render();
  renderQueue();
  renderCompanies();
  renderPlan();
  renderJobs();
  renderScanProgress();
  renderSearchDiagnostics();
  renderUpdates();
}

async function refresh() {
  workspace = await request(API);
  restoreCriteria();
  render();
}

// ---------- Actions ----------

async function importResume(filename, bytes) {
  const resume = await request(`${API}/resume`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream", "x-filename": filename },
    body: bytes,
  });
  workspace.resume = resume;
  if (workspace.roleSuggestionInfo) workspace.roleSuggestionInfo.stale = true;
  renderResume();
  renderRoleSuggestions();
  toast("简历已导入，联系方式已隐藏，请检查后再搜索。");
}

byId("resume-file").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    await importResume(file.name, await file.arrayBuffer());
  } catch (error) {
    toast(error.message, true);
  }
});

const dropZone = byId("drop-zone");
for (const name of ["dragenter", "dragover"])
  dropZone.addEventListener(name, (event) => {
    event.preventDefault();
    dropZone.classList.add("dragging");
  });
for (const name of ["dragleave", "drop"])
  dropZone.addEventListener(name, (event) => {
    event.preventDefault();
    dropZone.classList.remove("dragging");
  });
dropZone.addEventListener("drop", async (event) => {
  const file = event.dataTransfer.files[0];
  if (!file) return;
  try {
    await importResume(file.name, await file.arrayBuffer());
  } catch (error) {
    toast(error.message, true);
  }
});

byId("paste-resume").addEventListener("click", async () => {
  const text = byId("resume-text").value.trim();
  if (!text) return toast("请先粘贴简历文字。", true);
  try {
    await importResume("pasted-resume.txt", new TextEncoder().encode(text));
  } catch (error) {
    toast(error.message, true);
  }
});

byId("preferences-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(event.currentTarget));
  const unchangedCompanies = ["preferredCompanies", "excludedCompanies"].filter(
    (name) => String(values[name] ?? "") === (workspace.preferences?.[name] ?? []).join("\n"),
  );
  const preferences = {
    ...workspace.preferences,
    preferredCompanies: String(values.preferredCompanies ?? "")
      .split(/\r?\n/u)
      .map((value) => value.trim())
      .filter(Boolean),
    excludedCompanies: String(values.excludedCompanies ?? "")
      .split(/\r?\n/u)
      .map((value) => value.trim())
      .filter(Boolean),
    shortlistSize: Number(values.shortlistSize),
    companyCap: Number(values.companyCap),
    fullTimeBeforeGraduation: values.fullTimeBeforeGraduation,
    graduationDate: values.graduationDate,
    internshipAvailableFrom: values.internshipAvailableFrom,
    industries: splitValues(values.industries),
    roleInterests: splitValues(values.roleInterests),
    emphasizedSkills: splitValues(values.emphasizedSkills),
    excludedWork: splitValues(values.excludedWork),
    careerNote: values.careerNote,
    singaporeResidency: residency(),
  };
  try {
    await queuePreferenceWrite(async () => {
      for (const name of unchangedCompanies)
        preferences[name] = workspace.preferences?.[name] ?? [];
      preferences.singaporeResidency = residency();
      preferences.chinaCities = workspace.preferences?.chinaCities ?? [];
      preferences.minMonthlyPay = workspace.preferences?.minMonthlyPay ?? {};
      workspace = await request(`${API}/preferences`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(preferences),
      });
    });
    renderPreferences();
    renderRoleSuggestions();
    renderJobs();
    renderNav();
    toast("补充信息已保存，不会改动简历。");
  } catch (error) {
    toast(`保存失败：${error.message}`, true);
  }
});

async function requestRoleSuggestions(refreshUnchecked) {
  if (roleRequest) return;
  if (!workspace.resume?.redactedPreview && !hasPreferences())
    return toast("请先导入简历或保存补充信息。", true);
  const inputs = [...document.querySelectorAll('input[name="suggestedRoles"]')];
  const keep = refreshableRoleInputs()
    .filter((input) => input.checked)
    .map((input) => input.value);
  if (refreshUnchecked && keep.length === 12) return toast("已全部勾选，没有要刷新的。");
  roleRequest = refreshUnchecked ? "refresh" : "generate";
  for (const role of workspace.roleSuggestions ?? []) role.fresh = false;
  for (const badge of document.querySelectorAll(".role-fresh")) badge.remove();
  for (const input of inputs) {
    const card = input.closest(".role-card");
    card.classList.remove("role-enter", "role-move");
    if (refreshUnchecked && !keep.includes(input.value)) {
      card.classList.add("is-loading");
      card.append(h("span", { class: "role-shimmer", "aria-hidden": "true" }));
    }
  }
  updateRoleButtons();
  let succeeded = false;
  try {
    workspace = await request(`${API}/role-suggestions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ useAi: true, ...(refreshUnchecked ? { refresh: true, keep } : {}) }),
    });
    succeeded = true;
    const count = workspace.roleSuggestions.length;
    if (!refreshUnchecked) byId("custom-roles").value = "";
    const info = workspace.roleSuggestionInfo;
    if (info.refreshed)
      toast(
        info.exhausted
          ? "没有更多新的建议了"
          : count < 12
            ? `只找到 ${info.addedCount} 个新建议`
            : `已换上 ${info.addedCount} 个新建议`,
      );
    else
      toast(
        count
          ? `已生成 ${count} 个岗位建议，请勾选确认。`
          : "未找到合适的岗位，请手动填写意向岗位。",
        !count,
      );
  } catch (error) {
    toast(`${refreshUnchecked ? "刷新" : "生成"}失败：${error.message}`, true);
  } finally {
    roleRequest = null;
    renderRoleSuggestions({ resetSelection: succeeded, animate: succeeded && refreshUnchecked });
  }
}

byId("suggest-roles").addEventListener("click", () => requestRoleSuggestions(false));
byId("refresh-roles").addEventListener("click", () => requestRoleSuggestions(true));
byId("select-all-roles").addEventListener("click", () => {
  const inputs = refreshableRoleInputs();
  const check = !inputs.every((input) => input.checked);
  for (const input of inputs) input.checked = check;
  updateRoleButtons();
});
// Selecting everything is the usual step before confirming, so it needs no message; the
// refresh button shows "· 0" and is greyed out instead.
byId("role-suggestions").addEventListener("change", updateRoleButtons);

// Enter in the custom roles field approves roles instead of submitting the search form,
// whose submit button lives in the sources step.
byId("custom-roles").addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.isComposing) return;
  event.preventDefault();
  byId("approve-roles").click();
});

byId("approve-roles").addEventListener("click", async () => {
  const checked = [...document.querySelectorAll('input[name="suggestedRoles"]:checked')].map(
    (input) => input.value,
  );
  const titles = [...checked, ...splitValues(byId("custom-roles").value)];
  if (new Set(titles.map(roleKey)).size > 12)
    return toast("每次搜索最多 12 个岗位，请减少勾选或补充的岗位。", true);
  if (!titles.length) return toast("请至少勾选或手动填写一个岗位名称。", true);
  try {
    workspace = await request(`${API}/approved-roles`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ titles }),
    });
    renderRoleSuggestions({ resetSelection: true });
    renderJobs();
    renderMetrics();
    renderNav();
    toast(`已确认 ${workspace.approvedRoles.length} 个岗位。`);
  } catch (error) {
    toast(`确认失败：${error.message}`, true);
  }
});

byId("criteria-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const markets = selected(form, "markets");
  const selectedSourceIds = [...document.querySelectorAll('input[name="sources"]:checked')]
    .map((input) => input.value)
    .filter((id) => markets.includes(sourceCatalog.find((source) => source.id === id)?.market));
  const criteria = {
    markets,
    roleTitles: workspace.approvedRoles ?? [],
    employmentTypes: selected(form, "employment"),
    selectedSourceIds,
  };
  const criteriaError = updateCriteriaError(criteria);
  if (criteriaError) return toast(criteriaError, true);
  if (!criteria.roleTitles.length) return toast("请至少确认一个岗位。", true);
  if (markets.includes("SG") && !residency()) {
    go("targets");
    return toast("请先在“方向”中选择你在新加坡的身份。", true);
  }
  try {
    workspace = await request(`${API}/search-plan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(criteria),
    });
    render();
    toast(
      workspace.searchPlanNotice
        ? zh(workspace.searchPlanNotice)
        : `已生成 ${workspace.searchPlan.length} 条搜索路线。`,
    );
    go("jobs");
  } catch (error) {
    toast(`生成失败：${error.message}`, true);
  }
});

byId("company-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));
  const markets = selected(form, "companyMarkets");
  if (!markets.length) return toast("请至少选择一个地区。", true);
  try {
    workspace = await request(`${API}/companies`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: values.name, careersUrl: values.careersUrl, markets }),
    });
    form.reset();
    form.elements.companyMarkets[0].checked = true;
    renderCompanies();
    toast("企业已添加，招聘官网尚未核验。");
  } catch (error) {
    toast(`添加失败：${error.message}`, true);
  }
});

async function removeCompany(companyId) {
  try {
    workspace = await request(`${API}/companies/${encodeURIComponent(companyId)}`, {
      method: "DELETE",
    });
    renderCompanies();
    toast("企业已从清单移除。");
  } catch (error) {
    toast(`移除失败：${error.message}`, true);
  }
}

byId("refresh-providers").addEventListener("click", async () => {
  try {
    await loadLocalModel();
    toast("AI 连接状态已重新检测。");
  } catch (error) {
    toast(`检测失败：${error.message}`, true);
  }
});

byId("manual-job-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));
  const existingIds = new Set((workspace.jobs ?? []).map((job) => job.id));
  try {
    workspace = await request(`${API}/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jobs: [{ ...values, source: "手动添加" }] }),
    });
    form.reset();
    byId("manual-job-panel").hidden = true;
    byId("add-job-toggle").setAttribute("aria-expanded", "false");
    render();
    toast(
      addedOutsideShortlist(existingIds) ? "已添加到“全部”（不在投递清单中）" : "职位已加入列表。",
    );
  } catch (error) {
    toast(`添加失败：${error.message}`, true);
  }
});

// Imports an Excel or CSV file into the jobs table. The jobs page and 导入表格 on the 申请 page
// both use it; resolves to the server's result and whether the file was Excel.
async function importJobsFile(file) {
  const bytes = await file.arrayBuffer();
  const signature = new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength));
  const excel =
    /\.xlsx$/i.test(file.name) ||
    [0x50, 0x4b, 0x03, 0x04].every((value, i) => signature[i] === value);
  const result = await request(`${API}/import.${excel ? "xlsx" : "csv"}`, {
    method: "POST",
    headers: {
      "content-type": excel
        ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        : "text/csv",
      "x-filename": encodeURIComponent(file.name),
    },
    body: bytes,
  });
  workspace = result.workspace;
  render();
  return { ...result, excel };
}

byId("jobs-csv-file").addEventListener("change", async (event) => {
  const input = event.currentTarget;
  const file = input.files[0];
  if (!file) return;
  const existingIds = new Set((workspace.jobs ?? []).map((job) => job.id));
  try {
    const result = await importJobsFile(file);
    const excel = result.excel;
    if (excel)
      toast(
        `已导入：更新 ${result.summary.updated} 个投递状态，新增 ${result.summary.added} 个职位` +
          (result.summary.keptApp ? `；${result.summary.keptApp} 个以 App 中较新的状态为准` : "") +
          (result.summary.skipped ? `；${result.summary.skipped} 行缺少职位或链接，已跳过` : "") +
          (result.summary.adoptedRoles?.length
            ? `；已按文件中的 ${result.summary.adoptedRoles.length} 个岗位生成投递清单`
            : "") +
          (result.summary.unreadSheets?.length
            ? `；以下工作表未识别到表头，已跳过：${result.summary.unreadSheets.join("、")}`
            : ""),
      );
    else
      toast(
        `导入完成：新增 ${result.summary.added} 条；${result.summary.accepted} 行直接导入，${result.summary.normalized} 行已修正格式，${result.summary.merged} 行重复已合并，${result.summary.quarantined} 行无效已跳过。` +
          (addedOutsideShortlist(existingIds)
            ? "部分新职位不在投递清单中，可在“全部”中查看。"
            : ""),
      );
  } catch (error) {
    toast(`导入失败：${error.message}`, true);
  } finally {
    input.value = "";
  }
});

function addedOutsideShortlist(existingIds) {
  return (workspace.jobs ?? []).some((job) => !existingIds.has(job.id) && !job.shortlist?.listed);
}

function markViewed(jobId) {
  const current = workspace.jobs.find((job) => job.id === jobId);
  if (current && (current.status ?? "new") === "new")
    return updateStatus(jobId, "viewed", { quiet: true, onlyIfNew: true });
}

const statusSequences = new Map();
async function updateStatus(
  jobId,
  status,
  { quiet = false, onlyIfNew = false, undo = false, expected, restore } = {},
) {
  const sequence = (statusSequences.get(jobId) ?? 0) + 1;
  statusSequences.set(jobId, sequence);
  const previous = workspace.jobs.find((job) => job.id === jobId);
  const previousStatus = previous?.status ?? "new";
  const listedBefore = new Set(
    workspace.jobs.filter((job) => job.shortlist?.listed).map((job) => job.id),
  );
  const wasListed = !undo && jobMode === "shortlist" && previous?.shortlist?.listed;
  try {
    workspace = await request(`${API}/jobs/${encodeURIComponent(jobId)}/status`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        status,
        ...(onlyIfNew ? { onlyIfNew: true } : {}),
        ...(undo ? { expected, restore } : {}),
      }),
    });
    renderMetrics();
    renderNav();
    // Tracking changes shortlist eligibility and rank even when the row stays closed.
    renderJobs();
    if (undo || !byId("jobs-body").contains(document.activeElement))
      byId("jobs-body")
        .querySelector(`[data-job-id="${CSS.escape(jobId)}"] [data-focus="toggle"]`)
        ?.focus();
    if (!quiet) {
      const removed =
        wasListed &&
        ["applied", "interview", "offer", "rejected"].includes(status) &&
        !workspace.jobs.find((job) => job.id === jobId)?.shortlist?.listed;
      const filled = workspace.jobs.some(
        (job) => job.shortlist?.listed && !listedBefore.has(job.id),
      );
      const changed = workspace.jobs.find((job) => job.id === jobId);
      const expected = {
        status: changed?.status,
        statusUpdatedAt: changed?.statusUpdatedAt,
        statusRevision: changed?.statusRevision,
      };
      toast(
        removed
          ? `已移到“${STATUS_LABELS[status]}”` + (filled ? "，投递清单已补入下一个职位" : "")
          : `投递状态已更新为“${STATUS_LABELS[status]}”。`,
        false,
        removed
          ? {
              label: "撤销",
              focus: true,
              run: () => {
                const current = workspace.jobs.find((job) => job.id === jobId);
                if (
                  statusSequences.get(jobId) !== sequence ||
                  current?.status !== expected.status ||
                  current?.statusUpdatedAt !== expected.statusUpdatedAt ||
                  current?.statusRevision !== expected.statusRevision
                )
                  return;
                return updateStatus(jobId, previousStatus, {
                  undo: true,
                  expected,
                  restore: {
                    everTracked: previous?.everTracked ?? null,
                    statusUpdatedAt: previous?.statusUpdatedAt ?? null,
                  },
                });
              },
            }
          : null,
      );
    }
  } catch (error) {
    toast(`状态更新失败：${error.message}`, true);
    await refresh();
  }
}

byId("cancel-search").addEventListener("click", async () => {
  scanPauseRequested = true;
  await request(`${API}/cancel-search`, { method: "POST" });
  toast("正在暂停，已找到的职位会保留。");
});

async function startSearch({ updating = false } = {}) {
  if (scanRunning || updatePreparing) return;
  if (updating) {
    if (!workspace.resume?.redactedPreview) return toast("请先上传简历。", true);
    const criteria = currentUpdateCriteria();
    const criteriaError = updateCriteriaError(criteria);
    if (criteriaError) return toast(criteriaError, true);
    if (criteria.markets.includes("SG") && !residency()) {
      go("targets");
      return toast("请先选择你在新加坡的身份。", true);
    }
    try {
      updatePreparing = true;
      renderUpdates();
      workspace = await request(`${API}/update-plan`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(criteria),
      });
      render();
      go("jobs");
    } catch (error) {
      return toast(`更新失败：${error.message}`, true);
    } finally {
      updatePreparing = false;
      renderUpdates();
    }
  }
  if (!workspace.resume?.redactedPreview || !workspace.searchPlan?.length)
    return toast("请先上传简历并生成搜索路线。", true);
  if (!updating && planStale()) {
    go("sources");
    return toast("方向或渠道已改变，请先重新生成搜索路线。", true);
  }
  if (workspace.searchPlan.some((task) => task.market === "SG") && !residency()) {
    go("targets");
    return toast("请先在“方向”里选你在新加坡的身份，再开始搜索。", true);
  }
  const local = localModelStatus?.mode === "local" || !localModelStatus?.mode;
  const name = providerName(localModelStatus?.id, localModelStatus?.name);
  if (
    !updating &&
    !window.confirm(
      local
        ? "将使用你在各网站的登录状态搜索所选渠道。部分渠道的职位由本地模型识别和筛选，不会发送给云端 AI。不会自动投递。"
        : `将使用你在各网站的登录状态搜索所选渠道。部分渠道会把简历（已隐藏联系方式）和职位摘要发送给 ${name} 识别和筛选，计入用量上限。不会自动投递。`,
    )
  )
    return;
  const button = byId("discover");
  const label = byId("discover-label");
  button.disabled = true;
  label.textContent = "正在搜索…";
  scanRunning = true;
  renderUpdates();
  scanPauseRequested = false;
  byId("cancel-search").hidden = false;
  renderNav();
  renderScanProgress();
  const loginRetried = new Set();
  try {
    const run = await runSearchBatches({
      runBatch: ({ automatic, resumeSourceId }) =>
        request(
          `${API}/discover${automatic ? `?automatic=1${resumeSourceId ? `&resumeSource=${encodeURIComponent(resumeSourceId)}` : ""}` : ""}`,
          { method: "POST" },
        ),
      shouldStop: () => scanPauseRequested,
      waitForAccess: async (current) => {
        // The batch's last save can change a source's sign-in state after the poll read it.
        await loadSourceConnections(true).catch(() => {});
        const continuation = current.searchContinuation;
        const loginReasons = ["sign_in_required", "challenge_required", "authentication_unknown"];
        const ids = [...new Set(continuation?.blockedSourceIds ?? [])].filter((id) => {
          if (loginRetried.has(id)) return false;
          const connection = sourceConnections.find((item) => item.sourceId === id);
          if (["signed_out", "challenge"].includes(connection?.authentication)) return true;
          if (continuation.blockedSourceReasons != null)
            return loginReasons.includes(continuation.blockedSourceReasons[id]);
          // Legacy task errors only describe the source when that task is still blocked.
          return (current.searchPlan ?? []).some(
            (task) =>
              task.sourceId === id &&
              continuation.blockedTaskIds?.includes(task.id) &&
              loginReasons.includes(current.sourceCheckpoints?.[task.id]?.stopReason),
          );
        });
        if (!ids.length) return false;
        const resumed = await waitForReadableSource({
          sourceIds: ids,
          shouldStop: () => scanPauseRequested,
          readConnections: (signal) => request("/api/source-connections", { signal }),
          openSource: (id, signal) =>
            request(`/api/source-connections/${encodeURIComponent(id)}/connect`, {
              method: "POST",
              signal,
            }),
          onWaiting: (id) => {
            const sourceLabel = sourceName(id);
            label.textContent = `等待 ${sourceLabel} 登录`;
            toast(`请在 ${sourceLabel} 窗口登录或完成验证，通过后自动继续；本轮最多等待 2 分钟。`);
          },
        });
        if (resumed) loginRetried.add(resumed);
        return resumed;
      },
      maxBatches: byId("auto-continue-search").checked ? 10 : 1,
      onBatch: async (current, batch) => {
        workspace = current;
        render();
        label.textContent = `正在搜索 · 第 ${batch} 批`;
      },
    });
    if (run.workspace) workspace = run.workspace;
    render();
    const failures = workspace.lastSourceAdapterRun?.failedTasks?.length ?? 0;
    const pending = workspace.searchQueue?.total ?? 0;
    toast(
      failures || pending
        ? `已保存 ${workspace.jobs.length} 个职位，还有 ${pending} 项搜索未完成${run.limitReached ? "（已达单次上限）" : ""}。`
        : `搜索完成，共保存 ${workspace.jobs.length} 个职位（已去重）。`,
      failures > 0,
    );
  } catch (error) {
    toast(`搜索中断：${error.message}`, true);
  } finally {
    scanRunning = false;
    byId("cancel-search").hidden = true;
    button.disabled = false;
    renderDiscoverButton();
    renderNav();
    renderScanProgress();
    try {
      await refresh();
    } catch (error) {
      toast(`无法刷新职位列表：${error.message}`, true);
    }
  }
}
byId("discover").addEventListener("click", () => startSearch());
byId("update-search").addEventListener("click", () => startSearch({ updating: true }));
byId("update-reminder-search").addEventListener("click", () => startSearch({ updating: true }));

setInterval(async () => {
  if (!scanRunning || scanPollBusy) return;
  scanPollBusy = true;
  try {
    const current = await request(API);
    workspace.jobs = current.jobs;
    workspace.shortlistSummary = current.shortlistSummary;
    workspace.scanProgress = current.scanProgress;
    renderJobs();
    renderMetrics();
    renderNav();
    renderScanProgress();
    await loadSourceConnections(true);
  } catch {
  } finally {
    scanPollBusy = false;
  }
}, 2000);

// ---------- AI settings ----------

async function loadSources() {
  sourceCatalog = await request("/api/sources");
  renderSourceCatalog();
  // The workspace may have arrived first; its search notes name sites by this list.
  renderSearchDiagnostics();
  renderUpdates();
}

// The status route also starts a stopped Ollama and warms its model when it is chosen.
async function loadLocalModel() {
  const [view, status] = await Promise.all([request("/api/ai"), request("/api/local-model")]);
  showAi({ ...view, status });
}

// Until an AI is chosen once, the app opens on that choice; afterwards it lives behind
// the Change AI button in the top bar.
async function startAi(workspaceLoaded) {
  const view = await request("/api/ai");
  firstRun = !view.settings.setupComplete;
  // Drawn before switching, so focus lands on the welcome heading that is shown.
  showAi(view);
  if (firstRun) go("ai");
  else
    workspaceLoaded
      .then(() => {
        // Opened without an address and still there: show the first unfinished step.
        if (!location.hash) go(firstIncompleteView());
      })
      .catch(() => {});
  const status = await request("/api/local-model");
  // A choice saved in the meantime has its own status already.
  if (aiView.settings.provider === view.settings.provider) showAi({ ...aiView, status });
}

function showAi(view) {
  aiView = view;
  localModelStatus = view.status;
  renderAiForm();
  renderLocalModel();
  // Source labels say which sites the AI connection can search.
  if (sourceCatalog.length) renderSourceCatalog();
}

async function saveAiForm({ completeSetup = true } = {}) {
  const provider = byId("ai-provider").value;
  const preset = presetById(provider);
  const limits = {};
  for (const name of Object.keys(aiView.settings.limits)) {
    const value = byId(`limit-${name}`).value;
    if (value !== "") limits[name] = Number(value);
  }
  const body = {
    provider,
    target: provider,
    ollamaMode: byId("ai-ollama-mode").value,
    limits,
    completeSetup,
  };
  if (preset.kind !== "ollama" && preset.kind !== "dify")
    body.model = byId("ai-model").value.trim();
  if (preset.editableBaseUrl) body.baseUrl = byId("ai-base-url").value.trim();
  const key = byId("ai-key").value.trim();
  if ((preset.group === "api" || preset.kind === "dify") && key) body.apiKey = key;
  const notesKey = byId("ai-notes-key").value.trim();
  if (preset.kind === "dify" && notesKey) body.notesKey = notesKey;
  const view = await request("/api/ai/settings", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  aiDraftProvider = null;
  showAi(view);
}

byId("ai-provider").addEventListener("change", (event) => {
  const preset = presetById(event.currentTarget.value);
  if (
    preset?.group === "plan" &&
    !window.confirm(
      `${providerName(preset.id, preset.name)} 将使用本机已登录的 CLI，每次筛选都会消耗会员额度。仅限个人使用，须遵守会员条款。`,
    )
  ) {
    event.currentTarget.value = aiDraftProvider ?? aiView.settings.provider;
    return;
  }
  aiDraftProvider = event.currentTarget.value;
  renderAiForm();
});

byId("ai-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const firstSetup = firstRun;
  try {
    await saveAiForm();
    toast(firstSetup ? "AI 已设置，之后可以在右上角更换。" : "AI 设置已保存。");
    if (firstSetup) {
      firstRun = false;
      renderAiForm();
      go(firstIncompleteView());
    }
  } catch (error) {
    toast(`保存失败：${error.message}`, true);
  }
});

byId("ai-back").addEventListener("click", (event) => {
  event.preventDefault();
  goBack();
});

onViewChange((name) => {
  syncApplyVisibility();
  setAiPopover(false);
  if (name === "jobs") renderSearchDiagnostics();
  if (name === "ai") {
    byId("ai-back").href = `#/${previousWorkView()}`;
    if (features.applyHelper) void budgetSettings.load();
  }
});

// Saves first, so the test checks what the form shows.
byId("ai-test").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await saveAiForm({ completeSetup: false });
    const result = await request("/api/ai/test", { method: "POST" });
    byId("ai-model-options").replaceChildren(...result.models.map((name) => new Option(name)));
    toast(zh(result.detail), !result.ok);
    await loadLocalModel();
  } catch (error) {
    toast(`测试失败：${error.message}`, true);
  } finally {
    button.disabled = false;
  }
});

async function toggleAiStop() {
  try {
    const action = aiView?.usage.stopped ? "resume" : "stop";
    showAi(await request(`/api/ai/${action}`, { method: "POST" }));
    toast(action === "stop" ? "AI 已停止，进行中的搜索稍后停止。" : "AI 已恢复。");
  } catch (error) {
    toast(error.message, true);
  }
}
byId("ai-stop").addEventListener("click", toggleAiStop);
byId("ai-pop-stop").addEventListener("click", toggleAiStop);

// The switch on the resume page and 开启 on the 申请 page turn the helper on the same way.
async function setApplyHelper(wanted, control) {
  control.disabled = true;
  try {
    features = await request("/api/features", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ applyHelper: wanted }),
    });
    showFeatures();
    if (features.applyHelper) void getApplyUi().refresh();
    void loadWalletStatus().then(scheduleWalletStatus);
    toast(features.applyHelper ? "已开启申请助手" : "已关闭申请助手，数据已保留");
  } catch (error) {
    showFeatures();
    toast(`保存失败：${error.message}`, true);
  } finally {
    control.disabled = false;
  }
}
byId("feature-apply-helper").addEventListener("change", (event) =>
  setApplyHelper(event.currentTarget.checked, event.currentTarget),
);
byId("apply-enable").addEventListener("click", (event) =>
  setApplyHelper(true, event.currentTarget),
);

// 自动填写申请 (search page): the 投递清单's jobs go into the application list and are filled
// up to 待批准. It needs the resume file the applications upload, chosen on the 申请 page.
byId("auto-apply").addEventListener("change", async (event) => {
  const box = event.currentTarget;
  const wanted = box.checked;
  box.disabled = true;
  try {
    if (wanted && !(await request("/api/apply/state"))?.resume) {
      box.checked = false;
      toast("请先在「申请」页选择简历文件", false, { label: "去选择", run: () => go("apply") });
      return;
    }
    features = await request("/api/features", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ autoApply: wanted }),
    });
    showFeatures();
    toast(wanted ? "已开启自动填写申请" : "已关闭自动填写申请");
    if (wanted) window.setTimeout(() => void applyUi?.refresh(), 1500);
  } catch (error) {
    box.checked = !wanted;
    toast(`保存失败：${error.message}`, true);
  } finally {
    box.disabled = false;
  }
});

const workspaceLoaded = refresh();
void loadFeatures();
document.addEventListener("visibilitychange", syncApplyVisibility);
Promise.all([
  startAi(workspaceLoaded),
  loadSources(),
  loadSourceConnections(),
  workspaceLoaded,
]).catch((error) => toast(error.message, true));

// Explanations behind the "?" buttons are also read out by screen readers.
for (const [index, element] of [...document.querySelectorAll("[data-tip]")].entries()) {
  const note = h("span", { class: "sr-only", id: `tip-${index}`, text: element.dataset.tip });
  element.after(note);
  element.setAttribute("aria-describedby", note.id);
}

let connectionRefreshBusy = false;
async function refreshConnectionBadges() {
  if (document.hidden || connectionRefreshBusy) return;
  connectionRefreshBusy = true;
  try {
    await loadSourceConnections(true);
  } catch {
    /* The next focus or poll retries. */
  } finally {
    connectionRefreshBusy = false;
  }
}
window.addEventListener("focus", refreshConnectionBadges);
setInterval(() => {
  if (sourceConnections.some((item) => item.adapterId && item.state === "connected_unverified"))
    void refreshConnectionBadges();
}, 2000);
