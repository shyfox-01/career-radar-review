// The workbench speaks English or Chinese. Chinese is the source text in the code, and also
// the value stored for reasons such as "模型筛选", which code compares against; this table
// gives each visible string its English form. `{name}` marks a value filled in at render.
// Anything not in the table (job titles, company names, site names) is shown as it is.
export const LANGUAGES = ["en", "zh"];

const english = {
  // Navigation and page titles
  招聘渠道: "Sources",
  三地清单: "All markets",
  三地职位清单: "All markets",
  职位样例: "Sample jobs",
  申请助手: "Application assistant",
  职位筛选: "Job screening",
  "Dify 工作流": "Dify workflow",
  本机模式: "Local mode",
  新加坡: "Singapore",
  中国大陆: "Mainland China",
  香港: "Hong Kong",
  // Results
  职位: "Job",
  排名: "Rank",
  筛选结果: "Result",
  依据: "Basis",
  来源: "Source",
  全部: "All",
  投递清单: "Shortlist",
  匹配: "Keep",
  排除: "Drop",
  待判断: "Pending",
  "导出三地 Excel": "Export all markets to Excel",
  "导出 Excel": "Export to Excel",
  打开原站: "Open site",
  当前视图没有职位: "No jobs in this view.",
  运行样例后这里会显示职位与筛选结果: "Run the sample to see jobs and screening results here.",
  "AI 建议，仅供参考，不影响筛选：":
    "AI suggestion, for reference only, does not affect screening: ",
  "；差距：": " Gap: ",
  为投递清单写建议:
    "Write suggestions for the shortlist (after screening; does not change results)",
  // Stored reasons
  模型筛选: "Screened by the model",
  待人工判断: "For a person to decide",
  等候筛选: "Waiting for screening",
  职位资料不足: "Not enough job details",
  模型失败或输出不完整: "Model gave no verdict",
  "规则：标题是高级岗位": "Rule: senior title",
  "规则：该职位明确要求至少 3 年经验": "Rule: requires 3+ years",
  "职位文字含给筛选程序的指令，待人工判断":
    "Listing text gives instructions to the screener; for a person to decide",
  // Excel
  公司: "Company",
  地点: "Location",
  原帖: "Posting",
  薪资: "Salary",
  类型: "Type",
  地区: "Market",
  状态: "State",
  已确认页数: "Pages confirmed",
  已读记录数: "Records read",
  继续位置: "Resume at",
  停止原因: "Stop reason",
  登录状态: "Sign-in state",
  // Other channels for MyCareersFuture jobs
  "仅 MCF 可投": "MCF only",
  "可在其他网站投递：": "Apply elsewhere: ",
  其他渠道未查完: "Other channels: not finished",
  "两者都不是（通过其他网站投递）": "Neither (apply through other sites)",
  "查找其他投递渠道（{count} 条待查）": "Find other ways to apply ({count} unchecked)",
  "查找了 {checked} 条：找到其他渠道 {found} 条，仅 MCF 可投 {only} 条，未查完 {incomplete} 条。用时 {seconds} 秒，模型 token {tokens}。":
    "Checked {checked}: other channel found for {found}, MCF only {only}, not finished {incomplete}. {seconds} s, {tokens} model tokens.",
  其他投递链接: "Other apply link",
  // Source states
  未开始: "Not started",
  手动搜索: "Manual search",
  等待读取: "Ready to read",
  可继续: "Can continue",
  网站确认已完成: "Site confirmed the end",
  请在来源窗口完成登录: "Sign in in the source window",
  请在来源窗口处理验证: "Complete verification in the source window",
  本页暂时无法读取: "Page could not be read yet",
  尚无末页证据: "No end-of-results evidence yet",
  "本页部分读取，可继续": "Page partly read, can continue",
  尚未确认申请资格: "Eligibility not confirmed",
  // Search controls
  岗位: "Role",
  已脱敏简历: "Redacted resume",
  新加坡身份: "Singapore status",
  请选择: "Choose",
  公民: "Citizen",
  永久居民: "Permanent resident",
  "读取第 1 页": "Read page 1",
  更新搜索链接: "Update search link",
  读取下一页: "Read next page",
  重试当前页: "Retry this page",
  "筛选待判断职位（{count}）": "Screen pending jobs ({count})",
  "已确认读取 {pages} 页 · {jobs} 条职位": "Pages read: {pages} · Jobs: {jobs}",
  "后台筛选中，还有 {waiting} 条等候筛选。可以继续读取下一页。":
    "Screening in the background, {waiting} waiting. You can read the next page.",
  筛选十条样例: "Screen ten sample jobs",
  模拟模型失败: "Simulate a model failure",
  // Stop banner
  "Dify 工作流不可用": "the Dify workflow is unavailable",
  "Dify 运行完成，但模型没有给出筛选结论（模型步骤失败或输出不完整）":
    "Dify finished, but the model gave no verdict (the model step failed or its output was incomplete)",
  "筛选已停止：{why}。之后读取的页面照常保存，{waiting} 条职位等候筛选，不会被当成正常结果。检查 Dify 和模型后，点“筛选待判断职位”重试。":
    "Screening stopped: {why}. Pages read from now on are still saved; {waiting} jobs wait for screening and are not treated as results. Check Dify and the model, then press “Screen pending jobs” to retry.",
  // Notices and errors
  当前操作正在运行: "Another action is running.",
  "请提供最多 4,000 字的脱敏简历。": "Please provide a redacted resume of up to 4,000 characters.",
  "Dify 暂不可用，保留待判断。": "Dify is unavailable; jobs stay pending.",
  "本轮送入筛选 {processed} 条，模型未给出 {unanswered} 条结论，已保留待判断，可再次筛选。":
    "Sent {processed} jobs to screening; the model gave no verdict on {unanswered}, kept as pending. You can screen again.",
  "本轮送入筛选 {processed} 条。": "Sent {processed} jobs to screening.",
  "正在筛选，请稍后刷新。": "Screening; refresh in a moment.",
  "工作流暂不可用，本批仍可复核或重试。":
    "The workflow is unavailable; this batch can be reviewed or retried.",
  "本轮处理 {processed} 个职位，模型未给出 {unanswered} 条结论，已保留待判断。":
    "Processed {processed} jobs; the model gave no verdict on {unanswered}, kept as pending.",
  "本轮处理 {processed} 个唯一职位或待判断职位。": "Processed {processed} unique or pending jobs.",
  已有筛选结论: "Already screened.",
  本机清单写入失败: "Could not write the local list.",
  "请填写 1–80 字的目标岗位。": "Enter a target role of 1–80 characters.",
  请先确认新加坡公民或永久居民资格: "Confirm Singapore citizen or PR status first.",
  "本轮搜索已保存。要换岗位或简历，请打开一个新的工作区。":
    "This search is saved. To change the role or resume, open a new workspace.",
  "表单超过大小上限。": "The form is too large.",
  // Application assistant
  本机模拟申请: "Simulated applications (local)",
  "请选择内置模拟表单。": "Choose a built-in simulated form.",
  读取模拟表单: "Read the simulated form",
  "{company} · {fields} 个字段 · {pending} 项待答":
    "{company} · {fields} fields · {pending} to answer",
  "继续准备 · {count} 项待答": "Continue · {count} to answer",
  查看模拟确认: "View the simulated confirmation",
  查看已确认答案: "View confirmed answers",
  "Dify 草稿暂不可用。已保留本机草稿和待答题。":
    "Dify drafts are unavailable. Local drafts and open questions are kept.",
  "已生成可直接对应的本机草稿。开放题仍待本人补答。":
    "Local drafts were filled where facts match directly. Open questions still need your answer.",
  "草稿已生成。请逐题查看依据，再决定是否采用。":
    "Drafts are ready. Check the basis for each before using it.",
  "仍有待答项。请补全后再确认。": "Some questions are still open. Answer them before confirming.",
  "请先读取这份模拟表单。": "Read this simulated form first.",
  "请打开当前版本，逐项审阅后再确认本份模拟申请。":
    "Open the current version and review every answer before confirming.",
  "本机模拟申请处理失败，请重试。": "The simulated application failed locally. Please retry.",
  "模拟表单回读不一致，请重新检查本份答案。":
    "The form read-back did not match. Please check this application's answers again.",
  个人偏好: "Personal preference",
  事实: "Fact",
  开放题: "Open question",
  "声明 · 本人填写": "Declaration · you answer",
  "同意项 · 本人决定": "Consent · your decision",
  "自愿披露 · 本人决定": "Voluntary disclosure · your decision",
  "附件 · 选择模拟简历": "Attachment · choose a simulated resume",
  "（必答）": " (required)",
  "（可选）": " (optional)",
  "（已采用草稿）": " (draft used)",
  "依据 · ": "Basis · ",
  待答: "To answer",
  已跳过: "Skipped",
  已选择跳过: "Chose to skip",
  本人答案: "Your answer",
  "处理方式 ": "Action ",
  保存本人答案: "Save your answer",
  保存处理结果: "Save",
  采用草稿: "Use the draft",
  跳过本题: "Skip this question",
  维持当前状态: "Keep as is",
  清除当前答案: "Clear the answer",
  生成草稿: "Generate drafts",
  "生成 Dify 草稿": "Generate Dify drafts",
  逐份审阅本申请: "Review this application",
  "审阅 · {title}": "Review · {title}",
  我已逐项核对这份模拟申请的答案: "I have checked every answer in this simulated application",
  确认本份模拟申请: "Confirm this simulated application",
  "已人工确认（模拟）": "Confirmed by a person (simulated)",
  已确认答案: "Confirmed answers",
  重新打开修改: "Reopen to edit",
  返回本份申请: "Back to this application",
  待确认问题: "Questions to confirm",
  "请先处理所有字段，再审阅并确认本份申请。":
    "Handle every field, then review and confirm this application.",
  "请先重新打开这份已确认的申请。": "Reopen this confirmed application first.",
  "这份模拟申请不存在。": "This simulated application does not exist.",
  "这份模拟申请已确认。": "This simulated application is already confirmed.",
  "这份模拟表单不存在。": "This simulated form does not exist.",
  "这份申请已更新，请重新打开审阅。": "This application changed. Open the review again.",
  是: "Yes",
  否: "No",
  工作流: "Workflow",
  全部地区: "All",
  演示: "Demo",
  数据存储在本地: "Data stays on this computer",
  "三地 27 个渠道": "27 channels, three markets",
  筛选结果与投递清单: "Screened jobs and shortlist",
  "只起草，不提交": "Drafts only, never submits",
  "新加坡 · 中国大陆 · 香港": "Singapore · Mainland China · Hong Kong",
  "{count} 个渠道": "{count} channels",
  "读取、筛选与导出": "Read, screen and export",
  "按原帖去重，由 Dify 工作流筛选":
    "Deduplicated by original posting, screened by the Dify workflow",
  每个渠道在本次运行中的状态: "Each channel's state in this run",
  "已读 {pages} 页": "{pages} pages read",
  "{jobs} 条职位": "{jobs} jobs",
  "{count} 条": "{count}",
  开始读取: "Start reading",
};

// Strips a trailing full stop so "当前操作正在运行。" and "当前操作正在运行" share one entry.
const key = (text) => (english[text] !== undefined ? text : text.replace(/[。.]$/u, ""));

export function translate(lang, text, values = {}) {
  const source = String(text);
  const template = lang === "en" ? (english[key(source)] ?? source) : source;
  return template.replace(/\{(\w+)\}/gu, (whole, name) =>
    name in values ? String(values[name]) : whole,
  );
}

export function translator(lang) {
  return (text, values) => translate(lang, text, values);
}

// The visitor's language: the `lang` cookie when it is valid, else the default.
export function languageOf(request, fallback = "en") {
  const match = /(?:^|;\s*)lang=(en|zh)(?:;|$)/u.exec(request.headers.cookie ?? "");
  return match?.[1] ?? (LANGUAGES.includes(fallback) ? fallback : "en");
}

// "English | 中文" links; the current one is plain text.
export function languageSwitch(lang, back) {
  const target = (to, label) =>
    to === lang
      ? `<strong>${label}</strong>`
      : `<a href="/lang?to=${to}&amp;back=${encodeURIComponent(back)}">${label}</a>`;
  return `<nav class="lang" aria-label="Language">${target("en", "English")}${target("zh", "中文")}</nav>`;
}
