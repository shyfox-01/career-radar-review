import { JOB_TYPE_LABELS, MARKET_LABELS } from "./job-labels.js";

export const APPLY_STATES = {
  queued: "排队中",
  resolving_entry: "查找入口",
  needs_login: "待登录",
  filling: "填写中",
  waiting_answers: "待办",
  ready_for_approval: "待批准",
  approved: "已批准",
  submitting: "提交中",
  submitted: "已提交",
  submit_unknown: "结果未知",
  blocked: "无法继续",
  failed: "失败",
  withdrawn: "已撤回",
};
export const APPLY_REASONS = {
  easy_apply: "LinkedIn 快速申请，需手动投递",
  on_board: "需在招聘网站上投递",
  needs_adapter: "暂不支持此申请系统",
  closed: "职位已关闭",
  direct_submit_entry: "入口会直接提交，需手动投递",
  entry_needs_person: "未找到申请入口，需手动投递",
  application_limit: "已达该公司投递上限",
  questions: "有待办",
  // A value the site rewrote waits in the checklist like any other row.
  readback_mismatch: "有待办",
  resume_changed: "简历已更换，需重新确认",
  interrupted_submission: "提交中断，请到网站核实",
  login_unverified: "未确认登录",
  email_confirmation: "待邮箱确认",
  later: "稍后登录",
  login_skipped: "已跳过登录",
  answers_changed: "网站上的答案有变化，需重新确认",
  submission_not_ready: "尚不能提交",
  // A form's Next that sends what is filled: it may be the application itself.
  step_sends: "「下一步」会把已填内容发给网站，可能就是投递，需你批准",
  submit_not_clicked: "未能提交",
  submission_rejected: "网站未接受提交",
  unrecognized_result: "提交结果未知，请到网站核实",
  submission_interrupted: "提交中断，请到网站核实",
  window_lost: "申请窗口已关闭，需重新确认",
  runtime_unavailable: "申请窗口暂时不可用",
  premature_submission: "可能已提交，请到网站核实",
  unexpected_submission: "可能已提交，请到网站核实",
  verification: "待验证",
  manual_upload: "待上传文件",
  manual_page: "需在窗口中填写",
  validation: "需修改",
  self_applied: "已手动投递",
  adapter_added: "已支持此申请系统，重新排队",
  needs_stronger_model: "已暂停",
  model_changed: "已换模型，继续填写",
  budget_limit: "已达用量上限，进度已保存",
  wallet_paused: "额度已用完，恢复后自动继续",
  no_progress: "页面无法前进，进度已保存",
  wallet_resumed: "额度已恢复，继续填写",
  retry: "重试中",
  // A job board's one press (在招聘网站上投递).
  entry_limit: "没找到申请入口，需手动投递",
  board_resume: "要先确认在线简历",
  board_signin: "要先登录这个网站",
  board_stopped: "网站要求停下，没有投",
  board_changed: "网页上的按钮变了，没有投",
  board_chatted: "已和招聘方聊过，请到网站上看一下",
  board_failed: "没打开职位页，没有投",
  board_needs_person: "网站要你接着操作，请到网站上完成",
  board_unknown: "结果未知，请到网站核实",
};
export const TODO_GROUPS = [
  ["login_batch", "登录准备"],
  ["resume_review", "确认简历信息"],
  ["login", "待登录"],
  ["parked", "已暂停"],
  ["agent_stop", "已停止"],
  ["self_apply", "手动投递"],
  ["verification", "待验证"],
  ["manual_upload", "待上传"],
  ["manual_page", "需在窗口中填写"],
  ["validation", "需修改"],
  ["review", "待办"],
  ["question", "待回答"],
  ["confirm", "相似问题"],
  ["declaration", "声明和同意"],
  ["approval", "待批准"],
  ["board", "在招聘网站上投递"],
];
// Where a runtime error happened. Step names only; the page's text is never recorded.
export const RUNTIME_STEPS = {
  resolve_entry: "找申请入口",
  open_page: "打开申请页面",
  read_page: "读取页面",
  check_resume: "核对简历文件",
  upload_resume: "上传简历",
  fill_field: "填写表单",
  read_back: "核对填好的内容",
  navigate: "翻页",
  show_window: "打开申请窗口",
  hide_window: "收起申请窗口",
  login_window: "打开登录窗口",
  list_controls: "读取页面上的按钮",
  choose_entry: "查找申请入口",
  choose_field: "识别表单项",
  choose_option: "选择下拉选项",
};
export const SYSTEM_NAMES = {
  workday: "Workday",
  greenhouse: "Greenhouse",
  lever: "Lever",
  successfactors: "SuccessFactors",
};
// "华侨银行 Workday": the companies waiting on an account, then its application system.
export const siteLabel = (orgs = [], system = null) =>
  [orgs.filter(Boolean).join("、") || "招聘网站", SYSTEM_NAMES[system] ?? ""]
    .filter(Boolean)
    .join(" ");
export const systemOf = (site = "") => {
  const host = String(site).split(":")[0].toLowerCase();
  return /(^|\.)(?:myworkdayjobs|myworkdaysite)\.com$/u.test(host)
    ? "workday"
    : /(^|\.)greenhouse\.io$/u.test(host)
      ? "greenhouse"
      : /(^|\.)lever\.co$/u.test(host)
        ? "lever"
        : /(^|\.)successfactors\./u.test(host)
          ? "successfactors"
          : null;
};
export const issueText = (app) => {
  const text = reasonText(app.reason || app.runtimeIssue);
  const name = app.runtimeStep?.name;
  if (!app.reason && app.runtimeStep?.code === "site_outage") return "网站维护中，稍后重试";
  return !app.reason &&
    app.runtimeIssue === "runtime_unavailable" &&
    Object.hasOwn(RUNTIME_STEPS, name)
    ? `${text}（${RUNTIME_STEPS[name]}时出错）`
    : text;
};
// Applications the program could not finish: the person can apply in the program's window.
export const canSelfApply = (app) =>
  !["open", "login"].includes(app.selfApply?.status) &&
  (["blocked", "failed"].includes(app.state) ||
    (app.state === "waiting_answers" &&
      ["manual_page", "needs_stronger_model"].includes(app.reason)));
// Why one application stopped for the model, in a person's words.
export const parkedText = (member) => {
  const what =
    member.kind === "entry"
      ? "未找到申请入口"
      : member.kind === "no_progress"
        ? "页面无法前进"
        : member.kind === "no_forward"
          ? "未找到下一步按钮"
          : member.kind === "option"
            ? `${member.questions?.length || 1} 个下拉框无匹配选项`
            : `${member.questions?.length || 1} 项无法识别`;
  // The real reason when the AI could not run (must-fix 9), in plain words.
  const model = member.error
    ? member.error
    : member.modelState === "unavailable"
      ? "AI 无响应"
      : member.modelState === "no_model"
        ? "无可用 AI"
        : "";
  return [what, model].filter(Boolean).join("；");
};
// The sites an application passed through on the way to its form, by name where the program
// knows the site ("走过：LinkedIn → 公司官网 → Moka"); empty for one site only.
const SITE_NAMES = [
  [/(^|.)linkedin.com$/u, "LinkedIn"],
  [/(^|.)indeed./u, "Indeed"],
  [/(^|.)jobstreet./u, "JobStreet"],
  [/(^|.)myworkday(?:jobs|site).com$/u, "Workday"],
  [/(^|.)greenhouse.(?:io|com)$/u, "Greenhouse"],
  [/(^|.)lever.co$/u, "Lever"],
  [/(^|.)ashbyhq.com$/u, "Ashby"],
  [/(^|.)smartrecruiters.com$/u, "SmartRecruiters"],
  [/(^|.)icims.com$/u, "iCIMS"],
  [/(^|.)mokahr.com$/u, "Moka"],
  [/(^|.)(?:beisen|italent).(?:com|cn)$/u, "北森"],
  [/(^|.)successfactors./u, "SuccessFactors"],
  [/(^|.)oraclecloud.com$/u, "Oracle"],
  [/(^|.)taleo.net$/u, "Taleo"],
  [/(^|.)zhipin.com$/u, "BOSS直聘"],
  [/(^|.)zhaopin.com$/u, "智联招聘"],
  [/(^|.)51job.com$/u, "前程无忧"],
  [/(^|.)liepin.com$/u, "猎聘"],
];
export const routeText = (route) => {
  const hosts = (route ?? []).filter(Boolean);
  if (hosts.length < 2) return "";
  const names = hosts.map(
    (host) => SITE_NAMES.find(([re]) => re.test(host))?.[1] ?? host.replace(/^www./u, ""),
  );
  return `走过：${names.filter((n, i) => n !== names[i - 1]).join(" → ")}`;
};
// The badge keeps the person's own application apart from one the program submitted.
export const stateLabel = (app) =>
  app.state === "submitted" && app.reason === "self_applied"
    ? "已投递（手动）"
    : app.state === "submitted" && app.board
      ? "已投递"
      : Object.hasOwn(APPLY_STATES, app.state)
        ? APPLY_STATES[app.state]
        : "等待检查";
export const selfApplyText = (item) =>
  item.status === "login"
    ? "需先登录，登录后自动打开申请页"
    : item.linkedin
      ? "已打开 LinkedIn 职位页，需你自行申请"
      : item.board
        ? `已打开${item.board}的职位页，需你自行投递`
        : item.filled
          ? `已代填 ${item.filled} 项`
          : "没有可代填的项，请自行填写";
export const statusText = (app) =>
  app.state === "blocked" && app.reason === "on_board"
    ? APPLY_REASONS.on_board
    : app.state === "blocked"
      ? `无法继续：${Object.hasOwn(APPLY_REASONS, app.reason) ? APPLY_REASONS[app.reason] : "详情见申请窗口"}`
      : Object.hasOwn(APPLY_STATES, app.state)
        ? APPLY_STATES[app.state]
        : "等待检查";
export const reasonText = (code) =>
  Object.hasOwn(APPLY_REASONS, code) ? APPLY_REASONS[code] : code ? "详情见申请窗口" : "暂无说明";
export const pendingCount = (items) =>
  new Set(
    items.map((item) =>
      item.type === "declaration" ? `declaration:${item.members[0].applicationId}` : item.id,
    ),
  ).size;
export const sortedTodos = (items) =>
  items.toSorted(
    (a, b) =>
      TODO_GROUPS.findIndex(([type]) => type === a.type) -
      TODO_GROUPS.findIndex(([type]) => type === b.type),
  );
export const approvalIds = (items, selected) =>
  [
    ...new Set(
      items
        .filter((item) => item.type === "approval")
        .flatMap((item) => item.members.map((m) => m.applicationId)),
    ),
  ].filter((id) => selected.has(id));
export const answerText = (value) =>
  typeof value === "boolean"
    ? value
      ? "是"
      : "否"
    : Array.isArray(value)
      ? value.map(answerText).join("；")
      : value && typeof value === "object"
        ? value.monthlyAmount != null
          ? `${value.currency} ${value.monthlyAmount}／月`
          : "请查看具体答案"
        : String(value ?? "");
export const FIELD_NAMES = {
  full_name: "姓名",
  legal_name: "法定姓名",
  first_name: "名",
  last_name: "姓",
  chinese_name: "中文名",
  preferred_name: "常用名",
  email: "邮箱",
  phone: "电话",
  address: "地址",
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
  start_date: "可开始日期",
  residency: "居住身份",
  needs_sponsorship: "是否需要工作准证担保",
  work_authorization: "工作资格",
  work_authorized: "工作资格",
  work_pass: "工作准证",
  birth_date: "出生日期",
  middle_name: "中间名",
  nationality: "国籍",
  phone_country_code: "电话国家代码",
  address_line2: "地址第二行",
  city: "城市",
  region: "省份",
  postal_code: "邮政编码",
  country: "居住国家",
  notice_period: "离职通知期",
  expected_salary: "期望薪资",
  current_salary: "目前薪资",
  previous_salary: "上一份薪资",
  highest_education: "最高学历",
  experience_years: "工作年限",
  driving_license: "驾驶执照",
  travel: "出差意愿",
  shifts: "轮班意愿",
  linkedin: "LinkedIn 主页",
  previous_employment: "曾在该公司工作",
  referral_source: "招聘信息来源",
  gender: "性别",
  ethnicity: "族裔",
  disability: "残障情况",
  veteran: "退伍军人身份",
  pronouns: "人称代词",
  relocation: "搬迁意愿",
  location_preference: "期望工作地点",
  employment_type: "期望工作类型",
  portfolio: "作品集网址",
  professional_license: "执业证书编号",
  english_level: "英语水平",
  overtime: "加班意愿",
};
const MARKETS = MARKET_LABELS;
const TYPES = JOB_TYPE_LABELS;
// When a saved answer was last used: a preference (a salary, a start date) keeps it per value.
export function factUsedAt(fact) {
  const times = [fact?.lastUsed?.at, ...(fact?.variants ?? []).map((v) => v.lastUsed?.at)]
    .map((at) => Date.parse(at ?? ""))
    .filter(Number.isFinite);
  return times.length ? new Date(Math.max(...times)).toISOString() : null;
}
export function factGroup(fact) {
  if (
    ["work_pass", "needs_sponsorship", "work_authorized", "residency", "nationality"].includes(
      fact.commonId,
    )
  )
    return "工作准证";
  if (["start_date", "notice_period", "availability"].includes(fact.commonId)) return "可开始日期";
  if (fact.commonId?.includes("salary") || fact.valueType === "money") return "薪资";
  if (["education", "employment"].includes(fact.sectionCategory))
    return fact.sectionCategory === "education" ? "学历" : "经历";
  if (
    [
      "school",
      "major",
      "degree",
      "graduation",
      "expected_graduation",
      "gpa",
      "highest_education",
      "education_start",
    ].includes(fact.commonId)
  )
    return "学历";
  if (
    [
      "email",
      "phone",
      "phone_country_code",
      "address",
      "address_line2",
      "city",
      "region",
      "postal_code",
      "country",
    ].includes(fact.commonId)
  )
    return "联系方式";
  if (
    [
      "full_name",
      "first_name",
      "last_name",
      "legal_name",
      "preferred_name",
      "chinese_name",
      "date_of_birth",
      "birth_date",
      "middle_name",
    ].includes(fact.commonId)
  )
    return "基本信息";
  return "其他";
}
// Names only what limits where an answer is used; an answer with no limit says nothing.
export function scopeText(fact) {
  const parts = [
    fact.scope?.org ? `公司：${fact.scope.org}` : null,
    Object.hasOwn(MARKETS, fact.market) ? MARKETS[fact.market] : null,
    Object.hasOwn(TYPES, fact.applicationType) ? TYPES[fact.applicationType] : null,
  ].filter(Boolean);
  return parts.join(" · ");
}
export const sourceText = (source) =>
  ({
    answer_bank: "答案库",
    resume: "简历",
    person: "你填的",
    user: "你填的",
    website: "网站已有",
    window: "窗口中填写",
    template: "同类题答案",
    prefilled: "网站已有",
  })[source] ?? "待确认";

// The checklist (src/apply/review-list.js): one short tag for what kind of item a row is.
export const REVIEW_REASONS = {
  no_basis: null,
  sensitive_first: "敏感题",
  sensitive_saved: "敏感题",
  declaration: "声明",
  consent: "同意",
  voluntary: "自愿披露",
  left_to_person: null,
  upload: null,
  window_only: null,
  menu: "下拉选择",
  site_error: "网站报错",
  search: "需点选",
  readback: "网站已改写",
  agent_written: "代填",
  agent_ticked: "代勾选",
  from_library: "答案库",
  first_wording: "新问法",
  model_identified: "AI 识别",
  escalated: "高级模型",
  changed_from_last: "与上次不同",
  jd_written: "按职位撰写",
  often_edited: "常被修改",
};
// null: the status word and the row's button already say it (待填 + 去上传 / 去填写).
export const reviewReasonText = (code) =>
  Object.hasOwn(REVIEW_REASONS, code) ? REVIEW_REASONS[code] : "待确认";
// One plain line for a row: its tags, then what was answered last time.
export function reviewWhy(row) {
  const parts = [...new Set((row.reasons ?? []).map(reviewReasonText))].filter(Boolean);
  if (row.previous) parts.push(`上次答 ${answerText(row.previous.value)}`);
  return parts.join(" · ");
}
// The status word of a row: 待填, 待确认, 需修改, 已填, 已确认.
export function reviewStatus(row, decision = null) {
  if (decision?.action === "skip") return "留空";
  if (decision) return decision.action === "use" || decision.action === "site" ? "已确认" : "已填";
  if (row.state === "ticked" || row.state === "filled")
    return row.mark === "red" ? "待确认" : "已填";
  if (row.kind === "validation") return "需修改";
  if (row.state === "pending") return "待确认";
  return "待填";
}
// Where a row's answer comes from, in the list and in the preview's source column.
export function reviewSourceText(row) {
  if (row.state === "needs_answer" || row.state === "needs_window") return "待填";
  if (row.state === "ticked") return "窗口中填写";
  if (row.kind === "readback") return "网站改写";
  if (row.kind === "validation") return "网站要求";
  if (row.state === "pending" && row.kind === "confirm") return "答案库";
  if (row.source === "agent_written") return "代填";
  if (row.source === "library" && row.state === "pending") return "答案库";
  if (row.state === "pending") return row.by === "rules" ? "答案库" : "代填";
  return (
    {
      confirmed: "答案库",
      person_done: "你填的",
      agent_done: "代填",
      resume: "简历",
      website: "网站已有",
      form_memory: "上次填写",
      window: "窗口中填写",
      library: "答案库",
      skipped: "留空",
    }[row.source] ?? "答案库"
  );
}
// Whether the answer is kept, as the runner does it (decision 2).
export const REVIEW_SAVES = {
  library: "存入答案库",
  sensitive: "存入答案库，每次需确认",
  never: "不保存",
  application: "仅用于本申请",
};
export const REVIEW_SOURCE_PILLS = {
  confirmed: "confirmed",
  suggested: "suggested",
  website: "website",
  form_memory: "form",
  window: "window",
  person: "person",
  library: "confirmed",
  agent_written: "suggested",
  person_done: "form",
  agent_done: "website",
  resume: "confirmed",
};
// "上次（ShopBack，11-21）答 X，这次 Y".
export function reviewDiffText(row, value = row.value) {
  if (!row.previous) return null;
  const when = row.previous.at ? String(row.previous.at).slice(5, 10) : null;
  const where = [row.previous.org, when].filter(Boolean).join("，");
  return {
    before: `上次${where ? `（${where}）` : ""}答 `,
    old: answerText(row.previous.value),
    middle: "，这次 ",
    now: answerText(value),
  };
}
// The summary line of one checklist: "待填 2 · 待确认 3 · 已填 9".
export function reviewSummary(counts) {
  const open = counts.open ?? counts.red + counts.yellow;
  const red = Math.min(counts.red, open);
  const fix = Math.min(counts.fix ?? 0, red);
  return [
    red - fix ? { tone: "red", text: `待填 ${red - fix}` } : null,
    fix ? { tone: "red", text: `需修改 ${fix}` } : null,
    open - red > 0 ? { tone: "yellow", text: `待确认 ${open - red}` } : null,
    (counts.done ?? counts.plain)
      ? { tone: "plain", text: `已填 ${counts.done ?? counts.plain}` }
      : null,
  ].filter(Boolean);
}
// The line at the top of the 申请 page: "4 份申请待办，共 6 项".
export function checklistHeadline(reviews) {
  const open = reviews.filter((r) => (r.counts?.open ?? 0) > 0);
  const items = open.reduce((n, r) => n + r.counts.open, 0);
  return open.length ? `${open.length} 份申请待办，共 ${items} 项` : null;
}
