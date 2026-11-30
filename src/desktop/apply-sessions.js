import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { siteKey } from "../apply/todo.js";
import { siteOf } from "../apply/intake.js";
import { resumeSha256 } from "../apply/application.js";
import { applicationUrl } from "../apply/entry.js";
import { pageCall } from "../apply/page/page-call.js";
import {
  readApplicationPage,
  fillApplicationPage,
  clickNavigation,
  clickEntry,
  clickAdd,
  controlLink,
  pressControl,
  closeDialog,
  listControls,
  declineCookies,
  focusTextField,
  readMenuOptions,
  markField,
  waitForUploadReceipt,
  installShadowObserver,
  installSendGate,
} from "../apply/page/form-script.js";
import { createPageDOM } from "../apply/page/dom-runtime.js";
import { createPageLogic } from "../apply/page/platforms.js";
const pageLogic = createPageLogic();
import {
  probePage,
  createNetworkTracker,
  settlePage,
  pageChange,
  typeWithKeys,
} from "./page-settle.js";

const knownRoots = [
  "greenhouse.io",
  "greenhouse.com",
  "lever.co",
  "ashbyhq.com",
  "myworkdayjobs.com",
  "myworkdaysite.com",
  "successfactors.com",
  "successfactors.eu",
  "successfactors.com.cn",
  "oraclecloud.com",
  "taleo.net",
];
// At most this many sites one application passes through on its way to the form.
export const MAX_SITES = 4;
const identityHosts = [
  "accounts.google.com",
  "login.microsoftonline.com",
  "login.live.com",
  "login.windows.net",
];
// Requests that send something (a POST and the like) from an application window while the
// program fills it, per session (windows of one site share one) and window. A form posted as
// a page load is a sending of the form; it goes through only when the person pressed the
// site's own button (sign-in) or approved sending. While the program writes a field, the
// page's scripts may not post either (a box that sends the form on change); reading GETs
// (lookups, suggestions) are untouched.
const SENDS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const sendGuards = new WeakMap();
// An Electron session has one onBeforeRequest listener, so a caller's own filter (a test that
// keeps every request local) is passed in as `also` and asked first.
export function guardSending(isolatedSession, webContentsId, decide, also = null) {
  let windows = sendGuards.get(isolatedSession);
  if (!windows) {
    windows = new Map();
    sendGuards.set(isolatedSession, windows);
    isolatedSession.webRequest?.onBeforeRequest?.((details, callback) => {
      const verdict = windows.get(details.webContentsId);
      const sends =
        SENDS.has(String(details.method).toUpperCase()) || details.resourceType === "webSocket";
      let cancel = false;
      try {
        cancel =
          Boolean(also?.(details)) ||
          Boolean(verdict && sends && verdict(details)) ||
          // A send no window owns any more (a keepalive request a page made as it left, a
          // service worker's): held when any window of this session would hold it.
          Boolean(
            !verdict &&
              sends &&
              windows.size &&
              [...windows.values()].some((decideFor) => decideFor(details)),
          );
      } catch {
        cancel = true;
      }
      callback({ cancel });
    });
  }
  windows.set(webContentsId, decide);
  return () => windows.delete(webContentsId);
}
// Whether one sending request is held back: a page-load POST unless the person or sending
// allows it; a script's request only while the program writes, or while the program finds its
// way into the application (entryHold), when anything that sends is held but a request that
// says it only reads (a GraphQL query).
export function heldBack(details, { submitting, personActing, writing, entryHold = false }) {
  if (submitting || personActing) return false;
  // Trials only: which request was weighed (method, kind, whether a body came with it).
  if (process.env.CAREER_RADAR_TRACE_SENDS === "1")
    process.stderr.write(
      `send? ${details.method} ${details.resourceType} body=${(details.uploadData ?? []).length} hold=${entryHold}\n`,
    );
  if (details.resourceType === "webSocket") return entryHold || writing;
  if (["mainFrame", "subFrame"].includes(details.resourceType)) return true;
  if (entryHold) return !readsOnly(details);
  return writing && ["xhr", "fetch", "other", "ping"].includes(details.resourceType);
}
// A request whose body says it only reads: a GraphQL query (or a batch of queries) with its
// text. A mutation, a stored query sent by id only, or any other body may change something.
export function readsOnly(details) {
  if (!["xhr", "fetch"].includes(details.resourceType)) return false;
  const bytes = (details.uploadData ?? [])
    .map((part) => (part?.bytes ? Buffer.from(part.bytes).toString("utf8") : null))
    .filter((part) => part !== null);
  if (bytes.length !== 1 || bytes[0].length > 200_000) return false;
  let body;
  try {
    body = JSON.parse(bytes[0]);
  } catch {
    return false;
  }
  const queries = Array.isArray(body) ? body : [body];
  return (
    queries.length > 0 &&
    queries.every((q) => {
      // Only comment lines in front are skipped; the words of a change anywhere in the text
      // (in a string, after a "#", in a second operation) make it a change.
      const text =
        typeof q?.query === "string" ? q.query.replace(/^(?:\s*#[^\n]*\n)*/u, "").trim() : "";
      return /^(?:query\b|\{)/u.test(text) && !/mutation|subscription/iu.test(q.query);
    })
  );
}
export function applyPartition(key) {
  return `persist:career-radar-apply-${createHash("sha256").update(key).digest("hex").slice(0, 24)}`;
}
export function createApplyNavigation(entryUrl, { allowLocal = false } = {}) {
  const hosts = new Set([new URL(applicationUrl(entryUrl)).hostname]);
  return {
    hosts,
    classify(target, { interactive = false } = {}) {
      let url;
      try {
        url = new URL(applicationUrl(target));
      } catch {
        return "blocked";
      }
      if (
        url.protocol !== "https:" &&
        !(allowLocal && ["127.0.0.1", "localhost"].includes(url.hostname))
      )
        return "blocked";
      if (
        hosts.has(url.hostname) ||
        identityHosts.includes(url.hostname) ||
        knownRoots.some((root) => url.hostname === root || url.hostname.endsWith(`.${root}`))
      )
        return "internal";
      // An observed interactive SAML/OAuth navigation can introduce the employer's IdP.
      // No unseen host is learned by background navigation or by arbitrary external links.
      if (interactive && /\/(?:saml|adfs|oauth2?|sso)(?:\/|$)/iu.test(url.pathname)) {
        hosts.add(url.hostname);
        return "internal";
      }
      return "external";
    },
  };
}

export function pageSignals() {
  const text = document.body?.innerText ?? "";
  const lines = text
    .split(/\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  const confirmation = lines.find(
    (line) =>
      /thank you.*(?:apply|applying|application)|^thank you[!.。！]?$|application (?:received|submitted)|successfully submitted|^submitted[!.。！]?$|已提交|申请成功|我们已收到|投递成功|成功投递|已成功投递|投递完成|报名成功|应聘成功|网申(?:已)?(?:提交)?成功|^已投递[!.。！]?$/iu.test(
        line,
      ) && !/not |not been|未|尚未|没有|failed|error/iu.test(line),
  );
  const humanRequired =
    Boolean(
      document.querySelector(
        'input[autocomplete="one-time-code"],input[name*="otp" i],input[name*="verification" i]',
      ),
    ) ||
    /two.factor|two.step verification|verify your (?:email|identity)|check your email|确认邮箱|两步验证|双重验证|机器人验证/iu.test(
      text,
    );
  const errors = [...document.querySelectorAll('[role="alert"],.error,.submission-error')]
    .filter((e) => e.getClientRects().length)
    // Screen-reader-only announcements ("… page is loaded") are not errors.
    .filter((e) => {
      const box = e.getBoundingClientRect?.();
      return !(box && box.width <= 2 && box.height <= 2);
    })
    .map((e) => e.innerText.trim())
    .filter(Boolean);
  // Workday's signed-in header drops its Sign In button and shows the account (its email,
  // Settings, Candidate Home) instead. Only these yes/no signals leave the page.
  const controls = [...document.querySelectorAll('button,a,[role="button"]')]
    .filter((e) => e.getClientRects().length)
    .map((e) => (e.innerText ?? "").trim())
    .filter((value) => value && value.length < 80);
  const signInShown =
    Boolean(document.querySelector('[data-automation-id="utilityButtonSignIn"]')) ||
    controls.some((value) => /^(?:sign in|log in|登录|登入)$/iu.test(value));
  const accountShown =
    Boolean(document.querySelector('[data-automation-id="accountSettingsButton"]')) ||
    controls.some((value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value)) ||
    controls.some((value) => /^(?:candidate home|候选人主页)$/iu.test(value));
  // What an account page shows, as counts and yes/no only (page-state.js): password boxes,
  // a box asking for the password again, a "create account" heading, sign-in-with buttons.
  const passwords = [...document.querySelectorAll('input[type="password"]')].filter(
    (e) => e.getClientRects().length,
  );
  const describe = (e) =>
    [e.name, e.id, e.placeholder, e.getAttribute("aria-label"), e.labels?.[0]?.innerText]
      .filter(Boolean)
      .join(" ");
  const headings = [...document.querySelectorAll('h1,h2,h3,[role="heading"],legend,button')]
    .filter((e) => e.getClientRects().length)
    .map((e) => (e.innerText ?? "").trim())
    .filter((value) => value && value.length < 80);
  const account = {
    passwords: passwords.length,
    confirmPassword: passwords.some((e) =>
      /confirm|repeat|again|re-?enter|verify password|确认密码|再次输入|重复/iu.test(describe(e)),
    ),
    createAccount: headings.some((value) =>
      /^(?:create (?:an |your )?account|sign up|register|join us|注册|创建账号|新用户注册)/iu.test(
        value,
      ),
    ),
    sso: controls.filter((value) =>
      /(?:sign|log)\s*in with (?:linkedin|google|microsoft|apple|facebook)|continue with (?:linkedin|google|microsoft|apple|facebook)|(?:用|使用)(?:领英|谷歌|微软|LinkedIn|Google)\s*(?:账号)?登录/iu.test(
        value,
      ),
    ).length,
  };
  return {
    account,
    accountMarker:
      /log\s*out|sign\s*out|my applications|退出登录|我的申请/iu.test(text) ||
      (!signInShown && accountShown),
    humanRequired,
    emailConfirmation: /verify your email|check your email|确认邮箱|验证邮箱/iu.test(text),
    confirmation: confirmation ? { text: confirmation.slice(0, 200) } : null,
    submissionRejected: errors.some((value) =>
      /application (?:was )?not (?:submitted|received)|submission failed|申请未提交|提交失败/iu.test(
        value,
      ),
    ),
    // Workday's address after a sent application (AIHawk's Workday notes). The runner takes it
    // as a receipt only right after an approved submit, never while filling.
    completedApplication:
      typeof location !== "undefined" &&
      /\/jobTasks\/completed\/application(?:[/?#]|$)/iu.test(
        `${location.pathname}${location.hash}`,
      ),
    resultErrors: errors,
  };
}

const fileElement = new Function(`return function(locator) {
  const dom = (${createPageDOM.toString()})((${createPageLogic.toString()})());
  const state = dom.collect();
  if (dom.blocked(state.snapshot)) return null;
  const element = dom.resolve(locator);
  const record = state.records.find(r => r.element === element);
  if (!record || record.field.type !== 'file' || record.field.question !== locator.question || record.field.context !== locator.context || record.field.sectionType !== locator.sectionType || record.field.repeatIndex !== locator.repeatIndex || element.disabled) return null;
  return element;
}`)();

export async function hashResumeFile(resume) {
  if (!resume?.path) throw new TypeError("Choose a resume file / 请选择简历文件");
  return resumeSha256(await readFile(resume.path));
}

// Sites such as Workday keep their sign-in in session cookies, which the browser drops when the
// program closes. In the program's own application sessions they are kept for a while instead,
// in that session's own cookie store, so a restart does not sign the person out; the site still
// ends a session it considers expired, and the program then asks for the login again.
export const KEEP_SIGN_IN_DAYS = 14;
export function keepSessionCookies(cookies, now = () => Date.now()) {
  if (!cookies?.on || !cookies.set) return;
  cookies.on("changed", (_event, cookie, _cause, removed) => {
    if (removed || cookie.session === false || cookie.expirationDate) return;
    const host = String(cookie.domain ?? "").replace(/^\./u, "");
    if (!host) return;
    const details = {
      url: `${cookie.secure ? "https" : "http"}://${host}${cookie.path || "/"}`,
      name: cookie.name,
      value: cookie.value,
      path: cookie.path || "/",
      secure: cookie.secure,
      httpOnly: cookie.httpOnly,
      expirationDate: Math.floor(now() / 1000) + KEEP_SIGN_IN_DAYS * 86400,
    };
    if (cookie.sameSite && cookie.sameSite !== "unspecified") details.sameSite = cookie.sameSite;
    // A host-only cookie (and every __Host- cookie) must not be given a domain.
    if (!cookie.hostOnly && !cookie.name.startsWith("__Host-")) details.domain = cookie.domain;
    void cookies.set(details).catch(() => {});
  });
}

export function createElectronApplySessions({
  BrowserWindow,
  session,
  shell,
  allowLocal = false,
  loadTimeoutMs = 30000,
  scriptTimeoutMs = 20000,
  uploadReadbacks = 30,
  uploadReadbackMs = 500,
  // (details) => true to cancel a request of an application window: a test's own filter.
  blockRequest = null,
  // Test and measuring runs: windows are never put on the screen; show() only records that
  // the person would see the window now.
  hidden = false,
}) {
  const drivers = new Set();
  const keptSessions = new WeakSet();
  const loginHosts = new Map();
  const externalRuns = new Map();
  function createDriver(application) {
    const policy = createApplyNavigation(application.entryUrl, { allowLocal });
    const key = application.siteKey ?? siteKey(application.entryUrl);
    const entryHost = new URL(application.entryUrl).hostname;
    const confirmedHosts = loginHosts.get(key) ?? new Set();
    for (const host of application.loginHosts ?? []) {
      if (typeof host === "string" && /^[a-z0-9.-]+$/iu.test(host)) confirmedHosts.add(host);
    }
    loginHosts.set(key, confirmedHosts);
    for (const host of confirmedHosts) policy.hosts.add(host);
    const classify = (target, options) => {
      // Siblings may already exist when another window completes a login. Refresh
      // their policy from the same site's confirmed set before any navigation.
      for (const host of confirmedHosts) policy.hosts.add(host);
      return policy.classify(target, options);
    };
    const candidates = new Set();
    const returnedHosts = new Set();
    const partition = applyPartition(key);
    const isolatedSession = session.fromPartition(partition);
    if (!keptSessions.has(isolatedSession)) {
      keptSessions.add(isolatedSession);
      keepSessionCookies(isolatedSession.cookies);
    }
    isolatedSession.setPermissionRequestHandler?.((_contents, _permission, callback) =>
      callback(false),
    );
    isolatedSession.setPermissionCheckHandler?.(() => false);
    const window = new BrowserWindow({
      width: 1120,
      height: 820,
      show: false,
      title: "Career Radar — Application",
      webPreferences: {
        partition,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    const contents = window.webContents;
    // A window shown to the person and then put away is parked: still shown, but off the screen,
    // fully transparent, out of the taskbar and never focused. Hidden instead, every page it
    // opens next counts as hidden and a page its own scripts draw is never drawn
    // (scripts/test-window-hide.mjs). parked: where it was on the screen.
    let parked = null;
    const onScreen = () => !window.isDestroyed?.() && window.isVisible?.() === true && !parked;
    const park = () => {
      parked = window.getBounds?.() ?? {};
      window.setSkipTaskbar?.(true);
      window.setFocusable?.(false);
      window.setIgnoreMouseEvents?.(true);
      window.setOpacity?.(0);
      window.setPosition?.(-32000, -32000);
    };
    const unpark = () => {
      if (!parked) return;
      const at = parked;
      parked = null;
      if (Number.isFinite(at.x) && Number.isFinite(at.y)) window.setPosition?.(at.x, at.y);
      window.setOpacity?.(1);
      window.setIgnoreMouseEvents?.(false);
      window.setFocusable?.(true);
      window.setSkipTaskbar?.(false);
    };
    let loginMode = false;
    let userActionUntil = 0;
    let loginNavigation = false;
    let submitting = false;
    let closing = false;
    let runToken = 0;
    const externalKey = application.id ?? application.entryUrl;
    const popups = new Set();
    window.on("close", (event) => {
      if (submitting && !closing) event.preventDefault();
    });
    // While the program writes into the page (fill, type, add a block), nothing it does may
    // post; a hidden window never posts a form as a page load. A shown window with the program
    // idle is the person's (signing in, 自己去投).
    let writing = 0;
    // From the job page until the application form is open, anything the page tries to send is
    // held (heldBack's entryHold), and what was held is kept for the press that set it off. The
    // runner lets go once the form is open (holdSends(false)).
    let entryHold = true;
    const heldSends = [];
    let lastPressSite = "";
    // Which document of this window a held send came from. Only what the page the program pressed
    // on tried to send (or a form it posted) says the control sends: once the press has taken the
    // window to another page, that page's own requests (reading its data, statistics) are held
    // all the same but say nothing about the control.
    let documentNo = 0;
    let pressDocument = -1;
    let lastPressAt = 0;
    let holdGraceUntil = 0;
    let decliningCookies = false;
    contents.on?.("did-start-navigation", (event, _url, isInPlace, isMainFrame) => {
      if ((event?.isMainFrame ?? isMainFrame) && !(event?.isSameDocument ?? isInPlace))
        documentNo++;
    });
    // A press that took the window to another page was a way in: what was held on the way (a
    // statistics beacon as the page left) says nothing about it. A press that left the window on
    // its page and made that page try to send, or a form it posted, sends at once.
    const fromPress = (send) =>
      (["mainFrame", "subFrame"].includes(send.kind) && send.method !== "GET") ||
      (send.doc === pressDocument && documentNo === pressDocument);
    const releaseSending = guardSending(
      isolatedSession,
      contents.id,
      (details) => {
        // The hold lasts a few seconds past the form opening: a send the entry press set off a
        // moment late is held too. The program's own cookie decline goes out as asked.
        const holding = (entryHold || Date.now() < holdGraceUntil) && !decliningCookies;
        const held = heldBack(details, {
          submitting,
          personActing: loginMode || (!writing && onScreen()),
          writing: writing > 0,
          entryHold: holding,
        });
        // What the page tried to send on the way to the form: kept for the press that set it off
        // (method, site, path only; never the body), at most 200.
        if (held && holding && heldSends.length < 200)
          try {
            const target = new URL(details.url);
            heldSends.push({
              method: String(details.method).toUpperCase(),
              host: target.hostname,
              path: target.pathname.slice(0, 120),
              kind: details.resourceType,
              doc: documentNo,
            });
          } catch {
            heldSends.push({
              method: String(details.method),
              host: "",
              path: "",
              kind: details.resourceType,
              doc: documentNo,
            });
          }
        return held;
      },
      blockRequest,
    );
    window.on("closed", releaseSending);
    // The same hold for messages over a connection the page already has open (installSendGate):
    // told to every frame whenever what the window holds changes.
    const gateState = () => {
      const person = loginMode || (!writing && onScreen());
      if (submitting || person) return { on: false, until: 0 };
      return { on: entryHold || writing > 0, until: holdGraceUntil };
    };
    const frames = () => {
      try {
        const list = contents.mainFrame?.framesInSubtree;
        return list?.length ? list : null;
      } catch {
        return null;
      }
    };
    const syncGate = () => {
      try {
        if (window.isDestroyed?.()) return;
        const code = pageCall(installSendGate, gateState());
        const run = (target) => {
          const pending = target.executeJavaScript?.(code);
          if (typeof pending?.catch === "function") pending.catch(() => {});
        };
        const list = frames();
        if (list) for (const frame of list) run(frame);
        else run(contents);
      } catch {
        /* A frame that went away is told again when its next document is ready. */
      }
    };
    // A message the gate dropped: counted with what the page tried to send (never its content).
    contents.on?.("console-message", (event, ...older) => {
      const line = String(event?.message ?? older[1] ?? "");
      if (!line.startsWith("__careerRadarHeldSend ") || heldSends.length >= 200) return;
      let host = "";
      try {
        host = new URL(line.slice(22).trim()).hostname;
      } catch {
        try {
          host = new URL(contents.getURL()).hostname;
        } catch {}
      }
      heldSends.push({ method: "SEND", host, path: "", kind: "message", doc: documentNo });
    });
    const whileWriting = async (work) => {
      writing++;
      syncGate();
      try {
        return await work();
      } finally {
        // Requests the write started arrive a moment later.
        setTimeout(() => {
          writing = Math.max(0, writing - 1);
          syncGate();
        }, 400);
      }
    };
    // "自己去投" puts its one-line notice in the window's title bar, outside the site's page,
    // so nothing is added to the form the person fills and submits.
    let notice = null;
    window.on("page-title-updated", (event) => {
      if (notice) event.preventDefault();
    });
    const external = (url) => {
      if (submitting || externalRuns.get(externalKey) === runToken) return;
      externalRuns.set(externalKey, runToken);
      void shell.openExternal(url).catch(() => {});
    };
    // Out of sight, the program follows a job to the site where its application is (a company's
    // careers site, Moka, iCIMS …) inside this window, https only, at most MAX_SITES sites in
    // all; the person's own shown window still sends another site to their browser. The sites
    // passed through are kept in order for the application's card.
    const route = [entryHost];
    let siteLimitHit = false;
    let pendingPopup = null;
    // While a way into the application is pressed (the rules' Apply, the agent's press).
    let entryPress = false;
    const programWindow = () => !loginMode && !submitting && !onScreen();
    const follow = (url) => {
      if (!programWindow()) return false;
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        return false;
      }
      // A job board is never followed to: there 投递 sends the resume kept on the board.
      if (
        parsed.protocol !== "https:" ||
        identityHosts.includes(parsed.hostname) ||
        pageLogic.jobBoard(parsed.hostname)
      )
        return false;
      if (!route.includes(parsed.hostname)) {
        if (route.length >= MAX_SITES) {
          siteLimitHit = true;
          return false;
        }
        route.push(parsed.hostname);
      }
      policy.hosts.add(parsed.hostname);
      return true;
    };
    // Electron input events are generated by native interaction, unlike a page's
    // dispatchEvent or merely showing a window for validation/manual help.
    const noteAction = (_event, input) => {
      if (loginMode && ["mouseDown", "keyDown"].includes(input.type))
        userActionUntil = Date.now() + 1500;
    };
    contents.on("before-input-event", noteAction);
    contents.on("before-mouse-event", noteAction);
    const guard = (event, target, _sameDocument, isMainFrame) => {
      if ((event.isMainFrame ?? isMainFrame) === false) return;
      const url = event.url ?? target;
      const interactive = loginMode && (loginNavigation || Date.now() < userActionUntil);
      if (interactive) {
        loginNavigation = true;
        userActionUntil = 0;
      }
      let host;
      try {
        host = new URL(url).hostname;
      } catch {
        /* The policy rejects invalid URLs. */
      }
      const alreadyKnown = policy.hosts.has(host) || confirmedHosts.has(host);
      const disposition = classify(url, { interactive });
      if (interactive && !alreadyKnown && policy.hosts.has(host)) candidates.add(host);
      if (loginMode && host === entryHost && candidates.size) {
        for (const candidate of candidates) returnedHosts.add(candidate);
      }
      if (disposition === "internal") return;
      // A way in the program pressed may lead to another site: followed here. Any other jump
      // out of sight goes nowhere; only the person's own shown window opens their browser.
      if (disposition === "external" && entryPress && follow(url)) return;
      event.preventDefault();
      if (disposition === "external" && !programWindow()) external(url);
    };
    contents.on("will-navigate", guard);
    // While the program loads an entry link, the site's own server may forward it to where the
    // application really is (a job-distribution link to the employer's system): that redirect
    // is followed inside this window. Workday's maintenance page is recognised instead.
    let entryLoad = null;
    contents.on("will-redirect", (event, target, sameDocument, isMainFrame) => {
      const url = event.url ?? target;
      if (entryLoad && (event.isMainFrame ?? isMainFrame) !== false) {
        let parsed = null;
        try {
          parsed = new URL(url);
        } catch {
          /* The policy rejects invalid URLs. */
        }
        if (
          parsed &&
          /(^|\.)myworkday\.com$/iu.test(parsed.hostname) &&
          /\/wday\/drs\/outage/iu.test(parsed.pathname)
        ) {
          entryLoad.outage = true;
          event.preventDefault();
          return;
        }
        if (parsed && classify(url) === "external") {
          policy.hosts.add(parsed.hostname);
          if (
            !route.includes(parsed.hostname) &&
            parsed.protocol === "https:" &&
            !identityHosts.includes(parsed.hostname) &&
            route.length < MAX_SITES
          )
            route.push(parsed.hostname);
          return;
        }
      }
      guard(event, target, sameDocument, isMainFrame);
    });
    contents.on("did-finish-load", () => {
      loginNavigation = false;
      userActionUntil = 0;
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (submitting) return { action: "deny" };
      const disposition = classify(url);
      // Out of sight, a page that opens the application in a new tab has it opened in this
      // window instead, once the press that set it off is done (no second window).
      if (
        entryPress &&
        programWindow() &&
        (disposition === "internal" || (disposition === "external" && follow(url)))
      ) {
        pendingPopup = url;
        return { action: "deny" };
      }
      if (disposition === "internal") {
        // A help/survey popup must never replace the document being filled or read
        // for submission evidence. It shares cookies, but never becomes a driver.
        // Shown only while the person works in the application window; a popup the
        // program's own reading or filling sets off stays out of sight.
        const popup = new BrowserWindow({
          width: 960,
          height: 760,
          show: !hidden && !parked && !window.isDestroyed?.() && window.isVisible?.() !== false,
          webPreferences: {
            partition,
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
          },
        });
        popups.add(popup);
        popup.on("closed", () => popups.delete(popup));
        const popupGuard = (event, target, _sameDocument, isMainFrame) => {
          if ((event.isMainFrame ?? isMainFrame) === false) return;
          const url = event.url ?? target;
          const result = classify(url);
          if (result === "internal" && !submitting) return;
          event.preventDefault();
          if (result === "external") external(url);
        };
        popup.webContents.on("will-navigate", popupGuard);
        popup.webContents.on("will-redirect", popupGuard);
        popup.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
        void popup.loadURL(url).catch(() => {
          if (!popup.isDestroyed()) popup.destroy();
        });
      } else if (disposition === "external" && !programWindow()) external(url);
      return { action: "deny" };
    });
    async function bounded(promise) {
      let timer;
      try {
        return await Promise.race([
          promise,
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              contents.stop();
              reject(new Error("page_timeout"));
            }, loadTimeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    // A page script can stay pending for ever when its frame navigates or is torn down mid-call,
    // which a submit click often causes. Every call is bounded, and the caller decides what an
    // unfinished call means (for a click: outcome unknown, so the next read decides).
    async function script(code, gesture = false) {
      let timer;
      try {
        return await Promise.race([
          contents.executeJavaScript(code, gesture),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              // Trials only: which page script ran out of time (its name, never the page).
              if (process.env.CAREER_RADAR_TRACE_SCRIPTS === "1")
                process.stderr.write(
                  `script_timeout ${String(code).match(/function (\w+)/u)?.[1] ?? "?"} ${contents.getURL().slice(0, 80)}\n`,
                );
              reject(new Error("script_timeout"));
            }, scriptTimeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    // Network activity of this hidden window, from the debugger's Network events. Without the
    // debugger (another one is attached), waiting falls back to the page's own quiet.
    const network = createNetworkTracker();
    const debug = contents.debugger;
    let networkState = "off";
    debug?.on?.("message", (_event, method, params) => network.onMessage(method, params));
    debug?.on?.("detach", () => {
      networkState = "off";
      network.reset();
    });
    // Chromium answers Network.enable only once the window has a document, so the window
    // first shows a blank page; the wait for the answer is bounded either way.
    async function watchNetwork() {
      if (networkState !== "off" || !debug || window.isDestroyed()) return;
      networkState = "starting";
      try {
        if (!contents.getURL?.()) await window.loadURL("about:blank");
        if (!debug.isAttached()) debug.attach("1.3");
        const enabled = debug.sendCommand("Network.enable", {}).then(
          () => {
            if (networkState === "starting") networkState = "on";
          },
          () => {
            networkState = "unavailable";
          },
        );
        let timer;
        await Promise.race([
          enabled,
          new Promise((resolve) => {
            timer = setTimeout(resolve, 2000);
          }),
        ]);
        clearTimeout(timer);
      } catch {
        networkState = "unavailable";
      }
    }
    // Bounded on its own: a probe sent while the document is replaced may never answer.
    async function probe() {
      let timer;
      try {
        return await Promise.race([
          contents.executeJavaScript(pageCall(probePage)),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("probe_timeout")), 1000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    async function loaded() {
      if (!contents.isLoadingMainFrame?.()) return;
      await bounded(
        new Promise((resolve) => {
          const done = () => {
            contents.removeListener("did-stop-loading", done);
            resolve();
          };
          contents.once("did-stop-loading", done);
          if (!contents.isLoadingMainFrame?.()) done();
        }),
      );
    }
    // Waits for the page's own activity to stop, never for a fixed time: the document parsed,
    // no fresh request in flight and the DOM quiet for 80 ms; at most capMs (longer while a
    // document loads), so a page that never goes quiet is read anyway.
    async function settle({ capMs = 3000, since = 0 } = {}) {
      // Framework event processing, never a fingerprint or anti-bot technique.
      await watchNetwork();
      await loaded();
      const options = { probe, network: networkState === "on" ? network : null, capMs, since };
      let result = await settlePage(options);
      if (contents.isLoadingMainFrame?.()) {
        await loaded();
        result = await settlePage({ ...options, since: 0 });
      }
      return result;
    }
    const stepListeners = new Set();
    const emit = (name, extra = {}) => {
      for (const listener of stepListeners) {
        try {
          listener(name, extra);
        } catch {
          /* A listener's failure never stops the page work. */
        }
      }
    };
    // An open cookie notice is answered with "reject / necessary only" when it offers that, a
    // few tries per document at most; otherwise it is left for the person.
    // A read looks a few times per document; a click the notice covers always looks, since a
    // single-page site (Workday) keeps one document for the whole application and its notice
    // can appear after those reads. A notice once answered (or with no decline) is left alone.
    const cookieTries = new Map();
    async function answerCookies(document, { covered = false } = {}) {
      const key = document ?? contents.getURL?.() ?? "";
      const tries = cookieTries.get(key) ?? 0;
      if (tries === Infinity || (!covered && tries >= 5)) return false;
      cookieTries.set(key, tries + 1);
      let result = null;
      // The decline is the program's own choice: what it sends (the site storing "rejected")
      // goes out, and is never counted as a control sending.
      decliningCookies = true;
      try {
        try {
          result = await script(pageCall(declineCookies));
        } catch {
          return false;
        }
        if (result?.present) cookieTries.set(key, Infinity);
        if (!result?.declined) return false;
        emit("cookie_declined");
        await settle({ capMs: 2000 });
        return true;
      } finally {
        decliningCookies = false;
      }
    }
    async function load(url) {
      if (classify(url) !== "internal") throw new TypeError("navigation_blocked");
      await watchNetwork();
      const current = (entryLoad = { outage: false });
      try {
        await bounded(window.loadURL(url));
      } catch (error) {
        throw current.outage ? new TypeError("site_outage") : error;
      } finally {
        entryLoad = null;
      }
      // A job page often draws its Apply button from a request made after the load.
      await settle({ capMs: 5000 });
    }
    // The model's way in is never clicked (see controlLink): its link is loaded like the entry
    // link, only when it leads to this site or a known application system. Anything else is
    // the person's to open.
    async function openControl(text) {
      let found;
      try {
        found = await script(pageCall(controlLink, text));
      } catch {
        return { ok: false, reason: "not_found", change: "none" };
      }
      if (!found?.ok) return { ...found, change: "none" };
      let host = null;
      try {
        host = new URL(found.href).hostname;
      } catch {
        /* Refused below. */
      }
      const disposition = host ? classify(found.href) : "blocked";
      if (
        !host ||
        identityHosts.includes(host) ||
        !(disposition === "internal" || (disposition === "external" && follow(found.href)))
      )
        return {
          ok: false,
          reason: siteLimitHit ? "site_limit" : "entry_needs_person",
          change: "none",
        };
      const before = await probe().catch(() => null);
      entryPress = true;
      try {
        await load(found.href);
      } finally {
        entryPress = false;
      }
      const after = await probe().catch(() => null);
      const change = pageChange(before, after);
      emit("open_link", { kind: "control", change });
      return { ok: true, change };
    }
    async function typeKeys(locator, value) {
      if (typeof value !== "string" || !value) return { ok: false, reason: "invalid_value" };
      const focused = await script(pageCall(focusTextField, locator, false));
      if (!focused?.ok) return { ok: false, reason: focused?.reason ?? "field_changed" };
      await watchNetwork();
      if (networkState !== "on") return { ok: false, reason: "keyboard_unavailable" };
      const typed = await typeWithKeys(
        (method, params) => debug.sendCommand(method, params),
        value,
        async () => (await script(pageCall(focusTextField, locator, true)))?.ok === true,
      );
      if (!typed) return { ok: false, reason: "focus_moved" };
      await settle({ capMs: 1500 });
      return { ok: true };
    }
    const driver = {
      cookieStore: isolatedSession.cookies,
      beginRun(token) {
        runToken = token;
      },
      getLoginHosts() {
        for (const host of returnedHosts) confirmedHosts.add(host);
        return [...confirmedHosts].sort();
      },
      isClosed: () => window.isDestroyed(),
      onPageChange(callback) {
        contents.on("did-finish-load", callback);
        contents.on("did-navigate-in-page", callback);
        return () => {
          contents.removeListener("did-finish-load", callback);
          contents.removeListener("did-navigate-in-page", callback);
        };
      },
      // Step notes for the application's record: names only, never page text or values.
      onStep(callback) {
        stepListeners.add(callback);
        return () => stepListeners.delete(callback);
      },
      load,
      // { cookies: false } reads only: the person's own window (自己去投) is never clicked in.
      async read({ cookies = true } = {}) {
        try {
          const settled = await settle();
          if (cookies) await answerCookies(settled.probe?.doc);
          let page = await script(pageCall(readApplicationPage));
          // Workday draws each step after its loading panel; wait for it, within a bound.
          for (let wait = 0; page.loading && wait < 40; wait++) {
            await new Promise((resolve) => setTimeout(resolve, 250));
            page = await script(pageCall(readApplicationPage));
          }
          const signals = await script(pageCall(pageSignals));
          return {
            ...page,
            ...signals,
            errors: [...new Set([...page.errors, ...signals.resultErrors])],
          };
        } finally {
          submitting = false;
          syncGate();
        }
      },
      fill: (plan, options = {}) =>
        whileWriting(() => script(pageCall(fillApplicationPage, plan, options))),
      // Adds one block to a repeating section with its Add control (words and place from the
      // reader). Reports whether the page stayed where it was; a click that left the page is
      // reported as such and the runner reads it again.
      async addEntry(text, target) {
        return whileWriting(async () => {
          let result;
          try {
            result = await script(pageCall(clickAdd, text, target));
          } catch {
            await settle();
            return { ok: false, reason: "page_changed" };
          }
          if (!result?.ok) return result ?? { ok: false, reason: "not_found" };
          await settle({ capMs: 1500 });
          return result.before.url !== result.after.url
            ? { ok: false, reason: "page_changed" }
            : { ok: true };
        });
      },
      // The words of every visible control, for the model layer's entry question.
      // The choices of a menu the site draws itself, read by opening and closing it.
      menuOptions: async (locator) => {
        const result = await script(pageCall(readMenuOptions, locator, {})).catch(() => null);
        return Array.isArray(result?.options) ? result.options : [];
      },
      // The field the person fills by hand, framed in the window (null removes the frame).
      mark: async (locator, note) => {
        await script(pageCall(markField, locator ?? null, note ?? "")).catch(() => null);
      },
      controls: async () => {
        const list = await script(pageCall(listControls));
        return Array.isArray(list) ? list : [];
      },
      // Reports what the click did ("navigated", "changed", "none" or "unknown") and what
      // covered its target, if anything. A cookie notice over it is declined first when it
      // offers that; a sign-in dialog over it is never clicked through.
      async click(kind, text, { submitting: submission = kind === "submit", hold = false } = {}) {
        // A way in pressed or followed, or a form's Next that may send the application (hold):
        // what the page tries to send meanwhile is held and counted, so the caller knows the
        // control would have sent something (nothing went out).
        const counted = ["control", "entry", "press"].includes(kind) || (hold && kind === "next");
        if (counted) {
          heldSends.length = 0;
          // A way in is always pressed held, whatever the last read set.
          entryHold = true;
          lastPressAt = Date.now();
        }
        // The person's approved submission is never held.
        if (submission) {
          entryHold = false;
          holdGraceUntil = 0;
        }
        if (submission) submitting = true;
        syncGate();
        // Only what was sent to the job's own site (before or after the press) counts: a page's
        // statistics beacons to other sites are held all the same but say nothing about the
        // control. An application goes to the site that shows it.
        const siteAt = (url) => {
          try {
            return siteOf(new URL(url).hostname);
          } catch {
            return "";
          }
        };
        const pressSite = siteAt(contents.getURL?.() ?? "");
        if (counted) {
          lastPressSite = pressSite;
          // A link the program loads is no press on the page at all: only a form post counts.
          pressDocument = kind === "control" ? -2 : documentNo;
        }
        const withHeld = (result) => {
          if (!counted) return result;
          const sites = new Set([pressSite, siteAt(contents.getURL?.() ?? "")].filter(Boolean));
          const own = heldSends.filter((h) => sites.has(siteOf(h.host)) && fromPress(h));
          return own.length ? { ...result, held: own.length, heldTo: { ...own[0] } } : result;
        };
        if (kind === "control") return withHeld(await openControl(text));
        let awaitingOutcome = false;
        // "press": the agent's press of a control on a page with no form (pressControl); what
        // the page tries to send meanwhile is held back, as while the program writes.
        const call = (options) =>
          kind === "press"
            ? whileWriting(async () => {
                const pressed = await script(pageCall(pressControl, text), true);
                // What the press sets off is held back until the page has settled.
                if (pressed?.ok) await settle({ capMs: 3000 });
                return pressed;
              })
            : script(
                pageCall(
                  kind === "entry" ? clickEntry : clickNavigation,
                  ...(kind === "entry" ? [text, options] : [kind, text, options]),
                ),
                true,
              );
        entryPress = kind === "entry" || kind === "press";
        pendingPopup = null;
        try {
          await watchNetwork();
          let before = await probe().catch(() => null);
          let clickedAt = Date.now();
          let result = await call({});
          let cookieDeclined = false;
          if (result?.ok === false && result.reason === "covered" && result.covered === "cookie") {
            cookieDeclined = await answerCookies(before?.doc ?? `cover:${clickedAt}`, {
              covered: true,
            });
            before = await probe().catch(() => null);
            clickedAt = Date.now();
            result = await call({ allowCovered: true });
          }
          awaitingOutcome = result?.ok === true;
          if (!awaitingOutcome) return withHeld({ ...result, change: "none", cookieDeclined });
          const settled = await settle({ since: clickedAt });
          let after = settled.probe ?? (await probe().catch(() => null));
          let change = pageChange(before, after);
          // The press opened the application in a new tab: it is opened here instead.
          if (pendingPopup && change !== "navigated") {
            const opened = pendingPopup;
            pendingPopup = null;
            await load(opened);
            after = await probe().catch(() => null);
            change = pageChange(before, after);
          }
          emit("click", { kind, change, ...(result.covered ? { covered: result.covered } : {}) });
          return withHeld({ ...result, change, cookieDeclined });
        } catch {
          // Context destruction can follow a successful click. Outcome is determined by read.
          awaitingOutcome = false;
          await settle();
          awaitingOutcome = true;
          return withHeld({ ok: true, uncertain: true, change: "unknown" });
        } finally {
          entryPress = false;
          pendingPopup = null;
          // A known failure has no outcome read in the runner. Successful or
          // uncertain clicks retain protection until read() reaches its finally.
          if (submission && !awaitingOutcome) {
            submitting = false;
            syncGate();
          }
        }
      },
      // Back one page in this window (the agent's go_back), on the sites it may be on.
      async back() {
        const history = contents.navigationHistory ?? contents;
        if (!(history.canGoBack?.() ?? false))
          return { ok: false, reason: "no_history", change: "none" };
        const before = await probe().catch(() => null);
        history.goBack();
        const settled = await settle({ capMs: 5000 });
        const after = settled.probe ?? (await probe().catch(() => null));
        if (classify(contents.getURL()) !== "internal") {
          await window.loadURL(before?.url ?? application.entryUrl).catch(() => {});
          return { ok: false, reason: "navigation_blocked", change: "none" };
        }
        return { ok: true, change: pageChange(before, after) };
      },
      // The dialog over the page closed by its own close control (closeDialog).
      async closeDialog() {
        heldSends.length = 0;
        pressDocument = documentNo;
        const before = await probe().catch(() => null);
        let result;
        try {
          result = await whileWriting(async () => {
            const closed = await script(pageCall(closeDialog), true);
            if (closed?.ok) await settle({ capMs: 2000 });
            return closed;
          });
        } catch {
          return { ok: false, reason: "interaction_failed", change: "none" };
        }
        if (!result?.ok) return { ...result, change: "none" };
        const settled = await settle({ capMs: 2000 });
        let site = "";
        try {
          site = siteOf(new URL(contents.getURL()).hostname);
        } catch {}
        const own = heldSends.filter((h) => siteOf(h.host) === site && fromPress(h));
        return {
          ok: true,
          change: pageChange(before, settled.probe ?? null),
          ...(own.length ? { held: own.length, heldTo: { ...own[0] } } : {}),
        };
      },
      // Waits for the page to settle (the agent's wait_page): a page still drawing its buttons.
      async wait() {
        await settle({ capMs: 4000 });
        return { ok: true };
      },
      // The sites passed through on the way to the application, in order (hosts only).
      route: () => [...route],
      // On (the default) until the application form is open: the page may send nothing.
      holdSends(on) {
        const was = entryHold;
        entryHold = Boolean(on);
        if (!entryHold) {
          // The form is open: a few seconds more for a send the last entry press set off late.
          if (was) holdGraceUntil = lastPressAt ? lastPressAt + 4000 : 0;
          heldSends.length = 0;
        }
        syncGate();
      },
      holdingSends: () => entryHold,
      // What the page tried to send to the job's own site since the last press, a send made a
      // moment after the press included (a lookup first, then the send).
      heldSincePress() {
        let site = "";
        try {
          site = siteOf(new URL(contents.getURL()).hostname);
        } catch {}
        const sites = new Set([lastPressSite, site].filter(Boolean));
        const own = heldSends.filter((h) => sites.has(siteOf(h.host)) && fromPress(h));
        return own.length ? { held: own.length, heldTo: { ...own[0] } } : null;
      },
      siteLimitHit: () => siteLimitHit,
      // Types into one text field the reader found with real key events (typeWithKeys), for
      // sites that ignore a value set by script. The field must still have focus before any
      // character is sent.
      async type(locator, value) {
        return whileWriting(() => typeKeys(locator, value));
      },
      async upload(locator, resume) {
        if ((await hashResumeFile(resume)) !== resume.sha256)
          return { ok: false, reason: "resume_changed" };
        await watchNetwork();
        const owned = !debug.isAttached();
        if (owned) debug.attach("1.3");
        let objectId;
        try {
          const { result } = await debug.sendCommand("Runtime.evaluate", {
            expression: pageCall(fileElement, locator),
            returnByValue: false,
          });
          objectId = result.objectId;
          if (!objectId || result.subtype === "null")
            return { ok: false, reason: "file_input_changed" };
          // Hash immediately before CDP as well, so an asynchronous locator read cannot use an old check.
          if ((await hashResumeFile(resume)) !== resume.sha256)
            return { ok: false, reason: "resume_changed" };
          await debug.sendCommand("DOM.setFileInputFiles", { objectId, files: [resume.path] });
          await settle({ since: Date.now() });
          const filename = path.basename(resume.path);
          // Sites such as Workday upload in the background and show the file's receipt a few
          // seconds later; watch for it, then read again until it shows, without choosing the
          // file a second time. On Workday only the site's own upload list counts.
          await script(
            pageCall(waitForUploadReceipt, filename, uploadReadbacks * uploadReadbackMs),
          ).catch(() => null);
          let field = null;
          let visible = false;
          for (let attempt = 0; attempt < uploadReadbacks && !visible; attempt++) {
            if (attempt) await new Promise((resolve) => setTimeout(resolve, uploadReadbackMs));
            const page = await script(pageCall(readApplicationPage));
            field =
              page.fields.find((f) => f.type === "file" && f.key === locator.key) ??
              page.fields.find(
                (f) => f.type === "file" && JSON.stringify(f.locator) === JSON.stringify(locator),
              ) ??
              null;
            visible =
              (Array.isArray(field?.value)
                ? field.value.includes(filename)
                : field?.value === filename) &&
              (page.platform !== "workday" || field?.uploadReceipt === true);
          }
          return {
            ok: visible && (await hashResumeFile(resume)) === resume.sha256,
            readback: field?.value ?? null,
          };
        } finally {
          if (objectId)
            await debug.sendCommand("Runtime.releaseObject", { objectId }).catch(() => {});
          if (owned && debug.isAttached()) debug.detach();
        }
      },
      currentUrl: async () => contents.getURL(),
      notice(text) {
        notice = typeof text === "string" && text ? text.slice(0, 120) : null;
        if (!window.isDestroyed())
          window.setTitle?.(notice ? `Career Radar — ${notice}` : "Career Radar — Application");
      },
      show: async ({ login = false } = {}) => {
        loginMode = login;
        driver.shown = true;
        if (hidden) return;
        // Parked before (hide below): back where it was first.
        unpark();
        window.show();
        window.focus();
        syncGate();
      },
      hide: async () => {
        driver.shown = false;
        loginMode = false;
        loginNavigation = false;
        userActionUntil = 0;
        for (const host of candidates) if (!confirmedHosts.has(host)) policy.hosts.delete(host);
        // A help popup the person opened from the page goes out of sight with it.
        for (const popup of popups) if (!popup.isDestroyed()) popup.hide?.();
        // Only a window on the screen is put out of sight. Hiding one that never was shown stops
        // Chromium painting its page, and a page drawn by its own scripts (SmartRecruiters,
        // Yello) then answers no script at all. One that was shown is parked (above), not hidden.
        if (onScreen()) {
          if (typeof window.setPosition === "function" && typeof window.setOpacity === "function")
            park();
          else window.hide();
        }
        syncGate();
      },
      close: async () => {
        stepListeners.clear();
        try {
          if (!window.isDestroyed() && debug?.isAttached()) debug.detach();
        } catch {
          /* The window is closing anyway. */
        }
        for (const popup of popups) if (!popup.isDestroyed()) popup.destroy();
        if (!window.isDestroyed()) {
          closing = true;
          window.destroy();
        }
        drivers.delete(driver);
      },
    };
    // The hook observes only roots created after installation; the reader reports this limit.
    contents.on("dom-ready", () => {
      void contents.executeJavaScript(pageCall(installShadowObserver)).catch(() => {});
      syncGate();
    });
    // A frame's own document (an application form in a frame) gets the gate when it is ready.
    contents.on?.("did-frame-finish-load", (_event, isMainFrame) => {
      if (!isMainFrame) syncGate();
    });
    drivers.add(driver);
    return driver;
  }
  return {
    createDriver,
    async shutdown() {
      const stores = [...drivers].map((driver) => driver.cookieStore).filter(Boolean);
      for (const driver of [...drivers]) await driver.close();
      // Write kept sign-ins to disk before the program exits.
      for (const store of new Set(stores)) await store.flushStore?.().catch(() => {});
    },
  };
}
