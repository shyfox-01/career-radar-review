// Scores one run of the screening against the answer key. A listing the model never
// judged (its batch failed) is an error, not a "drop": counting it as a drop would make a
// broken connection look like a strict one.
const ratio = (part, whole) => (whole ? part / whole : null);

export function scoreRun(cases, verdicts, { filter = () => true } = {}) {
  const counts = {
    cases: 0,
    unlabeled: 0,
    errors: 0,
    keep: 0,
    drop: 0,
    either: 0,
    keptRight: 0,
    missed: 0,
    droppedRight: 0,
    keptWrong: 0,
    eitherJudged: 0,
    eitherKept: 0,
    kept: 0,
  };
  for (const item of cases) {
    if (!filter(item)) continue;
    counts.cases += 1;
    if (!item.label) {
      counts.unlabeled += 1;
      continue;
    }
    counts[item.label] += 1;
    const verdict = verdicts.get(item.id);
    if (!verdict) {
      counts.errors += 1;
      continue;
    }
    if (verdict.keep) counts.kept += 1;
    if (item.label === "keep") counts[verdict.keep ? "keptRight" : "missed"] += 1;
    else if (item.label === "drop") counts[verdict.keep ? "keptWrong" : "droppedRight"] += 1;
    else {
      counts.eitherJudged += 1;
      if (verdict.keep) counts.eitherKept += 1;
    }
  }
  return {
    ...counts,
    // Of the listings the candidate should see, the share that was kept.
    recall: ratio(counts.keptRight, counts.keptRight + counts.missed),
    // Of the listings that should be left out, the share that was.
    specificity: ratio(counts.droppedRight, counts.droppedRight + counts.keptWrong),
    // Of what was kept and has a clear answer, the share that belonged.
    precision: ratio(counts.keptRight, counts.keptRight + counts.keptWrong),
    eitherKeptRate: ratio(counts.eitherKept, counts.eitherJudged),
  };
}

// The answer a fixed policy would score, as a floor to compare a model against.
export function scorePolicy(cases, keep, options) {
  const verdicts = new Map(cases.map((item) => [item.id, { keep: keep(item) }]));
  return scoreRun(cases, verdicts, options);
}

// Mean and range of one metric over repeated runs; differences inside the range are noise.
export function spread(values) {
  const present = values.filter((value) => Number.isFinite(value));
  if (!present.length) return { mean: null, min: null, max: null, runs: 0 };
  return {
    mean: present.reduce((sum, value) => sum + value, 0) / present.length,
    min: Math.min(...present),
    max: Math.max(...present),
    runs: present.length,
  };
}

// Cases a variant got wrong in most of its runs, with how often.
export function steadyMistakes(cases, runs) {
  const mistakes = [];
  for (const item of cases) {
    if (item.label !== "keep" && item.label !== "drop") continue;
    const judged = runs.map((verdicts) => verdicts.get(item.id)).filter(Boolean);
    const wrong = judged.filter((verdict) => verdict.keep !== (item.label === "keep")).length;
    if (judged.length && wrong * 2 > judged.length)
      mistakes.push({ id: item.id, label: item.label, wrong, runs: judged.length });
  }
  return mistakes;
}
