// Acceptance checks for the application-entry fixes, written from the requirement document
// agent-notes/fix-apply-entry.zh.md (E-1..E-6), for what a test can reach without a real
// website or an Electron window:
// - the site judgement and button wording rules (platforms.js, choices.js);
// - the entry resolver, the reason names and the window's navigation policy;
// - the application runner with fake page drivers, for what happens once an application is
//   queued, prepared and filled;
// - the page scripts (dom-runtime.js, the LinkedIn button reader) in a fake document, for the
//   closed-job wordings.
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

import {
  classifyButton,
  createPageLogic,
  directSendCaption,
  jobBoard,
} from "../src/apply/page/platforms.js";
import { entryAllowed } from "../src/apply/choices.js";
import { createEntryResolver } from "../src/apply/entry.js";
import { BLOCK_REASONS } from "../src/apply/application.js";
import { APPLY_REASONS } from "../public/apply-view.js";
import { createApplyNavigation } from "../src/desktop/apply-sessions.js";
import { readLinkedInApplyButton } from "../src/desktop/apply-entry.js";
import { createPageDOM } from "../src/apply/page/dom-runtime.js";
import { pageCall } from "../src/apply/page/page-call.js";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { buildJobContext, createJobContextStore } from "../src/apply/job-context.js";
import { AT, bankWith } from "./apply-fixtures.js";

// Synthetic job pages only; nothing is opened.
const BOARD_HOSTS = [
  "www.zhipin.com",
  "zhipin.com",
  "m.zhipin.com",
  "www.zhaopin.com",
  "jobs.51job.com",
  "www.liepin.com",
  "www.lagou.com",
  "www.shixiseng.com",
  "www.nowcoder.com",
  "www.yingjiesheng.com",
  "maimai.cn",
  "www.linkedin.com",
  "sg.linkedin.com",
  "www.indeed.com",
  "sg.indeed.com",
  "www.jobstreet.com",
  "hk.jobsdb.com",
  "glints.com",
  "www.efinancialcareers.com",
  "www.efinancialcareers.sg",
  "www.mycareersfuture.gov.sg",
];
const OTHER_HOSTS = [
  "app.mokahr.com",
  "jobs.lever.co",
  "careers.acme.com",
  "lever.co.evil.test",
  "notzhipin.com",
  "zhipin.com.evil.test",
  "careers.example.test",
];
// The six Chinese job boards whose applications are handed to the person at once.
const CN_BOARD_URLS = [
  "https://www.zhipin.com/job_detail/abc123.html",
  "https://www.zhaopin.com/jobdetail/CC000000001.htm",
  "https://jobs.51job.com/shanghai/150000001.html",
  "https://www.liepin.com/job/1900000001.shtml",
  "https://www.lagou.com/wn/jobs/10000001.html",
  "https://www.shixiseng.com/intern/inn_abcdefg",
];

// ---------- E-2 the site judgement and the button wordings ----------

test("E-2 job boards are known by host and subdomain; company sites and look-alikes are not", () => {
  for (const host of BOARD_HOSTS) assert.equal(jobBoard(host), true, host);
  for (const host of OTHER_HOSTS) assert.equal(jobBoard(host), false, host);
});

const BOARD_SEND = [
  "立即沟通",
  "继续沟通",
  "聊一聊",
  "打招呼",
  "投递",
  "投递简历",
  "投个简历",
  "立即投递",
  "立即报名",
  "立即应聘",
];
const COMPANY_APPLY = ["投递", "投递简历", "立即投递", "我要投递", "立即报名", "立即应聘", "网申"];
const ALWAYS_DIRECT = ["一键投递", "秒投", "Easy Apply", "快速投递", "用我的简历申请"];
const OWN_APPLICATIONS = ["我的投递", "投递记录", "已投递"];

test("E-2 on a job board, chat and 投递-type buttons send at once", () => {
  for (const caption of BOARD_SEND) {
    assert.equal(classifyButton(caption, { board: true }), "direct", caption);
    assert.equal(directSendCaption(caption, { board: true }), true, caption);
    // Not knowing the site counts as a job board.
    assert.equal(classifyButton(caption), "direct", `default: ${caption}`);
    assert.equal(directSendCaption(caption), true, `default: ${caption}`);
  }
});

test("E-2 on a company's own site, 投递-type buttons are ordinary ways in", () => {
  for (const caption of COMPANY_APPLY) {
    assert.equal(classifyButton(caption, { board: false }), "apply", caption);
    assert.equal(directSendCaption(caption, { board: false }), false, caption);
  }
});

test("E-2 一键投递, 秒投, Easy Apply, 快速投递 and 用我的简历申请 send at once on any site", () => {
  for (const caption of ALWAYS_DIRECT)
    for (const board of [true, false]) {
      assert.equal(classifyButton(caption, { board }), "direct", `${caption} board=${board}`);
      assert.equal(directSendCaption(caption, { board }), true, `${caption} board=${board}`);
      assert.equal(entryAllowed(caption, { board }), false, `${caption} board=${board}`);
    }
});

test("E-2 我的投递, 投递记录 and 已投递 are never a way in", () => {
  for (const caption of OWN_APPLICATIONS)
    for (const board of [true, false]) {
      assert.notEqual(classifyButton(caption, { board }), "apply", `${caption} board=${board}`);
      assert.equal(entryAllowed(caption, { board }), false, `${caption} board=${board}`);
    }
});

test("E-2 the model's check allows 投递简历 and 立即投递 only off a job board", () => {
  for (const caption of ["投递简历", "立即投递"]) {
    assert.equal(entryAllowed(caption, { board: false }), true, caption);
    assert.equal(entryAllowed(caption, { board: true }), false, caption);
    assert.equal(entryAllowed(caption), false, `default: ${caption}`);
  }
});

test("E-2 the rules and the model's check agree, with the same site judgement", () => {
  const hosts = ["www.zhipin.com", "www.nowcoder.com", "app.mokahr.com", "careers.acme.com"];
  const captions = [...BOARD_SEND, ...COMPANY_APPLY, ...ALWAYS_DIRECT];
  for (const host of hosts) {
    const board = jobBoard(host);
    for (const caption of captions) {
      const kind = classifyButton(caption, { board });
      if (kind === "direct")
        assert.equal(entryAllowed(caption, { board }), false, `${host}: ${caption}`);
      if (kind === "apply")
        assert.equal(entryAllowed(caption, { board }), true, `${host}: ${caption}`);
    }
  }
});

// ---------- E-1 the entry resolver and the reason's name ----------

test("E-1 an entry on a Chinese job board resolves to on_board; nowcoder and company sites do not", async () => {
  const resolve = createEntryResolver();
  for (const entryUrl of CN_BOARD_URLS) {
    const entry = await resolve({ id: "x", entryUrl });
    assert.equal(entry.blocked, "on_board", entryUrl);
    assert.equal(typeof entry.reason, "string", entryUrl);
    assert.ok(entry.reason.length > 0, entryUrl);
    assert.equal(entry.url, undefined, entryUrl);
  }
  for (const entryUrl of [
    "https://www.nowcoder.com/jobs/detail/12345",
    "https://careers.acme.com/jobs/7",
    "https://app.mokahr.com/apply/acme/1#/job/7",
    "https://notzhipin.com/job/1",
  ]) {
    const entry = await resolve({ id: "x", entryUrl });
    assert.equal(entry.blocked, undefined, entryUrl);
    assert.equal(entry.kind, "direct", entryUrl);
    assert.equal(entry.url, new URL(entryUrl).href, entryUrl);
  }
});

test("E-1 on_board is a stop reason with the words 需在招聘网站上投递", () => {
  assert.ok(BLOCK_REASONS.includes("on_board"));
  assert.equal(APPLY_REASONS.on_board, "需在招聘网站上投递");
});

// ---------- E-4 Ashby ----------

test("E-4 a move from a company page to jobs.ashbyhq.com stays in the program", () => {
  const policy = createApplyNavigation("https://careers.acme.com/jobs/7");
  assert.equal(policy.classify("https://jobs.ashbyhq.com/acme/123"), "internal");
  assert.equal(policy.classify("https://ashbyhq.com.evil.test/"), "external");
});

// ---------- The runner with fake pages ----------

const ROLE = "Data Analyst";
// A job description whose text the page shows; never a real one.
const PAGE_JD = "Responsibilities\nBuild weekly reports.\n\nRequirements\nStrong SQL skills.";

// A job page with an Apply button (no form on it, as the page script reads it, so it carries
// the page's text as jobText when `page.jobText` is set), then a form with a name the answer
// bank knows, then a review page with Submit. `page` adds to every snapshot (blockers, …).
function runnerWithFakePages({ page = {}, openSourcePage, jobContexts } = {}) {
  let saved = initialApplyState();
  saved.bank = bankWith({ value: "Ada Example", commonId: "full_name" });
  const created = [];
  const reads = [];
  const fills = [];
  const clicks = [];
  const driverFactory = async (application) => {
    created.push(application.id);
    let closed = false;
    let step = 0;
    const fields = [
      {
        key: "name",
        question: "Full name",
        type: "text",
        options: [],
        value: "",
        locator: { key: "name" },
      },
    ];
    const { blockers = {}, jobText, ...rest } = page;
    const snapshot = () => {
      const common = {
        url: application.entryUrl,
        supported: true,
        blockers: { loginRequired: false, ...blockers },
        errors: [],
        confirmation: null,
        ...rest,
      };
      if (step === 0)
        return {
          ...common,
          title: "Data Analyst",
          step: "",
          fields: [],
          entries: [{ kind: "apply", text: "Apply" }],
          navigation: {},
          ...(jobText !== undefined ? { jobText } : {}),
        };
      return {
        ...common,
        title: "Application",
        step: step === 1 ? "details" : "review",
        fields: step === 1 ? structuredClone(fields) : [],
        entries: [],
        navigation: {
          [step === 1 ? "next" : "submit"]: {
            buttons: [{ text: step === 1 ? "Next" : "Submit application" }],
            ambiguous: false,
          },
        },
      };
    };
    return {
      isClosed: () => closed,
      load: async () => {
        step = 0;
      },
      read: async () => {
        reads.push(application.id);
        return snapshot();
      },
      fill: async (plan) => {
        fills.push(application.id);
        for (const item of plan) fields.find((f) => f.key === item.locator.key).value = item.value;
        return plan.map((item) => ({ ok: true, readback: item.value }));
      },
      click: async (kind) => {
        clicks.push([application.id, kind]);
        if (kind === "entry" && step === 0) step = 1;
        else if (kind === "next" && step === 1) step = 2;
        return { ok: true };
      },
      upload: async () => ({ ok: true }),
      currentUrl: async () => application.entryUrl,
      show: async () => {},
      hide: async () => {},
      close: async () => {
        closed = true;
      },
    };
  };
  const repository = {
    load: async () => structuredClone(saved),
    update: async (fn) => {
      saved = await fn(structuredClone(saved));
      return structuredClone(saved);
    },
  };
  const runner = createApplyRunner({
    repository,
    driverFactory,
    hashResume: async () => "a".repeat(64),
    markApplied: async () => {},
    now: () => AT,
    ...(openSourcePage ? { openSourcePage } : {}),
    ...(jobContexts ? { jobContexts } : {}),
  });
  const application = (id, entryUrl, job) => ({
    id,
    workspaceId: "default",
    jobId: id,
    org: `Company ${id}`,
    title: ROLE,
    origin: "shortlist",
    entryUrl,
    ...(job ? { job } : {}),
  });
  return {
    runner,
    created,
    reads,
    fills,
    clicks,
    application,
    async start(apps) {
      await runner.setResume({ path: "synthetic/resume.pdf", filename: "resume.pdf" });
      await runner.queue(apps);
      await runner.run();
      for (let i = 0; i < 6; i++) await runner.waitIdle();
    },
    byId: async (id) => (await runner.state()).applications.find((a) => a.id === id),
  };
}

// Every job description the runner keeps, as it keeps it.
function recordingContexts() {
  const inner = createJobContextStore();
  const saves = [];
  return {
    inner,
    saves,
    store: {
      ...inner,
      save: async (id, context) => {
        saves.push([id, structuredClone(context)]);
        return inner.save(id, context);
      },
    },
  };
}
const contextText = (context) =>
  (context?.sections ?? []).map((s) => `${s.heading}\n${s.text}`).join("\n");
const loginsFor = (state, id) =>
  (state.loginQueue ?? []).filter((l) => (l.applicationIds ?? []).includes(id));

// ---------- E-1 the runner ----------

test("E-1 a queued job on a Chinese job board is handed over at once: not opened, no login, not failed", async (t) => {
  const h = runnerWithFakePages();
  t.after(() => h.runner.shutdown());
  const apps = CN_BOARD_URLS.map((url, i) => h.application(`b${i}`, url));
  await h.start(apps);
  const state = await h.runner.state();
  for (const { id, entryUrl } of apps) {
    const app = state.applications.find((a) => a.id === id);
    assert.equal(app.state, "blocked", entryUrl);
    assert.equal(app.reason, "on_board", entryUrl);
    assert.notEqual(app.state, "failed", entryUrl);
    assert.equal(Boolean(app.loginPending), false, entryUrl);
    assert.deepEqual(loginsFor(state, id), [], entryUrl);
  }
  // No page was opened or read, and nothing asks for a sign-in.
  assert.deepEqual(h.created, []);
  assert.deepEqual(h.reads, []);
  assert.equal(
    (state.todo ?? []).some((item) => /login/u.test(item.type ?? "")),
    false,
  );
});

test("E-1 自己去投 on a job-board job opens its page in the search window and fills nothing", async (t) => {
  const opened = [];
  const h = runnerWithFakePages({
    openSourcePage: async (a) => opened.push([a.id, a.entryUrl]),
  });
  t.after(() => h.runner.shutdown());
  const url = CN_BOARD_URLS[0];
  await h.start([h.application("z1", url)]);
  assert.equal((await h.byId("z1")).reason, "on_board");
  const result = await h.runner.selfApply("z1", { action: "open" });
  assert.equal(result.ok, true);
  assert.equal(result.filled, 0);
  assert.deepEqual(opened, [["z1", url]]);
  const app = await h.byId("z1");
  assert.equal(app.selfApply.status, "open");
  assert.equal(app.selfApply.filled, 0);
  // Only opened there: no application window, no read, no fill, no click.
  assert.deepEqual(h.created, []);
  assert.deepEqual(h.reads, []);
  assert.deepEqual(h.fills, []);
  assert.deepEqual(h.clicks, []);
  assert.deepEqual(loginsFor(await h.runner.state(), "z1"), []);
});

// ---------- E-3 the entry page is judged before any login ----------

test("E-3 an entry page that sends at once, is closed or is at its limit stops there, even with a login prompt", async (t) => {
  for (const [blocker, reason] of [
    ["directSubmitEntry", "direct_submit_entry"],
    ["closed", "closed"],
    ["applicationLimit", "application_limit"],
  ]) {
    const h = runnerWithFakePages({ page: { blockers: { [blocker]: true, loginRequired: true } } });
    t.after(() => h.runner.shutdown());
    await h.start([h.application("p1", "https://careers.example.test/jobs/1")]);
    const app = await h.byId("p1");
    assert.equal(app.state, "blocked", blocker);
    assert.equal(app.reason, reason, blocker);
    assert.equal(Boolean(app.loginPending), false, blocker);
    const state = await h.runner.state();
    assert.deepEqual(loginsFor(state, "p1"), [], blocker);
    assert.deepEqual(state.loginQueue ?? [], [], blocker);
    // The page was read, but nothing filled or clicked.
    assert.ok(h.reads.length > 0, blocker);
    assert.deepEqual(h.fills, [], blocker);
    assert.deepEqual(h.clicks, [], blocker);
  }
});

// ---------- E-6 the job page's text when the search kept no description ----------

test("E-6 a job without a saved description takes its description from the entry page", async (t) => {
  const contexts = recordingContexts();
  const h = runnerWithFakePages({ page: { jobText: PAGE_JD }, jobContexts: contexts.store });
  t.after(() => h.runner.shutdown());
  await h.start([
    h.application("j1", "https://careers.example.test/jobs/1", { title: ROLE, company: "Acme" }),
  ]);
  assert.ok(h.reads.length > 0);
  const fromPage = contexts.saves.filter(([id, c]) => id === "j1" && c?.takenFrom === "page");
  assert.ok(fromPage.length > 0, "a job description taken from the page was kept");
  const text = contextText(fromPage[0][1]);
  assert.match(text, /Build weekly reports\./u);
  assert.match(text, /Strong SQL skills\./u);
  assert.ok(fromPage[0][1].sections.some((s) => s.kind === "requirements"));
});

test("E-6 a job with a saved description keeps it, whatever the page shows", async (t) => {
  const contexts = recordingContexts();
  const h = runnerWithFakePages({ page: { jobText: PAGE_JD }, jobContexts: contexts.store });
  t.after(() => h.runner.shutdown());
  await h.start([
    h.application("j2", "https://careers.example.test/jobs/2", {
      title: ROLE,
      company: "Acme",
      description: "Requirements\nA degree in statistics.",
    }),
  ]);
  const mine = contexts.saves.filter(([id]) => id === "j2").map(([, c]) => c);
  assert.ok(mine.length > 0);
  for (const context of mine) {
    assert.equal(context.takenFrom, "saved_job");
    assert.doesNotMatch(contextText(context), /Strong SQL skills/u);
  }
});

test("E-6 a job description already kept for the application is not replaced by the page's", async (t) => {
  const contexts = recordingContexts();
  const kept = buildJobContext({
    app: { id: "j3", jobId: "j3" },
    job: {},
    pageText: "Responsibilities\nRun the night shift.",
  });
  await contexts.inner.save("j3", kept);
  const h = runnerWithFakePages({ page: { jobText: PAGE_JD }, jobContexts: contexts.store });
  t.after(() => h.runner.shutdown());
  await h.start([
    h.application("j3", "https://careers.example.test/jobs/3", { title: ROLE, company: "Acme" }),
  ]);
  assert.ok(h.reads.length > 0);
  for (const [id, context] of contexts.saves)
    if (id === "j3") assert.doesNotMatch(contextText(context), /Strong SQL skills/u);
});

test("E-6 a long page text is kept to at most 8000 characters", async (t) => {
  const contexts = recordingContexts();
  const long = `Requirements\n${"Strong Excel skills. ".repeat(500)}TAILMARKERQ`;
  assert.ok(long.length > 10000);
  const h = runnerWithFakePages({ page: { jobText: long }, jobContexts: contexts.store });
  t.after(() => h.runner.shutdown());
  await h.start([
    h.application("j4", "https://careers.example.test/jobs/4", { title: ROLE, company: "Acme" }),
  ]);
  const fromPage = contexts.saves.filter(([id, c]) => id === "j4" && c?.takenFrom === "page");
  assert.ok(fromPage.length > 0, "a job description taken from the page was kept");
  for (const [, context] of fromPage) {
    const chars = context.sections.reduce((n, s) => n + s.text.length, 0);
    assert.ok(chars <= 8000, `kept ${chars} characters`);
    assert.ok(chars > 4000, `kept only ${chars} characters`);
    assert.doesNotMatch(contextText(context), /TAILMARKERQ/u);
  }
});

// ---------- E-5 closed-job wordings in the page scripts ----------

const CLOSED_WORDS = [
  "职位已下线",
  "职位已失效",
  "已停止招聘",
  "职位已下架",
  "职位已过期",
  "该职位已下线",
  "该职位已失效",
  "该职位已关闭",
  "该职位已过期",
  "该职位已下架",
  "岗位已关闭",
  "岗位已下线",
  "岗位已失效",
  "岗位已结束",
  "Job expired",
  "Position expired",
];
const OPEN_WORDS = [
  "岗位职责：负责每周数据报表。任职要求：熟悉 SQL。",
  "Responsibilities: build weekly reports. Requirements: strong SQL skills.",
];

// The page script in a fake document whose visible text is `body`, as
// test/apply-review30-desktop.test.js runs it.
function pageSnapshot(body) {
  const realm = {
    location: { hostname: "careers.example.test", href: "https://careers.example.test/jobs/1" },
    getComputedStyle: () => ({ visibility: "visible", display: "block" }),
  };
  const doc = {
    nodeType: 9,
    defaultView: realm,
    body: { innerText: body },
    title: "Job",
    querySelectorAll: () => [],
  };
  return vm.runInNewContext(
    `(${createPageDOM.toString()})((${createPageLogic.toString()})()).collect().snapshot`,
    { document: doc, window: realm, URL },
  );
}

test("E-5 the page script reads more closed-job wordings as 职位已关闭", () => {
  // The harness itself: a wording known before the fix.
  assert.equal(pageSnapshot("抱歉，职位已关闭").blockers.closed, true);
  for (const words of CLOSED_WORDS)
    assert.equal(pageSnapshot(`抱歉，${words}。`).blockers.closed, true, words);
  for (const words of OPEN_WORDS) assert.equal(pageSnapshot(words).blockers.closed, false, words);
});

test("E-5 LinkedIn reads the same closed-job wordings", () => {
  const read = (text) =>
    vm.runInNewContext(pageCall(readLinkedInApplyButton), {
      document: { querySelectorAll: () => [], body: { innerText: text } },
      location: { href: "https://www.linkedin.com/jobs/view/1" },
      URL,
    });
  // The harness itself: a wording known before the fix.
  assert.equal(read("No longer accepting applications").blocked, "closed");
  for (const words of CLOSED_WORDS) assert.equal(read(words).blocked, "closed", words);
  for (const words of OPEN_WORDS) assert.notEqual(read(words).blocked, "closed", words);
});
