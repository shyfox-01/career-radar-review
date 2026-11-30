import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createCareerRadarServer } from "../src/server.js";

// These functions are serialized into the renderer; keep them independent of Node imports.
export function waitForApplyCards() {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 30000;
    const check = () => {
      const count = document.querySelectorAll("[data-todo-id]").length;
      if (count >= 14) return resolve();
      if (Date.now() >= deadline)
        return reject(new Error(`preview did not load within 30 seconds (${count}/14 cards)`));
      setTimeout(check, 100);
    };
    check();
  });
}
export function measureApplyLayout() {
  const visible = [...document.querySelectorAll("#apply-content *")].filter(
    (el) => el.getClientRects().length,
  );
  return {
    width: innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    overflow: visible
      .filter((el) => el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0)
      .map((el) => el.tagName + ":" + el.className),
    primaryButtons: visible
      .filter((el) => el.matches(".btn-primary"))
      .map((el) => ({ text: el.textContent, height: el.getBoundingClientRect().height })),
  };
}
// Types into a question's box and waits through several two-second refreshes: the box keeps
// focus and the caret stays where the person left it.
export function typingSurvivesRefresh() {
  const input = [
    ...document.querySelectorAll("[data-todo-id] input[type=text], [data-todo-id] textarea"),
  ].find((el) => el.getClientRects().length);
  if (!input) return Promise.resolve({ error: "no text box in a to-do card" });
  input.focus();
  input.value = "abcd";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.setSelectionRange(2, 2);
  const losses = [];
  document.addEventListener("focusout", (event) => {
    if (event.target === input) losses.push(Math.round(performance.now()));
  });
  return new Promise((resolve) =>
    setTimeout(() => {
      const result = {
        focused: document.activeElement === input,
        connected: input.isConnected,
        caret: [input.selectionStart, input.selectionEnd],
        value: input.value,
        restored: losses.length,
      };
      input.value = "";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.blur();
      resolve(result);
    }, 5000),
  );
}
export function assertApplyLayout(result, width) {
  const detail = JSON.stringify(result);
  assert.equal(result.width, width, detail);
  // No horizontal page scroll; a classic vertical scrollbar may take part of the window.
  assert.ok(result.documentWidth <= width, detail);
  assert.deepEqual(result.overflow, [], detail);
  assert.ok(result.primaryButtons.length, `${width}px: no visible primary buttons`);
  for (const button of result.primaryButtons)
    assert.ok(button.height >= 30, `${width}px: primary button ${JSON.stringify(button)} < 30px`);
}

// The 2a parts (review lists, the usage card, the pause banner, 额度设置): nothing wider than
// its box or the window, except text cut with an ellipsis on purpose.
export function measureParts(selector) {
  const roots = [...document.querySelectorAll(selector)].filter((el) => el.getClientRects().length);
  const overflow = [];
  for (const root of roots)
    for (const el of [root, ...root.querySelectorAll("*")]) {
      if (!el.getClientRects().length) continue;
      const name = `${el.tagName}:${el.getAttribute("class") ?? ""}`;
      const box = el.getBoundingClientRect();
      if (box.width && box.right > innerWidth + 1) overflow.push(`outside ${name}`);
      if (el.clientWidth <= 0 || getComputedStyle(el).textOverflow === "ellipsis") continue;
      if (el.scrollWidth > el.clientWidth + 1) overflow.push(name);
    }
  return { count: roots.length, overflow, documentWidth: document.documentElement.scrollWidth };
}
// Colours the part is drawn in, as relative luminance (0 black … 1 white).
// Buttons in the part whose words are hard to read on their own background (contrast < 3),
// with the colours they were drawn in.
export function faintButtons(selector) {
  const lum = (css) => {
    const [r, g, b] = (css.match(/[\d.]+/gu) ?? [0, 0, 0]).slice(0, 3).map(Number);
    const c = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
  };
  // The colour behind an element: its own, else the nearest ancestor's that is not clear.
  const behind = (el) => {
    for (let n = el; n; n = n.parentElement) {
      const bg = getComputedStyle(n).backgroundColor;
      if (!/rgba\(\s*0,\s*0,\s*0,\s*0\s*\)|transparent/u.test(bg)) return bg;
    }
    return "rgb(255, 255, 255)";
  };
  const out = [];
  for (const root of document.querySelectorAll(selector))
    for (const el of root.querySelectorAll("button")) {
      if (!el.getClientRects().length || !el.textContent.trim()) continue;
      const a = lum(behind(el));
      const b = lum(getComputedStyle(el).color);
      const [hi, lo] = a > b ? [a, b] : [b, a];
      const contrast = (hi + 0.05) / (lo + 0.05);
      if (contrast < 3)
        out.push({
          text: el.textContent.trim(),
          className: el.className,
          background: behind(el),
          color: getComputedStyle(el).color,
          contrast: Math.round(contrast * 100) / 100,
        });
    }
  return out;
}
export function partColors(selector) {
  const lum = (css) => {
    const [r, g, b] = (css.match(/[\d.]+/gu) ?? [0, 0, 0]).slice(0, 3).map(Number);
    const c = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
  };
  const el = [...document.querySelectorAll(selector)].find((n) => n.getClientRects().length);
  if (!el) return null;
  const style = getComputedStyle(el);
  const background = lum(style.backgroundColor);
  const text = lum(style.color);
  const [hi, lo] = background > text ? [background, text] : [text, background];
  return { background, text, contrast: (hi + 0.05) / (lo + 0.05) };
}
// The ring in the top bar and its card, as the person sees them.
export function readRing() {
  const pill = document.querySelector("#account-pill");
  const ring = pill.querySelector("#ai-ring svg.ring");
  const arc = ring?.querySelector(".ring-arc");
  return {
    ringMode: pill.classList.contains("ring-mode"),
    ringClass: ring?.getAttribute("class") ?? null,
    offset: Number(arc?.getAttribute("stroke-dashoffset")),
    name: document.querySelector("#ai-pill-label").textContent,
    usage: document.querySelector("#ai-pill-usage").textContent,
    liveHidden: getComputedStyle(pill.querySelector(".live")).display === "none",
  };
}
export function openUsageCard() {
  const pop = document.querySelector("#ai-popover");
  if (pop.hidden) document.querySelector("#account-pill").click();
  return new Promise((resolve) =>
    setTimeout(
      () =>
        resolve({
          open: !pop.hidden,
          headline: pop.querySelector(".usage-headline")?.textContent ?? null,
          bars: pop.querySelectorAll(".usage-bar").length,
          tiers: pop.querySelectorAll(".usage-tier").length,
          // Each tier's call count is shown whole, inside its row (a long name is cut first).
          calls: [...pop.querySelectorAll(".usage-tier-calls")].filter((el) => {
            const box = el.getBoundingClientRect();
            const row = el.parentElement.getBoundingClientRect();
            return box.width > 0 && box.right <= row.right + 1 && /\d+ 次/u.test(el.textContent);
          }).length,
          numbers: Boolean(pop.querySelector("details.usage-numbers")),
          budget: !pop.querySelector("#ai-pop-budget").hidden,
        }),
      300,
    ),
  );
}
// The keyboard on the first review list: Enter accepts and moves on, E opens the editor, keys
// typed in a box stay in the box, Esc cancels, and the box keeps its text and caret through
// the page's refreshes. Then the red rows are answered and Ctrl+Enter confirms.
export async function reviewKeyboard() {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const review = document.querySelector("section.review");
  if (!review) return { error: "no review list" };
  const id = review.dataset.todoId;
  const list = () => document.querySelector(`section.review[data-todo-id="${id}"]`);
  const rows = () => [...list().querySelectorAll(".review-row")];
  const focused = () => list().querySelector(".review-row.focus");
  const press = (target, key, extra = {}) =>
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra }),
    );
  const out = {};
  review.scrollIntoView({ block: "start" });
  const confirm = () => list().querySelector(".review-confirm");
  // Nothing decided yet: 保存并继续 is off (no draft is accepted for the person).
  out.blockedBefore = confirm().disabled;
  rows()[0].focus();
  out.firstIsRed = rows()[0].classList.contains("red");
  press(document.activeElement, "ArrowDown");
  press(document.activeElement, "j");
  out.movedTo = rows().indexOf(focused());
  const yellow = focused().dataset.rowKey;
  out.yellowFocused = focused().classList.contains("yellow");
  press(document.activeElement, "Enter");
  out.accepted = list().querySelector(`[data-row-key="${yellow}"]`).classList.contains("decided");
  out.advanced = focused()?.dataset.rowKey !== yellow;
  const editing = focused().dataset.rowKey;
  press(document.activeElement, "e");
  const box = () =>
    list().querySelector(
      `[data-row-key="${editing}"] textarea, [data-row-key="${editing}"] input[type=text]`,
    );
  out.editorOpen = Boolean(box()) && document.activeElement === box();
  // Letters typed in the box are the person's text, never list keys.
  box().value = "abcd";
  box().dispatchEvent(new Event("input", { bubbles: true }));
  box().setSelectionRange(2, 2);
  press(box(), "j");
  press(box(), "e");
  press(box(), "Enter");
  out.keptInBox = document.activeElement === box() && focused()?.dataset.rowKey === editing;
  await wait(5000);
  out.afterRefresh = {
    focused: document.activeElement === box(),
    value: box()?.value,
    caret: [box()?.selectionStart, box()?.selectionEnd],
  };
  press(box(), "Escape");
  out.cancelled = !box() && !list().querySelector(`[data-row-key="${editing}"].decided`);
  out.stillThere = Boolean(list());
  // The two red rows: answered with their buttons.
  for (const row of rows().filter(
    (r) => r.classList.contains("red") && !r.classList.contains("decided"),
  )) {
    const choice = [...row.querySelectorAll(".review-choices button")].find((b) =>
      ["No", "是"].includes(b.childNodes[0]?.textContent),
    );
    choice?.click();
  }
  out.enabledAfter = !confirm().disabled;
  out.label = confirm().textContent;
  press(list(), "Enter", { ctrlKey: true });
  await wait(2500);
  out.goneAfterConfirm = !list();
  out.toast = document.querySelector("#toast")?.textContent ?? "";
  return out;
}
// A paused wallet: the server's status with the line reached, as the ring and the banner show it.
export async function showPausedWallet() {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const original = window.fetch;
  window.fetch = async (url, options) => {
    const response = await original(url, options);
    if (!String(url).includes("/api/ai/wallet-status")) return response;
    const status = await response.json();
    Object.assign(status.wallet, { paused: true, pauseReason: "reserve", remainingShare: 0 });
    status.wallet.weekly.usedPercent = 80;
    status.canFloorOnly = true;
    return new Response(JSON.stringify(status), {
      headers: { "content-type": "application/json" },
    });
  };
  document.querySelector("#account-pill").click();
  await wait(600);
  const banner = document.querySelector("#apply-content .wallet-banner");
  const out = {
    ringClass: document.querySelector("#ai-ring svg.ring")?.getAttribute("class"),
    usage: document.querySelector("#ai-pill-usage").textContent,
    headline: document.querySelector("#ai-popover .usage-headline")?.textContent,
    banner: banner && !banner.hidden ? banner.textContent : null,
    buttons: banner ? [...banner.querySelectorAll("button")].map((b) => b.textContent) : [],
  };
  document.querySelector("#account-pill").click();
  return out;
}
export async function resumeFromBanner() {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const banner = document.querySelector("#apply-content .wallet-banner");
  [...banner.querySelectorAll("button")]
    .find((b) => b.textContent.includes("仅用基础模型"))
    ?.click();
  await wait(600);
  return {
    bannerHidden: banner.hidden,
    usage: document.querySelector("#ai-pill-usage").textContent,
  };
}
export async function openBudgetSettings() {
  location.hash = "#/ai";
  await new Promise((resolve) => setTimeout(resolve, 800));
  const panel = document.querySelector("#apply-budget-panel");
  const floor = document.querySelector("#budget-floor");
  return {
    shown: Boolean(panel && !panel.hidden && panel.getClientRects().length),
    floorOptions: floor?.options.length ?? 0,
    floorValue: floor?.selectedOptions[0]?.textContent ?? null,
    ceilingValue:
      document.querySelector("#budget-ceiling")?.selectedOptions[0]?.textContent ?? null,
    reserve: document.querySelector("#budget-codex-plan-reserve")?.value ?? null,
  };
}

// Only the synthetic local server is reachable. Never launch the desktop entrypoint here.
if (process.versions.electron)
  run().catch(async (error) => {
    console.error(error.stack);
    (await import("electron")).app.exit(1);
  });
async function run() {
  const { app, BrowserWindow, session } = await import("electron");
  // The script ends itself: a hung step exits with a failure instead of being killed from
  // outside (nothing else may stop it).
  let stage = "start";
  const pageErrors = [];
  const watchdog = setTimeout(() => {
    console.error(
      `test-apply-ui: no result within 4 minutes (at ${stage}) ${pageErrors.join(" | ")}`,
    );
    app.exit(1);
  }, 240_000);
  const output = fileURLToPath(
    new URL("../agent-notes/model-choice/report-29-preview/", import.meta.url),
  );
  await mkdir(output, { recursive: true });
  const profile = await mkdtemp(path.join(output, "profile-"));
  app.setPath("userData", profile);
  app.setPath("sessionData", path.join(profile, "session"));
  app.on("window-all-closed", () => {});
  // The preview is measured out of sight: no window may come on the screen.
  let windowsShown = 0;
  app.on("browser-window-created", (_event, created) => {
    if (created.isVisible()) windowsShown++;
    created.on("show", () => windowsShown++);
  });
  const server = createCareerRadarServer({ applyDemo: true, localModelProvider: null });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let win;
  try {
    await app.whenReady();
    const isolated = session.fromPartition(`apply-ui-${Date.now()}`);
    isolated.webRequest.onBeforeRequest((details, callback) =>
      callback({ cancel: !details.url.startsWith(`${origin}/`) }),
    );
    win = new BrowserWindow({
      show: false,
      width: 1440,
      height: 1000,
      webPreferences: {
        session: isolated,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    const errors = [];
    win.webContents.on("console-message", (_event, details) => {
      if (details.level === "error") errors.push(details.message);
      if (details.level === "error") pageErrors.push(details.message);
    });
    await win.loadURL(`${origin}/#/apply`);
    stage = "cards";
    await win.webContents.executeJavaScript(`(${waitForApplyCards.toString()})()`);
    stage = "layout";
    const sizes = [];
    for (const width of [760, 1024, 1440]) {
      win.setContentSize(width, 1000);
      const result = await win.webContents
        .executeJavaScript(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
          resolve((${measureApplyLayout.toString()})());
        })))`);
      assertApplyLayout(result, width);
      await writeFile(
        path.join(output, `${width}.png`),
        (await win.webContents.capturePage()).toPNG(),
      );
      sizes.push(result);
    }
    // A hidden test window is never focused; emulate the focused window a person types in.
    win.webContents.debugger.attach();
    await win.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", {
      enabled: true,
    });
    const typing = await win.webContents.executeJavaScript(
      `(${typingSurvivesRefresh.toString()})()`,
    );
    win.webContents.debugger.detach();
    assert.equal(typing.error, undefined, JSON.stringify(typing));
    assert.ok(typing.focused, `typing lost focus on refresh: ${JSON.stringify(typing)}`);
    assert.deepEqual(typing.caret, [2, 2], JSON.stringify(typing));
    assert.equal(typing.value, "abcd", JSON.stringify(typing));
    // ---- The 2a parts: review lists, the usage ring and its card, the pause banner, 额度设置 ----
    const run = (fn, ...args) =>
      win.webContents.executeJavaScript(
        `new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(async () => {
          resolve(await (${fn.toString()})(...${JSON.stringify(args)}));
        })))`,
      );
    const shot = async (name, selector) => {
      // Scrolled first and painted twice, so the capture shows the part and not the old view.
      const rect = await win.webContents.executeJavaScript(`new Promise((resolve) => {
        const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(n => n.getClientRects().length);
        if (!el) return resolve(null);
        el.scrollIntoView({ block: "start" });
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => {
          const r = el.getBoundingClientRect();
          const top = Math.max(0, Math.floor(r.top) - 8);
          resolve({ x: Math.max(0, Math.floor(r.left) - 8), y: top,
            width: Math.min(innerWidth - Math.max(0, Math.floor(r.left) - 8), Math.ceil(r.width) + 16),
            height: Math.min(innerHeight - top, Math.ceil(r.height) + 16) });
        }, 450)));
      })`);
      assert.ok(rect, `${name}: ${selector} not shown`);
      await writeFile(
        path.join(output, `${name}.png`),
        (await win.webContents.capturePage(rect)).toPNG(),
      );
    };
    const parts = {};
    const ring = await run(readRing);
    assert.ok(ring.ringMode && ring.liveHidden, JSON.stringify(ring));
    assert.equal(ring.ringClass, "ring normal", JSON.stringify(ring));
    assert.ok(Math.abs(ring.offset - 16.96) < 0.05, JSON.stringify(ring));
    assert.equal(ring.name, "Codex 会员");
    assert.equal(ring.usage, "今日剩余 64%");
    for (const theme of ["light", "dark"]) {
      await win.webContents.executeJavaScript(
        `document.documentElement.dataset.theme = ${JSON.stringify(theme)}; location.hash = "#/apply";`,
      );
      // A hidden window repaints a changed scheme lazily; give it a moment before the shots.
      await new Promise((resolve) => setTimeout(resolve, 800));
      for (const width of [760, 1024, 1440]) {
        win.setContentSize(width, 1000);
        const review = await run(measureParts, ".review, .wallet-banner");
        assert.ok(review.count >= 2, `${theme} ${width}px: ${JSON.stringify(review)}`);
        assert.deepEqual(
          review.overflow,
          [],
          `${theme} ${width}px review: ${JSON.stringify(review)}`,
        );
        assert.ok(review.documentWidth <= width, JSON.stringify(review));
        await shot(`review-${theme}-${width}`, "section.review");
        const faint = await run(faintButtons, ".review, .wallet-banner");
        assert.deepEqual(
          faint,
          [],
          `${theme} ${width}px: buttons hard to read ${JSON.stringify(faint)}`,
        );
        const card = await run(openUsageCard);
        assert.ok(
          card.open && card.bars === 6 && card.tiers === 2 && card.calls === 2 && card.numbers,
          JSON.stringify(card),
        );
        assert.equal(card.headline, "今日已填 6 份，平均每份占今日额度 6%");
        const popover = await run(measureParts, "#ai-popover");
        assert.deepEqual(
          popover.overflow,
          [],
          `${theme} ${width}px card: ${JSON.stringify(popover)}`,
        );
        await shot(`ring-card-${theme}-${width}`, "#ai-popover");
        const faintCard = await run(faintButtons, "#ai-popover");
        assert.deepEqual(faintCard, [], `${theme} ${width}px card: ${JSON.stringify(faintCard)}`);
        await win.webContents.executeJavaScript(`document.querySelector("#account-pill").click()`);
        parts[`${theme}-${width}`] = { review: review.count, card: card.headline };
      }
      const colors = {
        review: await run(partColors, "section.review"),
        card: await run(partColors, ".ai-chip"),
      };
      for (const [name, c] of Object.entries(colors)) {
        assert.ok(c, `${theme}: ${name} not drawn`);
        assert.ok(c.contrast >= 4.5, `${theme} ${name} contrast ${JSON.stringify(c)}`);
        assert.ok(
          theme === "dark" ? c.background < 0.05 : c.background > 0.8,
          `${theme} ${name} ${JSON.stringify(c)}`,
        );
      }
      parts[`${theme}-colors`] = colors;
    }
    await win.webContents.executeJavaScript(`delete document.documentElement.dataset.theme`);
    win.setContentSize(1024, 1000);
    win.webContents.debugger.attach();
    await win.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", {
      enabled: true,
    });
    stage = "keyboard";
    const keyboard = await run(reviewKeyboard);
    stage = "after keyboard";
    win.webContents.debugger.detach();
    const keys = JSON.stringify(keyboard);
    assert.equal(keyboard.error, undefined, keys);
    assert.ok(keyboard.firstIsRed && keyboard.movedTo === 2 && keyboard.yellowFocused, keys);
    assert.ok(keyboard.accepted && keyboard.advanced && keyboard.editorOpen, keys);
    assert.ok(keyboard.keptInBox, keys);
    assert.deepEqual(keyboard.afterRefresh, { focused: true, value: "abcd", caret: [2, 2] }, keys);
    assert.ok(keyboard.cancelled && keyboard.blockedBefore && keyboard.stillThere, keys);
    assert.ok(keyboard.enabledAfter && keyboard.label.startsWith("保存并继续"), keys);
    assert.ok(keyboard.goneAfterConfirm && keyboard.toast.includes("已保存"), keys);
    const paused = await run(showPausedWallet);
    assert.equal(paused.ringClass, "ring paused", JSON.stringify(paused));
    assert.equal(paused.usage, "已暂停 · 已到暂停线");
    assert.match(paused.headline, /已到暂停线，\d+ 月 \d+ 日 \d\d:\d\d 重置/u);
    assert.match(paused.banner ?? "", /Codex 本周额度已用 80%，申请助手已暂停/u);
    assert.deepEqual(paused.buttons, ["调整暂停线", "仅用基础模型继续"]);
    for (const width of [760, 1440]) {
      win.setContentSize(width, 1000);
      const banner = await run(measureParts, ".wallet-banner");
      assert.ok(banner.count === 1 && !banner.overflow.length, JSON.stringify(banner));
      await shot(`pause-banner-${width}`, ".wallet-banner");
    }
    const resumed = await run(resumeFromBanner);
    assert.ok(resumed.bannerHidden, JSON.stringify(resumed));
    const budget = await run(openBudgetSettings);
    assert.ok(budget.shown && budget.floorOptions >= 4, JSON.stringify(budget));
    assert.equal(budget.floorValue, "本机 · qwen3.5:9b");
    assert.equal(budget.ceilingValue, "Codex 会员 · gpt-6.1-sol · 低");
    assert.equal(budget.reserve, "20");
    for (const width of [760, 1024, 1440]) {
      win.setContentSize(width, 1000);
      const panel = await run(measureParts, ".budget-panel");
      assert.ok(panel.count === 1 && !panel.overflow.length, JSON.stringify(panel));
      await shot(`budget-${width}`, ".budget-panel");
    }
    assert.deepEqual(errors, []);
    assert.equal(windowsShown, 0, "a window came on the screen");
    console.log(JSON.stringify({ ok: true, sizes, typing, parts, keyboard, paused, budget }));
  } finally {
    win?.destroy();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    clearTimeout(watchdog);
  }
  app.exit(0);
}
