import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {
  createPageLogic,
  cleanQuestion,
  identifyPlatform,
  platformFields,
  standInQuestion,
} from "../src/apply/page/platforms.js";
import { unreadableReason } from "../scripts/real-pages.mjs";

test("stand-in text is never taken for a question, while real questions are kept", () => {
  for (const text of [
    "Type your response",
    "Type here...",
    "Start typing...",
    "Select...",
    "Please select",
    "Attach",
    "Upload File",
    "Choose file",
    "Yes",
    "No",
    "请选择",
    "  是 ",
  ])
    assert.equal(standInQuestion(text), true, text);
  for (const text of [
    "Do you have a notice period?",
    "Yes, ShopBack can contact me about future job opportunities",
    "No. of years of experience",
    "Select your highest qualification",
    "Resume/CV",
    "是否需要工作准证？",
  ])
    assert.equal(standInQuestion(text), false, text);
  // The check runs in the page's own realm too, with no module bindings.
  const isolated = vm.runInNewContext(`(${createPageLogic.toString()})()`, {});
  assert.equal(isolated.standInQuestion("Type your response"), true);
});

test("Lever's required mark is not part of the question", () => {
  assert.equal(
    cleanQuestion("What is your expected graduation year?✱"),
    "What is your expected graduation year?",
  );
  assert.equal(cleanQuestion("Resume/CV ✱"), "Resume/CV");
  assert.equal(cleanQuestion("Rate us ✱ 1-5"), "Rate us ✱ 1-5");
});

test("Ashby is a known application system with its own question blocks", () => {
  assert.deepEqual(identifyPlatform("jobs.ashbyhq.com"), { platform: "ashby", supported: true });
  assert.deepEqual(identifyPlatform("ashbyhq.com.evil.test"), {
    platform: "generic",
    supported: true,
  });
  assert.match(platformFields("ashby").containers, /\[data-field-path\]/u);
});

test("the offline measure counts stand-ins, placeholders, option names and machine names", () => {
  const field = (question, extra = {}) => ({
    question,
    options: [],
    key: JSON.stringify([[], { by: "label", value: question }]),
    ...extra,
  });
  assert.equal(unreadableReason(field("Type your response")), "stand_in");
  assert.equal(unreadableReason(field("搜尋"), ["搜尋"]), "placeholder");
  assert.equal(
    unreadableReason(field("Summer 2027", { options: ["Summer 2027"] })),
    "option_label",
  );
  assert.equal(
    unreadableReason(
      field("cards[c459c8ae-8486-40e5-bb2e-f80182b36bf0][field0]", {
        key: JSON.stringify([
          [],
          { by: "name", value: "cards[c459c8ae-8486-40e5-bb2e-f80182b36bf0][field0]" },
        ]),
      }),
    ),
    "internal_name",
  );
  assert.equal(unreadableReason(field("What is your expected graduation year?")), null);
});
