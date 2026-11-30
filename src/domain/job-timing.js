const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const mon =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const monthOf = (text) => months.indexOf(text.slice(0, 3)) + 1;
const range = "(?:[-–—]|to|till|until)";
const monthRange = new RegExp(
  String.raw`\b(${mon})\s*${range}\s*(${mon})\s*(?:\d{1,2}(?:st|nd|rd|th)?(?:\s*,\s*|\s+)(?=20\d{2}))?['’]?\s*(20\d{2}|\d{2})(?!\d)(?!\s*,?\s*20\d{2})`,
  "gu",
);
const monthYear = new RegExp(
  String.raw`\b(${mon})\s+(?:\d{1,2}(?:st|nd|rd|th)?\s*,?\s+)?(20\d{2})(?!\d)|\b(${mon})\s*['’]\s*(\d{2})(?!\d)`,
  "gu",
);
const postingDate = new RegExp(
  String.raw`\b(\d{1,2})\s+(${mon})(?:\s+(\d{4}))?\b|\b(${mon})\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s+(\d{4}))?\b`,
  "u",
);

export function statedStart(value) {
  const text = String(value?.title ?? value ?? "")
    .normalize("NFKC")
    .toLowerCase();
  const found = [];
  const add = (year, month = null) => {
    year = Number(year);
    if (year < 100) year += 2000;
    if (year >= 2020 && year <= 2039 && (month === null || (month >= 1 && month <= 12)))
      found.push({ year, month, yearOnly: month === null });
  };
  // A shared year belongs to the end of a range crossing New Year.
  let remaining = text.replace(monthRange, (match, first, last, year) => {
    const start = monthOf(first),
      end = monthOf(last);
    const fullYear = Number(year) + (year.length === 2 ? 2000 : 0);
    add(fullYear - Number(start > end), start);
    return " ".repeat(match.length);
  });
  // Bare two-digit numbers are days, unless an apostrophe explicitly marks a year.
  for (const m of remaining.matchAll(monthYear)) add(m[2] ?? m[4], monthOf(m[1] ?? m[3]));
  for (const m of text.matchAll(/(?<!\d)(20\d{2})年\s*(\d{1,2})月/gu)) add(m[1], Number(m[2]));
  for (const m of text.matchAll(/\b(?:yr\s*)?(20\d{2})\s*q([1-4])\b|\bq([1-4])\s*(20\d{2})\b/gu))
    add(m[1] ?? m[4], (Number(m[2] ?? m[3]) - 1) * 3 + 1);
  for (const m of text.matchAll(
    /\b(spring|summer|autumn|fall|winter)\s*(20\d{2})\b|\b(20\d{2})\s*(spring|summer|autumn|fall|winter)\b/gu,
  ))
    add(m[2] ?? m[3], { spring: 3, summer: 6, autumn: 9, fall: 9, winter: 12 }[m[1] ?? m[4]]);
  const explicitYears = new Set(found.map(({ year }) => year));
  remaining = remaining.replace(
    /\b(20\d{2})\s*[-–—]\s*(20\d{2})\s*(?:graduate\s+)?(?:start|intake|cohort)\b/gu,
    (match, first) => {
      if (!explicitYears.has(Number(first))) add(first);
      return " ".repeat(match.length);
    },
  );
  for (const m of remaining.matchAll(
    /\b(20\d{2})\s*(?:start|intake|cohort)\b|\b(?:start|intake|cohort)\s*(20\d{2})\b/gu,
  )) {
    const year = Number(m[1] ?? m[2]);
    if (!explicitYears.has(year)) add(year);
  }
  return found.sort((a, b) => a.year - b.year || (a.month ?? 1) - (b.month ?? 1))[0] ?? null;
}

function absolutePostingDate(text, now, local = false) {
  const iso = text.match(/\b\d{4}-\d{2}-\d{2}(?:t[\d:.]+(?:z|[+-]\d{2}:?\d{2})?)?/u);
  if (iso) return Date.parse(local && iso[0].length === 10 ? `${iso[0]}T00:00:00` : iso[0]);
  const chinese = text.match(/(?:(\d{4})年\s*)?(\d{1,2})月\s*(\d{1,2})日/u);
  const english = text.match(postingDate);
  if (!chinese && !english) return NaN;
  const yearText = chinese ? chinese[1] : (english[3] ?? english[6]);
  const month = chinese ? Number(chinese[2]) : monthOf(english[2] ?? english[4]);
  const day = Number(chinese ? chinese[3] : (english[1] ?? english[5]));
  let year = Number(
    yearText ?? (local ? new Date(now).getFullYear() : new Date(now).getUTCFullYear()),
  );
  const timestamp = (year) =>
    local ? new Date(year, month - 1, day).getTime() : Date.UTC(year, month - 1, day);
  let time = timestamp(year);
  if (!yearText && time > now) time = timestamp(--year);
  const date = new Date(time);
  if (local)
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
      ? time
      : NaN;
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? time
    : NaN;
}

export const localCalendarDate = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

export function postedCalendarDate(job, now = new Date()) {
  const at = String(job.postedAt ?? "");
  const explicit = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(at) ? `${at}T00:00:00` : at);
  if (Number.isFinite(explicit)) return localCalendarDate(new Date(explicit));
  const observed = Date.parse(job.postedTextAt ?? job.lastSeenAt);
  const anchor = Number.isFinite(observed) ? new Date(observed) : new Date(now);
  const text = String(job.postedText ?? "")
    .normalize("NFKC")
    .toLowerCase();
  if (/\b(?:closing|expires?)\b|截止/u.test(text)) return "";
  const absolute = absolutePostingDate(text, anchor.getTime(), true);
  if (Number.isFinite(absolute)) return localCalendarDate(new Date(absolute));
  // Relative labels describe the day they were observed, even across midnight or DST.
  const age = postedAgeDays(job, anchor);
  if (age === null) return "";
  anchor.setDate(anchor.getDate() - age);
  return localCalendarDate(anchor);
}

export function postedAgeDays(job, now = new Date()) {
  job ??= {};
  const nowTime = new Date(now).getTime();
  if (!Number.isFinite(nowTime)) return null;
  const since = (time) => Math.max(0, Math.floor((nowTime - time) / 86400000));
  const postedAt = Date.parse(job.postedAt);
  if (Number.isFinite(postedAt)) return since(postedAt);
  const text = String(job.postedText ?? "")
    .normalize("NFKC")
    .toLowerCase();
  if (/\b(?:closing|expires?)\b|截止/u.test(text)) return null;
  const observedAt = Date.parse(job.postedTextAt ?? job.lastSeenAt);
  const absolute = absolutePostingDate(text, Number.isFinite(observedAt) ? observedAt : nowTime);
  if (Number.isFinite(absolute)) return since(absolute);
  let age = null;
  if (/\b(?:today|just now|yesterday)\b|今天|刚刚|昨天/u.test(text))
    age = /yesterday|昨天/u.test(text) ? 1 : 0;
  const match = text.match(
    /(?<![\p{L}\d])(\d+|an?)\+?\s*(minutes?\b|mins?\b|hours?\b|hrs?\b|days?\b|weeks?\b|months?\b|years?\b|[dwh]\b|分钟|小时|天|日|周|星期|个月(?=前)|月(?=前)|年)/u,
  );
  if (match) {
    const unit = match[2];
    age =
      (/^an?$/u.test(match[1]) ? 1 : Number(match[1])) *
      (/^(?:week|w$|周|星期)/u.test(unit)
        ? 7
        : /^(?:month|个月|月)/u.test(unit)
          ? 30
          : /^(?:year|年)/u.test(unit)
            ? 365
            : /^(?:day|d$|天|日)/u.test(unit)
              ? 1
              : 0);
  }
  if (age === null) return null;
  return age + (Number.isFinite(observedAt) ? since(observedAt) : 0);
}
