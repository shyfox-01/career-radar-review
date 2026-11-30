// Job status, type, market and fit names shared by the page, the Excel export and both
// importers. No imports, so the browser, the server and the test sandboxes can all load it.
// Key order matters: it is the status dropdown order, the Excel colour order and the merge rank.

export const JOB_STATUSES = Object.freeze([
  "new",
  "viewed",
  "saved",
  "applied",
  "interview",
  "offer",
  "rejected",
]);
export const JOB_STATUS_LABELS = Object.freeze({
  new: "新职位",
  viewed: "已查看",
  saved: "已收藏",
  applied: "已投递",
  interview: "面试中",
  offer: "已获 Offer",
  rejected: "未通过",
});

export const JOB_TYPES = Object.freeze(["internship", "full_time", "part_time"]);
export const JOB_TYPE_LABELS = Object.freeze({
  internship: "实习",
  full_time: "全职",
  part_time: "兼职",
});
export const UNKNOWN_TYPE_LABEL = "未标注";
export const JOB_TYPE_BY_LABEL = Object.freeze(
  Object.fromEntries(JOB_TYPES.map((type) => [JOB_TYPE_LABELS[type], type])),
);

export const MARKET_LABELS = Object.freeze({ SG: "新加坡", CN: "中国大陆", HK: "中国香港" });
// Excel sheet names are capped at 31 characters, and the importer matches these short forms.
export const MARKET_SHORT_LABELS = Object.freeze({ SG: "新加坡", CN: "大陆", HK: "香港" });

export const FIT_LABELS = Object.freeze({ strong: "强匹配", adjacent: "较匹配", broad: "可尝试" });

export const labelFor = (table, code) => (Object.hasOwn(table, code) ? table[code] : undefined);

// Every code, its label and the lowercased label all read back as the code.
export const aliasesFor = (labels, extras = {}) =>
  Object.freeze({
    ...Object.fromEntries(
      Object.entries(labels).flatMap(([code, label]) => [
        [code, code],
        [label, code],
        [label.toLocaleLowerCase("en"), code],
      ]),
    ),
    ...extras,
  });

// Own keys only, so a cell such as "constructor" never resolves to an Object built-in.
export const codeFor = (aliases, value) => {
  const raw = String(value);
  const lower = raw.toLocaleLowerCase("en");
  if (Object.hasOwn(aliases, lower)) return aliases[lower];
  return Object.hasOwn(aliases, raw) ? aliases[raw] : undefined;
};

export const JOB_STATUS_ALIASES = aliasesFor(JOB_STATUS_LABELS, { Offer: "offer" });

// CSV import: the two search types plus common English spellings.
export const CSV_EMPLOYMENT_ALIASES = Object.freeze({
  internship: "internship",
  intern: "internship",
  [JOB_TYPE_LABELS.internship]: "internship",
  full_time: "full_time",
  "full-time": "full_time",
  fulltime: "full_time",
  [JOB_TYPE_LABELS.full_time]: "full_time",
  正式: "full_time",
  正式岗: "full_time",
  // Part-time reads the same in a CSV as in our Excel file and on the jobs page.
  part_time: "part_time",
  "part-time": "part_time",
  parttime: "part_time",
  [JOB_TYPE_LABELS.part_time]: "part_time",
});

// Excel import reads type cells and sheet names. Sheet names match by substring, first entry
// wins, so this order is part of the behaviour.
export const XLSX_TYPE_ALIASES = Object.freeze({
  ...Object.fromEntries(JOB_TYPES.map((type) => [type, type])),
  unknown: "unknown",
  [JOB_TYPE_LABELS.internship]: "internship",
  正式: "full_time",
  正式岗: "full_time",
  [JOB_TYPE_LABELS.full_time]: "full_time",
  [JOB_TYPE_LABELS.part_time]: "part_time",
});
