import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// i18n.js reads the saved choice and the page when it loads. A stand-in page in English mode
// lets its tr() be tested without a browser.
async function englishTr() {
  globalThis.localStorage = { getItem: () => "en", setItem() {} };
  const body = { nodeType: 1, tagName: "BODY", getAttribute: () => null, closest: () => null };
  globalThis.Node = { TEXT_NODE: 3, ELEMENT_NODE: 1 };
  globalThis.NodeFilter = { SHOW_TEXT: 4, SHOW_ELEMENT: 1 };
  globalThis.document = {
    body,
    title: "",
    documentElement: {},
    createTreeWalker: () => ({ nextNode: () => null }),
  };
  globalThis.MutationObserver = class {
    observe() {}
  };
  const module = await import(`../public/i18n.js?english=${Date.now()}`);
  return module;
}

test("English mode translates whole known strings and sentences with values, nothing else", async () => {
  const { tr, english, pickHalf } = await englishTr();
  assert.equal(english, true);
  assert.equal(tr("开始搜索"), "Start search");
  assert.equal(tr("  已收藏 "), "  Saved ");
  assert.equal(tr("已选 5 个渠道，未生成路线"), "5 sources chosen, no routes yet");
  // The longer sentence wins over a shorter pattern that also fits.
  assert.equal(tr("投递清单 3 / 候选 9"), "Shortlist 3 / candidates 9");
  // Known values inside a sentence are translated too.
  assert.equal(tr("只看：已投递"), "Showing: Applied");
  // Pieces joined with " · " are translated one by one.
  assert.equal(
    tr("未确认岗位 · 未选新加坡身份"),
    "No roles confirmed · Singapore status not chosen",
  );
  // A job title or company name is left as it is.
  assert.equal(tr("数据分析师（2027届校招）"), "数据分析师（2027届校招）");
  // Even when part of it is a UI word.
  assert.equal(tr("数据分析 · 实习"), "数据分析 · 实习");
  assert.equal(
    tr("已导入：更新 2 个投递状态，新增 3 个职位；1 行缺少职位或链接，已跳过"),
    "Imported: 2 statuses updated, 3 jobs added; 1 rows without a job or link were skipped",
  );
  // Server messages written "English / 中文" give their English half.
  assert.equal(
    pickHalf("Stopped / 已停止", (text) => text),
    "Stopped",
  );
});

test("every Chinese text and hint in the page skeleton has English", async () => {
  const { tr } = await englishTr();
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const texts = [
    ...[...html.matchAll(/>([^<>]*\p{Script=Han}[^<>]*)</gu)].map((match) => match[1].trim()),
    ...[
      ...html.matchAll(/(?:placeholder|title|aria-label|label)="([^"]*\p{Script=Han}[^"]*)"/gu),
    ].map((match) => match[1]),
  ];
  // Names shown as the sites and markets write them, and the switch's own label.
  const kept = new Set(["中文"]);
  // Translated means changed: a hint may keep a Chinese example on purpose.
  const missing = [...new Set(texts)].filter((text) => !kept.has(text) && tr(text) === text);
  assert.deepEqual(missing, []);
});
