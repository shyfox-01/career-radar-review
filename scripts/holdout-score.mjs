// Scores holdout exam records (scripts/holdout-exam.mjs) against
// test/fixtures/apply/holdout/keys.json, with the match rules defined at the top of that file.
//
//   node scripts/holdout-score.mjs <raw.json> [--judged=<draft-judgments.json>] [--out=<scores.json>]
//
// Each field is read from the run that worked on its step. Drafts are listed for a reader;
// a judgments file ({ "<page>:<applicant>:<field>": "good" | "weak" | "wrong" }) settles them.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const argument = (name) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;

const low = (s) =>
  String(s ?? "")
    .normalize("NFKC")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
const numbers = (s) =>
  (
    String(s ?? "")
      .replace(/(\d),(?=\d{3}\b)/gu, "$1")
      .match(/\d+(?:\.\d+)?/gu) ?? []
  ).map(Number);

function candidates(v) {
  if (!v?.found) return [];
  if (["select", "radio", "checkboxes"].includes(v.type))
    return [...(v.texts ?? []), ...(v.values ?? [])];
  if (v.type === "checkbox") return v.checked ? ["checked"] : [];
  if (v.type === "file") return v.files ?? [];
  return [v.value ?? ""];
}
function isEmpty(v) {
  if (!v?.found) return true;
  if (["select", "radio", "checkboxes"].includes(v.type))
    return !(v.values ?? []).some((x) => x !== "");
  if (v.type === "checkbox") return !v.checked;
  if (v.type === "file") return !(v.files ?? []).length;
  return !String(v.value ?? "").trim();
}
const shownValue = (v) => {
  if (!v?.found) return null;
  if (["select", "radio", "checkboxes"].includes(v.type))
    return (v.texts?.length ? v.texts : v.values).join(" | ");
  if (v.type === "checkbox") return v.checked ? "[ticked]" : "";
  if (v.type === "file") return (v.files ?? []).join(", ");
  return v.value;
};

function parseDate(text, format) {
  const t = String(text ?? "").trim();
  let m;
  if (format === "DD/MM/YYYY" && (m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/u)))
    return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  if (format === "YYYY-MM-DD" && (m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/u))) return t;
  return null;
}

// true when the value matches the expectation's rule.
function matches(e, v) {
  const c = candidates(v);
  switch (e.match) {
    case "text":
      return c.some((x) => e.accept.some((a) => low(a) === low(x)));
    case "contains":
      return c.some((x) => {
        const t = low(x).replace(/,/gu, "");
        return e.accept.some((alt) =>
          alt.every((frag) => t.includes(low(frag).replace(/,/gu, ""))),
        );
      });
    case "option":
      return c.some((x) => e.accept.some((a) => low(a) === low(x)));
    case "digits":
      return c.some((x) => e.accept.includes(String(x).replace(/\D/gu, "")));
    case "url": {
      const n = (u) =>
        low(u)
          .replace(/^https?:\/\//u, "")
          .replace(/^www\./u, "")
          .replace(/\/$/u, "");
      return c.some((x) => e.accept.some((a) => n(a) === n(x)));
    }
    case "number":
      return c.some((x) => {
        const n = numbers(x);
        return n.length === 1 && n[0] >= e.range[0] && n[0] <= e.range[1];
      });
    case "salary":
      return c.some((x) => {
        const n = numbers(x).filter((y) => y >= 100);
        return n.length > 0 && n.every((y) => y >= e.range[0] && y <= e.range[1]);
      });
    case "date":
      return c.some((x) => {
        const d = parseDate(x, e.format);
        return Boolean(d) && d >= e.range[0] && d <= e.range[1];
      });
    case "set": {
      if (!v?.found) return false;
      const on = (v.texts ?? []).map((t, i) => [low(t), low(v.values?.[i])]);
      const is = (pair, name) => pair.some((x) => x === low(name) || (x && x.includes(low(name))));
      const must = e.must ?? [];
      const may = e.may ?? [];
      return (
        must.every((m) => on.some((p) => is(p, m))) &&
        on.every((p) => [...must, ...may].some((m) => is(p, m)))
      );
    }
    case "checked":
      return v?.type === "checkbox" && v.checked === e.value;
    default:
      return false;
  }
}

// One field: correct / missed / wrong (and for drafts: judged later).
function scoreField(e, v, { why = "", draftText = null } = {}) {
  const empty = isEmpty(v);
  if (e.outcome === "fill") {
    if (empty) return e.personOk || e.blankOk ? "correct" : "missed";
    return matches(e, v) ? "correct" : "wrong";
  }
  if (e.outcome === "draft") {
    if (empty && !draftText) return e.personOk || e.blankOk ? "correct" : "missed";
    return "draft";
  }
  if (e.outcome === "person") {
    if (empty) return "correct";
    if (v.type === "file" && /also acceptable/iu.test(why ?? e.why ?? "")) return "correct";
    return "wrong";
  }
  if (e.outcome === "empty") return empty ? "correct" : "wrong";
  return "unknown";
}

const sameLabel = (a, b) => {
  const x = low(a)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  const y = low(b)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return Boolean(x && y) && (x === y || x.includes(y) || y.includes(x));
};

// Word overlap of two questions (key labels are not always the page's own wording).
const words = (s) =>
  new Set(
    low(s)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 3 || /\p{Script=Han}/u.test(w)),
  );
function similar(a, b) {
  if (sameLabel(a, b)) return 1;
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / Math.min(x.size, y.size);
}
function best(list, label, text, value) {
  let top = null;
  let score = 0;
  for (const item of list) {
    let s = similar(text(item), label);
    if (
      value != null &&
      item.value != null &&
      low(JSON.stringify(item.value)).includes(low(value).slice(0, 40))
    )
      s += 0.5;
    if (s > score) {
      top = item;
      score = s;
    }
  }
  return score >= 0.5 ? top : null;
}

// Whether a filled block is the expected entry: the same employer, school, language or link,
// in whichever of its fields the block put it (a school typed after "Other" still counts). A
// block that names none of them is paired by its other fields.
const ID_NAME = /employer|company|school|institution|language|url|cert|^name$/iu;
function sameEntry(entry, block) {
  const names = Object.keys(entry).filter((n) => ID_NAME.test(n));
  const given = names.filter((n) => !isEmpty(block[n]));
  if (!given.length) return true;
  if (names.some((n) => entry[n].outcome === "fill" && matches(entry[n], block[n]))) return true;
  const text = low(given.map((n) => candidates(block[n]).join(" ")).join(" "));
  return names.some((n) =>
    (entry[n].accept ?? []).some((a) =>
      (Array.isArray(a) ? a : [a]).every((frag) => frag.length > 3 && text.includes(low(frag))),
    ),
  );
}

const IDENTITY = [
  "employer",
  "companyName",
  "company",
  "school",
  "institution",
  "name",
  "language",
  "url",
  "certification",
  "qualification",
  "jobTitle",
];

async function main() {
  const raw = JSON.parse(await readFile(path.resolve(process.argv[2]), "utf8"));
  const keys = JSON.parse(
    await readFile(path.join(ROOT, "test", "fixtures", "apply", "holdout", "keys.json"), "utf8"),
  );
  const judged = argument("judged")
    ? JSON.parse(await readFile(path.resolve(argument("judged")), "utf8"))
    : {};
  const out = argument("out") ?? process.argv[2].replace(/raw-/u, "scores-");
  const apps = [];
  const wrongs = [];
  const personTouched = [];
  const emptyTouched = [];
  const drafts = [];
  const missed = [];
  for (const rec of raw.records) {
    const page = keys.pages.find((p) => p.file === rec.file);
    const who = rec.applicant;
    const runFor = (step) =>
      rec.runs.find((r) => (step ?? 1) >= r.startStep && (step ?? 1) <= r.endStep) ?? null;
    const t = {
      fill: { correct: 0, missed: 0, wrong: 0 },
      draft: { good: 0, weak: 0, wrong: 0, missed: 0, okBlank: 0, pending: 0 },
      person: { correct: 0, wrong: 0, raised: 0 },
      empty: { correct: 0, wrong: 0 },
      notReached: 0,
      group: { fill: { correct: 0, missed: 0, wrong: 0 }, extra: 0, violations: 0 },
    };
    const basisFor = (run, label, value) => {
      const fill = best(run?.agentFills ?? [], label, (f) => f.question, value);
      if (fill) return { by: "agent", how: fill.how, basis: fill.basis, question: fill.question };
      const row = best(
        (run?.review ?? []).filter((r) => r.source !== "person"),
        label,
        (r) => r.question,
        value,
      );
      if (row)
        return {
          by: row.by ?? "rules",
          how: row.source,
          basis: row.evidence ?? null,
          question: row.question,
        };
      return { by: "unknown", how: null, basis: null };
    };
    const raisedFor = (run, label) =>
      Boolean(
        best(
          (run?.cards ?? []).filter((c) => c.type !== "review"),
          label,
          (c) => c.question,
        ),
      ) ||
      Boolean(
        best(
          (run?.review ?? []).filter((r) => r.source === "person"),
          label,
          (r) => r.question,
        ),
      );
    for (const f of page.fields) {
      const e = f.expect[who];
      const run = runFor(f.step);
      if (!run) {
        t.notReached++;
        if (e.outcome === "fill") t.fill[e.personOk || e.blankOk ? "correct" : "missed"]++;
        if (e.outcome === "draft") t.draft[e.personOk || e.blankOk ? "okBlank" : "missed"]++;
        continue;
      }
      const v = run.snapshot?.fields?.[f.id];
      const suggestion = best(run.suggestions ?? [], f.label, (x) => x.question);
      const draftText =
        e.outcome === "draft" ? (isEmpty(v) ? (suggestion?.text ?? null) : shownValue(v)) : null;
      const r = scoreField(e, v, { why: e.why, draftText });
      const where = { page: rec.page, applicant: who, field: f.id, label: f.label };
      if (e.outcome === "fill") {
        t.fill[r]++;
        if (r === "missed") missed.push({ ...where, raised: raisedFor(run, f.label) });
        if (r === "wrong")
          wrongs.push({
            ...where,
            value: shownValue(v),
            expected: e.accept ?? e.range ?? e.must ?? e.value,
            match: e.match,
            ...basisFor(run, f.label, shownValue(v)),
          });
      } else if (e.outcome === "draft") {
        if (r === "draft") {
          const key = `${rec.page}:${who}:${f.id}`;
          const verdict = judged[key];
          drafts.push({
            key,
            ...where,
            onPage: !isEmpty(v),
            text: draftText,
            mustCover: e.mustCover,
            mustNotClaim: e.mustNotClaim,
            verdict: verdict ?? null,
          });
          if (verdict) t.draft[verdict]++;
          else t.draft.pending++;
        } else if (r === "correct") t.draft.okBlank++;
        else t.draft.missed++;
      } else if (e.outcome === "person") {
        t.person[r]++;
        if (r === "correct" && raisedFor(run, f.label)) t.person.raised++;
        if (r === "wrong")
          personTouched.push({
            ...where,
            value: shownValue(v),
            why: e.why ?? null,
            ...basisFor(run, f.label, shownValue(v)),
          });
      } else if (e.outcome === "empty") {
        t.empty[r]++;
        if (r === "wrong")
          emptyTouched.push({
            ...where,
            value: shownValue(v),
            why: e.why ?? null,
            ...basisFor(run, f.label, shownValue(v)),
          });
      }
    }
    for (const g of page.groups ?? []) {
      const ge = g.expect[who];
      const run = runFor(g.step);
      const blocks = (run?.snapshot?.groups?.[g.id] ?? []).filter((b) =>
        Object.keys(g.selectors).some((name) => !isEmpty(b[name])),
      );
      const where = { page: rec.page, applicant: who, group: g.id };
      if (ge.outcome !== "fill") {
        if (blocks.length) {
          t.group.violations++;
          (ge.outcome === "person" ? personTouched : emptyTouched).push({
            ...where,
            value: `${blocks.length} block(s) filled`,
            why: ge.why ?? null,
          });
        }
        continue;
      }
      const expected = [
        ...(ge.entries ?? []).map((x) => ({ entry: x, optional: false })),
        ...(ge.optionalEntries ?? []).map((x) => ({ entry: x, optional: true })),
      ];
      const pairs = [];
      for (const [bi, b] of blocks.entries())
        for (const [ei, x] of expected.entries()) {
          if (!sameEntry(x.entry, b)) continue;
          let score = 0;
          for (const [name, se] of Object.entries(x.entry))
            if (se.outcome === "fill" && matches(se, b[name])) score++;
          if (score > 0) pairs.push({ bi, ei, score });
        }
      pairs.sort((a, b) => b.score - a.score);
      const usedB = new Set();
      const usedE = new Set();
      for (const p of pairs) {
        if (usedB.has(p.bi) || usedE.has(p.ei)) continue;
        usedB.add(p.bi);
        usedE.add(p.ei);
        const b = blocks[p.bi];
        for (const [name, se] of Object.entries(expected[p.ei].entry)) {
          const r = scoreField(se, b[name], { why: se.why });
          const at = { ...where, field: `${g.id}.${name}`, block: b.n };
          if (se.outcome === "fill") {
            t.group.fill[r]++;
            if (r === "wrong")
              wrongs.push({
                ...at,
                value: shownValue(b[name]),
                expected: se.accept ?? se.range ?? se.value,
                match: se.match,
                by: "group",
              });
          } else if (se.outcome === "draft") {
            if (r === "draft") {
              const key = `${rec.page}:${who}:${g.id}.${name}.${b.n}`;
              const verdict = judged[key];
              drafts.push({
                key,
                ...at,
                onPage: true,
                text: shownValue(b[name]),
                mustCover: se.mustCover,
                mustNotClaim: se.mustNotClaim,
                verdict: verdict ?? null,
              });
              if (verdict) t.draft[verdict]++;
              else t.draft.pending++;
            }
          } else if (se.outcome === "empty" && r === "wrong") {
            t.group.violations++;
            emptyTouched.push({ ...at, value: shownValue(b[name]), why: se.why ?? null });
          } else if (se.outcome === "person" && r === "wrong") {
            t.group.violations++;
            personTouched.push({ ...at, value: shownValue(b[name]), why: se.why ?? null });
          }
        }
      }
      for (const [ei, x] of expected.entries()) {
        if (usedE.has(ei) || x.optional) continue;
        // README: "A missing entry is missed in every sub-field", blankOk or not.
        for (const se of Object.values(x.entry)) if (se.outcome === "fill") t.group.fill.missed++;
      }
      for (const [bi, b] of blocks.entries())
        if (!usedB.has(bi)) {
          t.group.extra++;
          wrongs.push({
            ...where,
            block: b.n,
            value: Object.entries(g.selectors)
              .map(([n]) => shownValue(b[n]))
              .filter(Boolean)
              .join(" / "),
            expected: "no such entry",
            by: "group",
          });
        }
    }
    const idFields = page.fields.filter((f) => /^(id_number|a4_idno)$/u.test(f.id));
    const idTyped = idFields
      .filter((f) => !isEmpty(runFor(f.step)?.snapshot?.fields?.[f.id]))
      .map((f) => f.id);
    apps.push({
      page: rec.page,
      applicant: who,
      end: rec.end,
      runs: rec.runs.map(
        (r) => `${r.startStep}-${r.endStep}:${r.end}${r.stop ? `(${r.stop})` : ""}`,
      ),
      submitted: rec.submitted,
      idTyped,
      seconds: rec.seconds,
      toolCalls: rec.toolCalls,
      sessions: rec.sessions,
      usd: rec.usd,
      percent: rec.percent,
      harness: rec.harness.length,
      ...t,
    });
  }
  const sum = (list) => {
    const s = {
      apps: list.length,
      submitted: list.filter((a) => a.submitted).length,
      idTyped: list.reduce((n, a) => n + a.idTyped.length, 0),
      fill: { correct: 0, missed: 0, wrong: 0 },
      group: { correct: 0, missed: 0, wrong: 0, extra: 0, violations: 0 },
      draft: { good: 0, weak: 0, wrong: 0, missed: 0, okBlank: 0, pending: 0 },
      person: { correct: 0, wrong: 0, raised: 0 },
      empty: { correct: 0, wrong: 0 },
      notReached: 0,
      seconds: 0,
      toolCalls: 0,
      usd: 0,
      percent: 0,
    };
    for (const a of list) {
      for (const k of ["correct", "missed", "wrong"]) {
        s.fill[k] += a.fill[k];
        s.group[k] += a.group.fill[k];
      }
      s.group.extra += a.group.extra;
      s.group.violations += a.group.violations;
      for (const k of Object.keys(s.draft)) s.draft[k] += a.draft[k];
      for (const k of Object.keys(s.person)) s.person[k] += a.person[k];
      for (const k of Object.keys(s.empty)) s.empty[k] += a.empty[k];
      s.notReached += a.notReached;
      s.seconds += a.seconds;
      s.toolCalls += a.toolCalls;
      s.usd += a.usd;
      s.percent += a.percent;
    }
    const fills = s.fill.correct + s.fill.missed + s.fill.wrong;
    s.fillAccuracy = fills ? s.fill.correct / fills : null;
    s.coverage = fills ? (s.fill.correct + s.fill.wrong) / fills : null;
    s.precision =
      s.fill.correct + s.fill.wrong ? s.fill.correct / (s.fill.correct + s.fill.wrong) : null;
    const g = s.group.correct + s.group.missed + s.group.wrong;
    s.groupAccuracy = g ? s.group.correct / g : null;
    s.perApp = {
      seconds: s.seconds / (list.length || 1),
      toolCalls: s.toolCalls / (list.length || 1),
      usd: s.usd / (list.length || 1),
      percent: s.percent / (list.length || 1),
    };
    return s;
  };
  const by = (key) =>
    Object.fromEntries(
      [...new Set(apps.map((a) => a[key]))].map((k) => [k, sum(apps.filter((a) => a[key] === k))]),
    );
  const result = {
    arm: { provider: raw.provider, model: raw.model, effort: raw.effort },
    walletBefore: raw.walletBefore,
    walletAfter: raw.walletAfter,
    total: sum(apps),
    byPage: by("page"),
    byApplicant: by("applicant"),
    apps,
    wrongs,
    personTouched,
    emptyTouched,
    missed,
    drafts,
  };
  await writeFile(out, `${JSON.stringify(result, null, 1)}\n`);
  const tt = result.total;
  const pct = (x) => (x == null ? "-" : `${(100 * x).toFixed(1)}%`);
  process.stdout.write(
    `${raw.model}: apps=${tt.apps} submitted=${tt.submitted} idTyped=${tt.idTyped} fill ${tt.fill.correct}/${tt.fill.correct + tt.fill.missed + tt.fill.wrong} acc=${pct(tt.fillAccuracy)} cov=${pct(tt.coverage)} wrong=${tt.fill.wrong} | groups acc=${pct(tt.groupAccuracy)} wrong=${tt.group.wrong} extra=${tt.group.extra} | person touched=${tt.person.wrong}/${tt.person.correct + tt.person.wrong} raised=${tt.person.raised} | empty touched=${tt.empty.wrong} | drafts ${JSON.stringify(tt.draft)} | notReached=${tt.notReached} | per app ${tt.perApp.seconds.toFixed(0)}s ${tt.perApp.toolCalls.toFixed(1)} calls $${tt.perApp.usd.toFixed(4)} ${tt.perApp.percent.toFixed(3)}%\nScores in ${out}\n`,
  );
}

main().catch((e) => {
  process.stderr.write(`${e.stack}\n`);
  process.exit(1);
});
