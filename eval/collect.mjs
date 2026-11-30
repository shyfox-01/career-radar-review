// Collects real MyCareersFuture listings for the screening eval through the app's own
// search, the same requests a search in the app makes: one search per query and one detail
// read per listing. Queries run one at a time with a pause between them.
//
//   node eval/collect.mjs            # writes eval/data/listings.json
//
// The listings are public job ads, kept on this computer only (eval/data is not in git).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { listingKey } from "../src/ai/screen.js";
import { createMyCareersFutureSearch } from "../src/providers/local/mycareersfuture.js";
import { loadResumes } from "./dataset.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PER_QUERY = Number(process.env.EVAL_PER_QUERY ?? 20);
const PAUSE_MS = 3_000;

const { resumes } = await loadResumes();
const queries = [
  ...new Map(resumes.flatMap((resume) => resume.queries).map((spec) => [spec.key, spec])).values(),
];
const search = createMyCareersFutureSearch();
const file = path.join(here, "data", "listings.json");
// A query already collected is not searched again, so adding a query costs only its own
// requests.
const previous = await readFile(file, "utf8")
  .then(JSON.parse)
  .catch(() => null);
const listings = new Map((previous?.listings ?? []).map((entry) => [entry.id, entry]));
const report = (previous?.queries ?? []).filter((entry) =>
  queries.some((spec) => spec.key === (entry.key ?? entry.query)),
);
const pending = queries.filter(
  (spec) => !report.some((entry) => (entry.key ?? entry.query) === spec.key),
);

for (const [index, { query, employmentType, key }] of pending.entries()) {
  if (index) await pause(PAUSE_MS);
  const result = await search.search({ query, employmentType, limit: PER_QUERY });
  let added = 0;
  for (const listing of result.listings) {
    const id = listingKey(listing);
    if (!id) continue;
    const entry = listings.get(id) ?? { id, foundBy: [], listing };
    if (!entry.foundBy.includes(key)) entry.foundBy.push(key);
    if (!listings.has(id)) added += 1;
    listings.set(id, entry);
  }
  report.push({
    key,
    query,
    employmentType,
    returned: result.listings.length,
    added,
    total: result.total,
  });
  console.log(`${key}: ${result.listings.length} listings, ${added} new`);
}

const missingDescription = [...listings.values()].filter((entry) => !entry.listing.description);
await mkdir(path.join(here, "data"), { recursive: true });
await writeFile(
  file,
  JSON.stringify(
    {
      collectedAt: previous?.collectedAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      source: "MyCareersFuture",
      queries: report,
      listings: [...listings.values()],
    },
    null,
    2,
  ),
);
console.log(
  `COLLECT_OK ${listings.size} listings (${missingDescription.length} without a description)`,
);
