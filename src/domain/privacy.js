const PATTERNS = [
  {
    type: "email",
    pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu,
  },
  {
    type: "profile_url",
    pattern:
      /\b(?:https?:\/\/)?(?:www\.)?(?:linkedin\.com\/in\/|github\.com\/)[A-Z0-9._~!$&'()*+,;=:@%/-]+/giu,
  },
  {
    type: "phone",
    pattern: /(?<!\w)(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?){2,4}\d{3,4}(?!\w)/gu,
  },
];

// A word boundary never matches next to a Chinese character, so Chinese addresses are
// found by their shape instead: a road, street or lane followed by a number and 号
// ("中山路100号"), or a numbered building ("8号楼").
const ADDRESS_LINE =
  /^(?=.*\d)(?=.*(?:\b(?:road|rd|street|st|avenue|ave|lane|ln|drive|dr|boulevard|blvd)\b|[路街道巷弄]\s*\d+(?:\s*[-－]\s*\d+)?\s*号|\d+\s*号\s*(?:楼|院|室|门)))/iu;

// Year ranges and dates look like phone numbers to the pattern above, but they are the
// evidence for how long someone studied or worked ("2021-2023", "2019.09-2023.06").
const DATE_LIKE =
  /^(?:19|20)\d{2}(?:[./]\d{1,2})?\s*[-–—~至]\s*(?:(?:19|20)\d{2}(?:[./]\d{1,2})?|\d{1,2})$|^(?:19|20)\d{2}[./-]\d{1,2}[./-]\d{1,2}$/u;

export function redactResume(text) {
  if (typeof text !== "string") {
    throw new TypeError("Resume text must be a string");
  }

  const findings = [];
  const lines = text.split(/\r?\n/u).map((line) => {
    if (ADDRESS_LINE.test(line)) {
      findings.push({ type: "address", preview: "[REDACTED ADDRESS]" });
      return "[REDACTED ADDRESS]";
    }

    let redacted = line;
    for (const { type, pattern } of PATTERNS) {
      redacted = redacted.replace(pattern, (match) => {
        if (type === "phone" && DATE_LIKE.test(match.trim())) return match;
        findings.push({ type, preview: `[REDACTED ${type.toUpperCase()}]` });
        return `[REDACTED ${type.toUpperCase()}]`;
      });
    }
    return redacted;
  });

  return { text: lines.join("\n"), findings };
}
