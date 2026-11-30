import test from "node:test";
import assert from "node:assert/strict";

test("page logic distinguishes navigation from entry and never treats Apply as Next", async () => {
  const { classifyButton, cleanQuestion, identifyPlatform, buildLocator } = await import(
    "../src/apply/page/platforms.js"
  );
  for (const [text, kind] of [
    ["Continue", "next"],
    ["下一步", "next"],
    ["Review application", "review"],
    ["提交申请", "submit"],
    ["Apply", "apply"],
    ["Apply manually", "manual"],
    ["Apply with LinkedIn", "linkedin"],
    ["Autofill with resume", "resume"],
    ["Save and continue", "next"],
    ["Review and submit", "review"],
    ["I agree to submit my data", null],
    ["One-click apply", "direct"],
    ["1-Click Apply", "direct"],
    ["Instant Apply", "direct"],
    ["Apply instantly", "direct"],
    ["Express apply", "direct"],
    ["一键投递", "direct"],
    ["立即投递", "direct"],
    ["投递简历", "direct"],
    ["直接投递", "direct"],
    ["直接申请", "direct"],
    ["快速投递", "direct"],
  ])
    assert.equal(classifyButton(text), kind, text);
  // 立即申请 opens a company's form; on a job board (前程无忧, 智联) it sends the resume kept there.
  assert.equal(classifyButton("立即申请", { board: false }), "apply");
  assert.equal(classifyButton("立即申请", { board: true }), "direct");
  assert.equal(cleanQuestion("  Full\u200b name * (required) "), "Full name");
  assert.equal(cleanQuestion("Do you NOT need sponsorship?"), "Do you NOT need sponsorship?");
  for (const [host, platform, supported] of [
    ["boards.greenhouse.io", "greenhouse", true],
    ["job-boards.greenhouse.io", "greenhouse", true],
    ["jobs.lever.co", "lever", true],
    ["acme.myworkdayjobs.com", "workday", true],
    ["acme.fa.oraclecloud.com", "oracle", false],
    ["jobs.successfactors.eu", "successfactors", false],
    ["acme.taleo.net", "taleo", false],
    ["greenhouse.io.evil.test", "generic", true],
  ])
    assert.deepEqual(identifyPlatform(host), { platform, supported });
  assert.equal(
    buildLocator({ id: "mail", idUnique: true, name: "email", nameUnique: true }).target.by,
    "id",
  );
  assert.equal(
    buildLocator({ id: "duplicate", name: "email", nameUnique: true }).target.by,
    "name",
  );
  const locator = buildLocator({
    question: "School",
    path: "form > input:nth-of-type(2)",
    type: "text",
    scope: [{ kind: "frame", target: { by: "id", value: "embed" } }],
  });
  assert.equal(locator.target.by, "label");
  assert.equal(locator.question, "School");
  assert.equal(locator.framePath.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(locator)), locator);
});
