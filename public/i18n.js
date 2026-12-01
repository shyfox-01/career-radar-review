// The interface language. The interface is written in Chinese; in English mode this file
// translates what is shown: text and a few attributes, as they appear. Only whole strings
// that match the dictionary are replaced, so job titles, company names and anything else a
// site or the user wrote stay as they are. The choice is kept on this computer.
import { EXACT, PATTERNS } from "./i18n-en.js";

const KEY = "career-radar-lang";

function stored() {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export const LANG = stored() === "en" ? "en" : "zh";
export const english = LANG === "en";

export function setLanguage(lang) {
  try {
    localStorage.setItem(KEY, lang === "en" ? "en" : "zh");
  } catch {}
  location.reload();
}

const CJK = /\p{Script=Han}/u;
const exact = new Map(Object.entries(EXACT));
// "已选 {0} 个渠道" matches "已选 5 个渠道"; each {n} takes the text in its place. The pattern
// with the most fixed text is tried first, so a longer sentence is not caught by a shorter one.
const patterns = Object.entries(PATTERNS)
  .map(([source, target]) => {
    const names = [];
    const body = source
      .split(/(\{\w+\})/u)
      .map((part) => {
        const slot = /^\{(\w+)\}$/u.exec(part);
        if (!slot) return part.replace(/[.*+?^$()|[\]\\]/gu, "\\$&");
        names.push(slot[1]);
        return "([\\s\\S]+?)";
      })
      .join("");
    return {
      regex: new RegExp("^" + body + "$", "u"),
      names,
      target,
      fixed: source.replace(/\{\w+\}/gu, "").length,
    };
  })
  .sort((left, right) => right.fixed - left.fixed);

// A value inside a sentence, such as a status or a list of names, is translated on its own
// when it is a known string.
function value(text) {
  return text.includes("、") ? text.split("、").map(value).join(", ") : tr(text);
}

export function tr(text) {
  if (!english || text == null) return text;
  const source = String(text);
  if (!CJK.test(source)) return source;
  const lead = /^\s*/u.exec(source)[0];
  const trail = /\s*$/u.exec(source)[0];
  const core = source.slice(lead.length, source.length - trail.length);
  const known = exact.get(core);
  if (known !== undefined) return lead + known + trail;
  // Pieces joined with " · ", "；" or "、" (a list of markets or job types) are translated
  // one by one, but only when every Chinese piece is known, so a job title that happens to
  // contain a UI word is left alone. This comes before the patterns, whose slots would
  // otherwise swallow the other pieces.
  for (const [separator, joiner] of [
    ["；", "; "],
    [" · ", " · "],
    ["、", ", "],
    // The search status box puts its lines one after another with a wide space; in English
    // each goes on its own line.
    ["　", "\n"],
  ]) {
    if (!core.includes(separator)) continue;
    const parts = core.split(separator);
    const translated = parts.map((part) => tr(part));
    if (translated.every((part, index) => part !== parts[index] || !CJK.test(part)))
      return lead + translated.join(joiner) + trail;
  }
  for (const { regex, names, target } of patterns) {
    const match = regex.exec(core);
    if (!match) continue;
    const values = Object.fromEntries(names.map((name, index) => [name, match[index + 1]]));
    return (
      lead +
      target.replace(/\{(\w+)\}/gu, (whole, name) =>
        name in values ? value(values[name]) : whole,
      ) +
      trail
    );
  }
  // A known label followed by a count, such as "城市不符 3".
  const counted = /^(.+?) ([\d,.]+%?)$/u.exec(core);
  if (counted && exact.has(counted[1]))
    return lead + exact.get(counted[1]) + " " + counted[2] + trail;
  return source;
}

// Text the user or a site wrote is never touched: a text box's own text, scripts, and
// anything marked data-no-translate. A text box's hint (placeholder) is translated.
const SKIP = new Set(["TEXTAREA", "SCRIPT", "STYLE"]);
const untouched = (element) =>
  !element || element.closest?.("[data-no-translate], [contenteditable='true']");
const skipped = (element) => untouched(element) || SKIP.has(element.tagName);
const ATTRIBUTES = ["placeholder", "title", "aria-label", "label"];

function translateText(node) {
  if (skipped(node.parentElement)) return;
  const next = tr(node.nodeValue);
  if (next !== node.nodeValue) node.nodeValue = next;
}

function translateAttributes(element) {
  if (untouched(element)) return;
  for (const name of ATTRIBUTES) {
    const current = element.getAttribute?.(name);
    if (current && CJK.test(current)) {
      const next = tr(current);
      if (next !== current) element.setAttribute(name, next);
    }
  }
  if (element.tagName === "INPUT" && ["button", "submit"].includes(element.type)) {
    const next = tr(element.value);
    if (next !== element.value) element.value = next;
  }
}

function translateTree(root) {
  if (root.nodeType === Node.TEXT_NODE) return translateText(root);
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  translateAttributes(root);
  if (skipped(root)) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) translateText(node);
    else translateAttributes(node);
  }
}

// The English or Chinese half of a server message written "English / 中文".
export function pickHalf(text, chineseHalf) {
  const value = String(text ?? "");
  if (!english) return chineseHalf(value);
  let index = value.indexOf(" / ");
  while (index >= 0 && !CJK.test(value.slice(index + 3, index + 40)))
    index = value.indexOf(" / ", index + 3);
  return index >= 0 ? value.slice(0, index) : tr(value);
}

// The "中文 | English" switch in the top bar.
export function languageSwitch() {
  const box = document.createElement("div");
  box.className = "lang-switch";
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", "Language / 语言");
  box.dataset.noTranslate = "";
  for (const [lang, label] of [
    ["zh", "中文"],
    ["en", "English"],
  ]) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.setAttribute("aria-pressed", String(LANG === lang));
    if (LANG !== lang) button.addEventListener("click", () => setLanguage(lang));
    box.append(button);
  }
  return box;
}

if (english) {
  document.documentElement.lang = "en";
  translateTree(document.body);
  if (document.title) document.title = tr(document.title);
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "characterData") translateText(record.target);
      else if (record.type === "attributes") translateAttributes(record.target);
      else for (const node of record.addedNodes) translateTree(node);
    }
  }).observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...ATTRIBUTES, "value"],
  });
}

// The switch sits in the top bar, before the AI status.
document.querySelector?.(".topbar-ai")?.before(languageSwitch());
// Confirmation dialogs are written in Chinese too.
if (english && globalThis.window?.confirm) {
  const ask = window.confirm.bind(window);
  window.confirm = (message) => ask(tr(message));
}
