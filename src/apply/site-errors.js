// What a site said after "Next", in one plain Chinese line, with the fix the program can
// propose for the field it names (a date in the form the site asks for, digits only, a number
// of digits). Rules only: a message they do not know keeps the site's own words, so the
// person still sees what to change. Nothing here writes to the page.
import { normalizeQuestion } from "./field.js";
import { foldSpaces as fold } from "../../public/text-fold.js";

// The field an error names: its question at the start of the message or inside it. The
// longest question wins, so "Mobile number" beats "Number".
export function fieldForError(text, fields = []) {
  const message = normalizeQuestion(text);
  if (!message) return null;
  const named = fields
    .filter((f) => f.type !== "file" && f.question)
    .map((f) => ({ field: f, q: normalizeQuestion(f.question) }))
    .filter(({ q }) => q && q.length >= 3 && message.includes(q))
    .sort((a, b) => b.q.length - a.q.length);
  return named[0]?.field ?? null;
}

// A written date in its parts, from the forms the program writes (2003-02-17, 2003/02/17)
// or the site's own (17/02/2003).
function dateParts(value) {
  const text = String(value ?? "").trim();
  let m = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/u);
  if (m) return { y: m[1], m: m[2].padStart(2, "0"), d: m[3].padStart(2, "0") };
  m = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/u);
  if (m) return { y: m[3], m: m[2].padStart(2, "0"), d: m[1].padStart(2, "0") };
  return null;
}

const FORMATS = [
  {
    rx: /\bdd\s*\/\s*mm\s*\/\s*yyyy\b/iu,
    zh: "日期要写成 日/月/年",
    make: (p) => `${p.d}/${p.m}/${p.y}`,
  },
  {
    rx: /\bmm\s*\/\s*dd\s*\/\s*yyyy\b/iu,
    zh: "日期要写成 月/日/年",
    make: (p) => `${p.m}/${p.d}/${p.y}`,
  },
  {
    rx: /\byyyy\s*-\s*mm\s*-\s*dd\b/iu,
    zh: "日期要写成 年-月-日",
    make: (p) => `${p.y}-${p.m}-${p.d}`,
  },
  {
    rx: /\bdd\s*-\s*mm\s*-\s*yyyy\b/iu,
    zh: "日期要写成 日-月-年",
    make: (p) => `${p.d}-${p.m}-${p.y}`,
  },
];

// { zh, fix }: zh is one short line; fix is the value the program proposes, or null.
export function explainSiteError(text, field = null, written = null) {
  const message = fold(text);
  for (const format of FORMATS)
    if (format.rx.test(message)) {
      const parts = dateParts(written);
      return { zh: format.zh, fix: parts ? format.make(parts) : null };
    }
  const digits = message.match(
    /(?:\b(at least|minimum(?: of)?|min\.?|at most|maximum(?: of)?|max\.?|up to|no more than)\s+)?\b(\d{1,2})[- ]?digits?\b|(至少|最少|最多|不超过)?\s*(\d{1,2})\s*位数字/iu,
  );
  if (digits) {
    const bound = String(digits[1] ?? digits[3] ?? "").toLowerCase();
    const n = Number(digits[2] ?? digits[4]);
    const kind = /least|min|至少|最少/u.test(bound)
      ? "min"
      : /most|max|up to|no more|最多|不超过/u.test(bound)
        ? "max"
        : "exact";
    // Only the number itself, never a different one: all its digits, or the digits after its
    // country code (+65 9000 0001 → 90000001). Cutting digits off the front of a longer
    // number would make another number.
    const raw = String(written ?? "").trim();
    // A minimum keeps the whole number (its country code too); an exact or maximum length
    // tries the local part first.
    const forms = [raw.replace(/\D/gu, "")];
    const coded = raw.match(/^\+\d{1,4}[\s-]+(\d[\d\s-]*)$/u);
    if (coded) forms[kind === "min" ? "push" : "unshift"](coded[1].replace(/\D/gu, ""));
    const fits = (d) =>
      d.length > 0 &&
      (kind === "exact" ? d.length === n : kind === "min" ? d.length >= n : d.length <= n);
    const fix = forms.find(fits) ?? null;
    return {
      zh:
        kind === "min"
          ? `至少写 ${n} 位数字`
          : kind === "max"
            ? `最多写 ${n} 位数字`
            : `要写 ${n} 位数字`,
      fix: fix === raw ? null : fix,
    };
  }
  if (
    /\b(?:numbers?|digits?) only\b|\bonly (?:numbers?|digits?|numeric(?: values?)?)\b|\bmust be (?:a )?(?:valid )?(?:number|numeric)\b|\bnot a (?:valid )?number\b|\bnumeric\b|只能(?:填|输入)?数字/iu.test(
      message,
    )
  ) {
    const only = String(written ?? "").replace(/\D/gu, "");
    return { zh: "只能写数字", fix: only || null };
  }
  if (
    /\be-?mail\b.*\b(?:valid|invalid|format)\b|\b(?:valid|invalid)\b.*\be-?mail\b/iu.test(message)
  )
    return { zh: "邮箱格式不对", fix: null };
  if (
    /\b(?:required|mandatory|cannot be (?:blank|empty)|must not be (?:blank|empty)|please (?:fill|complete|select|choose|enter))\b|必填|不能为空|请填写|请选择/iu.test(
      message,
    )
  )
    return { zh: "这一栏必填", fix: null };
  if (/\btoo long\b|\bmaximum\b|\bat most\b|超过/iu.test(message))
    return { zh: "内容太长", fix: null };
  // Not a message the rules know: the site's own words, so the person knows what to change.
  return { zh: `网站提示：${message.slice(0, 160)}`, fix: null };
}

// The field a validation row is about, with its line and fix, for each error on the page.
// Errors that name no field become one row of their own.
export function validationItems(errors = [], fields = [], writtenFor = () => null) {
  const out = [];
  for (const error of errors) {
    const field = fieldForError(error, fields);
    const written = field ? writtenFor(field) : null;
    const { zh, fix } = explainSiteError(error, field, written);
    if (field && out.some((o) => o.fieldKey === field.key)) continue;
    out.push({
      field,
      note: zh,
      fix: fix != null && fix !== written ? fix : null,
      written: written ?? undefined,
      error: fold(error).slice(0, 200),
    });
  }
  return out;
}
