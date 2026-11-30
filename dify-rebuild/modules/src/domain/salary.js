import { moneyAmount } from "../apply/money.js";

// A rough reading on purpose: the filter only needs to keep a 10k job away from someone who
// wants 20k, so ranges give their top, extra months ("13薪") are ignored and anything unclear
// (no upper limit, another currency, an unreadable figure) counts as unstated, which fits.
const MARKET_CURRENCY = { CN: "CNY", SG: "SGD", HK: "HKD" };
// Monthly amounts outside these, in the market's own currency, are misreadings.
const PLAUSIBLE = { CN: [500, 500000], SG: [300, 100000], HK: [2000, 500000] };
const PAY_MARGIN = 0.8;

const CURRENCIES = [
  ["HKD", /HK\$|\bHKD\b|港元|港币/giu],
  ["SGD", /S\$|\bSGD\b|新元|新币|新加坡元/giu],
  ["USD", /US\$|\bUSD\b|美元|美金/giu],
  ["CNY", /\bRMB\b|\bCNY\b|人民币|[¥￥]/giu],
];
// Any other currency, checked once the ones above are taken out ("A$", "NT$", "RM 3,000").
const OTHER_CURRENCY =
  /[£€₹₱฿₩₫₽₺₪]|(?<![A-Za-z])[A-Za-z]{1,3}\$|\b(?:MYR|RM(?!B)|AUD|EUR|GBP|THB|PHP|IDR|INR|JPY|KRW|VND|TWD|NTD|CAD|NZD|CHF|AED|SAR|MOP|Rp|Rs)(?![A-Za-z])|日元|日币|欧元|英镑|澳元|澳币|台币|马币|令吉|泰铢|比索|卢比|韩元|澳门元|澳门币|加元|加币/u;
// Pay with no upper limit: its top is unknown, so it is never judged too low.
const OPEN_ENDED =
  /以上|起|提成|不封顶|\bfrom\b|\band above\b|\bor (?:more|above)\b|\bonwards?\b|\bat least\b|\bstarting\b|\bcommissions?\b|\d\s*(?:[kw千万元块])?\s*\+(?!\s*\d+\s*薪)/iu;

// A stated monthly period wins over any other period word in the text.
const MONTHLY =
  /\/\s*(?:month|mth|mo)\b|\/\s*月|月薪|月入|每月|\bper (?:month|mth)\b|\bmonthly\b|\ba month\b|\bp\.m\./iu;
// A period counts only right after an amount ("250/天", "$5,000 per month") or as a pay label
// ("日薪", "annual salary"): "14 days/year" of leave or "2 days a week" in the office is not
// the period of the pay, and never "annual bonus" or "annual leave".
const AFTER_AMOUNT = "(?<=[\\dkKwW万千元块)]\\s*)";
const period = (afterAmount, label) =>
  new RegExp(`${AFTER_AMOUNT}(?:${afterAmount})${label ? `|${label}` : ""}`, "iu");
const PERIODS = [
  [174, period("\\/\\s*小?时|\\/\\s*(?:h|hr|hour)\\b|per hour\\b|hourly\\b|an hour\\b", "时薪")],
  [22, period("\\/\\s*(?:天|日)|\\/\\s*day\\b|per day\\b|daily\\b|a day\\b", "日薪")],
  [52 / 12, period("\\/\\s*(?:周|week)|per week\\b|weekly\\b|a week\\b", "周薪")],
  [
    1 / 12,
    period(
      "\\/\\s*(?:年|yr|year)|per (?:year|annum)\\b|annually\\b|p\\.a\\.|a year\\b|yearly\\b",
      "年薪|\\bannual (?:salary|pay|package|base|income|compensation)\\b",
    ),
  ],
];

function currencyOf(text, market) {
  const found = new Set();
  let rest = text;
  for (const [code, pattern] of CURRENCIES) {
    if (rest.search(pattern) >= 0) found.add(code);
    rest = rest.replace(pattern, " ");
  }
  if (OTHER_CURRENCY.test(rest)) found.add("OTHER");
  // A bare "$" is the local dollar in Singapore and Hong Kong, but not in mainland listings.
  if (rest.includes("$")) found.add(market === "CN" ? "USD" : MARKET_CURRENCY[market]);
  return { currencies: [...found], rest: rest.replace(/\$/gu, " ") };
}

function perMonth(text) {
  if (MONTHLY.test(text)) return 1;
  return PERIODS.find(([, pattern]) => pattern.test(text))?.[0] ?? 1;
}

export function topMonthlyPay(text, market) {
  const currency = MARKET_CURRENCY[market];
  // "1万5" is 15,000 and "8千5" is 8,500; "萬" is the traditional 万.
  const raw = String(text ?? "")
    .normalize("NFKC")
    .replace(/萬/gu, "万")
    .replace(/(\d+)([万千])(\d)(?![\d.])/gu, "$1.$3$2");
  // Sites that draw digits with a private font leave private-use characters behind.
  if (!currency || !raw.trim() || /面议|negotiable/iu.test(raw) || /[-]/u.test(raw)) return null;
  if (OPEN_ENDED.test(raw)) return null;
  const { currencies, rest } = currencyOf(raw, market);
  if (currencies.some((code) => code !== currency)) return null;
  const amounts = rest
    .replace(/(\d),(?=\d{3}\b)/gu, "$1")
    .replace(/\d*\s*薪/gu, " ")
    .matchAll(/(\d+(?:\.\d+)?)(?:\s*(千|万)|\s*([kw])(?![a-z]))?/giu);
  const values = [...amounts].map(([, number, chinese, letter]) => {
    const unit = chinese ?? { k: "k", w: "万" }[letter?.toLowerCase()] ?? "";
    return moneyAmount(`${number}${unit}`);
  });
  if (!values.length) return null;
  const top = Math.round(Math.max(...values) * perMonth(raw));
  const [low, high] = PLAUSIBLE[market];
  return top >= low && top <= high ? top : null;
}

export function payFits(job, minMonthlyByMarket) {
  const minimum = Number(minMonthlyByMarket?.[job?.market]);
  if (!Number.isFinite(minimum) || minimum <= 0) return true;
  const top = topMonthlyPay(job.salary, job.market);
  return top === null || top >= minimum * PAY_MARGIN;
}
