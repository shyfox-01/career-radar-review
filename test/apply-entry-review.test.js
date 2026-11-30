// What the independent review of the entry fixes found, each kept fixed: an unlisted job board
// counted as a company site (where 投递 is clicked), closed-job words read in ordinary job text,
// Chinese "sent" notices missed after a click, and a few ways out mistaken for one-click entries.
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {
  classifyButton,
  createPageLogic,
  directSendCaption,
  jobBoard,
} from "../src/apply/page/platforms.js";
import { createPageDOM } from "../src/apply/page/dom-runtime.js";
import { entryAllowed } from "../src/apply/choices.js";
import { createEntryResolver } from "../src/apply/entry.js";
import { pageSignals } from "../src/desktop/apply-sessions.js";
import { statusText } from "../public/apply-view.js";
import { SOURCE_CATALOG } from "../src/sources/catalog.js";

test("every site this program searches counts as a job board, so its 投递 is never clicked", () => {
  for (const source of SOURCE_CATALOG) {
    const hosts = new Set([new URL(source.evidenceUrl).hostname]);
    try {
      hosts.add(new URL(source.searchUrl("data analyst")).hostname);
    } catch {
      /* A source without a search address is checked by its home page alone. */
    }
    for (const host of hosts) assert.equal(jobBoard(host), true, `${source.id} ${host}`);
  }
});

test("common boards off the search list count too, by country as well", () => {
  for (const host of [
    "job.ncss.cn",
    "www.iguopin.com",
    "bj.58.com",
    "www.dajie.com",
    "www.highpin.cn",
    "www.liepin.cn",
    "www.jobstreet.com.my",
    "my.jobstreet.com",
    "www.ctgoodjobs.hk",
  ]) {
    assert.equal(jobBoard(host), true, host);
    assert.equal(classifyButton("投递简历", { board: jobBoard(host) }), "direct", host);
  }
  for (const host of ["app.mokahr.com", "careers.acme.com", "58.com.evil.test"])
    assert.equal(jobBoard(host), false, host);
});

test("on a board, a link to the company's own site is a way out, not a one-click entry", () => {
  for (const caption of ["去官网投递", "官网投递", "前往官网网申", "公司网站投递"]) {
    assert.equal(directSendCaption(caption, { board: true }), false, caption);
    assert.notEqual(classifyButton(caption, { board: true }), "direct", caption);
    assert.equal(entryAllowed(caption, { board: true }), true, caption);
  }
});

test("lists of one's applications and undo controls are never a way in, on any site", () => {
  for (const caption of [
    "我的投递(3)",
    "我的投递（12）",
    "取消投递",
    "撤销投递",
    "投递成功",
    "投递记录",
  ]) {
    for (const board of [true, false]) {
      assert.equal(entryAllowed(caption, { board }), false, `${caption} ${board}`);
      assert.notEqual(classifyButton(caption, { board }), "apply", `${caption} ${board}`);
    }
  }
});

// The page script in a fake document whose visible text is `body`.
function closedOn(body) {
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
  ).blockers.closed;
}

test("a condition in a job description is not a closed-job notice", () => {
  for (const words of [
    "We accept applications until the role is filled.",
    "Applications are reviewed until the position is filled.",
    "A role filled with variety and travel.",
    "名额有限，招满即停止招聘。",
    "招满为止，届时停止招聘",
  ])
    assert.notEqual(closedOn(words), true, words);
  for (const words of [
    "This position has been filled.",
    "The role has been filled.",
    "该职位已停止招聘",
    "职位已下线",
    "停止接受申请",
  ])
    assert.equal(closedOn(words), true, words);
});

function signals(text) {
  const document = {
    body: { innerText: text },
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  return vm.runInNewContext(`(${pageSignals.toString()})()`, { document });
}

test("a Chinese site's own words for a sent application stop the run as possibly sent", () => {
  for (const words of [
    "投递成功",
    "简历投递成功！",
    "您已成功投递该职位",
    "报名成功",
    "应聘成功",
    "已投递",
  ])
    assert.ok(signals(`页面\n${words}\n返回`).confirmation, words);
  for (const words of ["投递失败", "尚未投递成功", "我的投递"])
    assert.ok(!signals(`页面\n${words}\n返回`).confirmation, words);
});

test("a LinkedIn apply link that leads to a job board stops as one to apply on that board", async () => {
  const resolve = createEntryResolver({
    linkedin: async () => ({ url: "https://www.zhipin.com/job_detail/abc.html", kind: "direct" }),
  });
  const entry = await resolve({ entryUrl: "https://www.linkedin.com/jobs/view/1" });
  assert.equal(entry.blocked, "on_board");
  const company = createEntryResolver({
    linkedin: async () => ({ url: "https://careers.acme.com/job/1", kind: "direct" }),
  });
  assert.equal(
    (await company({ entryUrl: "https://www.linkedin.com/jobs/view/1" })).url,
    "https://careers.acme.com/job/1",
  );
});

test("a job to apply for on a board reads as that, not as a failure", () => {
  assert.equal(statusText({ state: "blocked", reason: "on_board" }), "需在招聘网站上投递");
  assert.match(statusText({ state: "blocked", reason: "closed" }), /^无法继续/u);
});
