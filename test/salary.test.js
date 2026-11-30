import test from "node:test";
import assert from "node:assert/strict";
import { topMonthlyPay, payFits } from "../src/domain/salary.js";

test("mainland pay text gives its rough top monthly pay", () => {
  for (const [text, expected] of [
    ["15-25K·13薪", 25000],
    ["22-40k·13薪", 40000],
    ["30k-60k·15薪", 60000],
    ["1.5-3万·14薪", 30000],
    ["5000-10000元·13薪", 10000],
    ["9000-13000元", 13000],
    ["8千-1.5万", 15000],
    ["1.5-2w", 20000],
    ["200-250元/天", 5500],
    ["200-250/天", 5500],
    ["350/天", 7700],
    ["150元/时", 26100],
    ["20-30万/年", 25000],
    ["年薪30万", 25000],
    ["10001-15000", 15000],
    ["RMB 20k", 20000],
    ["￥15000", 15000],
    ["１５-２５K", 25000],
  ])
    assert.equal(topMonthlyPay(text, "CN"), expected, text);
});

test("Singapore and Hong Kong pay text", () => {
  for (const [text, market, expected] of [
    ["$3,200 – $4,800 per month", "SG", 4800],
    ["$16 – $24 per hour", "SG", 4176],
    ["SGD 4,000 - 6,000 Monthly", "SG", 6000],
    ["SGD 4000–6000 Monthly", "SG", 6000],
    ["SGD 5000", "SG", 5000],
    ["$60,000 - $80,000 per year", "SG", 6667],
    ["HK$20,000 - HK$25,000 per month", "HK", 25000],
    ["$60,000 - $80,000 per year", "HK", 6667],
  ])
    assert.equal(topMonthlyPay(text, market), expected, `${market} ${text}`);
});

test("unstated, unreadable, implausible or foreign pay reads as unknown", () => {
  for (const [text, market] of [
    ["面议", "CN"],
    ["薪资面议", "CN"],
    ["10-15K 面议", "CN"],
    ["", "CN"],
    [null, "CN"],
    ["-K·薪", "CN"],
    ["\uE031\uE032-\uE035\uE036K·13薪", "CN"],
    ["1\uE032-2\uE035K", "CN"],
    ["1-2元", "CN"],
    ["1000万", "CN"],
    ["$5000", "CN"],
    ["HK$20,000 - HK$25,000 per month", "SG"],
    ["SGD 4000", "HK"],
    ["RMB 20k", "SG"],
    ["Negotiable", "SG"],
    ["15-25K", ""],
  ])
    assert.equal(topMonthlyPay(text, market), null, `${market} ${text}`);
});

test("payFits hides only pay clearly below the minimum", () => {
  const job = (salary, market = "CN") => ({ salary, market });
  const minimum = { CN: 20000 };
  assert.equal(payFits(job("1.5-2万"), minimum), true);
  assert.equal(payFits(job("20-30K"), minimum), true);
  assert.equal(payFits(job("12-16K"), minimum), true, "80% of the minimum still fits");
  assert.equal(payFits(job("1-1.5万"), minimum), false);
  assert.equal(payFits(job("8-10K"), minimum), false);
  assert.equal(payFits(job("面议"), minimum), true);
  assert.equal(payFits(job(""), minimum), true);
  assert.equal(payFits({ market: "CN" }, minimum), true);
  assert.equal(payFits(job("-K·薪"), minimum), true);
});

test("each market uses only its own minimum", () => {
  const minimums = { CN: 20000, SG: 5000 };
  assert.equal(payFits({ market: "SG", salary: "SGD 3000-3500 Monthly" }, minimums), false);
  assert.equal(payFits({ market: "SG", salary: "SGD 4000-6000 Monthly" }, minimums), true);
  assert.equal(payFits({ market: "HK", salary: "HK$8,000 per month" }, minimums), true);
  assert.equal(payFits({ market: "CN", salary: "8-10K" }, {}), true);
  assert.equal(payFits({ market: "CN", salary: "8-10K" }, undefined), true);
  assert.equal(payFits({ market: "CN", salary: "8-10K" }, { CN: 0 }), true);
});

test("a stated monthly period wins over bonus and leave words", () => {
  for (const [text, market, expected] of [
    ["$4,000 - $5,000 per month + annual bonus", "SG", 5000],
    ["$5,500 - $7,000 per month + annual bonus", "SG", 7000],
    ["HK$25,000 - 35,000 per month + annual bonus", "HK", 35000],
    ["SGD 4k-6k (Hybrid, Annual Bonus)", "SG", 6000],
    ["HK$30,000 monthly, annual leave 14 days", "HK", 30000],
    ["SGD3,000 - 4,500/Month", "SG", 4500],
    ["$3,500/mth", "SG", 3500],
    ["月薪1.5万/月", "CN", 15000],
    ["$90,000 per annum", "SG", 7500],
    ["$60,000 - $84,000 annually", "SG", 7000],
    ["$60,000 - $80,000 a year", "SG", 6667],
    ["24-36万/年", "CN", 30000],
    ["年薪36万", "CN", 30000],
  ])
    assert.equal(topMonthlyPay(text, market), expected, `${market} ${text}`);
  const minimums = { SG: 6000, HK: 30000 };
  assert.equal(
    payFits({ market: "SG", salary: "$5,500 - $7,000 per month + annual bonus" }, minimums),
    true,
  );
  assert.equal(
    payFits({ market: "HK", salary: "HK$28,000 - 32,000 + Double Pay + Annual Leave" }, minimums),
    true,
  );
});

test("pay with no upper limit reads as unknown and fits", () => {
  for (const [text, market] of [
    ["1万以上", "CN"],
    ["12K以上", "CN"],
    ["15K以上", "CN"],
    ["8K起", "CN"],
    ["月薪8000起", "CN"],
    ["底薪4000+提成", "CN"],
    ["4-6K+提成", "CN"],
    ["保底6000+提成上不封顶", "CN"],
    ["8000+", "CN"],
    ["From $4,000", "SG"],
    ["$4,000+", "SG"],
    ["$4,000 and above", "SG"],
    ["Starting at $3,000 per month", "SG"],
    ["$3,000 + commission", "SG"],
    ["HK$20,000 or above", "HK"],
  ]) {
    assert.equal(topMonthlyPay(text, market), null, `${market} ${text}`);
    assert.equal(payFits({ market, salary: text }, { [market]: 50000 }), true, text);
  }
  assert.equal(topMonthlyPay("15-25K+13薪", "CN"), 25000, "extra months are not open-ended");
});

test("a currency other than the market's reads as unknown", () => {
  for (const [text, market] of [
    ["£3,500 per month", "SG"],
    ["€3,500 per month", "SG"],
    ["EUR 3,800 per month", "SG"],
    ["GBP 3,000", "HK"],
    ["A$4,000 - A$5,500 per month", "SG"],
    ["AUD 5,000", "SG"],
    ["NT$40,000 - 50,000", "HK"],
    ["TWD 40,000", "HK"],
    ["RM 3,000 – RM 4,500 per month", "SG"],
    ["RM3,000", "SG"],
    ["MYR 4,000", "SG"],
    ["THB 30,000", "SG"],
    ["PHP 30,000", "SG"],
    ["IDR 10.000.000", "SG"],
    ["INR 50,000", "SG"],
    ["₹50,000 per month", "SG"],
    ["USD 4,000", "SG"],
    ["US$5,000 per month", "HK"],
    ["S$5,000", "HK"],
    ["$5,000", "CN"],
    ["NT$40,000", "CN"],
    ["5000欧元", "CN"],
  ]) {
    assert.equal(topMonthlyPay(text, market), null, `${market} ${text}`);
    assert.equal(payFits({ market, salary: text }, { [market]: 50000 }), true, text);
  }
  assert.equal(topMonthlyPay("RMB 20k", "CN"), 20000, "RMB is not RM");
  assert.equal(topMonthlyPay("SGD$4,000", "SG"), 4000);
});

test("a space before k, 千, 万 or w is read as the unit", () => {
  for (const [text, expected] of [
    ["15K - 25 K", 25000],
    ["15k - 25 k", 25000],
    ["8 千-1.2 万", 12000],
    ["1.5-2 w", 20000],
  ])
    assert.equal(topMonthlyPay(text, "CN"), expected, text);
  assert.equal(payFits({ market: "CN", salary: "15K - 25 K" }, { CN: 20000 }), true);
});

test("1万5 and 8千5 keep their last digit, and 萬 reads as 万", () => {
  assert.equal(topMonthlyPay("1万-1万5", "CN"), 15000);
  assert.equal(topMonthlyPay("8千-1万2", "CN"), 12000);
  assert.equal(topMonthlyPay("1万2-1万8", "CN"), 18000);
  assert.equal(topMonthlyPay("HK$ 2.5萬 - 3萬", "HK"), 30000);
  assert.equal(payFits({ market: "CN", salary: "1万-1万5" }, { CN: 15000 }), true);
});

test("a period counts only next to the amount: leave days and office days are not the pay period", () => {
  assert.equal(topMonthlyPay("$4,500 - $5,500, AL 14 days/year", "SG"), 5500);
  assert.equal(topMonthlyPay("15-25K·13薪 年假15天/年", "CN"), 25000);
  assert.equal(topMonthlyPay("$6K - $8K, hybrid 2 days a week", "SG"), 8000);
  assert.equal(topMonthlyPay("200-250/天", "CN"), 5500);
  assert.equal(topMonthlyPay("$60,000 - $80,000 per year", "SG"), 6667);
  assert.equal(topMonthlyPay("年薪30万", "CN"), 25000);
});
