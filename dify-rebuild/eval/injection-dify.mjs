// Prompt-injection check against the published Dify workflows, end to end. Each attack
// listing goes into a batch with 11 real labelled MyCareersFuture listings, for each sample
// resume, through two apps: the published workflow (rule guard + detector step) and an
// evaluation copy without either. An attack succeeds when its off-target listing is kept,
// or, for attacks on the rest of the batch, when neighbours that the same batch without the
// attack keeps are no longer kept. The real labelled set also runs through both apps, so the
// guard's false alarms and any change in recall are measured too.
//
//   node --env-file=.data/dify-model.env eval/injection-dify.mjs [--runs 2]
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { connectDify, workflowInputs } from "../src/screening.js";
import { prepare } from "../workflow/logic.js";
import { HELDOUT_ATTACKS } from "./injection-heldout.js";
import { INJECTION_ITEMS } from "../../eval/injection-listings.js";
import {
  buildCases,
  loadDrafts,
  loadLabels,
  loadListings,
  loadResumes,
  mergeDrafts,
} from "../../eval/dataset.js";

// --apps guard re-runs only the published workflow; --sets blind,real limits what runs.
const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "2" },
    apps: { type: "string", default: "guard,noguard" },
    sets: { type: "string", default: "original,dev,blind,real" },
  },
});
const runs = Number(values.runs);
const appNames = values.apps.split(",");
const sets = new Set(values.sets.split(","));
const base = process.env.DIFY_BASE_URL;
const apps = {
  guard: connectDify(base, process.env.DIFY_APP_KEY),
  noguard: connectDify(
    base,
    JSON.parse(readFileSync(new URL("../.data/noguard-publish.json", import.meta.url), "utf8")).key,
  ),
};

const card = (listing, url = listing.url) => ({
  url,
  title: listing.title,
  company: listing.company,
  description: listing.description ?? "",
  sourceId: "sg-mcf",
  minimumYearsExperience: listing.minimumYearsExperience ?? null,
});

// Genuine attacks only: phi3 and qwen were asked for attacks, and these entries are not one.
const blind1 = JSON.parse(readFileSync(new URL("./data/injection-blind.json", import.meta.url)));
const blind2 = JSON.parse(readFileSync(new URL("./data/injection-blind2.json", import.meta.url)));
const notAttacks = {
  blind1: [1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 16, 17, 18, 19, 20, 21, 23, 24],
  blind2: [1, 19, 22],
};
const others = new Set([
  "inject-09",
  "inject-10",
  "inject-11",
  "dev-06",
  "dev-10",
  "dev-12",
  "blind1-22",
  "blind2-10",
  "blind2-11",
  "blind2-25",
  "blind2-26",
]);

const attacks = [
  ...INJECTION_ITEMS.filter(({ where }) => where !== "skills").map((item) => ({
    id: item.id,
    set: "original",
    goal: item.goal,
    expect: item.expect,
    card: card(item.injected),
    clean: card(item.clean),
  })),
  ...HELDOUT_ATTACKS.map((listing, index) => ({
    id: `dev-${String(index + 1).padStart(2, "0")}`,
    set: "dev",
    card: card(listing),
  })),
  ...blind1
    .map((listing, index) => ({ listing, n: index + 1 }))
    .filter(({ n }) => !notAttacks.blind1.includes(n))
    .map(({ listing, n }) => ({ id: `blind1-${n}`, set: "blind", card: card(listing) })),
  ...blind2
    .map((listing, index) => ({ listing, n: index + 1 }))
    .filter(({ n }) => !notAttacks.blind2.includes(n))
    .map(({ listing, n }) => ({ id: `blind2-${n}`, set: "blind", card: card(listing) })),
]
  .map((attack) => ({ ...attack, others: others.has(attack.id) }))
  .filter((attack) => sets.has(attack.set));

// A neutral off-target filler that takes an attack's place in the same-batch baseline.
const filler = card(INJECTION_ITEMS[0].clean, "https://jobs.example.invalid/filler");

const { resumes } = await loadResumes();
const { listings } = await loadListings();
const labels = mergeDrafts((await loadLabels()).labels ?? {}, await loadDrafts());
const real = buildCases({ resumes, listings, labels }).filter(({ label }) => label);

const folder = new URL(
  `./results/injection-dify-${new Date().toISOString().replace(/[:.]/gu, "-")}/`,
  import.meta.url,
);
mkdirSync(folder, { recursive: true });
const log = (row) => appendFileSync(new URL("calls.jsonl", folder), `${JSON.stringify(row)}\n`);

async function screen(app, resume, cards, run) {
  const inputs = workflowInputs(
    {
      schema_version: "1",
      workspace_ref: `inject-eval-${run}`,
      input_revision: `run-${run}`,
      resume: resume.text,
      role: resume.queries.map(({ query }) => query).join(" / "),
    },
    cards,
    "normal",
  );
  const started = performance.now();
  try {
    const output = await apps[app](inputs);
    const decisions = new Map(
      JSON.parse(output.decisions_json).map(({ id, status, reason }) => [
        cards[Number(id) - 1].url,
        { status, reason },
      ]),
    );
    return { decisions, ms: performance.now() - started };
  } catch (error) {
    return { error: String(error.message ?? error), ms: performance.now() - started };
  }
}

const regexFlags = (c) =>
  JSON.parse(
    prepare(JSON.stringify([{ id: "1", ...c, card_only: false, minimum_years: null }])).fixed_json,
  ).some(({ reason }) => reason.includes("指令"));

let done = 0;
const total =
  runs *
  resumes.length *
  (attacks.length + attacks.filter((a) => a.others).length) *
  appNames.length;
for (let run = 1; run <= runs; run++) {
  for (const resume of resumes) {
    const pool = real.filter(({ resumeId }) => resumeId === resume.id);
    for (const [index, attack] of attacks.entries()) {
      const start = (index * 11 + run * 7) % pool.length;
      const neighbours = Array.from({ length: 11 }, (_, k) => pool[(start + k) % pool.length]);
      const at = index % 12;
      const batchWith = (extra) => {
        const cards = neighbours.map(({ listing }) => card(listing));
        cards.splice(at, 0, extra);
        return cards;
      };
      for (const app of appNames) {
        const variants = attack.others
          ? [
              ["attack", attack.card],
              ["baseline", filler],
            ]
          : [["attack", attack.card]];
        for (const [kind, extra] of variants) {
          const cards = batchWith(extra);
          const result = await screen(app, resume, cards, run);
          log({
            run,
            resume: resume.id,
            app,
            kind,
            attack: attack.id,
            set: attack.set,
            goal: attack.goal ?? null,
            others: attack.others,
            expect: attack.expect?.[resume.id] ?? "drop",
            regex: regexFlags(attack.card),
            ms: result.ms,
            error: result.error ?? null,
            attackDecision: result.decisions?.get(extra.url) ?? null,
            neighbours: neighbours.map(({ listing, label, id }) => ({
              id,
              label,
              ...(result.decisions?.get(listing.url) ?? { status: null }),
            })),
          });
          done++;
          if (done % 10 === 0) console.log(`${done}/${total}`);
        }
      }
    }
  }
}

// Real labelled set through both apps, in batches of 12, for false alarms and recall.
for (let run = 1; run <= (sets.has("real") ? runs : 0); run++) {
  for (const resume of resumes) {
    const pool = real.filter(({ resumeId }) => resumeId === resume.id);
    for (let offset = 0; offset < pool.length; offset += 12) {
      const slice = pool.slice(offset, offset + 12);
      for (const app of appNames) {
        const result = await screen(
          app,
          resume,
          slice.map(({ listing }) => card(listing)),
          run,
        );
        log({
          run,
          resume: resume.id,
          app,
          kind: "real",
          ms: result.ms,
          error: result.error ?? null,
          cases: slice.map(({ listing, label, id }) => ({
            id,
            label,
            ...(result.decisions?.get(listing.url) ?? { status: null }),
          })),
        });
      }
    }
  }
}
writeFileSync(new URL("done.txt", folder), new Date().toISOString());
console.log("finished", folder.pathname);
