import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";

import { createCareerRadarServer } from "../src/server.js";

test("the local server delivers the complete browser workspace", async (context) => {
  const dataRoot = path.resolve(".career-radar-data", "tests", "e2e");
  await rm(dataRoot, { recursive: true, force: true });
  await mkdir(dataRoot, { recursive: true });
  const server = createCareerRadarServer({ dataRoot });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(dataRoot, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;

  const [page, styles, script] = await Promise.all([
    fetch(`${origin}/`).then(async (response) => ({
      status: response.status,
      body: await response.text(),
    })),
    fetch(`${origin}/styles.css`),
    fetch(`${origin}/app.js`).then(async (response) => ({
      status: response.status,
      body: await response.text(),
    })),
  ]);

  assert.equal(page.status, 200);
  assert.match(page.body, /Career Radar/);
  assert.match(page.body, /<html lang="zh-CN">/);
  // One view per step, plus the daily page and the AI settings.
  for (const view of ["jobs", "profile", "targets", "sources", "ai"])
    assert.match(page.body, new RegExp(`id="view-${view}" data-view="${view}"`));
  assert.match(page.body, /从简历出发，找到适合你的职位/);
  assert.match(page.body, /<h2>连接方式<\/h2>/);
  assert.match(page.body, /id="ai-provider"/);
  assert.match(page.body, /id="ai-key" type="password"/);
  assert.match(page.body, /id="provider-list"/);
  assert.match(page.body, /id="ai-privacy"/);
  assert.match(page.body, /id="change-ai" href="#\/ai"/);
  assert.doesNotMatch(page.body, /api-config-form|Codex|Claude|Gemini/);
  assert.match(page.body, /<h2>招聘渠道<\/h2>/);
  assert.match(page.body, /id="source-catalog"/);
  assert.match(page.body, /id="queue-state"/);
  assert.match(page.body, /<h2>企业官网<\/h2>/);
  assert.match(page.body, /id="company-form"/);
  assert.match(page.body, /id="company-list"/);
  assert.match(page.body, /搜索与跟进/);
  assert.match(page.body, /拖入文件或点击选择/);
  assert.match(page.body, /生成搜索路线/);
  assert.match(page.body, /id="discover"/);
  assert.match(page.body, /导入 CSV/);
  assert.match(page.body, /导入记录/);
  assert.match(page.body, /本机记录已自动保存/);
  assert.match(page.body, /<h2>补充信息<\/h2>/);
  assert.match(page.body, /id="preferences-form"/);
  assert.match(page.body, /name="graduationDate"/);
  assert.match(page.body, /name="internshipAvailableFrom"/);
  assert.match(page.body, /重点技能/);
  assert.doesNotMatch(page.body, /name="educationLevel"/);
  assert.doesNotMatch(page.body, /name="school"/);
  assert.doesNotMatch(page.body, /name="major"/);
  assert.doesNotMatch(page.body, /name="internshipEnd"/);
  assert.doesNotMatch(page.body, /name="earliestFullTimeStart"/);
  assert.doesNotMatch(page.body, /name="workAuthorizationNote"/);
  assert.match(page.body, /你在新加坡的身份/);
  assert.equal(page.body.match(/name="singaporeResidency"/gu).length, 4);
  assert.match(page.body, /保存/);
  assert.match(page.body, /id="role-suggestions"/);
  assert.match(page.body, /生成岗位建议/);
  assert.match(page.body, /确认所选岗位/);
  assert.match(page.body, /登录/);
  assert.match(page.body, /导出的 Excel 含职位表和「搜索覆盖」表/);
  assert.match(page.body, /id="auto-continue-search"/);
  assert.match(page.body, /添加职位/);
  assert.match(page.body, /id="job-quality-summary"/);
  assert.match(page.body, /id="show-needs-review"/);
  assert.match(page.body, /class="coverage-banner source-session-help"/);
  assert.match(page.body, /id="jobs-body" class="job-ledger-list"/);
  assert.match(page.body, /具体实习时长、出勤天数、开始日期和灵活安排仍需与雇主确认。/);
  assert.match(page.body, /新加坡/);
  assert.match(page.body, /中国大陆/);
  assert.match(page.body, /中国香港/);
  // The interface is in Chinese; English appears only in names, not as paired labels.
  assert.doesNotMatch(page.body, /Find \/ Continue|Save Preferences|Resume Profile|\/ 搜索/);
  assert.equal(styles.status, 200);
  assert.equal(script.status, 200);
  assert.match(script.body, /请先上传简历并生成搜索路线/);
  assert.match(script.body, /applicant_not_eligible: "身份不符，已跳过"/);
  assert.match(script.body, /已投递/);
  assert.match(script.body, /reviewStatus/);
  assert.match(script.body, /needs_review/);
  assert.match(script.body, /job-ledger-row/);
  assert.match(script.body, /job-details/);
  assert.doesNotMatch(script.body, /windowHelp/);
  assert.doesNotMatch(script.body, /ADAPTER ·/);
  assert.doesNotMatch(script.body, /Login may be required/);
});
