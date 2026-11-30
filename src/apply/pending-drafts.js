// Draft answers for the to-do cards, worked out in the background so a poll never waits for
// the local model and filling other applications is never held up.
//
// Each question card the rules could not answer is identified, its facts retrieved and an
// answer drafted (drafts.js). Results are kept in memory only, by the field's wording and
// options, the person's confirmed facts and their question types: the same card on the next
// two-second poll gets the same result without a new call, and a change to the facts or the
// types drafts it again. Nothing here is written to disk, to a page, to the step log or to a
// parked record; a draft reaches the page only when the person accepts it on the card.
import { createHash } from "node:crypto";
import { explanationSignature } from "./field.js";
import { normalizeOrg } from "./answer-bank.js";
import { DRAFT_NOTES_ZH, identifyByRules, oneOffField, templateUse, typeInfo } from "./drafts.js";
import { templateAllowed, templateScope } from "./question-types.js";

const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// What drafting depends on in the person's data: their confirmed facts (no other text), and
// their own types and templates.
export const factsDigest = (bank) =>
  digest(
    (bank?.facts ?? []).map((f) => [
      f.id,
      f.value,
      f.confirmedAt ?? null,
      f.scope ?? null,
      f.preferences ?? null,
    ]),
  );
// The person's types as the model sees them (id, meaning, form). Another wording confirmed
// for a type changes what the rules know, not what the model is asked.
export const typesDigest = (types, { templates = true } = {}) =>
  digest([
    (types?.types ?? []).map((t) => [t.id, t.about, t.form]),
    templates
      ? (types?.templates ?? []).map((t) => [t.typeId, t.answer, t.market, t.jobType])
      : null,
  ]);
const fieldDigest = (field) => digest(explanationSignature(field));

// The card's view of a result: what the person sees and what "用这个" sends. The facts it
// stands on are named by id only. `where` is the card's one market and kind of job, when its
// applications share them.
export function draftView(result, types, where = {}) {
  const status = result.status;
  const typeId = result.typeId ?? null;
  const proposal = result.proposal ?? null;
  const saved =
    typeId && !["new", "user_only", "essay"].includes(typeId) ? typeInfo(typeId, { types }) : null;
  const drafted = ["suggested", "template"].includes(status);
  const scope = saved ? templateScope(typeId, types) : null;
  const view = {
    status,
    typeId,
    ...(proposal ? { proposal } : {}),
    // What the answer would be kept as, shown on the card whenever it can keep a template.
    ...(saved ? { aboutZh: saved.aboutZh || saved.about } : {}),
    // Whether the rules (an exact wording) identified the question, rather than the model.
    byRules: result.identified?.by === "rules",
    // Whether accepting may keep a template for this type ("以后同类题都用这个"): only for a
    // draft the person sees, and its type (or the proposal) shown with it; never for a
    // question worded against its type, and a market or job-type answer only for one market
    // or kind of job.
    template:
      drafted &&
      !result.against &&
      (typeId === "new"
        ? Boolean(proposal)
        : Boolean(
            saved &&
              templateAllowed(typeId, types) &&
              (scope !== "market" || where.market) &&
              (scope !== "type" || where.jobType),
          )),
  };
  if (drafted)
    return {
      ...view,
      value: result.value,
      answer: result.answer,
      evidence: result.evidence ?? "",
      basis: result.basis ?? [],
    };
  return {
    ...view,
    note: DRAFT_NOTES_ZH[status] ?? (status === "pending" ? "" : DRAFT_NOTES_ZH.cannot_decide),
  };
}

export function createPendingDrafts({
  drafter,
  now = () => new Date().toISOString(),
  clock = Date.now,
  // A result that could not reach the local model is tried again after this long.
  retryMs = 60_000,
  // At most this many cards wait for a draft at a time; the rest get their turn later.
  maxQueued = 40,
}) {
  const identified = new Map();
  const identifying = new Map();
  const results = new Map();
  const queue = [];
  const queued = new Set();
  let working = null;
  let generation = 0;

  // A field's type: the rules at once, else the local model, once per wording and options
  // and the person's types. A result that could not reach the model is not kept.
  async function identify(field, types) {
    const ruled = identifyByRules(field, { types });
    if (ruled) return { ok: true, typeId: ruled, by: "rules" };
    const key = `${fieldDigest(field)}:${typesDigest(types, { templates: false })}`;
    if (identified.has(key)) return identified.get(key);
    if (!identifying.has(key)) {
      const started = generation;
      identifying.set(
        key,
        drafter
          .identify(field, { types })
          .catch(() => ({ ok: false, code: "no_answer", by: "model" }))
          .then((result) => {
            if (started === generation && result.code !== "model_unavailable")
              identified.set(key, result);
            return result;
          })
          .finally(() => identifying.delete(key)),
      );
    }
    return identifying.get(key);
  }

  function work() {
    if (working) return;
    working = (async () => {
      while (queue.length) {
        const job = queue.shift();
        const started = generation;
        let result;
        let templated = null;
        try {
          const known = await identify(job.field, job.types);
          result = await drafter.suggest(job.field, {
            types: job.types,
            bank: job.bank,
            now: job.now,
            org: job.org,
            market: job.market,
            jobType: job.jobType,
            identified: known,
            sources: job.sources,
          });
          if (result.typeId && !["new", "user_only", "essay"].includes(result.typeId))
            templated =
              templateUse(job.types, result.typeId, job.field, {
                by: known.by,
                market: job.market,
                jobType: job.jobType,
                bank: job.bank,
                now: job.now,
              })?.answer ?? null;
        } catch {
          result = { status: "cannot_decide" };
        }
        queued.delete(job.key);
        if (started !== generation) continue;
        results.set(job.key, {
          result,
          templated,
          retryAt: result.status === "model_unavailable" ? clock() + retryMs : null,
        });
      }
    })().finally(() => {
      working = null;
    });
  }

  return {
    identify,
    // Gives each question card its draft, or "pending" while it is worked out. Never waits.
    // `sources`: { chunks, jobFor(applicationId) }: the confirmed resume's chunks, and one
    // application's job sections, which a draft may cite when the saved answers say nothing.
    decorate(items, { bank, types, now: today = now(), sources = null }) {
      const facts = factsDigest(bank);
      const chunks = sources?.chunks ?? [];
      const chunkKey = chunks.length ? digest(chunks.map((c) => c.id ?? c.index)) : "";
      // A new template drafts again only the cards of its type (below), not every card.
      const own = typesDigest(types, { templates: false });
      for (const item of items) {
        if (item.type !== "question" || !item.field) continue;
        const members = item.members ?? [];
        // A referee's details, one record among several, or a question about this company:
        // no draft, and nothing kept as a template.
        if (
          oneOffField(
            item.field,
            members.map((m) => m.org),
          )
        ) {
          item.draft = { status: "one_off", template: false, note: DRAFT_NOTES_ZH.one_off };
          continue;
        }
        const orgs = [...new Set(members.map((m) => normalizeOrg(m.org)))];
        // A card several companies wait on is drafted from facts for every company alike.
        const org = orgs.length === 1 ? orgs[0] : null;
        const only = (values) => (values.length === 1 && values[0] ? values[0] : null);
        const where = {
          market: only([...new Set(members.map((m) => m.market ?? null))]),
          jobType: only([...new Set(members.map((m) => m.type ?? null))]),
        };
        // The job's sections only for a card one application waits on.
        const apps = [...new Set(members.map((m) => m.applicationId).filter(Boolean))];
        const job = apps.length === 1 ? (sources?.jobFor?.(apps[0]) ?? null) : null;
        const key = `${fieldDigest(item.field)}:${facts}:${own}:${org ?? ""}:${where.market ?? ""}:${where.jobType ?? ""}:${chunkKey}:${job?.sha256 ?? ""}`;
        let known = results.get(key);
        // A template the person kept or changed since this card was drafted: draft it again.
        if (
          known &&
          known.result.typeId &&
          !["new", "user_only", "essay"].includes(known.result.typeId)
        ) {
          const use = templateUse(types, known.result.typeId, item.field, {
            by: known.result.identified?.by,
            ...where,
            bank,
            now: today,
          });
          if ((use?.answer ?? null) !== (known.templated ?? null))
            known = { ...known, retryAt: clock() };
        }
        if (known && !(known.retryAt && clock() >= known.retryAt)) {
          item.draft = draftView(known.result, types, where);
          continue;
        }
        if (known) item.draft = draftView(known.result, types, where);
        else item.draft = { status: "pending", template: false, note: "" };
        if (!queued.has(key) && queued.size < maxQueued) {
          queued.add(key);
          queue.push({
            key,
            field: structuredClone(item.field),
            bank: structuredClone(bank),
            types: structuredClone(types),
            now: today,
            org,
            ...where,
            sources: chunks.length
              ? { chunks: structuredClone(chunks), job: structuredClone(job) }
              : null,
          });
        }
      }
      work();
      return items;
    },
    // Resolves once every scheduled draft is done (tests and shutdown).
    async idle() {
      while (working || identifying.size) await (working ?? Promise.all(identifying.values()));
    },
    // The person's model changed: nothing worked out by the last one is kept.
    clear() {
      generation++;
      identified.clear();
      results.clear();
      queue.length = 0;
      queued.clear();
    },
  };
}
