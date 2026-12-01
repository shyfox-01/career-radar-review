import { normalizeField, questionSignature } from "../../modules/src/apply/field.js";
import { classifyQuestion, thirdPartySection } from "./rules.js";

// Marks where the application questions are: the native form with the most live controls,
// or, on pages that build the form without a <form> element, the main content or the body.
// A lone search box is not an application, so a root needs at least two live controls.
// Executed in the page.
export function markApplicationRoot() {
  const active = (root) =>
    [...root.querySelectorAll("input, textarea, select")].filter(
      (control) =>
        control.type !== "hidden" &&
        !control.matches(":disabled, [readonly]") &&
        (control.getClientRects().length || control.type === "file"),
    );
  for (const marked of document.querySelectorAll("[data-application-fixture]"))
    marked.removeAttribute("data-application-fixture");
  const forms = [...document.forms].filter((form) => form.getClientRects().length);
  forms.sort((left, right) => active(right).length - active(left).length);
  const root = [forms[0], document.querySelector("main, [role='main']"), document.body].find(
    (candidate) => candidate && active(candidate).length >= 2,
  );
  if (!root) return false;
  root.setAttribute("data-application-fixture", "");
  return true;
}

// Executed only in the isolated window that opens a bundled, inert fixture or a saved page.
// The root is the marked form, or the marked container on pages without a native form.
export function inspectForm(answers = {}) {
  const form = document.querySelector("[data-application-fixture]");
  if (!form) throw new Error("Missing fixture form");
  const shown = (element) =>
    Boolean(element) &&
    !element.closest('[hidden], [aria-hidden="true"]') &&
    element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility !== "hidden";
  const controlSelector = "input, textarea, select, button, option, [role='listbox']";
  const marker = /^[\s*✱＊:：]+|[\s*✱＊:：]+$|\((?:required|optional)\)|（必填）|必填$/giu;
  // Visible text only, without the text of controls, buttons or status messages inside it.
  const visibleText = (element, skip = new Set()) => {
    if (!element) return "";
    const parts = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (
        !parent ||
        parent.closest(controlSelector) ||
        parent.closest("[role='status'], [aria-live], script, style, noscript") ||
        [...skip].some((item) => item.contains(parent)) ||
        !shown(parent)
      )
        continue;
      parts.push(node.textContent);
    }
    return parts.join(" ").replace(/\s+/gu, " ").replace(marker, "").trim();
  };
  // The question inside a field's box: the box's text split into visual blocks, without
  // action words and help text; a block that asks a question wins, else the first block.
  const help =
    /^(?:attach|upload|browse|choose (?:a )?file|select (?:a )?file|add file|enter manually|drop files? here|or|accepted file types?:.*|max(?:imum)? (?:file )?size.*|上传|选择文件)$/iu;
  const boxQuestion = (box, skip) => {
    if (!box) return "";
    const blocks = new Map();
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (
        !parent ||
        !node.textContent.trim() ||
        parent.closest(controlSelector) ||
        parent.closest("[role='status'], [aria-live], script, style, noscript") ||
        [...skip].some((item) => item.contains(parent)) ||
        !shown(parent)
      )
        continue;
      let block = parent;
      while (block !== box && /^inline/u.test(getComputedStyle(block).display))
        block = block.parentElement;
      blocks.set(block, `${blocks.get(block) ?? ""} ${node.textContent}`);
    }
    const texts = [...blocks.values()]
      .map((text) => text.replace(/\s+/gu, " ").replace(marker, "").trim())
      .filter((text) => text && !help.test(text));
    return texts.find((text) => /[?？]$/u.test(text)) ?? texts[0] ?? "";
  };
  // A label or aria-labelledby target names its field even when it is visually hidden.
  const nameText = (element) => {
    if (!element) return "";
    const shownText = visibleText(element);
    if (shownText) return shownText;
    const copy = element.cloneNode(true);
    for (const inner of copy.querySelectorAll(controlSelector)) inner.remove();
    return copy.textContent.replace(/\s+/gu, " ").replace(marker, "").trim();
  };
  const generic =
    /^(?:attach|upload|browse|choose (?:a )?file|select (?:a )?file|add file|enter manually|上传|选择文件)$/iu;
  const seen = new Set();
  const fields = [];
  const supported = new Set([
    "text",
    "textarea",
    "email",
    "tel",
    "number",
    "date",
    "month",
    "url",
    "radio",
    "checkbox",
    "select",
    "file",
    "combobox",
  ]);
  // Button-style dropdowns (Workday and similar) stand in for a <select>.
  const controls = [
    ...form.querySelectorAll(
      "input, textarea, select, button[aria-haspopup='listbox'], [role='combobox']:not(input)",
    ),
  ];
  const groupOf = (control) => {
    if (!["radio", "checkbox"].includes(control.type) || !control.name) return [control];
    const same = controls.filter(
      (option) => option.type === control.type && option.name === control.name && !option.disabled,
    );
    return control.type === "checkbox" && same.length < 2 ? [control] : same;
  };
  // The nearest ancestor that holds this question and no other one.
  const wrapper = (group) => {
    let best = null;
    let node = group[0].parentElement;
    for (let depth = 0; node && node !== form.parentElement && depth < 6; depth += 1) {
      const inside = controls.filter(
        (control) =>
          node.contains(control) && !group.includes(control) && control.type !== "hidden",
      );
      if (inside.some((control) => shown(control) || control.type === "file")) break;
      best = node;
      node = node.parentElement;
    }
    return best;
  };
  const labelText = (element) =>
    [...(element.labels ?? [])]
      .map((label) => nameText(label))
      .filter(Boolean)
      .join(" ");
  for (const control of controls) {
    if (seen.has(control) || control.matches(":disabled, [readonly]") || control.type === "hidden")
      continue;
    // A styled file picker hides its input behind a button; its field box is still on screen.
    const nearShown = (element, levels) => {
      for (let node = element.parentElement, depth = 0; node && depth < levels; depth += 1) {
        if (shown(node)) return true;
        node = node.parentElement;
      }
      return false;
    };
    const visible = shown(control) || (control.type === "file" && nearShown(control, 3));
    if (!visible) continue;
    const role = control.getAttribute("role");
    const type =
      control.tagName === "SELECT"
        ? "select"
        : control.tagName === "TEXTAREA"
          ? "textarea"
          : role === "combobox" ||
              control.getAttribute("aria-autocomplete") === "list" ||
              control.getAttribute("aria-haspopup") === "listbox"
            ? "combobox"
            : control.type;
    if (
      !supported.has(type) ||
      (control.tagName === "SELECT" && control.multiple) ||
      /password|one-time-code/iu.test(control.autocomplete)
    )
      continue;
    const group = groupOf(control);
    for (const item of group) seen.add(item);
    const grouped = group.length > 1 || type === "radio";
    const legend = control.closest("fieldset")?.querySelector("legend");
    const box = wrapper(group);
    const optionLabels = grouped ? group.flatMap((item) => [...(item.labels ?? [])]) : [];
    const byIds = (control.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/u)
      .map((id) => document.getElementById(id))
      .filter(Boolean)
      .map((element) => nameText(element))
      .join(" ");
    const candidates = [
      grouped ? nameText(legend) : labelText(control),
      byIds,
      control.getAttribute("aria-label") ?? "",
      grouped ? "" : visibleText(legend),
      boxQuestion(box, new Set(optionLabels)),
      control.getAttribute("placeholder") ?? "",
      control.getAttribute("title") ?? "",
    ].map((text) => text.replace(/\s+/gu, " ").replace(marker, "").trim());
    const question = candidates.find((text) => text && !generic.test(text)) ?? "";
    if (!question) continue;
    const context = visibleText(legend);
    const options =
      type === "select"
        ? [...control.options]
            .filter((option) => option.value && !option.disabled)
            .map((option) => option.text.trim())
        : grouped
          ? group.map((item) => labelText(item) || item.value).filter(Boolean)
          : [];
    const fieldType = type === "url" ? "text" : type;
    const key = `f${fields.length + 1}`;
    const answer = answers[key];
    let preview = null;
    if (answer?.mode === "skip") {
      preview = "";
    } else if (answer) {
      const value = answer.value;
      if (type === "file") {
        control.dataset.simulatedAttachment = value;
        preview = control.dataset.simulatedAttachment;
      } else if (type === "checkbox" && !grouped) {
        control.checked = value === "是";
        preview = control.checked ? "是" : "否";
      } else if (grouped) {
        const picked = Array.isArray(value) ? value : [value];
        for (const item of group) item.checked = picked.includes(labelText(item) || item.value);
        const checked = group.find((item) => item.checked);
        preview = checked ? labelText(checked) || checked.value : "";
      } else if (type === "select") {
        const option = [...control.options].find(
          (item) => item.text.trim() === value && item.value && !item.disabled,
        );
        if (option) control.selectedIndex = option.index;
        preview = control.selectedOptions[0]?.text.trim() ?? "";
      } else {
        control.value = value;
        preview = control.value;
      }
    }
    fields.push({
      key,
      question,
      type: grouped && type === "checkbox" ? "checkboxgroup" : fieldType,
      context,
      preview,
      required: group.some(
        (element) =>
          element.required ||
          element.getAttribute("aria-required") === "true" ||
          /[*✱＊]/u.test((box ?? element.labels?.[0])?.textContent ?? ""),
      ),
      maxLength: control.maxLength >= 0 ? control.maxLength : null,
      options,
      optionsComplete: type === "select" || grouped,
      min: control.min || "",
      max: control.max || "",
    });
  }
  return fields;
}

export function recognizedFields(snapshot) {
  if (!Array.isArray(snapshot) || !snapshot.length || snapshot.length > 80)
    throw new Error("无法识别模拟表单。");
  const keys = new Set();
  return snapshot.map((raw) => {
    const field = normalizeField(raw);
    if (!/^f\d+$/u.test(field.key) || keys.has(field.key))
      throw new Error("模拟表单字段编号重复。");
    keys.add(field.key);
    return {
      ...field,
      min: raw.min ?? "",
      max: raw.max ?? "",
      kind: classifyQuestion(field),
      thirdParty: thirdPartySection(field),
      signature: questionSignature(field),
    };
  });
}

export function matchingReadback(application, snapshot) {
  const fresh = recognizedFields(snapshot);
  if (fresh.length !== application.fields.length) return false;
  return fresh.every((field, index) => {
    const original = application.fields[index];
    const answer = application.answers[field.key];
    const value = answer?.mode === "skip" ? "" : answer?.value;
    return (
      field.key === original.key &&
      field.signature === original.signature &&
      field.required === original.required &&
      field.maxLength === original.maxLength &&
      field.min === original.min &&
      field.max === original.max &&
      JSON.stringify(field.options) === JSON.stringify(original.options) &&
      typeof value === "string" &&
      snapshot[index].preview === value
    );
  });
}
