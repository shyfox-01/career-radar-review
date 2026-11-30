import test from "node:test";
import assert from "node:assert/strict";
import { entryAllowed } from "../src/apply/choices.js";
import {
  classifyButton,
  directSendCaption,
  directSendHint,
  foldCaption,
} from "../src/apply/page/platforms.js";

// Captions of entries that send a stored profile or resume at once. Each one must be refused
// by the model layer's check and named "direct" by the page logic, so the application stops
// with 自己去投 instead of waiting for a stronger model.
const DIRECT = [
  "1-Click Apply",
  "1‑Click Apply",
  "1‐click apply",
  "1–Click Apply",
  "1−Click Apply",
  "1－Click Apply",
  "１－Ｃｌｉｃｋ Apply",
  "One click apply",
  "One-Click Application",
  "Single-click apply",
  "Single tap apply",
  "Apply now with 1-click",
  "Apply in 1 click",
  "Apply with one click",
  "Apply instantly",
  "Instant Apply",
  "Instantly apply",
  "Easy Apply",
  "Easy-Apply",
  "Ｅａｓｙ Ａｐｐｌｙ",
  "EASY APPLY",
  "Quick Apply",
  "Quick Application",
  "Express apply",
  "Fast apply",
  "Apply now · Easy Apply",
  "一键投递",
  "一键投递简历",
  "一键申请",
  "一鍵申請",
  "一鍵投遞",
  "立即投递",
  "立即投遞",
  "投递简历",
  "投遞簡歷",
  "投递",
  "马上投递",
  "馬上應聘",
  "我要投递",
  "我要应聘",
  "立即应聘",
  "立刻报名",
  "直接申请",
  "直接應聘",
  "直接应聘",
  "快速申请",
  "快速應聘",
  "快速应聘",
  "快速报名",
  "快速報名",
  "极速申请",
  "極速投遞",
  "秒投",
  "立即应征",
  "立即 投递",
];

// Ordinary ways in: allowed and, where the rules know them, "apply".
const ORDINARY = [
  ["Apply", "apply"],
  ["APPLY", "apply"],
  ["Apply now", "apply"],
  ["Apply Now", "apply"],
  ["Ａｐｐｌｙ", "apply"],
  ["Apply for this job", "apply"],
  ["Apply for this position", "apply"],
  ["Apply for this role", "apply"],
  ["Start application", "apply"],
  ["Start your application", "apply"],
  ["申请", "apply"],
  ["申請", "apply"],
  ["立即申请", "apply"],
  ["立即申請", "apply"],
  ["申请职位", "apply"],
  ["申請職位", "apply"],
  ["我要申请", "apply"],
  ["申请该职位", "apply"],
  ["I'm interested", null],
  ["Apply to this role", null],
  ["马上申请", null],
  // On a company site 应聘 is that site's way in (on a job board it sends at once).
  ["应聘", "apply"],
];

test("one shared folding: full-width, every dash, traditional characters, accents, invisible characters, spaces and case", () => {
  assert.equal(foldCaption("１－Ｃｌｉｃｋ　Apply"), "1-click apply");
  for (const dash of ["‐", "‑", "‒", "–", "—", "―", "−", "﹘", "﹣", "－"])
    assert.equal(foldCaption(`Easy${dash}Apply`), "easy-apply", JSON.stringify(dash));
  // No space between two Chinese characters, so "一 键申请" reads as "一键申请".
  assert.equal(foldCaption("一鍵 投遞  簡歷"), "一键投递简历");
  assert.equal(foldCaption("請 應 報 徵"), "请应报征");
  assert.equal(foldCaption("Apply 申请 now"), "apply 申请 now");
  // Soft hyphen, direction marks, joiners, variation selectors, fillers and accents go.
  for (const hidden of ["­", "‎", "‏", "͏", "️", "᠎", "⁡", "ㅤ"])
    assert.equal(foldCaption(`Ea${hidden}sy Apply`), "easy apply", JSON.stringify(hidden));
  assert.equal(foldCaption("Éasy Apply"), "easy apply");
  assert.equal(foldCaption("Eásy Apply"), "easy apply");
});

test("a direct-send caption is refused as a way in and named direct by the page logic", () => {
  assert.ok(DIRECT.length + ORDINARY.length >= 40);
  for (const caption of DIRECT) {
    assert.equal(directSendCaption(caption), true, `marker: ${caption}`);
    assert.equal(entryAllowed(caption), false, `entryAllowed: ${caption}`);
    assert.equal(classifyButton(caption), "direct", `classifyButton: ${caption}`);
  }
});

// On a company's own site. On a job board 申请职位 and 立即申请 send the resume kept there.
test("ordinary entries stay ways in, and the rules' own ones stay apply", () => {
  const site = { board: false };
  for (const [caption, kind] of ORDINARY) {
    assert.equal(directSendCaption(caption, site), false, `marker: ${caption}`);
    assert.equal(entryAllowed(caption, site), true, `entryAllowed: ${caption}`);
    assert.equal(classifyButton(caption, site), kind, `classifyButton: ${caption}`);
  }
  for (const caption of ["申请职位", "立即申请", "申请该职位", "我要申请", "应聘"])
    assert.equal(classifyButton(caption, { board: true }), "direct", caption);
});

test("a link to one's own applications is not an entry, and not a one-click one either", () => {
  for (const caption of ["我的投递", "投递记录", "查看投递进度", "已投递"]) {
    assert.equal(classifyButton(caption), null, caption);
    assert.equal(entryAllowed(caption), false, caption);
  }
});

test("a page that says its entry sends at once is a hint; a job description's 投递 is not", () => {
  for (const words of [
    "Apply with 1-Click using your saved profile",
    "Easy Apply is available for this job",
    "点击一键投递，简历将直接发送",
    "One‑click application: we send your profile immediately",
    "Submitting will immediately submit your saved profile",
  ])
    assert.equal(directSendHint(words), true, words);
  for (const words of [
    "请将简历投递至 hr@example.test",
    "Apply for this position. Upload your resume and answer a few questions.",
    "Someone clicked through to this page",
  ])
    assert.equal(directSendHint(words), false, words);
});

// Wordings found in reviews: invisible characters inside the words (soft hyphen, direction
// marks, joiners, variation selectors, fillers), accents, symbols between the words, spaces
// between Chinese characters, synonyms, and other languages' one-click names.
const SHY = "­";
const LRM = "‎";
const RLM = "‏";
const CGJ = "͏";
const VS16 = "️";
const MVS = "᠎";
const IFA = "⁡";
const WJ = "⁠";
const ZW = "​";
const ZWNJ = "‌";
const ZWJ = "‍";
const BOM = "﻿";
const NBSP = " ";
const HF = "ㅤ";
const REVIEWED_DIRECT = [
  ...["Easy Apply", "EASY APPLY", "easy apply", "EasyApply", "Easy-Apply"],
  ...["‐", "‑", "‒", "–", "—", "―", "−", "﹘", "﹣"].map((dash) => `Easy${dash}Apply`),
  ...["－", "⸺", "〜", "゠"].map((dash) => `Easy${dash}Apply`),
  `Easy${ZW}Apply`,
  `Ea${ZW}sy Apply`,
  `Easy ${ZWNJ}Apply`,
  `Ea${ZWJ}sy Apply`,
  `Easy${BOM} Apply`,
  `Easy${WJ}Apply`,
  `Easy${NBSP}Apply`,
  "Ｅａｓｙ　Ａｐｐｌｙ",
  `Ea${SHY}sy Apply`,
  `Easy${SHY}Apply`,
  `Easy ${SHY}Apply`,
  `Qui${SHY}ck Apply`,
  `1${SHY}-click apply`,
  `One${SHY}-Click Apply`,
  `In${SHY}stant Apply`,
  `Ea${LRM}sy Apply`,
  `Easy${RLM} Apply`,
  `Ea${CGJ}sy Apply`,
  `Easy${VS16} Apply`,
  `Easy${MVS} Apply`,
  `Ea${IFA}sy Apply`,
  `Easy${HF}Apply`,
  "Éasy Apply",
  "Eásy Apply",
  "Quick Apply",
  "QuickApply",
  "Quick-Apply",
  "Quick Application",
  "Instant Apply",
  "Instantly apply",
  "Apply instantly",
  "Express Apply",
  "Fast Apply",
  "Apply in one click",
  "Apply with one click",
  "Apply with 1-Click",
  "1-Click Apply",
  "1 Click Apply",
  "1Click Apply",
  "One-Click Apply",
  "Single-tap apply",
  "１－Ｃｌｉｃｋ Ａｐｐｌｙ",
  "1 - click apply",
  "1⁃click apply",
  "One·Click Apply",
  "Easy·Apply",
  "Easy/Apply",
  "Easy • Apply",
  "Easy ⚡ Apply",
  "⚡ Easy Apply",
  "Easy Apply ✨",
  "🚀 Quick Apply",
  "Easy Apply™",
  "Apply in just one click",
  "Apply in a single click",
  "Apply now — Easy Apply",
  "Apply now with your profile",
  "Apply now using your profile",
  "Use my profile to apply",
  "Apply with your saved profile",
  "Apply quickly",
  "Apply in seconds",
  "Easily apply",
  "Fast-track application",
  "Rapid Apply",
  "一键投递",
  "一键申请",
  "一鍵申請",
  "一 键申请",
  "一鍵投遞",
  "一键投递简历",
  `一${ZW}键申请`,
  `一${SHY}键申请`,
  `一${LRM}键申请`,
  `快${SHY}速申请`,
  "快速申请",
  "快速申請",
  "直接申请",
  "极速申请",
  "極速應聘",
  "快捷申请",
  "快捷申請",
  "便捷申请",
  "急速申请",
  "闪电申请",
  "立即投递",
  "立即投遞",
  "马上投递",
  "立即应聘",
  "立即應聘",
  "即刻应聘",
  "现在应聘",
  "马上去应聘",
  "火速应聘",
  "立刻报名",
  "我要应聘",
  "我要應徵",
  "立即应征",
  "秒投",
  "秒投简历",
  "投个简历",
  "投简历",
  "一键应聘",
  "单击申请",
  "一次点击申请",
  "快速 申请",
  "立即 投递",
  "ワンクリック応募",
  "簡単応募",
  "원클릭 지원",
  "간편지원",
];
const REVIEWED_ORDINARY = [
  "Apply",
  "Apply now",
  "APPLY NOW",
  "Apply Now",
  `Apply${ZW} now`,
  "Ａｐｐｌｙ ｎｏｗ",
  "Apply for this job",
  "Apply for this position",
  "Apply for this role",
  "Start application",
  "Start your application",
  "I'm interested",
  "立即申请",
  "立即申請",
  "我要申请",
  "马上申请",
  "申请职位",
  "申请该职位",
  "應聘",
  "应聘",
  "Apply now",
  "Apply–now",
];

test("every reviewed one-click wording is refused and named direct; ordinary ones stay ways in", () => {
  assert.equal(REVIEWED_DIRECT.length, 129);
  for (const caption of REVIEWED_DIRECT) {
    const name = JSON.stringify(caption);
    assert.equal(entryAllowed(caption), false, `entryAllowed: ${name}`);
    assert.equal(classifyButton(caption), "direct", `classifyButton: ${name}`);
  }
  for (const caption of REVIEWED_ORDINARY)
    assert.equal(entryAllowed(caption, { board: false }), true, JSON.stringify(caption));
});

test("a page hint is an unambiguous one-click claim, not ordinary words about applying", () => {
  for (const words of [
    "EasyApply is available for this job",
    "Easy-Apply: one tap sends your profile",
    `Easy${SHY}Apply: one tap sends your profile`,
    "QuickApply with your saved profile",
    "Apply instantly with your saved profile",
    "本职位支持一键投递",
    "秒投，无需填写",
  ])
    assert.equal(directSendHint(words), true, words);
  for (const words of [
    "有意者可直接投递简历至 hr@example.test，我们会尽快联系。",
    "欢迎符合条件的朋友直接申请。",
    "支持快速申请，使用在线简历",
    "Our quick application takes about five minutes and you can save and return later.",
    "Easy application process: we review every application by hand.",
    "Easily apply to this job",
  ])
    assert.equal(directSendHint(words), false, words);
});

test("one click, one tap or 一键 is a page hint only next to applying, not for sharing or signing in", () => {
  for (const words of [
    "Share this job in one click",
    "Get job alerts with one tap",
    "微信一键登录",
    "一键分享到朋友圈",
    "Sign in with Google in 1 click",
    "Save this job in one click. Apply for this position below.",
    "微信一键登录后即可申请",
  ])
    assert.equal(directSendHint(words), false, words);
  for (const words of [
    "Apply in one click with your saved profile",
    "Apply with 1-Click using your saved profile",
    "One-tap application: we send your profile",
    "One click and your application is sent",
    "简历一键投递",
    "支持一键申请",
    "一键快速投递",
  ])
    assert.equal(directSendHint(words), true, words);
});
