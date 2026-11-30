// One application's job description, as working memory for that application only: cut into
// sections (what the job does, what it asks for, the company, benefits, the rest) and kept in
// apply/context/<application>.json while the application runs. It never enters long-term
// memory, since a job description is about one job; when the application ends the file is
// deleted and only the title and a hash stay in its episode record.
import path from "node:path";
import { createHash } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { createJsonFileRepository } from "../store/json-file.js";
import { lexicalWords } from "./retrieve.js";

export const JOB_SECTION_KINDS = Object.freeze([
  "responsibilities",
  "requirements",
  "company",
  "benefits",
  "other",
]);
export const MAX_SECTION_CHARS = 1500;

const HEADINGS = [
  [
    "responsibilities",
    "responsibilities|key responsibilities|job responsibilities|duties|key duties|job duties|what you'll do|what you will do|what you’ll do|the role|about the role|role overview|job description|your role|your responsibilities|day to day|a day in the life|scope of work|职责|岗位职责|工作职责|工作内容|职位描述|岗位描述",
  ],
  [
    "requirements",
    "requirements|job requirements|qualifications|minimum qualifications|preferred qualifications|basic qualifications|what we're looking for|what we are looking for|what you'll need|what you will need|what you bring|who you are|about you|skills and experience|you have|must have|nice to have|任职要求|岗位要求|任职资格|职位要求|我们希望你|你需要",
  ],
  [
    "company",
    "about us|about the company|about the team|who we are|our company|company overview|our story|our mission|关于我们|公司介绍|公司简介|团队介绍|我们是谁",
  ],
  [
    "benefits",
    "benefits|perks|what we offer|why join us|why you'll love working here|compensation|perks and benefits|福利|福利待遇|薪酬福利|我们提供",
  ],
];
const fold = (text) =>
  String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s:：|·•\-–—_*#!?()（）【】]+/gu, " ")
    .trim();
const HEADING_MAP = new Map(
  HEADINGS.flatMap(([kind, words]) => words.split("|").map((w) => [fold(w), kind])),
);

export function jobHeadingKind(line) {
  const text = String(line ?? "").trim();
  if (!text || text.length > 60) return null;
  const key = fold(text);
  if (HEADING_MAP.has(key)) return HEADING_MAP.get(key);
  for (const [word, kind] of HEADING_MAP)
    if (word.length >= 5 && key.startsWith(`${word} `) && key.split(" ").length <= 6) return kind;
  return null;
}

// A section longer than the cap, cut between sentences (or lines).
function cutLong(text) {
  if (text.length <= MAX_SECTION_CHARS) return [text];
  const parts = text.split(/(?<=[.!?。！？])\s+|\n+/u).filter((p) => p.trim());
  const out = [];
  let current = "";
  for (const part of parts) {
    if (current && current.length + part.length + 1 > MAX_SECTION_CHARS) {
      out.push(current.trim());
      current = "";
    }
    // One sentence longer than the cap: cut it hard.
    for (let i = 0; i < part.length; i += MAX_SECTION_CHARS) {
      const piece = part.slice(i, i + MAX_SECTION_CHARS);
      if (piece.length === MAX_SECTION_CHARS) out.push(piece);
      else current += `${current ? " " : ""}${piece}`;
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

// The sections of a job description. Without known headings, each paragraph is "other".
export function splitJobDescription(text) {
  const lines = String(text ?? "")
    .replace(/\r\n?/gu, "\n")
    .split("\n");
  const raw = [];
  let current = null;
  for (const line of lines) {
    const kind = jobHeadingKind(line);
    if (kind) {
      current = { kind, heading: line.trim(), lines: [] };
      raw.push(current);
      continue;
    }
    if (!current) {
      current = { kind: "other", heading: "", lines: [] };
      raw.push(current);
    }
    current.lines.push(line);
  }
  const sections = [];
  for (const s of raw) {
    const body = s.lines.join("\n").trim();
    if (!body) continue;
    // Untitled text: one section per paragraph.
    const blocks = s.kind === "other" && !s.heading ? body.split(/\n\s*\n/u) : [body];
    for (const block of blocks)
      for (const piece of cutLong(block.trim()))
        if (piece) sections.push({ kind: s.kind, heading: s.heading, text: piece });
  }
  return sections.map((s, i) => ({ id: `j_${i + 1}`, ...s }));
}

const sha = (value) => createHash("sha256").update(String(value)).digest("hex");

// The working memory of one application, from the saved job (description, requirements,
// skills from the search) or, when the search kept none, from the job page's own text.
export function buildJobContext({ app = {}, job = null, pageText = "" } = {}) {
  const saved = [job?.description, job?.requirements, job?.skills]
    .map((v) => (Array.isArray(v) ? v.join(", ") : v))
    .filter((v) => typeof v === "string" && v.trim());
  const takenFrom = saved.length ? "saved_job" : pageText.trim() ? "page" : null;
  if (!takenFrom) return null;
  const text = takenFrom === "saved_job" ? saved.join("\n\n") : pageText;
  return {
    applicationId: app.id ?? null,
    jobId: app.jobId ?? job?.id ?? null,
    title: app.title ?? job?.title ?? null,
    org: app.org ?? job?.company ?? null,
    takenFrom,
    sha256: sha(text),
    sections: splitJobDescription(text),
  };
}

// The sections that bear on one question: by shared words, at most `limit`, only those of
// the kinds asked for. Each one numbered for citing, like a fact.
export function relevantSections(context, question, { limit = 3, kinds = null } = {}) {
  if (!context?.sections?.length) return [];
  const asked = lexicalWords(question);
  return context.sections
    .filter((s) => !kinds || kinds.includes(s.kind))
    .map((s, order) => {
      let score = 0;
      for (const w of lexicalWords(`${s.heading} ${s.text}`)) if (asked.has(w)) score++;
      return { s, order, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map((x) => x.s);
}

const fileName = (applicationId) => `${sha(applicationId).slice(0, 24)}.json`;

// Where each application's working memory is kept; in memory only without a data folder.
export function createJobContextStore(dataRoot = null) {
  const folder = dataRoot ? path.resolve(dataRoot, "context") : null;
  const kept = new Map();
  return {
    async save(applicationId, context) {
      if (!applicationId || !context) return;
      if (!folder) return void kept.set(applicationId, structuredClone(context));
      await createJsonFileRepository(path.join(folder, fileName(applicationId))).save(context);
    },
    async load(applicationId) {
      if (!folder) return structuredClone(kept.get(applicationId) ?? null);
      try {
        return JSON.parse(await readFile(path.join(folder, fileName(applicationId)), "utf8"));
      } catch {
        return null;
      }
    },
    async remove(applicationId) {
      if (!folder) return void kept.delete(applicationId);
      await rm(path.join(folder, fileName(applicationId)), { force: true });
    },
    folder,
  };
}
