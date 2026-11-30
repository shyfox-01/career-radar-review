// The one record format of the application helper's memory, its kinds, and who may write each
// kind. Only the person writes what is about them; the program writes what it checked on a
// page; the agent writes only its own notes and site know-how it proposes. A record moved in
// from an older file keeps the old object as its `content`, unchanged, so the older shapes can
// be rebuilt exactly (views.js).
import { createHash } from "node:crypto";
import { computedStatusValue } from "./time.js";

export const MEMORY_VERSION = 1;
export const RECORD_TYPES = Object.freeze(["fact", "episode", "procedure", "chunk"]);
export const WRITER_ROLES = Object.freeze(["person", "program", "agent", "migration"]);

// type/subtype → who may create or change it. "migration" (moving older files in, or taking
// back a mirror an older version changed) may write every kind and is not listed.
export const WRITERS = Object.freeze({
  "fact/about_you": Object.freeze(["person"]),
  "fact/bank_extra": Object.freeze(["person", "program"]),
  "episode/company_answer": Object.freeze(["person", "program"]),
  "episode/application": Object.freeze(["program"]),
  "procedure/question_type": Object.freeze(["person"]),
  "procedure/wording": Object.freeze(["person"]),
  "procedure/template": Object.freeze(["person"]),
  "procedure/types_extra": Object.freeze(["person", "program"]),
  "procedure/choice": Object.freeze(["program"]),
  "procedure/site_knowhow": Object.freeze(["program", "agent"]),
  "procedure/agent_note": Object.freeze(["agent"]),
  "procedure/form_memory": Object.freeze(["program"]),
  "procedure/account": Object.freeze(["program"]),
  "procedure/review_stats": Object.freeze(["program"]),
  "chunk/resume_chunk": Object.freeze(["program"]),
});
export const KINDS = Object.freeze(Object.keys(WRITERS));
export const kindOf = (record) => `${record?.type}/${record?.subtype}`;

// Kinds the older files are rebuilt from. They are never archived: an archived template or
// answer would drop out of the rebuilt file, and the older version reading it would lose it.
export const VIEW_KINDS = Object.freeze(
  new Set([
    "fact/about_you",
    "fact/bank_extra",
    "episode/company_answer",
    "procedure/question_type",
    "procedure/wording",
    "procedure/template",
    "procedure/types_extra",
    "procedure/choice",
  ]),
);
// Kinds put away after half a year without use (they stay on disk and can come back).
export const ARCHIVABLE = Object.freeze(
  new Set([
    "episode/application",
    "procedure/site_knowhow",
    "procedure/agent_note",
    "procedure/form_memory",
    "procedure/review_stats",
  ]),
);
export const ARCHIVE_AFTER_DAYS = 183;
export const AGENT_NOTE_LIMIT = 600;

export class MemoryWriteError extends Error {
  constructor(message, code = "memory_write") {
    super(message);
    this.code = code;
  }
}

const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const contentHash = (value) => hash(value ?? null);
// Stable ids: the same item moved in twice gets the same id, so a migration is repeatable.
export const recordId = (kind, key) => `m_${hash([kind, key]).slice(0, 12)}`;

const DAY = /^\d{4}-\d{2}(?:-\d{2})?$/u;
const SCOPE_KEYS = ["org", "market", "jobType", "site", "role"];
export function normalizeRecordScope(scope) {
  if (!scope || scope === "global" || scope.level === "global") return { level: "global" };
  const out = {};
  for (const key of SCOPE_KEYS)
    if (typeof scope[key] === "string" && scope[key].trim()) out[key] = scope[key].trim();
  return Object.keys(out).length ? out : { level: "global" };
}

export function makeRecord({
  id,
  type,
  subtype,
  content,
  source = { kind: "program" },
  confirmedAt = null,
  scope,
  validFrom = null,
  validUntil = null,
  basis = [],
  order = 0,
  supersededBy = null,
  archivedAt = null,
  at,
  by,
}) {
  const kind = `${type}/${subtype}`;
  return {
    id: id ?? recordId(kind, contentHash(content)),
    type,
    subtype,
    content: structuredClone(content),
    source: { ...source, at: source.at ?? at ?? null },
    confirmedAt,
    scope: normalizeRecordScope(scope),
    validFrom,
    validUntil,
    supersededBy,
    basis: [...basis].map(String),
    use: { count: 0, lastAt: null },
    archivedAt,
    rev: 1,
    history: [{ rev: 1, at: at ?? null, by: by ?? "program", change: "created" }],
    order,
  };
}

export function validateRecord(record) {
  if (!record || typeof record !== "object") throw new MemoryWriteError("Invalid memory record");
  if (typeof record.id !== "string" || !/^m_[\w-]{4,64}$/u.test(record.id))
    throw new MemoryWriteError("Invalid memory record id");
  if (!RECORD_TYPES.includes(record.type) || !WRITERS[kindOf(record)])
    throw new MemoryWriteError(`Unknown memory record kind ${kindOf(record)}`);
  if (!("content" in record)) throw new MemoryWriteError("Memory record without content");
  for (const key of ["validFrom", "validUntil"])
    if (record[key] != null && !DAY.test(String(record[key])))
      throw new MemoryWriteError(`Invalid ${key}`);
  if (!Array.isArray(record.basis) || !Array.isArray(record.history))
    throw new MemoryWriteError("Invalid memory record");
  if (kindOf(record) === "procedure/agent_note") {
    const text = String(record.content?.text ?? "");
    if (text.length > AGENT_NOTE_LIMIT)
      throw new MemoryWriteError("An agent note is at most 600 characters", "agent_note_long");
  }
  return record;
}

// What only the person may decide about a saved answer: its value, kind and scope, and when they
// confirmed it. The program may keep its own bookkeeping on the same fact (when it was last
// used, a confirmation put on hold while a new resume waits for review).
const protectedPart = (fact) =>
  JSON.stringify([
    fact?.value ?? null,
    fact?.valueType ?? null,
    fact?.kind ?? null,
    fact?.scope ?? null,
    (fact?.variants ?? []).map((v) => v?.value ?? null),
  ]);

// Whether `by` may write `next` over `prior` (null for a new record, or `next` null for a
// removal). Throws a MemoryWriteError when not.
export function checkWriter(by, prior, next) {
  if (!WRITER_ROLES.includes(by))
    throw new MemoryWriteError(`Unknown writer ${by}`, "memory_writer");
  const record = next ?? prior;
  const kind = kindOf(record);
  if (next && kind === "fact/about_you" && computedStatusValue(next.content?.value))
    throw new MemoryWriteError(
      "A status worked out from dates is never saved as an answer",
      "computed_status",
    );
  if (by === "migration") return;
  if (WRITERS[kind]?.includes(by)) return;
  if (kind === "fact/about_you" && by === "program" && prior && next) {
    const before = prior.content ?? {};
    const after = next.content ?? {};
    const confirmed = after.confirmedAt ?? null;
    if (
      protectedPart(before) === protectedPart(after) &&
      (confirmed === null ||
        confirmed === (before.confirmedAt ?? null) ||
        confirmed === prior.confirmedAt)
    )
      return;
  }
  throw new MemoryWriteError(
    `${by} may not write ${kind} / 这类记忆不能由${by === "agent" ? "助手" : "程序"}写入`,
    "memory_writer",
  );
}
