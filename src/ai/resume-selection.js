// Which lines of a resume the AI sees. The AI is given a fixed number of characters; a
// longer resume is not simply cut at the end, where skills and certificates usually are.
// Instead the lines are chosen in this order, and sent in their original order:
//   1. section headings;
//   2. everything under skills, competencies, languages, certificates and licences;
//   3. everything under education;
//   4. the other lines that are not description points: each entry's employer, role and
//      dates, and the lines above the first heading;
//   5. description points, one from every entry before a second from any, so that each
//      internship, project or activity is described. A point wrapped over several lines by
//      the PDF is taken whole or not at all.
// A resume with no recognisable heading is cut in its own order, as one block.

const LEADING_MARKS = /^[\s•●▪◦·*\-–—]+/u;
const POINT_START = /^\s*(?:[•●▪◦·*\-–—]|\d{1,2}[.)、）](?!\d))\s*/u;
const DATED = /(?:19|20)\d{2}|\b(?:present|current|now|today)\b|至今|现在|目前/iu;

const ENGLISH_HEADINGS = new Set(
  `education|education background|educational background|academic background|academic qualifications|qualifications
  experience|work experience|working experience|professional experience|relevant experience|employment|employment history
  work history|career history|internship|internships|internship experience|work and internship experience
  work & internship experience|internship and work experience|internship & work experience|projects|project
  project experience|projects experience|academic projects|selected projects|research|research experience
  publications|publication|papers|campus experience|campus involvement|leadership|leadership experience
  leadership and activities|leadership & activities|activities|extracurricular activities|co-curricular activities
  cca|volunteering|volunteer experience|community service|clinical placements|clinical placement|placements
  placement|clinical experience|practicum|skills|skill|technical skills|key skills|core skills|hard skills
  skills and interests|skills & interests|skills and languages|skills & languages|skills and certifications
  skills & certifications|core competencies|core competency|competencies|key competencies|languages|language
  language skills|certifications|certification|certificates|certificate|licences|licenses|licence|license
  licences and certifications|licences & certifications|licenses and certifications|licenses & certifications
  certifications and licences|certifications & licences|certifications and licenses|certifications & licenses
  awards|awards and honours|awards & honours|awards and honors|awards & honors|honours|honors|honours and awards
  honours & awards|honors and awards|honors & awards|achievements|summary|profile|professional summary|objective
  career objective|interests|additional information|training|courses|tools|portfolio|references`
    .split(/\s*[|\n]\s*/u)
    .filter(Boolean),
);
const CHINESE_HEADING = /^[\p{Script=Han}/／、&与及和·\s]{2,12}$/u;
const CHINESE_HEADING_WORDS =
  /教育|学历|实习|工作|项目|校园|社团|学生工作|科研|研究|论文|发表|技能|证书|语言|能力|获奖|荣誉|奖项|评价|简介|培训|志愿|经历|专业|兴趣/u;

const SKILLS_SECTION =
  /skill|competenc|language|certific|licen[cs]|tool|technical|qualification|additional|技能|能力|证书|语言|资格|执照|技术/iu;
const EDUCATION_SECTION = /education|academic background|academic qualification|教育|学历/iu;

const clean = (raw) => raw.replace(LEADING_MARKS, "").replace(/\s+/gu, " ").trim();
const key = (line) => line.toLocaleLowerCase("en");

function headingOf(line) {
  if (line.length > 45 || /\d/u.test(line)) return null;
  const bare = line.replace(/[:：]$/u, "").trim();
  if (ENGLISH_HEADINGS.has(key(bare))) return bare;
  // An all-capital line: "WORK & INTERNSHIP EXPERIENCE".
  if (/^[A-Z][A-Z &/,'’+-]{3,44}$/u.test(bare) && /[A-Z]{4}/u.test(bare)) return bare;
  if (CHINESE_HEADING.test(bare) && CHINESE_HEADING_WORDS.test(bare)) return bare;
  return null;
}

// A short line in title case, or a short Chinese line without closing punctuation, reads as
// an employer or role name rather than the end of a wrapped sentence.
function looksLikeName(line) {
  if (/\p{Script=Han}/u.test(line)) return line.length <= 16 && !/[。；;，,、]$/u.test(line);
  const words = line.split(/\s+/u).filter((word) => /\p{L}/u.test(word));
  if (!words.length || words.length > 8) return false;
  return words.every(
    (word) => /^[\p{Lu}(“"'&]/u.test(word) || /^(?:and|of|in|for|the|at|to|de|du|von)$/u.test(word),
  );
}

function percentile(values, share) {
  if (!values.length) return 0;
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
}

function inOrderUntilFull(lines, limit) {
  const kept = [];
  let size = 0;
  for (const { text } of lines) {
    if (size + text.length + 1 > limit) break;
    kept.push(text);
    size += text.length + 1;
  }
  return kept.join("\n");
}

export function selectResumeLines(text, limit) {
  const rawLines = String(text ?? "").split(/\r?\n/u);
  const pointWidths = rawLines.filter((raw) => POINT_START.test(raw)).map((raw) => raw.length);
  const wrapWidth = percentile(
    pointWidths.length ? pointWidths : rawLines.map((raw) => raw.length),
    0.9,
  );

  const rows = [];
  const seen = new Set();
  let section = "top";
  let entry = 0;
  let item = null;
  let previous = null;
  let items = 0;
  for (const raw of rawLines) {
    const line = clean(raw);
    if (!line) {
      item = null;
      continue;
    }
    if (seen.has(key(line))) continue;
    seen.add(key(line));
    const pointStart = POINT_START.test(raw);
    const heading = pointStart ? null : headingOf(line);
    let row;
    if (heading) {
      section = SKILLS_SECTION.test(heading)
        ? "skills"
        : EDUCATION_SECTION.test(heading)
          ? "education"
          : "other";
      entry += 1;
      item = null;
      row = { text: line, kind: "heading", section, entry };
    } else if (pointStart) {
      item = ++items;
      row = { text: line, kind: "point", section, entry, item };
    } else if (
      item !== null &&
      previous?.kind === "point" &&
      !DATED.test(line) &&
      (/^[a-z]/u.test(line) || (previous.width >= wrapWidth * 0.6 && !looksLikeName(line)))
    ) {
      // The rest of a point the PDF wrapped onto the next line.
      row = { text: line, kind: "point", section, entry, item };
    } else {
      if (previous?.kind === "point") entry += 1;
      item = null;
      row = { text: line, kind: "line", section, entry };
    }
    row.width = raw.length;
    rows.push(row);
    previous = row;
  }

  const total = rows.reduce((size, row) => size + row.text.length + 1, 0);
  if (total <= limit || !rows.some((row) => row.kind === "heading"))
    return inOrderUntilFull(rows, limit);

  const chosen = new Set();
  let room = limit;
  const take = (group) => {
    const cost = group.reduce((size, row) => size + row.text.length + 1, 0);
    if (cost > room) return false;
    for (const row of group) chosen.add(row);
    room -= cost;
    return true;
  };
  // Rows of one point travel together.
  const groups = [];
  for (const row of rows) {
    const last = groups.at(-1);
    if (row.item !== undefined && last?.[0].item === row.item) last.push(row);
    else groups.push([row]);
  }
  const pass = (accept) => {
    for (const group of groups) if (!chosen.has(group[0]) && accept(group[0])) take(group);
  };
  pass((row) => row.kind === "heading");
  pass((row) => row.section === "skills");
  pass((row) => row.section === "education");
  pass((row) => row.kind === "line");
  // Description points, a round at a time: the first point of every entry, then the second.
  const byEntry = new Map();
  for (const group of groups) {
    if (chosen.has(group[0]) || group[0].kind !== "point") continue;
    if (!byEntry.has(group[0].entry)) byEntry.set(group[0].entry, []);
    byEntry.get(group[0].entry).push(group);
  }
  const rounds = Math.max(0, ...[...byEntry.values()].map((points) => points.length));
  for (let round = 0; round < rounds; round += 1)
    for (const points of byEntry.values()) if (points[round]) take(points[round]);

  return rows
    .filter((row) => chosen.has(row))
    .map((row) => row.text)
    .join("\n");
}
