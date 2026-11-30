// Builds the app's role list (src/domain/role-catalog.json) from the reviewed roles in
// scripts/role-curation.json and the job cards collected from the sites:
// - each role takes the title spellings employers use most as further names for it;
// - each role learns keywords from its own listings: phrases and skill tags far more common
//   in that role's listings than in the rest, so they point to that work and no other;
// - each role records how many employers posted it, which ranks equally matched roles.
//
//   npm run roles:build [-- <samples.jsonl>]
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { normalizeTitle, titleStem } from "./role-titles.mjs";

const CURATION = new URL("./role-curation.json", import.meta.url);
const OUTPUT = new URL("../src/domain/role-catalog.json", import.meta.url);

const LEARNED_KEYWORDS = 12;
const LEARNED_NAMES = 6;
const MIN_ROLE_CARDS = 5;
const MIN_LIFT = 4;

// Words of job advertising that say nothing about the work.
const STOPWORDS = new Set(
  `a about above across after again against all also am an and any are as at be because been
  before being below between both but by can could did do does doing down during each few for
  from further had has have having he her here hers him his how i if in into is it its itself
  just me more most my no nor not now of off on once only or other our ours out over own same
  she should so some such than that the their them then there these they this those through to
  too under until up very was we were what when where which while who whom why will with would
  you your yours within per via etc including include includes well new able must may like
  job jobs role roles position positions candidate candidates applicant applicants apply
  company companies team teams work working works company's client's us join opportunity
  opportunities career careers growth progression salary salaries bonus bonuses benefit
  benefits allowance allowances attractive competitive package remuneration commission
  experience experienced years year months month week weeks day days hours hour time
  singapore hong kong sg hk asia pacific apac global regional local office offices location
  mrt near based environment friendly dynamic fast paced great good excellent strong
  ability skills skill knowledge minimum least degree diploma qualification qualifications
  requirement requirements required preferred responsible responsibilities duties duty
  provide providing ensure ensuring support supporting assist assisting related relevant
  various other others etc key main within across daily ad hoc adhoc tasks task needed
  interested please send resume cv email shortlisted notified regret only immediate
  start available availability full part permanent contract temporary staff employees
  employee manage managing management handle handling perform performing independent
  independently able effectively effective excellent communication interpersonal
  monday friday saturday sunday shift shifts five 5 day week working hours
  pte ltd limited group holdings international corporation inc`.split(/\s+/u),
);

// Recurrent advertising terms in the collected listings are not occupational evidence,
// even when a site labels them as skills; a specific phrase can still give them context.
const ADVERTISING_WORDS = new Set(
  `lead leads leading led drive drives driving driven develop develops developing developed
  development oversee oversees overseeing overall performance strategy strategies strategic
  strategically operational operations deliver delivers delivering delivered delivery
  coordinate coordinates coordinating coordination maintain maintains maintaining maintained
  ensure ensures ensuring ensured achieve achieves achieving achieved achievement improve
  improves improving improved improvement build builds building built grow grows growing
  growth conduct conducts conducting create creates creating creation prepare prepares
  preparing prepared execute executes executing execution implement implements implementing
  implementation monitor monitors monitoring review reviews reviewing plan plans planning
  organize organizes organizing organisation organization collaborate collaborates collaborating
  collaboration liaise liaises liaising facilitate facilitates facilitating participate
  participates participating contribute contributes contributing produce produces producing
  promote promotes promoting identify identifies identifying resolve resolves resolving
  seek seeks seeking look looks looking hire hires hiring invite invites inviting join joins
  help helps helping make makes making enable enables enabling enhance enhances enhancing
  optimize optimizes optimizing optimization refine refines refining connect connects connecting
  launch launches launching oversee oversight leadership leader leaders teamwork adaptability
  multitasking analytical creative innovative innovation professional high-quality quality
  exceptional smooth timely efficient efficiency reliable reliability passionate dedicated
  enthusiastic enthusiasm supportive motivated motivation proactive detail-oriented
  fast-paced ongoing meaningful successful success superior premium proven solid clear
  continuous continuously comprehensive responsible responsiveness independent
  attentive patience creativity direction concepts holiday holidays
  business unit general corporate function functions activity activities process processes
  procedure procedures solution solutions objective objectives goal goals target targets
  result results outcome outcomes initiative initiatives responsibility responsibilities
  relationship relationships stakeholder stakeholders partner partners people person persons
  individual individuals member members organization organisations department departments
  internal external level levels area areas sector sectors progress transformation
  engagement excellence effectiveness`.split(/\s+/u),
);

export function buildRoleCatalog(cards, curation) {
  const byStem = new Map();
  const byTitle = new Map();
  for (const role of curation) {
    // Classification-based supplements have no statistical support, even if a rare card
    // happens to use their name; only a later curation review can promote them.
    if (role.manual) continue;
    for (const entry of role.stems ?? []) {
      const { stem, fields } = typeof entry === "string" ? { stem: entry } : entry;
      const rules = byStem.get(stem) ?? [];
      rules.push({ role, fields });
      byStem.set(stem, rules);
    }
    for (const name of [role.title, ...(role.aliases ?? [])])
      byTitle.set(normalizeTitle(name) || name.toLowerCase(), role);
  }

  const canonicalWord = (word) => word.replace(/(?<=[a-z]{3})s$/u, "");
  const titleWords = (role) =>
    new Set(words([role.title, ...(role.aliases ?? [])].join(" ")).map(canonicalWord));
  const titleFrequency = new Map();
  for (const role of curation)
    for (const word of titleWords(role))
      titleFrequency.set(word, (titleFrequency.get(word) ?? 0) + 1);
  // Three distinct roles already make a standalone title word a weak discriminator here.
  const genericWords = new Set([
    "engineering",
    "social",
    ...[...titleFrequency].filter(([, count]) => count >= 3).map(([word]) => word),
  ]);
  const fieldKey = (value) =>
    String(value ?? "")
      .normalize("NFKC")
      .trim()
      .toLowerCase();

  function words(text) {
    return String(text ?? "")
      .normalize("NFKC")
      .toLocaleLowerCase("en")
      .replace(/[^\p{L}\p{N}&+#/.\- ]+/gu, " ")
      .split(/\s+/u)
      .map((word) => word.replace(/^[./\-]+|[./\-]+$/gu, ""))
      .filter(Boolean);
  }

  // Categories route ambiguous titles but cannot supply evidence about a person's skills.
  // Only skill tags justify standalone words; body text must supply phrase context.
  function termsOf(card) {
    const terms = new Set();
    const hasSpecificWord = (tokens) =>
      tokens.some(
        (word) =>
          /\p{L}/u.test(word) &&
          !STOPWORDS.has(word) &&
          !ADVERTISING_WORDS.has(word) &&
          !genericWords.has(canonicalWord(word)),
      );
    for (const skill of card.skills ?? []) {
      const tokens = words(skill);
      if (tokens.length <= 4 && hasSpecificWord(tokens)) terms.add(tokens.join(" "));
    }
    const tokens = words(card.description);
    for (let index = 0; index < tokens.length; index += 1) {
      const word = tokens[index];
      const usable = (value) =>
        value && value.length > 2 && !STOPWORDS.has(value) && !/\d/u.test(value);
      const next = tokens[index + 1];
      if (usable(word) && usable(next) && hasSpecificWord([word, next]))
        terms.add(`${word} ${next}`);
    }
    return terms;
  }

  const roleCards = new Map();
  const seen = new Set();
  for (const card of cards) {
    const title = normalizeTitle(card.title);
    if (!title) continue;
    const key = `${card.company.toLowerCase()}|${title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const rules = byStem.get(titleStem(title));
    const fields = new Set([card.subClassification, ...(card.categories ?? [])].map(fieldKey));
    const conditional =
      rules?.filter((rule) => rule.fields?.some((field) => fields.has(fieldKey(field)))) ?? [];
    const matches = conditional.length ? conditional : (rules ?? []).filter((rule) => !rule.fields);
    const roles = [...new Set(matches.map((rule) => rule.role))];
    // A known split must not fall back to an ambiguous title when its field is missing.
    const role = rules ? (roles.length === 1 ? roles[0] : null) : byTitle.get(title);
    if (!role) continue;
    const list = roleCards.get(role.id) ?? [];
    list.push({ ...card, normalized: title, terms: termsOf(card) });
    roleCards.set(role.id, list);
  }

  const documentCount = new Map();
  let total = 0;
  for (const list of roleCards.values())
    for (const card of list) {
      total += 1;
      for (const term of card.terms) documentCount.set(term, (documentCount.get(term) ?? 0) + 1);
    }

  const catalog = curation.map((role) => {
    const list = roleCards.get(role.id) ?? [];
    const employers = new Set(list.map((card) => card.company.toLowerCase())).size;
    // Further names: the spellings at least two employers use.
    const spellings = new Map();
    for (const card of list) {
      const set = spellings.get(card.normalized) ?? new Set();
      set.add(card.company.toLowerCase());
      spellings.set(card.normalized, set);
    }
    const known = new Set([role.title, ...(role.aliases ?? [])].map((name) => name.toLowerCase()));
    const names = [...spellings.entries()]
      .filter(
        ([name, set]) =>
          set.size >= 2 &&
          name.includes(" ") &&
          name.split(" ").length <= 5 &&
          !known.has(name) &&
          !byStem.get(titleStem(name))?.some((rule) => rule.fields),
      )
      .sort((left, right) => right[1].size - left[1].size)
      .slice(0, LEARNED_NAMES)
      .map(([name]) => name);
    // Learned keywords: common in this role's cards, rare in the others'.
    let learned = [];
    if (list.length >= MIN_ROLE_CARDS) {
      const inRole = new Map();
      for (const card of list)
        for (const term of card.terms) inRole.set(term, (inRole.get(term) ?? 0) + 1);
      const handWritten = new Set((role.keywords ?? []).map((term) => term.toLowerCase()));
      const ownTitleWords = titleWords(role);
      const candidates = [...inRole.entries()]
        .filter(([, count]) => count >= Math.max(2, Math.ceil(list.length * 0.08)))
        .map(([term, count]) => {
          const share = count / list.length;
          const elsewhere =
            ((documentCount.get(term) ?? 0) - count + 1) / (total - list.length + 1);
          return { term, share, lift: share / elsewhere };
        })
        .filter((entry) => entry.lift >= MIN_LIFT && !handWritten.has(entry.term))
        .filter(
          ({ term }) =>
            term.includes(" ") ||
            (!ownTitleWords.has(canonicalWord(term)) && !genericWords.has(canonicalWord(term))),
        );
      // Keep the context supplied by a reliable phrase ("sales targets", "brand awareness")
      // instead of also teaching its standalone words to match unrelated uses of them.
      learned = candidates
        .filter(
          ({ term }) =>
            term.includes(" ") ||
            !candidates.some(
              (other) =>
                other.term.includes(" ") &&
                words(other.term).map(canonicalWord).includes(canonicalWord(term)),
            ),
        )
        .sort(
          (left, right) => right.share * Math.log(right.lift) - left.share * Math.log(left.lift),
        )
        .slice(0, LEARNED_KEYWORDS)
        .map((entry) => entry.term);
    }
    return {
      id: role.id,
      family: role.family,
      title: role.title,
      zh: role.zh,
      aliases: [...(role.aliases ?? []), ...names],
      // A rebuild must not restore generic terms explicitly rejected during review.
      keywords: [...(role.keywords ?? []), ...learned].filter(
        (term) => !(role.excludedKeywords ?? []).includes(term.toLowerCase()),
      ),
      employers,
    };
  });

  const matched = [...roleCards.values()].reduce((sum, list) => sum + list.length, 0);
  return { catalog, matched, total: seen.size };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [input = new URL("../.career-radar-data/role-samples/samples.jsonl", import.meta.url)] =
    process.argv.slice(2);
  const cards = (await readFile(input, "utf8"))
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
  const curation = JSON.parse(await readFile(CURATION, "utf8"));
  const { catalog, matched, total } = buildRoleCatalog(cards, curation);
  // Rebuilding must preserve the checked-in format as well as the role data.
  const { format, resolveConfig } = await import("prettier");
  await writeFile(
    OUTPUT,
    await format(JSON.stringify(catalog), {
      ...(await resolveConfig(fileURLToPath(OUTPUT))),
      parser: "json",
    }),
  );
  console.log(
    `${catalog.length} roles; ${matched} of ${total} distinct postings (${((matched / total) * 100).toFixed(1)}%) belong to a listed role`,
  );
}
