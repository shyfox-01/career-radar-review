// The application helper's one memory store: `apply/memory.json`, a list of typed records
// (records.js). Everything the helper keeps between applications lives here: what the person
// confirmed about themselves, answers kept for one company, question types and templates,
// choices confirmed on pages, site accounts and know-how, form memory, and the resume in
// chunks. One application's own working memory (its job description) is kept apart
// (job-context.js) and deleted when the application ends.
//
// In 0.12 the older files (the answer bank and choice list in runtime.json, and
// question-types.json) are still written as mirrors of these records, so an older version can
// be installed again. A mirror that changed while this store was not looking (an older version
// ran, or the app stopped between the two writes) is taken back in on the next start; the
// mirror is always the later of the two.
import path from "node:path";
import { readFile, rename, writeFile, mkdir } from "node:fs/promises";
import { createJsonFileRepository } from "../../store/json-file.js";
import { createApplyStore } from "../storage.js";
import { emptyQuestionTypes } from "../question-types.js";
import {
  ARCHIVABLE,
  ARCHIVE_AFTER_DAYS,
  MEMORY_VERSION,
  MemoryWriteError,
  checkWriter,
  kindOf,
  makeRecord,
  normalizeRecordScope,
  validateRecord,
} from "./records.js";
import { buildView, syncCollection } from "./views.js";
import { emptyMemory, migrate, migrationBackup, mirrorSha } from "./migrate.js";
import { lexicalRanker, recordText, validRanker } from "./rank.js";
import { validOn } from "./time.js";
import { estimateTokens } from "../../ai/screen.js";
import { createSerial } from "../../../public/serial.js";

export const MEMORY_FILE = "memory.json";
export const MEMORY_NOTICES = Object.freeze({
  newer: "记忆库来自更新的版本，这一版不会改动它；申请助手先按旧的答案库工作。",
  rebuilt: "记忆库文件读不出来，已从答案库的镜像重建；原文件已另存。",
});

const stamp = (at) => String(at).replace(/[:.]/gu, "-");
const day = (at) => String(at).slice(0, 10);
const daysBetween = (a, b) => (Date.parse(day(b)) - Date.parse(day(a))) / 86_400_000;

function validDocument(doc) {
  return (
    doc &&
    typeof doc === "object" &&
    !Array.isArray(doc) &&
    Number.isInteger(doc.version) &&
    Array.isArray(doc.records) &&
    doc.meta &&
    typeof doc.meta === "object"
  );
}

// `dataRoot` is the helper's data folder (where runtime.json lives); without one the store is
// kept in memory only (tests, and a runner given no store). With `ownTypes` the store also
// keeps the person's question types (and mirrors them to question-types.json).
export function createMemoryStore({
  dataRoot = null,
  now = () => new Date().toISOString(),
  ranker = lexicalRanker,
  ownTypes = Boolean(dataRoot),
} = {}) {
  if (!validRanker(ranker)) throw new TypeError("A ranker needs score(queryText, record)");
  const file = dataRoot ? path.resolve(dataRoot, MEMORY_FILE) : null;
  const repository = file ? createJsonFileRepository(file) : null;
  const typesFile =
    dataRoot && ownTypes
      ? createApplyStore(dataRoot, "question-types.json", emptyQuestionTypes())
      : null;
  let memoryTypes = ownTypes && !dataRoot ? emptyQuestionTypes() : undefined;
  let doc = null;
  let disabled = false;
  let notice = null;
  let opening = null;
  let activeRanker = ranker;
  // The values the store was opened with, used while it is disabled (a newer version's file).
  let passthrough = {};

  const serial = createSerial();
  async function persist() {
    if (repository && !disabled) await repository.save(doc);
  }
  async function writeSide(name, value) {
    if (!dataRoot) return;
    await mkdir(dataRoot, { recursive: true });
    // "wx": never over an earlier backup.
    await writeFile(path.join(dataRoot, name), `${JSON.stringify(value, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
  }
  async function readTypes() {
    if (typesFile) return typesFile.load();
    return memoryTypes;
  }
  async function readDocument() {
    if (!file) return { status: "missing" };
    let text;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") return { status: "missing" };
      throw error;
    }
    try {
      const parsed = JSON.parse(text);
      if (!validDocument(parsed)) return { status: "broken" };
      if (parsed.version > MEMORY_VERSION) return { status: "newer" };
      parsed.records.forEach(validateRecord);
      return { status: "ok", doc: parsed };
    } catch {
      return { status: "broken" };
    }
  }

  // Opens the store against the older data (runtime.json as read): moves it in on first use,
  // takes back a mirror that changed, and rebuilds from the mirrors when the file is broken.
  async function open({ runtime = {} } = {}) {
    if (doc || disabled) return { status: disabled ? "newer" : "open", notice };
    if (!opening)
      opening = serial(async () => {
        const at = now();
        const types = ownTypes ? await readTypes() : undefined;
        const read = await readDocument();
        if (read.status === "newer") {
          disabled = true;
          notice = { code: "memory_newer", message: MEMORY_NOTICES.newer };
          passthrough = { bank: runtime.bank, choices: runtime.choiceMemory, types };
          return { status: "newer", notice };
        }
        if (read.status === "broken") {
          await rename(file, `${file.replace(/\.json$/u, "")}.broken-${stamp(at)}.json`);
          notice = { code: "memory_rebuilt", message: MEMORY_NOTICES.rebuilt };
        }
        if (read.status === "ok") {
          doc = read.doc;
          // A mirror newer than the records: take it back in, keeping every record's id.
          let changed = false;
          for (const [name, value] of [
            ["bank", runtime.bank],
            ["choices", runtime.choiceMemory],
            ...(ownTypes ? [["types", types]] : []),
          ]) {
            if (doc.meta.mirror?.[name] === mirrorSha(value)) continue;
            const result = syncCollection(name, doc.records, value, { by: "migration", at });
            doc.records = result.records;
            doc.meta.layout[name] = result.layout;
            (doc.meta.mirror ??= {})[name] = mirrorSha(value);
            changed = true;
          }
          if (changed) {
            doc.meta.retakenAt = at;
            await persist();
          }
          return { status: changed ? "retaken" : "open", notice };
        }
        // First use (or a rebuild): back up the older parts, then move them in.
        const hasOld =
          runtime.bank !== undefined || runtime.choiceMemory !== undefined || types !== undefined;
        if (hasOld && read.status === "missing")
          await writeSide(`memory-migration-backup-${stamp(at)}.json`, {
            ...migrationBackup({ runtime, types }),
            takenAt: at,
          });
        doc = migrate({ runtime, types, at });
        await persist();
        return { status: read.status === "broken" ? "rebuilt" : "migrated", notice };
      });
    return opening;
  }
  const isOpen = () => Boolean(doc) && !disabled;
  const records = () => doc?.records ?? [];

  async function syncPart(name, value, { by = "program" } = {}) {
    if (!isOpen()) {
      if (disabled) passthrough[name] = structuredClone(value);
      return false;
    }
    return serial(async () => {
      const sha = mirrorSha(value);
      if (doc.meta.mirror?.[name] === sha) return false;
      const result = syncCollection(name, doc.records, value, { by, at: now() });
      doc.records = result.records;
      doc.meta.layout[name] = result.layout;
      doc.meta.mirror[name] = sha;
      await persist();
      return result.changed;
    });
  }
  const view = (name) =>
    disabled
      ? structuredClone(passthrough[name])
      : doc
        ? buildView(name, doc.records, doc.meta.layout[name])
        : undefined;

  function find(id) {
    return records().find((r) => r.id === id) ?? null;
  }

  // Whether a record is in play for a question: of the kinds asked, not replaced, not put
  // away, still valid today, and global or of this company, market, kind of job or site.
  function inScope(record, scope = {}) {
    const s = record.scope ?? { level: "global" };
    if (s.level === "global") return true;
    for (const key of ["org", "market", "jobType", "site", "role"])
      if (s[key] && s[key] !== scope[key]) return false;
    return true;
  }

  const api = {
    open,
    get isOpen() {
      return isOpen();
    },
    get disabled() {
      return disabled;
    },
    notice: () => notice,
    // Older shapes, rebuilt from the records (views.js).
    bankView: () => view("bank"),
    typesView: () => view("types"),
    choicesView: () => view("choices"),
    // The adapters batch-1 code writes through: hand back the whole new object.
    syncBank: (bank, options) => syncPart("bank", bank, options),
    // Throws, changing nothing, when `by` may not make the changes `bank` holds.
    checkBank(bank, { by = "program" } = {}) {
      if (!isOpen() || doc.meta.mirror?.bank === mirrorSha(bank)) return;
      syncCollection("bank", doc.records, bank, { by, at: now() });
    },
    syncChoices: (choices) => syncPart("choices", choices, { by: "program" }),
    syncTypes: (types, options) => syncPart("types", types, { by: "person", ...options }),
    applyBankChange: (_before, after, options) => syncPart("bank", after, options),
    applyTypesChange: (_before, after, options) => syncPart("types", after, options),
    applyChoicesChange: (_before, after) => syncPart("choices", after, { by: "program" }),

    // A question-types store over this memory, for questionTypesOver in question-types.js:
    // question-types.json is written first, as the mirror, then the records.
    typesStore() {
      return {
        // Before the runner opened the store (it opens it with runtime.json first), the file
        // itself is read and written; the next open takes the change in.
        load: async () =>
          isOpen() || disabled
            ? (view("types") ?? emptyQuestionTypes())
            : ((await readTypes()) ?? emptyQuestionTypes()),
        update: async (change) => {
          const before =
            isOpen() || disabled
              ? (view("types") ?? emptyQuestionTypes())
              : ((await readTypes()) ?? emptyQuestionTypes());
          const next = await change(structuredClone(before));
          if (typesFile) await typesFile.update(() => structuredClone(next));
          else memoryTypes = structuredClone(next);
          await syncPart("types", next, { by: "person" });
          return structuredClone(next);
        },
      };
    },

    get: (id) => structuredClone(find(id)),
    all: () => structuredClone(records()),
    // Adds or replaces one record as written by `by` (person, program or agent).
    put: (input, { by } = {}) =>
      serial(async () => {
        if (!isOpen()) throw new MemoryWriteError("Memory is not open", "memory_closed");
        const at = now();
        const prior = input.id ? find(input.id) : null;
        const record = prior
          ? {
              ...prior,
              ...structuredClone(input),
              scope: normalizeRecordScope(input.scope ?? prior.scope),
              rev: prior.rev + 1,
              history: [
                ...prior.history,
                {
                  rev: prior.rev + 1,
                  at,
                  by,
                  change: input.supersededBy
                    ? "superseded"
                    : input.archivedAt
                      ? "archived"
                      : "edited",
                },
              ].slice(-50),
            }
          : { ...makeRecord({ ...input, at, by }), ...(input.view ? { view: input.view } : {}) };
        validateRecord(record);
        checkWriter(by, prior, record);
        doc.records = prior
          ? doc.records.map((r) => (r.id === prior.id ? record : r))
          : [...doc.records, record];
        await persist();
        return structuredClone(record);
      }),
    remove: (id, { by } = {}) =>
      serial(async () => {
        const prior = find(id);
        if (!prior) return false;
        checkWriter(by, prior, null);
        doc.records = doc.records.filter((r) => r.id !== id);
        await persist();
        return true;
      }),
    // Records written into a page or confirmed by the person: one more use each. Only being
    // found does not count.
    touch: (ids, { at = now() } = {}) =>
      serial(async () => {
        if (!isOpen()) return 0;
        const set = new Set(ids);
        let n = 0;
        for (const r of doc.records)
          if (set.has(r.id) || set.has(r.content?.id)) {
            r.use = { count: (r.use?.count ?? 0) + 1, lastAt: day(at) };
            n++;
          }
        if (n) await persist();
        return n;
      }),

    // Records for one question: of these kinds, in scope, current, ranked by the ranker and
    // cut to `limit` and `tokenBudget`. Each comes with the one line it is shown by.
    query({
      types: kinds,
      subtypes,
      scope = {},
      text = "",
      limit = 8,
      tokenBudget = Infinity,
      includeArchived = false,
      today = now(),
      minScore = 0,
    } = {}) {
      const asked = records().filter(
        (r) =>
          (!kinds || kinds.includes(r.type)) &&
          (!subtypes || subtypes.includes(r.subtype)) &&
          !r.supersededBy &&
          (includeArchived || !r.archivedAt) &&
          validOn(r, today) &&
          inScope(r, scope),
      );
      const ranked = asked
        .map((record, i) => ({ record, i, score: text ? activeRanker.score(text, record) : 0 }))
        .filter((x) => x.score >= minScore)
        .sort((a, b) => b.score - a.score || a.record.order - b.record.order || a.i - b.i);
      const out = [];
      let used = 0;
      for (const { record, score } of ranked) {
        if (out.length >= limit) break;
        const line = memoryLine(record);
        const cost = estimateTokens(line);
        if (used + cost > tokenBudget) continue;
        used += cost;
        out.push({ ...structuredClone(record), score, line });
      }
      return out;
    },
    setRanker(next) {
      if (!validRanker(next)) throw new TypeError("A ranker needs score(queryText, record)");
      activeRanker = next;
    },

    // Puts away records of the kinds that may be archived when unused for half a year.
    archiveSweep: ({ today = now() } = {}) =>
      serial(async () => {
        if (!isOpen()) return 0;
        let n = 0;
        for (const r of doc.records) {
          if (r.archivedAt || !ARCHIVABLE.has(kindOf(r))) continue;
          const last = r.use?.lastAt ?? r.history?.at(-1)?.at ?? r.source?.at;
          if (last && daysBetween(last, today) >= ARCHIVE_AFTER_DAYS) {
            r.archivedAt = today;
            r.rev += 1;
            r.history = [
              ...r.history,
              { rev: r.rev, at: today, by: "program", change: "archived" },
            ];
            n++;
          }
        }
        if (n) await persist();
        return n;
      }),

    // The resume in chunks, replacing the chunks of an earlier resume (put away, not deleted).
    setResumeChunks: ({ resumeSha256, chunks, layoutUncertain = false, method }) =>
      serial(async () => {
        if (!isOpen()) return 0;
        const at = now();
        for (const r of doc.records)
          if (
            kindOf(r) === "chunk/resume_chunk" &&
            !r.archivedAt &&
            r.content.resumeSha256 !== resumeSha256
          ) {
            r.archivedAt = day(at);
            r.rev += 1;
            r.history = [...r.history, { rev: r.rev, at, by: "program", change: "archived" }];
          }
        doc.records = doc.records.filter(
          (r) => !(kindOf(r) === "chunk/resume_chunk" && r.content.resumeSha256 === resumeSha256),
        );
        for (const chunk of chunks) {
          const record = makeRecord({
            id: `m_rc_${String(resumeSha256).slice(0, 10)}_${chunk.index}`,
            type: "chunk",
            subtype: "resume_chunk",
            content: { ...chunk, resumeSha256, layoutUncertain, method },
            source: { kind: "resume", resumeSha256 },
            order: chunk.index,
            at,
            by: "program",
          });
          checkWriter("program", null, record);
          doc.records.push(record);
        }
        await persist();
        return chunks.length;
      }),
    resumeChunks: ({ resumeSha256 } = {}) =>
      records()
        .filter(
          (r) =>
            kindOf(r) === "chunk/resume_chunk" &&
            !r.archivedAt &&
            (!resumeSha256 || r.content.resumeSha256 === resumeSha256),
        )
        .sort((a, b) => a.order - b.order)
        .map((r) => structuredClone(r)),

    // At the end of an application: what it asked and where each answer came from, which
    // kinds of question the person changed, why it stopped; site know-how it proved; one more
    // use for each saved answer it wrote. Never an answer's value.
    consolidate: (app, { edited = [], provenKnowhow = [], usedFactIds = [] } = {}) =>
      serial(async () => {
        if (!isOpen() || !app?.id) return null;
        const at = now();
        const content = {
          applicationId: app.id,
          org: app.org ?? null,
          title: app.title ?? null,
          siteKey: app.siteKey ?? null,
          state: app.state ?? null,
          reason: app.reason ?? null,
          asked: (app.answers ?? [])
            .filter((a) => typeof a?.question === "string")
            .map((a) => ({ question: a.question.slice(0, 200), source: a.source ?? null })),
          edited: [...new Set(edited.map(String))],
          jobSha256: app.jobContextSha256 ?? null,
          endedAt: at,
        };
        const id = `m_ep_${mirrorSha(app.id).slice(0, 12)}`;
        const prior = find(id);
        const record = prior
          ? {
              ...prior,
              content,
              rev: prior.rev + 1,
              history: [
                ...prior.history,
                { rev: prior.rev + 1, at, by: "program", change: "edited" },
              ],
            }
          : makeRecord({
              id,
              type: "episode",
              subtype: "application",
              content,
              scope: { org: app.org ?? undefined },
              source: { kind: "application", applicationId: app.id },
              at,
              by: "program",
            });
        checkWriter("program", prior, record);
        doc.records = prior
          ? doc.records.map((r) => (r.id === id ? record : r))
          : [...doc.records, record];
        const proven = new Set(provenKnowhow);
        for (const r of doc.records)
          if (proven.has(r.id) && kindOf(r) === "procedure/site_knowhow" && !r.content.verified) {
            r.content = { ...r.content, verified: true, verifiedBy: app.id };
            r.rev += 1;
            r.history = [...r.history, { rev: r.rev, at, by: "program", change: "edited" }];
          }
        const used = new Set(usedFactIds);
        for (const r of doc.records)
          if (kindOf(r) === "fact/about_you" && used.has(r.content?.id))
            r.use = { count: (r.use?.count ?? 0) + 1, lastAt: day(at) };
        await persist();
        return structuredClone(record);
      }),

    // Waits for writes in flight (tests and shutdown).
    idle: () => serial(async () => {}),
    file,
  };
  return api;
}

// One record as the model or a card sees it: id, what it is, a short text, where it came from.
export function memoryLine(record) {
  const c = record.content ?? {};
  const label =
    kindOf(record) === "chunk/resume_chunk"
      ? `简历·${c.heading || c.kind || "段落"}`
      : kindOf(record) === "fact/about_you"
        ? String(c.commonId ?? c.phrasings?.[0]?.text ?? "fact")
        : record.subtype;
  const text = recordText(record).replace(/\s+/gu, " ").trim().slice(0, 300);
  const from =
    record.source?.kind === "resume"
      ? "来自简历"
      : record.source?.kind === "person"
        ? "你确认的"
        : "程序记录";
  const when = record.confirmedAt ? `，确认于 ${String(record.confirmedAt).slice(5, 10)}` : "";
  return `${record.id} · ${label} · ${text} · ${from}${when}`;
}
