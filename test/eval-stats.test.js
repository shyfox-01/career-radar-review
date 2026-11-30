import assert from "node:assert/strict";
import test from "node:test";

import { bootstrap, cohenKappa, holm, mcnemar, signFlipTest, wilson } from "../eval/stats.js";

const close = (actual, expected, digits = 4) =>
  assert.ok(Math.abs(actual - expected) < 10 ** -digits, `${actual} is not ${expected}`);

test("Cohen's kappa matches the textbook two-by-two example", () => {
  // 20 yes/yes, 5 yes/no, 10 no/yes, 15 no/no: observed 0.7, chance 0.5, kappa 0.4.
  const pairs = [
    ...Array(20).fill(["yes", "yes"]),
    ...Array(5).fill(["yes", "no"]),
    ...Array(10).fill(["no", "yes"]),
    ...Array(15).fill(["no", "no"]),
    ["yes", null],
  ];
  const result = cohenKappa(pairs);
  assert.equal(result.n, 50);
  close(result.observed, 0.7);
  close(result.expected, 0.5);
  close(result.kappa, 0.4);
});

test("kappa is 1 for full agreement on a single category", () => {
  assert.equal(cohenKappa([["keep", "keep"]]).kappa, 1);
});

test("the exact McNemar test counts only the discordant cases", () => {
  const pairs = [
    ...Array(30).fill([true, true]),
    [true, false],
    ...Array(9).fill([false, true]),
    ...Array(4).fill([false, false]),
  ];
  const result = mcnemar(pairs);
  assert.deepEqual(
    [result.both, result.onlyFirst, result.onlySecond, result.neither],
    [30, 1, 9, 4],
  );
  close(result.p, 22 / 1024, 9);
  assert.equal(mcnemar([[true, true]]).p, 1);
});

test("the Wilson interval matches the published value for 8 of 10", () => {
  const result = wilson(8, 10);
  close(result.lower, 0.4902, 3);
  close(result.upper, 0.9433, 3);
});

test("a seeded bootstrap gives the same interval twice and brackets the estimate", () => {
  const items = [...Array(40).fill(1), ...Array(10).fill(0)];
  const mean = (sample) => sample.reduce((sum, value) => sum + value, 0) / sample.length;
  const first = bootstrap(items, mean, { iterations: 2_000, seed: 7 });
  const second = bootstrap(items, mean, { iterations: 2_000, seed: 7 });
  assert.deepEqual(first, second);
  assert.ok(first.lower < 0.8 && first.upper > 0.8);
  assert.ok(first.lower > 0.6 && first.upper < 0.95);
});

test("Holm's adjustment matches the worked example", () => {
  // Sorted 0.005, 0.01, 0.03, 0.04 -> 0.02, 0.03, 0.06, 0.06 (kept monotone).
  const adjusted = holm([0.01, 0.04, 0.03, 0.005]);
  [0.03, 0.06, 0.06, 0.02].forEach((expected, index) => close(adjusted[index], expected, 9));
  assert.deepEqual(holm([0.9, 0.8]), [1, 1]);
  assert.deepEqual(holm([0.01, 0.2]), [0.02, 0.2]);
});

test("the sign-flip test is exact for few differences and agrees with McNemar on 0/1 data", () => {
  // Five positive differences: only all-plus and all-minus are as extreme, 2 of 32.
  close(signFlipTest([1, 1, 1, 1, 1, 0]).p, 2 / 32, 9);
  // One run per case reduces to McNemar's exact test: 1 vs 9 discordant gives 22/1024.
  close(signFlipTest([1, ...Array(9).fill(-1), ...Array(30).fill(0)]).p, 22 / 1024, 9);
  assert.equal(signFlipTest([0, 0]).p, 1);
  // Beyond 20 non-zero differences it samples; a seeded run repeats exactly.
  const many = Array.from({ length: 40 }, (_, index) => (index % 4 === 0 ? -1 : 1) / 3);
  const first = signFlipTest(many, { iterations: 5_000, seed: 3 });
  assert.equal(first.exact, false);
  assert.deepEqual(first, signFlipTest(many, { iterations: 5_000, seed: 3 }));
  assert.ok(first.p > 0 && first.p < 0.05);
});
