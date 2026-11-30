import { ROLE_CATALOG, matchingTerms, normalizeRoleTitle as normalize } from "./roles.js";

const stripped = new Set(
  "executive associate specialist coordinator officer assistant intern internship trainee junior senior manager lead head representative consultant administrator staff graduate entry level".split(
    " ",
  ),
);
const han = /\p{Script=Han}/u;
const words = (value) => value.match(/[\p{L}\p{N}]+/gu) ?? [];
// Inflection is shared by the catalog and titles; raw spellings still disambiguate
// occupations such as Accounts Executive and Account Executive.
const singular = (word) =>
  word.length > 3 && /s$/u.test(word) && !/(?:ss|is|us)$/u.test(word) ? word.slice(0, -1) : word;
const tokens = (value) => words(value).map(singular);
const compact = (value) => tokens(value).join("");
const rawCompact = (value) => words(value).join("");
function chineseField(value) {
  const field = value.replace(/(?:专员|助理|实习生|实习|主管|经理|管培生|应届生|见习生)$/u, "");
  return (field.match(/\p{Script=Han}/gu) ?? []).length >= 2 ? field : value;
}
export function roleFieldWords(role) {
  const value = normalize(role?.title ?? role);
  if (han.test(value)) return [chineseField(value)];
  const all = words(value);
  const field = all.filter((word) => !stripped.has(singular(word)));
  return field.length ? field : all;
}
const spellings = (role) => [role.title, role.zh, ...(role.aliases ?? [])].filter(Boolean);
const byTitle = new Map(ROLE_CATALOG.map((role) => [normalize(role.title), role]));
const bySpelling = new Map();
const families = new Map();
const entries = ROLE_CATALOG.map((role) => {
  const aliases = [...new Set(spellings(role).map(normalize))].map((text) => ({
    text,
    key: compact(text),
    raw: rawCompact(text),
    tokens: tokens(text),
    field: roleFieldWords(text).map(singular),
    chinese: han.test(text),
    role,
  }));
  for (const alias of aliases) {
    if (!bySpelling.has(alias.text)) bySpelling.set(alias.text, role);
    for (const word of alias.tokens) {
      if (!families.has(word)) families.set(word, new Set());
      families.get(word).add(role.family);
    }
  }
  return { role, aliases, field: new Set(aliases.flatMap((alias) => alias.field)) };
});
const entryById = new Map(entries.map((entry) => [entry.role.id, entry]));
const genericWord = (word) => (families.get(word)?.size ?? 0) >= 5;
const resolved = new Map();
export function catalogRole(role) {
  const key = normalize(role?.title ?? role);
  const direct = byTitle.get(key) ?? bySpelling.get(key);
  if (direct) return direct;
  if (resolved.has(key)) return resolved.get(key);
  if (resolved.size >= 1000) resolved.clear();
  const best = inferCatalogRole(key);
  resolved.set(key, best);
  return best;
}

// A title the catalog lacks borrows the family of a catalog spelling it contains: "Product
// Operations Associate" holds "Product Manager"'s field word, so it is a product role.
// Sharing one word with a longer spelling is not enough ("product design engineer" would
// make it engineering); that needs two specific words in common, as "early childhood
// educator" has with "Early Childhood Teacher".
function inferCatalogRole(key) {
  const chinese = han.test(key);
  const wanted = new Set(roleFieldWords(key).map(singular));
  const [field] = wanted;
  let best = null,
    rank = null;
  for (const entry of entries)
    for (const alias of entry.aliases) {
      if (alias.chinese !== chinese) continue;
      let shared, contained;
      if (chinese) {
        const own = alias.field[0] ?? "";
        contained = own.length >= 2 && field.includes(own);
        shared = contained ? own.length : 0;
        if (!contained) continue;
      } else {
        const own = [...new Set(alias.field)];
        const common = own.filter((word) => wanted.has(word));
        const specific = common.filter((word) => !genericWord(word)).length;
        contained = own.length > 0 && common.length === own.length && specific > 0;
        if (!contained && specific < 2) continue;
        shared = common.length;
      }
      const next = [contained ? 1 : 0, shared, entry.role.employers ?? 0];
      if (!rank || ranksHigher(next, rank)) {
        best = entry.role;
        rank = next;
      }
    }
  return best;
}

function ranksHigher(next, current) {
  for (let i = 0; i < next.length; i++) if (next[i] !== current[i]) return next[i] > current[i];
  return false;
}
export function isGenericRole(role) {
  const field = roleFieldWords(role).map(singular);
  return field.length === 1 && genericWord(field[0]);
}

// One global phrase index replaces thousands of regex tests for every new title.
const aliasIndex = new Map(),
  chineseAliases = [];
let longestAlias = 1;
for (const { aliases } of entries)
  for (const alias of aliases) {
    if (alias.chinese) {
      chineseAliases.push(alias);
      continue;
    }
    longestAlias = Math.max(longestAlias, alias.tokens.length);
    if (!aliasIndex.has(alias.key)) aliasIndex.set(alias.key, []);
    aliasIndex.get(alias.key).push(alias);
  }
function titleParts(text, maxWords = longestAlias) {
  const raw = words(text),
    sequence = raw.map(singular);
  const grams = new Set(),
    hits = [];
  for (let i = 0; i < sequence.length; i++) {
    let key = "",
      literal = "";
    for (let j = i; j < sequence.length && j < i + maxWords; j++) {
      key += sequence[j];
      literal += raw[j];
      grams.add(key);
      for (const alias of aliasIndex.get(key) ?? [])
        hits.push({ alias, literal: alias.raw === literal, start: i, end: j });
    }
  }
  if (han.test(text))
    for (const alias of chineseAliases)
      if (text.includes(alias.text)) hits.push({ alias, literal: true, start: 0, end: 0 });
  return { text, grams, hits, sequence };
}
const fieldPresent = (parts, field) =>
  parts.grams.has(field) || (parts.hasChinese && parts.text.includes(field));
const matchers = new Map(),
  results = new Map(),
  arrayMatchers = new WeakMap();
const CACHE_LIMIT = 50_000;
export function clearTitleMatchCache() {
  results.clear();
}
export function getTitleMatcher(roles = []) {
  roles ??= [];
  const signature = roles.map((role) => role?.title ?? role).join("\0");
  const previous = arrayMatchers.get(roles);
  if (previous?.signature === signature) return previous.matcher;
  const titles = [...new Set(roles.map((role) => role?.title ?? role))].sort();
  const key = JSON.stringify(titles);
  let matcher = matchers.get(key);
  if (!matcher) {
    matcher = buildMatcher(titles, key);
    if (matchers.size >= 100) matchers.clear();
    matchers.set(key, matcher);
  }
  arrayMatchers.set(roles, { signature, matcher });
  return matcher;
}
function buildMatcher(roles, key) {
  const selected = roles.map((role) => {
    const title = normalize(role),
      entry = catalogRole(role);
    const direct = byTitle.get(title) ?? bySpelling.get(title);
    const aliases = direct ? entryById.get(direct.id).aliases : [];
    return {
      role,
      title,
      titleKey: compact(title),
      chinese: han.test(title),
      entry,
      direct,
      aliases,
      field: roleFieldWords(role).map(singular),
      generic: isGenericRole(role),
      keywords: entry?.keywords ?? [],
    };
  });
  const selectedFamilies = new Set(selected.map(({ entry }) => entry?.family).filter(Boolean));
  const familyEntries = entries.filter(({ role }) =>
    selected.some((s) => s.entry?.family === role.family && (!s.direct || s.direct.id !== role.id)),
  );
  const familyIds = new Set(familyEntries.map(({ role }) => role.id));
  const descriptions = new Map();
  const keywordTerms = [...new Set(selected.flatMap((s) => s.keywords).map(normalize))];
  const keywordKeys = new Set(keywordTerms.filter((term) => !han.test(term)).map(compact));
  const chineseKeywords = keywordTerms.filter((term) => han.test(term));
  const maxWords = Math.max(
    longestAlias,
    ...selected.map((s) => words(s.title).length),
    ...keywordTerms.map((term) => words(term).length),
  );
  function compute(text) {
    const parts = titleParts(text, maxWords);
    parts.hasChinese = han.test(text);
    const ownHitsById = new Map();
    for (const hit of parts.hits) {
      const id = hit.alias.role.id;
      if (!ownHitsById.has(id)) ownHitsById.set(id, []);
      ownHitsById.get(id).push(hit);
    }
    const foreign = parts.hits.filter(({ alias }) => !selectedFamilies.has(alias.role.family));
    function covered(field, ownAliases) {
      const joined = field.join("");
      const covering = foreign.filter((hit) => {
        if (!field.every((word) => hit.alias.tokens.includes(word))) return false;
        if (hit.alias.key.length <= joined.length) return false;
        // An exact own spelling at a separate location remains valid evidence.
        return !parts.hits.some(
          (own) =>
            ownAliases.includes(own.alias) &&
            own.literal &&
            (own.start < hit.start ||
              own.end > hit.end ||
              own.alias.key.length >= hit.alias.key.length),
        );
      });
      if (!covering.length) return false;
      // A title can name two occupations. Cover spans, not every occurrence of a
      // word: "Accounts Intern / Key Accounts Manager" still names accounting.
      return field.some((word) => {
        for (let start = 0; start < parts.sequence.length; start++) {
          let joined = "";
          for (let end = start; end < parts.sequence.length && joined.length < word.length; end++) {
            joined += parts.sequence[end];
            if (joined === word && !covering.some((hit) => start >= hit.start && end <= hit.end))
              return false;
          }
        }
        return true;
      });
    }
    const named = [];
    for (const s of selected) {
      const own = s.aliases;
      const ownHits = ownHitsById.get(s.direct?.id) ?? [];
      const complete =
        (s.chinese ? text.includes(s.title) : parts.grams.has(s.titleKey)) || ownHits.length > 0;
      let how = null;
      if (
        s.field.length &&
        s.field.every((word) => fieldPresent(parts, word)) &&
        !covered(s.field, own)
      )
        how = "words";
      if (!how)
        for (const alias of own) {
          if (
            alias.field.every((word) => fieldPresent(parts, word)) &&
            !covered(alias.field, own)
          ) {
            how = "alias";
            break;
          }
          if (
            (alias.chinese ? text.includes(alias.text) : parts.grams.has(alias.key)) &&
            !covered(alias.field, own)
          ) {
            how = "alias";
            break;
          }
        }
      if (how) named.push(Object.freeze({ role: s.role, how, specific: !s.generic || complete }));
    }
    let family = null;
    const familyHits = new Set();
    for (const { alias } of parts.hits)
      if (
        familyIds.has(alias.role.id) &&
        (alias.chinese || alias.tokens.length > 1) &&
        !covered(alias.field, entryById.get(alias.role.id).aliases)
      )
        familyHits.add(alias.role.id);
    if (familyHits.size) family = familyEntries.find(({ role }) => familyHits.has(role.id)).role;
    const keyword =
      [...parts.grams].some((gram) => keywordKeys.has(gram)) ||
      chineseKeywords.some((term) => text.includes(term));
    return Object.freeze({ named: Object.freeze(named), family, keyword });
  }
  return Object.freeze({
    key,
    match(title) {
      const text = normalize(title),
        cacheKey = key + "\0" + text;
      if (results.has(cacheKey)) return results.get(cacheKey);
      const result = compute(text);
      if (results.size >= CACHE_LIMIT) results.clear();
      results.set(cacheKey, result);
      return result;
    },
    descriptionFits(description) {
      if (!description) return false;
      const text = normalize(description);
      if (descriptions.has(text)) return descriptions.get(text);
      const result = selected.some((s) => matchingTerms(text, s.keywords, Infinity).length >= 2);
      if (descriptions.size >= CACHE_LIMIT) descriptions.clear();
      descriptions.set(text, result);
      return result;
    },
  });
}
export function titleNamesRole(title, role) {
  return getTitleMatcher([role]).match(title).named[0]?.how ?? null;
}
export function namedRoles(title, roles = []) {
  return getTitleMatcher(roles).match(title).named;
}
export function sameFamilySpelling(title, roles = []) {
  return getTitleMatcher(roles).match(title).family;
}
