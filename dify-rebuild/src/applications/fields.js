import { normalizeField, questionSignature } from "../../modules/src/apply/field.js";
import { classifyQuestion, thirdPartySection } from "./rules.js";

// Executed only in the isolated window that opens a bundled, inert fixture.
export function inspectForm(answers = {}) {
  const form = document.querySelector("form[data-application-fixture]");
  if (!form) throw new Error("Missing fixture form");
  const labels = (element) =>
    [...(element.labels ?? [])]
      .map((label) => label.textContent.trim())
      .filter(Boolean)
      .join(" ");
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
    "radio",
    "checkbox",
    "select",
    "file",
  ]);
  for (const control of form.querySelectorAll("input, textarea, select")) {
    if (
      control.matches(":disabled, [readonly]") ||
      control.closest('[hidden], [aria-hidden="true"]') ||
      !control.getClientRects().length
    )
      continue;
    const type = control.tagName === "SELECT" ? "select" : control.type;
    if (
      !supported.has(type) ||
      control.multiple ||
      /password|one-time-code/iu.test(control.autocomplete)
    )
      continue;
    const group =
      type === "radio" && control.name
        ? [...form.querySelectorAll('input[type="radio"]')].filter(
            (option) => option.name === control.name && !option.disabled,
          )
        : [control];
    if (seen.has(control)) continue;
    for (const item of group) seen.add(item);
    const context = control.closest("fieldset")?.querySelector("legend")?.textContent.trim() ?? "";
    const question =
      (type === "radio" ? context || control.getAttribute("aria-label") : labels(control)) ||
      control.getAttribute("aria-label");
    if (!question) continue;
    const options =
      type === "select"
        ? [...control.options]
            .filter((option) => option.value && !option.disabled)
            .map((option) => option.text.trim())
        : type === "radio"
          ? group.map(labels).filter(Boolean)
          : [];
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
      } else if (type === "checkbox") {
        control.checked = value === "是";
        preview = control.checked ? "是" : "否";
      } else if (type === "radio") {
        for (const radio of group) radio.checked = labels(radio) === value;
        const checked = group.find((radio) => radio.checked);
        preview = checked ? labels(checked) : "";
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
      type,
      context,
      preview,
      required: group.some(
        (element) => element.required || element.getAttribute("aria-required") === "true",
      ),
      maxLength: control.maxLength >= 0 ? control.maxLength : null,
      options,
      optionsComplete: type === "select" || type === "radio",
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
