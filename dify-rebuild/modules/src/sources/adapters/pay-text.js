// What pay looks like on a job card, as a pattern source the page-side readers receive as an
// argument (they cannot import). It finds the text as shown; reading the amount is the parser's job.
// Digits drawn in a site's private font are private-use characters; they count as digits so the
// text is kept as shown, and the parser treats it as unreadable.
const DIGIT = "[\\d\\uE000-\\uF8FF]";
const NUMBER = `${DIGIT}(?:[\\d\\uE000-\\uF8FF,.]*${DIGIT})?`;
// Any currency is kept with the amount ("A$", "NT$", "RM", "£"), so the parser can tell a
// foreign figure from the market's own.
const CURRENCY =
  "(?:(?<![A-Z])[A-Z]{1,3}\\$|\\$|SGD|HKD|USD|RMB|CNY|MYR|RM(?!B)|AUD|EUR|GBP|THB|PHP|IDR|INR|TWD|NTD|JPY|£|€|₹|₱|฿|￥|¥)";
const RANGE = "\\s*(?:-|–|—|~|～|至|to)\\s*";
// "1万5" (15,000) keeps its last digit; "萬" is the traditional 万.
const MULTIPLIER = "\\s*(?:[千万萬](?:\\d(?![\\d.]))?|[kw](?![a-z]))";
const EN_PERIOD =
  "(?:\\s*(?:\\/|per|an?)\\s*(?:month|mth|mo|year|yr|annum|day|hour|hr|week|wk)\\b|\\s+(?:monthly|annually|yearly|daily|hourly|weekly)\\b)";
const CN_PERIOD = "\\s*\\/\\s*(?:天|日|月|年|小时|时|周)";
const CN_PREFIX = "(?:(?:年薪|月薪|日薪|时薪|底薪|保底|起薪|综合薪资)\\s*)";
const MONTHS = `(?:\\s*[·・]\\s*${NUMBER}\\s*薪)`;
// No upper limit, kept so the parser sees it: "1万以上", "8K起", "底薪4000+提成", "$4,000+".
const CN_OPEN =
  "(?:\\s*(?:及?以上|起)|\\s*\\+(?!\\s*\\d)\\s*(?:提成|绩效|奖金)?(?:\\s*上?不封顶)?|\\s*上?不封顶)";
const EN_OPEN = "(?:\\s*\\+\\s*commissions?|\\+|\\s+(?:and above|or (?:more|above)|onwards?))";
const EN_FROM = "(?:(?:from|starting(?:\\s+(?:at|from))?|at least)\\s+)";
const EN_AMOUNT = `${NUMBER}(?:${MULTIPLIER})?\\+?(?:${EN_PERIOD})?`;
const CN_RANGE = `${NUMBER}(?:${MULTIPLIER})?(?:${RANGE}${NUMBER}(?:${MULTIPLIER})?)?`;

export const PAY_TEXT_PATTERN = [
  // "$3,200 – $4,800 per month", "SGD 3,000 - 4,500 Monthly", "HK$18K/month", "From $4,000"
  `${EN_FROM}?${CURRENCY}\\s*${EN_AMOUNT}(?:${RANGE}${CURRENCY}?\\s*${EN_AMOUNT})?${EN_OPEN}?`,
  // "15-25K·13薪", "30k-60k·15薪", "1.5-3万·14薪", "8千-1.2万", "4-6K+提成"
  `${CN_PREFIX}?${NUMBER}(?:${MULTIPLIER})?${RANGE}${NUMBER}${MULTIPLIER}(?:\\s*元)?(?:${CN_PERIOD})?${MONTHS}?${CN_OPEN}?`,
  // "9000-13000元", "200-250元/天", "5000-10000元·13薪"
  `${CN_PREFIX}?${NUMBER}(?:${RANGE}${NUMBER})?\\s*[元块](?:${CN_PERIOD})?${MONTHS}?${CN_OPEN}?`,
  // "200-250/天", "1.2万/月"
  `${CN_PREFIX}?${CN_RANGE}${CN_PERIOD}${MONTHS}?${CN_OPEN}?`,
  // "1万以上", "8K起", "4000+提成"
  `${NUMBER}(?:${MULTIPLIER})?\\s*(?:及?以上|起)`,
  `${CN_RANGE}\\s*\\+\\s*提成(?:\\s*上?不封顶)?`,
  // "月薪8000", "底薪4000+提成", "保底6000+提成上不封顶"
  `${CN_PREFIX}${CN_RANGE}${CN_OPEN}?`,
  "(?:薪资|薪酬|工资)?面议",
].join("|");

export const PAY_TEXT_MAX = 60;

// The same search the page-side readers run: the first pay-looking text, line by line.
export function findPayText(text) {
  const pattern = new RegExp(PAY_TEXT_PATTERN, "iu");
  for (const line of String(text ?? "").split("\n")) {
    const found = line.match(pattern)?.[0];
    if (found) return found.replace(/\s+/gu, " ").trim().slice(0, PAY_TEXT_MAX);
  }
  return "";
}
