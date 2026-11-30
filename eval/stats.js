// Statistics for the screening eval: how far two labellers agree, how wide a score's
// uncertainty is on so few cases, and whether two settings run on the same cases differ by
// more than chance. Pure functions, so the tests can check them against textbook values.

// A small seeded generator, so a bootstrap gives the same interval on every run.
export function seededRandom(seed = 1) {
  let state = (seed * 2_654_435_761) >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4_294_967_296;
  };
}

// Cohen's kappa for two labellers who each gave one category per item. `pairs` holds
// [first, second]; items either one left blank are skipped.
export function cohenKappa(pairs) {
  const present = pairs.filter(([a, b]) => a != null && b != null);
  const n = present.length;
  if (!n) return { n: 0, observed: null, expected: null, kappa: null };
  const first = new Map();
  const second = new Map();
  let agree = 0;
  for (const [a, b] of present) {
    first.set(a, (first.get(a) ?? 0) + 1);
    second.set(b, (second.get(b) ?? 0) + 1);
    if (a === b) agree += 1;
  }
  const observed = agree / n;
  let expected = 0;
  for (const [category, count] of first)
    expected += (count / n) * ((second.get(category) ?? 0) / n);
  const kappa = expected === 1 ? (observed === 1 ? 1 : 0) : (observed - expected) / (1 - expected);
  return { n, agree, observed, expected, kappa };
}

// Percentile bootstrap: resample the items with replacement and recompute the statistic.
// Resamples where the statistic is undefined (no keep cases drawn, say) are left out.
export function bootstrap(items, statistic, { iterations = 10_000, seed = 1, level = 0.95 } = {}) {
  const random = seededRandom(seed);
  const values = [];
  const sample = new Array(items.length);
  for (let round = 0; round < iterations; round += 1) {
    for (let index = 0; index < items.length; index += 1)
      sample[index] = items[Math.floor(random() * items.length)];
    const value = statistic(sample);
    if (Number.isFinite(value)) values.push(value);
  }
  values.sort((a, b) => a - b);
  const at = (share) =>
    values.length ? values[Math.min(values.length - 1, Math.floor(share * values.length))] : null;
  return {
    estimate: statistic(items),
    lower: at((1 - level) / 2),
    upper: at(1 - (1 - level) / 2),
    iterations: values.length,
  };
}

// Wilson score interval for a proportion, a closed-form check on the bootstrap.
export function wilson(successes, n, z = 1.959_963_985) {
  if (!n) return { estimate: null, lower: null, upper: null };
  const p = successes / n;
  const centre = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
  const half = (z / (1 + (z * z) / n)) * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return { estimate: p, lower: Math.max(0, centre - half), upper: Math.min(1, centre + half) };
}

function logChoose(n, k) {
  let value = 0;
  for (let index = 1; index <= k; index += 1) value += Math.log(n - k + index) - Math.log(index);
  return value;
}

// P(X <= k) for X ~ Binomial(n, 1/2).
function halfBinomialCdf(k, n) {
  let total = 0;
  for (let index = 0; index <= k; index += 1) total += Math.exp(logChoose(n, index) - n * Math.LN2);
  return Math.min(1, total);
}

// Paired sign-flip (permutation) test, two-sided: under "no difference" each item's
// difference is as likely to have either sign. Items are cases (or listing × resume pairs),
// each difference already averaged over that item's runs, so repeated runs of one case count
// once. Exact up to 20 non-zero differences, sampled beyond that.
export function signFlipTest(differences, { iterations = 200_000, seed = 1 } = {}) {
  const values = differences.filter((value) => Number.isFinite(value) && value !== 0);
  const n = values.length;
  if (!n) return { n: differences.length, nonZero: 0, mean: 0, p: 1, exact: true };
  const observed = Math.abs(values.reduce((sum, value) => sum + value, 0));
  const tolerance = 1e-9 * Math.max(1, observed);
  let extreme = 0;
  let total = 0;
  if (n <= 20) {
    for (let mask = 0; mask < 2 ** n; mask += 1) {
      let sum = 0;
      for (let index = 0; index < n; index += 1)
        sum += mask & (1 << index) ? -values[index] : values[index];
      if (Math.abs(sum) >= observed - tolerance) extreme += 1;
    }
    total = 2 ** n;
  } else {
    const random = seededRandom(seed);
    extreme = 1;
    total = 1;
    for (let round = 0; round < iterations; round += 1) {
      let sum = 0;
      for (const value of values) sum += random() < 0.5 ? -value : value;
      if (Math.abs(sum) >= observed - tolerance) extreme += 1;
      total += 1;
    }
  }
  return {
    n: differences.length,
    nonZero: n,
    mean:
      differences.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0) /
      differences.length,
    p: extreme / total,
    exact: n <= 20,
  };
}

// Holm's step-down adjustment for a family of tests. Returns the adjusted p-values in the
// order given; a test "stands" at level alpha when its adjusted p is below alpha.
export function holm(pValues) {
  const order = pValues.map((p, index) => ({ p, index })).sort((a, b) => a.p - b.p);
  const adjusted = new Array(pValues.length);
  let running = 0;
  order.forEach(({ p, index }, rank) => {
    running = Math.max(running, Math.min(1, (pValues.length - rank) * p));
    adjusted[index] = running;
  });
  return adjusted;
}

// Exact McNemar test on paired outcomes. `pairs` holds [firstRight, secondRight] for each
// case both settings judged; only the cases where exactly one was right carry information.
export function mcnemar(pairs) {
  let both = 0;
  let onlyFirst = 0;
  let onlySecond = 0;
  let neither = 0;
  for (const [first, second] of pairs) {
    if (first && second) both += 1;
    else if (first) onlyFirst += 1;
    else if (second) onlySecond += 1;
    else neither += 1;
  }
  const discordant = onlyFirst + onlySecond;
  const p = discordant
    ? Math.min(1, 2 * halfBinomialCdf(Math.min(onlyFirst, onlySecond), discordant))
    : 1;
  return { n: pairs.length, both, onlyFirst, onlySecond, neither, discordant, p };
}
