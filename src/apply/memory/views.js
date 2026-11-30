// The older files, rebuilt from memory records, and the other way round. Batch-1 code still
// works on an answer bank, a question-types object and a choice list; these views give it
// exactly those objects, and `sync*` turns the new object it hands back into record changes
// (added, edited, removed, reordered), so nothing is lost and nothing is written twice.
import {
  checkWriter,
  contentHash,
  kindOf,
  makeRecord,
  normalizeRecordScope,
  recordId,
} from "./records.js";

// Each older collection: where it lives in its file, the record kind of its items, and the key
// one item keeps across edits (so an edited answer stays the same record).
export const COLLECTIONS = Object.freeze({
  bank: {
    lists: {
      facts: {
        kind: ["fact", "about_you"],
        key: (f) => (typeof f?.id === "string" ? `id:${f.id}` : null),
      },
      references: { kind: ["episode", "company_answer"], key: () => null },
    },
    extra: ["fact", "bank_extra"],
  },
  types: {
    lists: {
      types: {
        kind: ["procedure", "question_type"],
        key: (t) => (typeof t?.id === "string" ? `id:${t.id}` : null),
      },
      wordings: {
        kind: ["procedure", "wording"],
        key: (w) =>
          typeof w?.typeId === "string" ? `w:${w.typeId}:${w.normalized ?? w.text}` : null,
      },
      templates: {
        kind: ["procedure", "template"],
        key: (t) =>
          typeof t?.typeId === "string"
            ? `t:${t.typeId}:${t.market ?? ""}:${t.jobType ?? ""}`
            : null,
      },
    },
    extra: ["procedure", "types_extra"],
    // A bare list of types, from before templates existed.
    arrayList: "types",
  },
  choices: {
    array: {
      kind: ["procedure", "choice"],
      key: (m) => (typeof m?.key === "string" ? `k:${m.key}` : null),
    },
  },
});

const plain = (value) => value != null && typeof value === "object" && !Array.isArray(value);

// The shape of an older value, kept so the view rebuilds it exactly: an object's key order,
// a list, or a value that is neither (kept whole).
export function layoutOf(name, value) {
  const spec = COLLECTIONS[name];
  if (value === undefined) return { shape: "absent" };
  if (spec.array) return Array.isArray(value) ? { shape: "array" } : { shape: "raw", value };
  if (Array.isArray(value) && spec.arrayList) return { shape: "array" };
  if (!plain(value)) return { shape: "raw", value: structuredClone(value) };
  return {
    shape: "object",
    keys: Object.keys(value).map((key) => ({
      key,
      list: Boolean(spec.lists[key]) && Array.isArray(value[key]),
    })),
  };
}

// Items of an older value, each with its record kind and key.
function itemsOf(name, value, layout) {
  const spec = COLLECTIONS[name];
  const out = [];
  const push = (list, kind, keyOf, items) => {
    const seen = new Map();
    items.forEach((item, index) => {
      const base = keyOf(item) ?? `h:${contentHash(item)}`;
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      out.push({ list, kind, key: n > 1 ? `${base}#${n}` : base, item, order: index });
    });
  };
  if (layout.shape === "array") {
    const list = spec.array ? "" : spec.arrayList;
    const lspec = spec.array ?? spec.lists[list];
    push(list, lspec.kind, lspec.key, value);
  } else if (layout.shape === "object") {
    layout.keys.forEach(({ key, list }, index) => {
      if (list) push(key, spec.lists[key].kind, spec.lists[key].key, value[key]);
      else
        out.push({
          list: null,
          kind: spec.extra,
          key: `x:${key}`,
          item: { key, value: value[key] },
          order: index,
        });
    });
  }
  return out;
}

const ofCollection = (name) => {
  const spec = COLLECTIONS[name];
  const kinds = new Set();
  if (spec.array) kinds.add(spec.array.kind.join("/"));
  for (const l of Object.values(spec.lists ?? {})) kinds.add(l.kind.join("/"));
  if (spec.extra) kinds.add(spec.extra.join("/"));
  return kinds;
};
export const COLLECTION_KINDS = Object.freeze(
  Object.fromEntries(Object.keys(COLLECTIONS).map((n) => [n, ofCollection(n)])),
);

// The older value, rebuilt from the records.
export function buildView(name, records, layout) {
  if (!layout || layout.shape === "absent") return undefined;
  if (layout.shape === "raw") return structuredClone(layout.value);
  const spec = COLLECTIONS[name];
  const of = (list) =>
    records
      .filter((r) => r.view?.collection === name && r.view.list === list)
      .sort((a, b) => a.order - b.order)
      .map((r) => structuredClone(r.content));
  if (layout.shape === "array") return of(spec.array ? "" : spec.arrayList);
  const out = {};
  const extras = new Map(
    records
      .filter((r) => r.view?.collection === name && r.view.list === null)
      .map((r) => [r.content.key, r.content.value]),
  );
  for (const { key, list } of layout.keys) {
    if (list) out[key] = of(key);
    else if (extras.has(key)) out[key] = structuredClone(extras.get(key));
  }
  return out;
}

// What a migrated item says about where it applies and who it came from.
function recordFields(kind, item) {
  const content = item;
  if (kind === "fact/about_you") {
    const scope = plain(content?.scope) && content.scope.org ? { org: content.scope.org } : {};
    if (typeof content?.market === "string" && content.market) scope.market = content.market;
    return {
      scope,
      confirmedAt: content?.confirmedAt ?? null,
      source: {
        kind: String(content?.source ?? "").startsWith("resume") ? "resume" : "person",
      },
    };
  }
  if (kind === "episode/company_answer")
    return {
      scope: { org: content?.org ?? undefined },
      confirmedAt: content?.at ?? null,
      source: { kind: "person", applicationId: content?.applicationId ?? undefined },
    };
  if (kind === "procedure/template")
    return {
      scope: { market: content?.market ?? undefined, jobType: content?.jobType ?? undefined },
      confirmedAt: content?.confirmedAt ?? null,
      source: { kind: "person" },
    };
  if (kind === "procedure/question_type" || kind === "procedure/wording")
    return { scope: {}, confirmedAt: content?.confirmedAt ?? null, source: { kind: "person" } };
  return { scope: {}, confirmedAt: null, source: { kind: "program" } };
}

// Brings the records of one collection in line with `value`, as written by `by`. Returns
// { records, layout, changed }; throws a MemoryWriteError (and changes nothing) when `by` may
// not make one of the changes.
export function syncCollection(name, records, value, { by, at }) {
  const layout = layoutOf(name, value);
  const items = itemsOf(name, value, layout);
  const kinds = COLLECTION_KINDS[name];
  const mine = records.filter((r) => kinds.has(kindOf(r)) && r.view?.collection === name);
  const others = records.filter((r) => !mine.includes(r));
  const byKey = new Map(mine.map((r) => [r.view.key, r]));
  let changed = false;
  const kept = [];
  const plans = [];
  for (const entry of items) {
    const kind = entry.kind.join("/");
    const prior = byKey.get(entry.key);
    if (prior && kindOf(prior) === kind) {
      byKey.delete(entry.key);
      const same = contentHash(prior.content) === contentHash(entry.item);
      if (same) {
        if (prior.order !== entry.order) {
          changed = true;
          kept.push({ ...prior, order: entry.order });
        } else kept.push(prior);
        continue;
      }
      const fields = recordFields(kind, entry.item);
      const next = {
        ...prior,
        content: structuredClone(entry.item),
        order: entry.order,
        rev: prior.rev + 1,
        history: [...prior.history, { rev: prior.rev + 1, at, by, change: "edited" }].slice(-50),
      };
      next.scope = normalizeRecordScope(fields.scope);
      if (by === "person" || by === "migration") next.confirmedAt = fields.confirmedAt;
      plans.push([prior, next]);
      kept.push(next);
      changed = true;
      continue;
    }
    const fields = recordFields(kind, entry.item);
    const record = {
      ...makeRecord({
        id: recordId(kind, `${name}:${entry.key}`),
        type: entry.kind[0],
        subtype: entry.kind[1],
        content: entry.item,
        source: fields.source,
        confirmedAt: fields.confirmedAt,
        scope: fields.scope,
        order: entry.order,
        at,
        by,
      }),
      view: { collection: name, list: entry.list, key: entry.key },
    };
    plans.push([null, record]);
    kept.push(record);
    changed = true;
  }
  for (const removed of byKey.values()) {
    plans.push([removed, null]);
    changed = true;
  }
  for (const [prior, next] of plans) checkWriter(by, prior, next);
  return { records: [...others, ...kept], layout, changed };
}
