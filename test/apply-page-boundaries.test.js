import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {
  createPageLogic,
  classifyButton,
  cleanQuestion,
  identifyPlatform,
  buildLocator,
} from "../src/apply/page/platforms.js";

test("pure page logic works inside the serialized realm, including non-Latin text", () => {
  const isolated = vm.runInNewContext(`(${createPageLogic.toString()})()`, {});
  assert.equal(isolated.classifyButton(" 保存并继续 "), "next");
  assert.equal(isolated.cleanQuestion("学校＊（必填）"), "学校");
  assert.equal(isolated.identifyPlatform("ACME.MYWORKDAYSITE.COM.").supported, true);
});

test("question cleanup preserves polarity, optionality and meaningful punctuation", () => {
  for (const [input, expected] of [
    ["姓名 * （必填）", "姓名"],
    ["Full name (optional)", "Full name (optional)"],
    ["Sponsorship required", "Sponsorship required"],
    ["Are you authorized without sponsorship?", "Are you authorized without sponsorship?"],
    ["I certify: all information is true", "I certify: all information is true"],
    ["期望薪资（元/月）", "期望薪资（元/月）"],
  ])
    assert.equal(cleanQuestion(input), expected);
});

test("button classification is anchored and does not promote explanations to actions", () => {
  for (const caption of [
    "Click Next to continue",
    "Do not submit",
    "Apply for updates later",
    "Next employer",
    "Submit a question",
    "Agree",
    "Cancel",
    "Back",
  ])
    assert.equal(classifyButton(caption), null, caption);
  assert.equal(classifyButton("Review and submit"), "review");
  assert.equal(classifyButton("保存并继续"), "next");
  assert.equal(classifyButton("确认提交"), "submit");
});

test("platform detection checks domain boundaries, supports regional hosts and refuses deferred ATS", () => {
  for (const domain of [
    "notgreenhouse.io",
    "evil-lever.co",
    "lever.co.evil.invalid",
    "greenhouse.io@evil.invalid",
    "example.invalid",
  ])
    assert.equal(identifyPlatform(domain).platform, "generic");
  assert.deepEqual(identifyPlatform("jobs.successfactors.com.cn"), {
    platform: "successfactors",
    supported: false,
  });
  assert.deepEqual(identifyPlatform("linkedin.com"), { platform: "linkedin", supported: false });
});

test("locator identity keeps frame and shadow ordering, question and repeated-record context", () => {
  const scope = [
    { kind: "shadow", target: { by: "id", value: "host" } },
    {
      kind: "frame",
      target: { by: "name", value: "application" },
      url: "https://fixture.invalid/application",
    },
  ];
  const a = buildLocator({
    name: "school",
    question: "School *",
    path: "fieldset:nth-of-type(1) > input",
    scope,
    type: "text",
    sectionType: "education",
    repeatIndex: 0,
  });
  const b = buildLocator({
    name: "school",
    question: "School *",
    path: "fieldset:nth-of-type(2) > input",
    scope,
    type: "text",
    sectionType: "education",
    repeatIndex: 1,
  });
  assert.equal(a.target.by, "label");
  assert.equal(a.question, "School");
  assert.equal(a.scope[0].kind, "shadow");
  assert.equal(a.framePath[0].target.value, "application");
  assert.notDeepEqual(a, b);
  assert.equal(buildLocator({ path: "iframe:nth-of-type(1)" }).target.by, "path");
});
