// Turns a job title as posted into the plain role it names, so the same job written many ways
// is counted once: "Senior Accounts Executive (AP/AR) - Urgent!" becomes "accounts executive".
// Used only to build the role list; it is not part of the app.

const LEVEL = /\b(?:senior|snr|sr|junior|jnr|jr|principal|entry[- ]level|mid[- ]level)\b\.?/giu;
const NOISE = new RegExp(
  [
    String.raw`\b(?:urgent(?:ly)?|hiring|immediate(?:ly)?|immediate start|walk[- ]?in|interview|wanted|needed|required|vacanc(?:y|ies))\b`,
    String.raw`\b(?:up to|upto|basic|salary|attractive|bonus|commission|allowance|aws|incentives?)\b`,
    String.raw`\b(?:no exp(?:erience)?|fresh grad(?:uate)?s?(?: welcome)?|welcome)\b`,
    String.raw`\b(?:\d+(?:\.\d+)?\s*days?(?: work(?:ing)? week)?|day shift|night shift|rotating shift|shift|office hours|weekdays?|weekends?)\b`,
    String.raw`\b(?:full[- ]?time|part[- ]?time|ft|pt|contract(?:ual)?|temp(?:orary)?|permanent|perm|freelance|internship|intern|\d+\s*(?:months?|mths?|years?|yrs?))\b`,
    String.raw`\b(?:singapore|sg|hong kong|hk|kowloon|new territories|apac|asia pacific|asia|asean|global|regional|sea|emea|china|malaysia)\b`,
    String.raw`\b(?:jurong|tuas|woodlands|changi|tampines|orchard|cbd|raffles place|west|east|north|south|central|island[- ]wide|islandwide)\b`,
    String.raw`\b(?:mnc|sme|start[- ]?up|listed|reputable|established|leading|well[- ]known)\b(?:\s+(?:company|firm|group|bank|mnc))?`,
    String.raw`\$\s?[\d,.]+k?|\b\d[\d,.]*k\b|\bx\s?\d+\b|\b\d+\s?(?:pax|positions?|openings?|headcounts?)\b`,
  ].join("|"),
  "giu",
);
const ABBREVIATIONS = [
  [/\bexec\b\.?/giu, "executive"],
  [/\bmgr\b\.?/giu, "manager"],
  [/\basst\b\.?/giu, "assistant"],
  [/\bcoord\b\.?/giu, "coordinator"],
  [/\bengr\b\.?/giu, "engineer"],
  [/\btech\b(?=\s*$)/giu, "technician"],
  [/\brep\b\.?/giu, "representative"],
  [/\bacct\b\.?/giu, "accounts"],
  [/\bf ?& ?b\b/giu, "f&b"],
  [/\bfood and beverage\b/giu, "f&b"],
  [/\bhuman resources?\b/giu, "hr"],
  [/\badministrative\b/giu, "admin"],
  [/\badministration\b/giu, "admin"],
];
// Words that say a level or a kind of post rather than the work; a segment made only of these
// takes its field from the next segment ("Assistant Manager, Marketing").
const GENERIC = new Set([
  "manager",
  "executive",
  "assistant",
  "officer",
  "specialist",
  "associate",
  "coordinator",
  "director",
  "lead",
  "leader",
  "head",
  "supervisor",
  "analyst",
  "consultant",
  "staff",
  "team",
  "vp",
  "avp",
  "svp",
  "deputy",
  "of",
  "and",
]);

function clean(text) {
  return text
    .replace(/[^\p{L}\p{N}&+#./ ]+/gu, " ")
    .replace(/\s+/gu, " ")
    .replace(/^[\s./&]+|[\s./&]+$/gu, "")
    .trim();
}

export function normalizeTitle(raw) {
  let text = String(raw ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase("en")
    .replace(/\([^)]*\)|\[[^\]]*\]|\{[^}]*\}|（[^）]*）|【[^】]*】/gu, " ");
  for (const [pattern, value] of ABBREVIATIONS) text = text.replace(pattern, value);
  // A title often adds a team, place or pitch after a dash, bar, comma or colon.
  const segments = text
    .split(/\s[-–—|:]\s|[|,;:@]|\s[-–—]|\s\/\s/u)
    .map((part) => clean(part.replace(NOISE, " ").replace(LEVEL, " ")))
    .filter(Boolean);
  if (!segments.length) return "";
  let title = segments[0];
  const words = title.split(" ");
  if (words.every((word) => GENERIC.has(word)) && segments[1]) title = `${segments[1]} ${title}`;
  title = title
    // A level before a post: assistant manager, deputy director, head of.
    .replace(/\b(?:assistant|deputy|associate|vice)\s+(manager|director)\b/gu, "$1")
    .replace(/^head of\s+(.+)$/u, "$1 manager")
    .replace(/\b(?:i{1,3}|iv|[1-4])$/u, "")
    // "Accounts / Admin Executive" names two jobs; the first is kept.
    .replace(/^([\p{L}&]+)\s*\/\s*[\p{L}&]+\s+/u, "$1 ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!title || title.split(" ").every((word) => GENERIC.has(word))) return "";
  return title.length > 60 ? "" : title;
}

// Words that name a level of the same job: "marketing executive", "marketing specialist" and
// "marketing assistant" are one role for searching.
const SAME_JOB_ENDINGS = new Set([
  "executive",
  "specialist",
  "associate",
  "officer",
  "coordinator",
  "assistant",
  "representative",
]);

export function titleStem(title) {
  const words = title.split(" ");
  const last = words.at(-1);
  if (words.length < 2 || !SAME_JOB_ENDINGS.has(last)) return title;
  return words.slice(0, -1).join(" ");
}
