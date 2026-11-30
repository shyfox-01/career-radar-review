import { pageCall } from "../apply/page/page-call.js";
import { applicationUrl } from "../apply/entry.js";

export function readLinkedInApplyButton({ click = false } = {}) {
  const visible = (e) => e.getClientRects().length && !e.closest('[hidden],[aria-hidden="true"]');
  const buttons = [...document.querySelectorAll('a,button,[role="button"]')].filter(visible);
  const text = (e) =>
    String(e.innerText ?? "")
      .replace(/\s+/g, " ")
      .trim();
  const aria = (e) =>
    String(e.getAttribute("aria-label") ?? "")
      .replace(/\s+/g, " ")
      .trim();
  const label = (e) => `${text(e)} ${aria(e)}`.trim();
  if (buttons.some((e) => /easy apply|快速申请|轻松申请/iu.test(label(e))))
    return { blocked: "easy_apply", reason: "Apply yourself on LinkedIn / 请自行在 LinkedIn 申请" };
  // The job's own apply control reads "Apply" (or "Apply to <company>" in its aria-label).
  // Applicant counts ("100 applicants", "100 位申请者") and saved/applied states are not it.
  const applyText = /^(apply|apply now|apply on company website|申请|立即申请|在公司网站上申请)$/iu;
  const applyAria = /^(apply|申请)/iu;
  const notApply = /applicant|applied|已申请|申请者|申请人|save|保存/iu;
  const candidates = buttons.filter(
    (e) => (applyText.test(text(e)) || applyAria.test(aria(e))) && !notApply.test(label(e)),
  );
  // LinkedIn repeats the top-card button in a sticky header; equal controls count once.
  const outside = (url) =>
    url.protocol === "https:" && !/(^|\.)linkedin\.com$/iu.test(url.hostname) ? url.href : null;
  const external = (e) => {
    const href = e.getAttribute("href");
    if (!href) return null;
    let url;
    try {
      url = new URL(href, location.href);
    } catch {
      return null;
    }
    const direct = outside(url);
    if (direct) return direct;
    // LinkedIn wraps the company link in its own redirect; read the destination it names.
    const named = url.searchParams.get("url");
    try {
      return named ? outside(new URL(named)) : null;
    } catch {
      return null;
    }
  };
  const distinct = [
    ...new Map(candidates.map((e) => [external(e) ?? `${e.tagName}:${label(e)}`, e])).values(),
  ];
  const seen = {
    seen: candidates.length,
    labels: [...new Set(candidates.map((e) => label(e).slice(0, 40)))].slice(0, 4),
  };
  // A closed job has no apply control and says so, in one of several phrasings. Without such a
  // message, a page with no apply control stays "no apply button found".
  const closedJob =
    /no longer accepting applications|(?:this|the) (?:job|position|role)(?: posting)? is no longer available|(?<!\b(?:until|unless|once|when|if|till|before|after)\s+(?:the\s+|this\s+)?)\b(?:(?:job|position)(?: posting)? (?:is |has been |has )?|role (?:is |has been |has ))(?:closed|expired)\b|applications? (?:are |is |have )?(?:now )?closed|不再接受申请|(?:职位|岗位|该职位|该岗位)已(?:关闭|结束|下线|失效|下架|过期|停招)|招聘已结束|已停止(?:接受申请|招聘)|停止接受申请/iu;
  if (!distinct.length && closedJob.test(String(document.body?.innerText ?? "").slice(0, 20000)))
    return {
      blocked: "closed",
      reason: "The job no longer takes applications / 职位已不再接受申请",
      seen: 0,
    };
  if (distinct.length !== 1) return { blocked: "needs_adapter", ...seen };
  const element = distinct[0];
  const url = external(element);
  if (url) return { url };
  // Never invoke a form's submit button, keyboard submission, or an Easy Apply modal. A link
  // only navigates, and the window intercepts any navigation that leaves LinkedIn.
  const plainButton = element.tagName === "BUTTON" && element.type === "button";
  const link = element.tagName === "A" && element.getAttribute("href");
  if (click && (plainButton || link) && !element.disabled) {
    element.click();
    return { clicked: true };
  }
  return { blocked: "needs_adapter", ...seen };
}

export async function resolveLinkedInEntry({
  BrowserWindow,
  policy,
  application,
  timeoutMs = 25000,
  settleReads = 16,
  settleMs = 500,
}) {
  const url = new URL(applicationUrl(application.entryUrl));
  if (url.protocol !== "https:" || !/(^|\.)linkedin\.com$/iu.test(url.hostname))
    return { blocked: "needs_adapter" };
  // Read out of sight, at a desktop size so the job page lays out its apply control.
  const window = new BrowserWindow({
    show: false,
    width: 1180,
    height: 820,
    webPreferences: {
      partition: policy.partition,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  let captured;
  let timer;
  const capture = (target) => {
    try {
      const parsed = new URL(applicationUrl(target));
      if (parsed.protocol === "https:" && !/(^|\.)linkedin\.com$/iu.test(parsed.hostname))
        captured = parsed.href;
    } catch {}
  };
  window.webContents.setWindowOpenHandler(({ url }) => {
    capture(url);
    return { action: "deny" };
  });
  for (const event of ["will-navigate", "will-redirect"])
    window.webContents.on(event, (e, target, _sameDocument, isMainFrame) => {
      if ((e.isMainFrame ?? isMainFrame) === false) return;
      target = e.url ?? target;
      let host;
      try {
        host = new URL(target).hostname;
      } catch {
        e.preventDefault();
        return;
      }
      if (!/(^|\.)linkedin\.com$/iu.test(host)) {
        e.preventDefault();
        capture(target);
      }
    });
  try {
    return await Promise.race([
      (async () => {
        await window.loadURL(url.href);
        // The job page renders its apply control after load; wait for it within a bound.
        let read;
        for (let i = 0; i < settleReads; i++) {
          read = await window.webContents.executeJavaScript(pageCall(readLinkedInApplyButton));
          if (read.url || read.blocked === "easy_apply" || read.blocked === "closed" || read.seen)
            break;
          await new Promise((resolve) => setTimeout(resolve, settleMs));
        }
        if (read.url || read.blocked === "easy_apply" || read.blocked === "closed") return read;
        if (!read.seen)
          return {
            blocked: "needs_adapter",
            reason: "No apply button found on the LinkedIn page / LinkedIn 页面上没找到申请按钮",
            seen: 0,
          };
        captured = undefined;
        const clicked = await window.webContents.executeJavaScript(
          pageCall(readLinkedInApplyButton, { click: true }),
          true,
        );
        // Bounded wait for the intercepted popup; no requests are retried.
        for (let i = 0; clicked?.clicked && i < 30 && !captured; i++)
          await new Promise((resolve) => setTimeout(resolve, 100));
        return captured
          ? { url: captured }
          : {
              blocked: "needs_adapter",
              reason: clicked?.clicked
                ? "The apply button did not lead to a company site / 点了申请按钮，没有跳到公司网站"
                : "LinkedIn apply button needs verification / 需要核对 LinkedIn 申请按钮",
              seen: read.seen,
              labels: read.labels,
            };
      })(),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ blocked: "needs_adapter" }), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (!window.isDestroyed()) window.destroy();
  }
}
