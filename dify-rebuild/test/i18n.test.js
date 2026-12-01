import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { languageOf, translate } from "../src/i18n.js";

test("English fills placeholders and keeps unknown text as it is", () => {
  assert.equal(
    translate("en", "已确认读取 {pages} 页 · {jobs} 条职位", { pages: 3, jobs: 90 }),
    "Pages read: 3 · Jobs: 90",
  );
  assert.equal(translate("en", "当前操作正在运行。"), "Another action is running.");
  assert.equal(translate("en", "模型筛选"), "Screened by the model");
  assert.equal(translate("en", "BOSS直聘"), "BOSS直聘");
  assert.equal(
    translate("zh", "已确认读取 {pages} 页 · {jobs} 条职位", { pages: 3, jobs: 90 }),
    "已确认读取 3 页 · 90 条职位",
  );
});

test("the language comes from the cookie, else the default", () => {
  assert.equal(languageOf({ headers: { cookie: "a=1; lang=zh" } }), "zh");
  assert.equal(languageOf({ headers: {} }), "en");
  assert.equal(languageOf({ headers: { cookie: "lang=fr" } }, "zh"), "zh");
});

test("every Chinese string the workbench passes to t() has an English entry", () => {
  const files = [
    "../src/server.js",
    "../src/applications/routes.js",
    "../src/excel.js",
    "../src/scan.js",
    "../workflow/logic.js",
  ].map((file) => readFileSync(new URL(file, import.meta.url), "utf8"));
  const shown = new Set();
  for (const source of files) {
    for (const [, text] of source.matchAll(/\bt\(\s*"([^"]*[一-鿿][^"]*)"/gu)) shown.add(text);
    // Stored reasons and status labels that are translated when displayed.
    for (const [, text] of source.matchAll(/reason: "([^"]+)"/gu)) shown.add(text);
  }
  const missing = [...shown].filter((text) => translate("en", text) === text);
  assert.deepEqual(missing, []);
});
