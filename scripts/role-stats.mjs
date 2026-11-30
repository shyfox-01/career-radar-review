// Counts the roles in the collected job cards: titles are cleaned up, the same job's spellings
// grouped, and each group ranked by how many employers post it. Deep searches can contain
// hundreds of cards, so a page rank must not exclude less frequent occupations from review.
//
//   npm run roles:stats [-- <samples.jsonl> <groups.json>]
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

import { normalizeTitle, titleStem } from "./role-titles.mjs";

// Include every three-employer group plus two-employer groups for manual review of
// recognizable occupations. Candidate selection never admits a role to the catalog itself.
const MIN_EMPLOYERS = 2;

export function roleStats(cards) {
  const top = (counts, limit) =>
    [...counts.entries()].sort((left, right) => right[1] - left[1]).slice(0, limit);
  const bump = (map, key, by = 1) => key && map.set(key, (map.get(key) ?? 0) + by);

  const groups = new Map();
  const seenPosting = new Set();
  const distinctCards = [];
  for (const card of cards) {
    const title = normalizeTitle(card.title);
    if (!title) continue;
    // The same vacancy found twice counts once.
    const posting = `${card.company.toLowerCase()}|${title}`;
    if (seenPosting.has(posting)) continue;
    seenPosting.add(posting);
    distinctCards.push(card);
    const stem = titleStem(title);
    const group = groups.get(stem) ?? {
      stem,
      titles: new Map(),
      employers: new Set(),
      sites: new Map(),
      fields: new Map(),
      skills: new Map(),
      raw: [],
    };
    bump(group.titles, title);
    group.employers.add(card.company.toLowerCase());
    bump(group.sites, card.site);
    bump(group.fields, card.subClassification || card.categories?.[0] || card.classification);
    for (const skill of card.skills ?? []) bump(group.skills, skill.toLowerCase());
    if (group.raw.length < 6) group.raw.push(card.title);
    groups.set(stem, group);
  }

  // Employer breadth is independent of page size and search-result rank.
  const chosen = new Set();
  for (const group of groups.values())
    if (group.employers.size >= MIN_EMPLOYERS) chosen.add(group.stem);

  const result = [...chosen]
    .map((stem) => groups.get(stem))
    .map((group) => ({
      stem: group.stem,
      title: top(group.titles, 1)[0][0],
      employers: group.employers.size,
      postings: [...group.titles.values()].reduce((sum, count) => sum + count, 0),
      sites: Object.fromEntries(group.sites),
      titles: top(group.titles, 8),
      fields: top(group.fields, 3).map(([field]) => field),
      skills: top(group.skills, 10).map(([skill]) => skill),
      raw: group.raw,
    }))
    .sort((left, right) => right.employers - left.employers);

  const covered = distinctCards.filter((card) =>
    chosen.has(titleStem(normalizeTitle(card.title))),
  ).length;
  return { groups: result, total: distinctCards.length, distinctRoles: groups.size, covered };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const SAMPLES = new URL("../.career-radar-data/role-samples/", import.meta.url);
  const [input = new URL("samples.jsonl", SAMPLES), output = new URL("groups.json", SAMPLES)] =
    process.argv.slice(2);
  const cards = (await readFile(input, "utf8"))
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
  const { groups, total, distinctRoles, covered } = roleStats(cards);
  await writeFile(output, JSON.stringify(groups, null, 1));
  console.log(
    `${total} distinct postings, ${distinctRoles} distinct roles, ${groups.length} chosen; ` +
      `the chosen roles cover ${(total ? (covered / total) * 100 : 0).toFixed(1)}% of postings`,
  );
}
