import { pageCall } from "../apply/page/page-call.js";

// One approved application on a job board (BOSS直聘 立即沟通, 前程无忧 申请职位 …): its job
// page opens in a hidden window signed in as the person's search window is, the one send
// control is checked against what the person approved, pressed once, and the page read again.
// Nothing else on the board is clicked, typed or chosen; a dialog that asks for more is the
// person's. Returns data only.

// Read in the page; self-contained (serialised with pageCall).
// expected: the captions the person approved for this board (立即沟通 on BOSS直聘, 申请职位 on
// 前程无忧 …); jobPath: the approved job page's path, so a page that moved on is never pressed.
export function readBoardJob({ click = false, expected = [], jobPath = "" } = {}) {
  const clean = (value) =>
    String(value ?? "")
      .replace(/\s+/gu, " ")
      .trim();
  const visible = (e) =>
    e.getClientRects().length > 0 && !e.closest('[hidden],[aria-hidden="true"]');
  const body = clean(document.body?.innerText ?? "").slice(0, 30000);
  // Layers drawn over the page (dialogs, toasts, tips, checks): where a board says stop, asks for
  // more, or says it sent. The job description itself is never read for these.
  const layers = [
    ...document.querySelectorAll(
      '[role="dialog"],[role="alertdialog"],[role="alert"],[aria-modal="true"],dialog[open],[class*="dialog" i],[class*="modal" i],[class*="popup" i],[class*="toast" i],[class*="message-box" i],[class*="verify" i]',
    ),
  ].filter((e) => visible(e) && clean(e.innerText).length <= 400);
  const layerText = layers.map((e) => clean(e.innerText)).join(" | ");
  const RISK =
    /操作(?:过于|太)频繁|访问(?:过于)?频繁|访问异常|异常访问|安全验证|人机验证|行为验证|滑动验证|请完成验证|拖动滑块|账号(?:存在)?异常/u;
  const risk =
    RISK.test(layerText) ||
    Boolean(
      document.querySelector(
        'iframe[src*="captcha" i],iframe[src*="challenge" i],#captcha,.geetest_panel,[class*="captcha" i]',
      ),
    );
  const controls = [...document.querySelectorAll('a,button,[role="button"],input[type="button"]')]
    .filter(visible)
    .map((element) => ({
      element,
      text: clean(element.tagName === "INPUT" ? element.value : element.innerText),
    }))
    .filter((c) => c.text && c.text.length <= 12);
  // Applied before: the board shows that instead of the send control.
  const ALREADY = /^(?:已投递|已申请|已投个简历|已报名|已应聘|投递成功|申请成功)$/u;
  // A chat with this recruiter exists already (BOSS直聘 继续沟通): not proof of an application.
  const CHATTED = /^(?:继续沟通|已沟通)$/u;
  const SEND =
    /^(?:立即沟通|立即投递|投递简历|投个简历|投递|申请职位|立即申请|申请该职位|我要投递|我要申请|立即应聘|应聘|立即报名|一键投递|聊一聊|打招呼|和他聊聊|和她聊聊)$/u;
  const already = controls.some((c) => ALREADY.test(c.text));
  const chatted = controls.some((c) => CHATTED.test(c.text));
  // Every visible send control counts, not every caption: one more on a similar job's card makes
  // the page unclear, and nothing is pressed. The same link shown twice counts once.
  const sendsAll = controls.filter((c) => SEND.test(c.text));
  const sends = sendsAll.filter((c, i) => {
    const href = c.element.closest("a[href]")?.href;
    return !href || sendsAll.findIndex((o) => o.element.closest("a[href]")?.href === href) === i;
  });
  const closed =
    /(?:职位|岗位|该职位|该岗位)已(?:关闭|结束|下线|失效|下架|过期|停招)|招聘已结束|已停止(?:接受申请|招聘)|停止接受申请|职位不存在|页面不存在/u.test(
      body,
    );
  const signIn =
    [...document.querySelectorAll('input[type="password"]')].some(visible) ||
    layers.some((e) => /登录|登入|扫码登录|验证码登录/u.test(clean(e.innerText))) ||
    /\/(?:login|signin|passport)\b/iu.test(location.pathname);
  // A layer that asks for more before anything is sent: choose a resume, write a greeting,
  // answer the employer's questions.
  const asking = layers.filter(
    (e) =>
      e.querySelector("select,textarea,input[type=radio],input[type=checkbox],input[type=text]") ||
      /选择(?:附件)?简历|招呼语|请回答|完善|补充/u.test(clean(e.innerText)),
  ).length;
  const SENT =
    /已沟通|沟通成功|投递成功|成功投递|申请成功|已投递|已申请|发送成功|已发送|简历已发送|已向.{0,12}发送/gu;
  const sentMarks =
    (layerText.match(SENT) ?? []).length +
    controls.filter((c) => ALREADY.test(c.text) || CHATTED.test(c.text)).length;
  const onJob = !jobPath || location.pathname === jobPath;
  const state = {
    url: location.href,
    path: location.pathname,
    title: document.title,
    risk,
    closed,
    signIn,
    already,
    chatted,
    onJob,
    captions: sends.map((c) => c.text).slice(0, 4),
    count: sends.length,
    asking,
    sentMarks,
    sentText: (layerText.match(SENT) ?? [""])[0],
  };
  if (!click) return state;
  // Pressed only when the one send control on the approved job's page is one approved.
  if (
    risk ||
    closed ||
    already ||
    chatted ||
    signIn ||
    !onJob ||
    sends.length !== 1 ||
    !expected.includes(sends[0].text)
  )
    return { ...state, clicked: false };
  const target = sends[0].element;
  if (target.disabled || target.getAttribute("aria-disabled") === "true")
    return { ...state, clicked: false };
  target.click();
  return { ...state, clicked: true };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function clickBoardJob({
  BrowserWindow,
  policy,
  // Whether an address stays on the board (the search window's own navigation rule).
  internal,
  url,
  // The captions the person approved for this board; any other is never pressed.
  expected = [],
  // Called right before the press; false means the press is off (the person paused).
  beforeClick = async () => true,
  timeoutMs = 40_000,
  settleReads = 16,
  settleMs = 500,
  resultReads = 10,
  resultMs = 600,
}) {
  const window = new BrowserWindow({
    show: false,
    width: 1180,
    height: 820,
    webPreferences: {
      partition: policy.partition,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  const contents = window.webContents;
  // Nothing leaves the board, and nothing opens anywhere else.
  contents.setWindowOpenHandler?.(() => ({ action: "deny" }));
  const guard = (event, target) => {
    if (!internal(target)) event.preventDefault();
  };
  contents.on?.("will-navigate", guard);
  contents.on?.("will-redirect", guard);
  let jobPath = "";
  try {
    jobPath = new URL(url).pathname;
  } catch {}
  let over = false;
  const read = (options) =>
    contents.executeJavaScript(pageCall(readBoardJob, { expected, jobPath, ...options }), true);
  const run = async () => {
    await window.loadURL(url);
    let page = null;
    for (let i = 0; i < settleReads && !over; i++) {
      page = await read({});
      if (page.risk || page.closed || page.already || page.chatted || page.count || page.signIn)
        break;
      await wait(settleMs);
    }
    if (!page || over) return { outcome: "unknown", clicked: false };
    if (page.risk) return { outcome: "stop", stop: "risk", page };
    if (page.closed) return { outcome: "closed", page };
    if (page.already) return { outcome: "already", page };
    if (page.chatted) return { outcome: "chatted", page };
    if (page.signIn) return { outcome: "signin", page };
    if (!page.onJob || page.count !== 1) return { outcome: "mismatch", page };
    const caption = page.captions[0];
    if (!expected.includes(caption)) return { outcome: "mismatch", page, caption };
    // The time may have run out while the page loaded: nothing is pressed after that.
    if (over || (await beforeClick(caption)) === false) return { outcome: "stopped", page };
    const pressed = await read({ click: true });
    if (!pressed.clicked) return { outcome: "unknown", clicked: false, page: pressed, caption };
    let after = pressed;
    for (let i = 0; i < resultReads; i++) {
      await wait(resultMs);
      try {
        after = await read({});
      } catch {
        // The page moved on (a chat page); read the new one next time.
        continue;
      }
      if (after.risk) return { outcome: "stop", stop: "risk", clicked: true, page: after, caption };
      if (after.signIn) return { outcome: "signin", clicked: true, page: after, caption };
      // Only what is new after the press counts: a layer asking for more, or a "sent" word in a
      // layer or on the button, or the board's chat page.
      if (after.asking > pressed.asking)
        return { outcome: "needs_person", clicked: true, page: after, caption };
      if (after.sentMarks > pressed.sentMarks || /\/(?:chat|im|message)(?:\/|$)/iu.test(after.path))
        return { outcome: "sent", clicked: true, page: after, caption };
    }
    return { outcome: "unknown", clicked: true, page: after, caption };
  };
  let timer;
  const running = run();
  // A run still going when the time is up ends with the window; its error goes nowhere.
  running.catch(() => {});
  try {
    return await Promise.race([
      running,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ outcome: "unknown", timeout: true }), timeoutMs);
      }),
    ]);
  } catch (error) {
    return {
      outcome: "unknown",
      error: String(error?.code ?? error?.message ?? error).slice(0, 80),
    };
  } finally {
    over = true;
    clearTimeout(timer);
    window.destroy();
  }
}
