export const FIELD_TYPES = Object.freeze([
  "text",
  "textarea",
  "email",
  "tel",
  "number",
  "date",
  "month",
  "select",
  "combobox",
  "radio",
  "checkbox",
  "checkboxgroup",
  "file",
  "consent",
]);

export function normalizeQuestion(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\b(?:please|kindly)\b/gu, "")
    .replace(/^(?:请问|请填写|请提供|请选择)/u, "")
    .replace(/≥/gu, ">=")
    .replace(/≤/gu, "<=")
    .replace(/[^\p{L}\p{N}\s+#<>=.%$/€£¥-]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

// No selectors, credentials or page objects cross this boundary.
export function normalizeField(input) {
  if (
    input?.type === "password" ||
    /(?:^|\s)(?:current-password|new-password|one-time-code)(?:$|\s)/iu.test(
      input?.autocomplete ?? "",
    )
  )
    throw new TypeError("Credentials are outside the application field contract");
  if (
    !input ||
    typeof input.key !== "string" ||
    !input.key.trim() ||
    typeof input.question !== "string" ||
    !input.question.trim() ||
    !FIELD_TYPES.includes(input.type)
  )
    throw new TypeError("Invalid application field");
  if (
    input.options !== undefined &&
    (!Array.isArray(input.options) || input.options.some((option) => typeof option !== "string"))
  )
    throw new TypeError("Options must be visible strings");
  for (const name of ["repeatIndex", "maxLength"]) {
    if (input[name] != null && (!Number.isInteger(input[name]) || input[name] < 0))
      throw new TypeError(`Invalid ${name}`);
  }
  const value = input.value ?? "";
  if (
    !["string", "boolean", "number"].includes(typeof value) &&
    !(Array.isArray(value) && value.every((item) => typeof item === "string"))
  )
    throw new TypeError("Invalid field value");
  return {
    key: input.key.trim(),
    question: input.question.trim(),
    type: input.type,
    required: input.required === true,
    value: structuredClone(value),
    options: [...new Set(input.options ?? [])],
    optionsComplete: input.optionsComplete === true,
    context: String(input.context ?? ""),
    hint: String(input.hint ?? ""),
    // What the page says about the field's form and the title above it: shown to the agent and
    // checked by the hard lines, never part of a field's identity (an error message the page
    // points to can come and go).
    ...(input.help ? { help: String(input.help).slice(0, 200) } : {}),
    ...(input.heading ? { heading: String(input.heading).slice(0, 120) } : {}),
    placeholder: String(input.placeholder ?? ""),
    sectionType: input.sectionType == null ? null : String(input.sectionType),
    sectionCategory: sectionCategory(input),
    repeatIndex: input.repeatIndex ?? null,
    occurrence: input.occurrence ?? 0,
    selfOccurrence: input.selfOccurrence ?? 0,
    recordCollision: input.recordCollision === true,
    ...(input.pageIdentity ? { pageIdentity: input.pageIdentity } : {}),
    maxLength: input.maxLength ?? null,
    prefilled: input.prefilled === true,
  };
}

export function questionSignature(field) {
  return JSON.stringify([
    normalizeQuestion(field.question),
    field.type,
    sectionCategory(field),
    field.repeatIndex ?? null,
    normalizeQuestion(field.context),
    field.sectionType ?? null,
    [...new Set((field.options ?? []).map(normalizeQuestion))].sort(),
  ]);
}

export function sectionCategory(field = {}) {
  const text = `${field.sectionType ?? ""} ${field.context ?? ""}`.replace(/[_-]/gu, " ");
  for (const [category, pattern] of [
    ["emergency_contact", /emergency|紧急|緊急|contact person|联系人|聯絡人/iu],
    [
      "referee",
      /\breferees?\b|\breferences?\b(?!\s*(?:no|number|id|code|:))|referr(?:al|er)|supervisor|line manager|previous manager|推荐人|推薦人|证明人|内推人|內推人|直属上级|直屬上級|主管/iu,
    ],
    ["next_of_kin", /next of kin|近亲/iu],
    [
      "family",
      /family|parent|guardian|spouse|partner|dependant|guarantor|father|mother|亲属|親屬|家屬|家庭成员|家长|家長|父母|监护|監護|配偶/iu,
    ],
    [
      "education",
      /education|academic|qualifications?|current studies|university|institution|school|degree|course details|polytechnic|tertiary|学历|學歷|教育|学业|學業|院校/iu,
    ],
    [
      "employment",
      /employment|work history|work experience|career history|positions? held|current position|most recent job|previous employer|professional experience|employer \d|internship|工作经历|工作經歷|工作经验|实习经历|任职经历|工作履历|職業經歷/iu,
    ],
    ["availability", /availability|available|到岗|可开始/iu],
  ])
    if (pattern.test(text)) return category;
  return [
    "applicant",
    "emergency_contact",
    "referee",
    "next_of_kin",
    "family",
    "education",
    "employment",
    "availability",
  ].includes(field?.sectionCategory)
    ? field.sectionCategory
    : "applicant";
}

export const thirdPartySection = (field) =>
  ["emergency_contact", "referee", "next_of_kin", "family"].includes(sectionCategory(field)) ||
  /emergency|next[- ]of[- ]kin|\b(?:spouse|parent|guardian|referr?er|supervisor|partner)\b|line manager|紧急|緊急|家长|家長|监护|監護|配偶|内推人|推荐人|推薦人|直属上级/iu.test(
    field.question ?? "",
  );

// Explanations also depend on the section, unlike the basic todo grouping key.
export function explanationSignature(field) {
  return JSON.stringify([questionSignature(field), field.context ?? "", field.sectionType ?? null]);
}

export function resolutionSignature(field) {
  return JSON.stringify([
    explanationSignature(field),
    field.hint ?? "",
    field.placeholder ?? "",
    field.maxLength ?? null,
    field.occurrence ?? 0,
    field.selfOccurrence ?? 0,
    ...(field.pageIdentity ? [field.pageIdentity] : []),
  ]);
}
