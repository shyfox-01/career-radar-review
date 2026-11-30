// Moving the older files into the memory store, with nothing lost: the answer bank, the person's
// question types and templates, and the choices confirmed on pages become records holding the
// old objects unchanged (views.js rebuilds them exactly). Before anything moves, the old parts
// are copied whole into a backup file that is never removed automatically. The same input
// always gives the same records, so running it twice changes nothing.
import { createHash } from "node:crypto";
import { MEMORY_VERSION, makeRecord, recordId } from "./records.js";
import { syncCollection } from "./views.js";

const sha = (value) =>
  createHash("sha256")
    .update(JSON.stringify(value ?? null))
    .digest("hex");
export const mirrorSha = sha;

export const emptyMemory = () => ({
  version: MEMORY_VERSION,
  records: [],
  meta: { migratedAt: null, migratedFrom: null, layout: {}, mirror: {} },
});

// What goes into the backup: the older parts exactly as they were read.
export function migrationBackup({ runtime = {}, types }) {
  return {
    takenAt: null,
    runtime: {
      bank: runtime.bank,
      choiceMemory: runtime.choiceMemory,
      sites: runtime.sites,
      loginHosts: runtime.loginHosts,
    },
    questionTypes: types,
  };
}

// Records rebuilt from what the older files only hint at: one per application (the questions
// it asked and where each answer came from, never the answers), one per site account (whether
// one was made; never a password), and the hosts a site's sign-in went through.
export function supplementRecords(runtime = {}, { at } = {}) {
  const out = [];
  for (const app of Array.isArray(runtime.applications) ? runtime.applications : []) {
    if (!app?.id) continue;
    const asked = (Array.isArray(app.answers) ? app.answers : [])
      .filter((a) => typeof a?.question === "string")
      .map((a) => ({ question: a.question.slice(0, 200), source: a.source ?? null }));
    out.push(
      makeRecord({
        id: recordId("episode/application", app.id),
        type: "episode",
        subtype: "application",
        content: {
          applicationId: app.id,
          org: app.org ?? null,
          title: app.title ?? null,
          siteKey: app.siteKey ?? null,
          state: app.state ?? null,
          reason: app.reason ?? null,
          asked,
          edited: null,
          rebuilt: true,
        },
        scope: { org: app.org ?? undefined, site: app.siteKey ?? undefined },
        source: { kind: "program", applicationId: app.id },
        at,
        by: "migration",
      }),
    );
  }
  const sites = runtime.sites && typeof runtime.sites === "object" ? runtime.sites : {};
  for (const [siteKey, site] of Object.entries(sites)) {
    out.push(
      makeRecord({
        id: recordId("procedure/account", siteKey),
        type: "procedure",
        subtype: "account",
        content: {
          siteKey,
          platform: site?.platform ?? null,
          accountCreated: site?.accountCreated === true,
          owner: site?.accountCreated === true ? "unknown" : null,
          checkedAt: site?.checkedAt ?? null,
        },
        scope: { site: siteKey },
        source: { kind: "program" },
        at,
        by: "migration",
      }),
    );
  }
  const hosts =
    runtime.loginHosts && typeof runtime.loginHosts === "object" ? runtime.loginHosts : {};
  for (const [siteKey, list] of Object.entries(hosts)) {
    if (!Array.isArray(list) || !list.length) continue;
    out.push(
      makeRecord({
        id: recordId("procedure/site_knowhow", `login_hosts:${siteKey}`),
        type: "procedure",
        subtype: "site_knowhow",
        content: {
          siteKey,
          topic: "login_hosts",
          hosts: list.filter((h) => typeof h === "string"),
          verified: true,
        },
        scope: { site: siteKey },
        source: { kind: "program" },
        at,
        by: "migration",
      }),
    );
  }
  return out;
}

// The older parts, moved into a new memory document. `types` is the raw content of
// question-types.json (undefined when that file is not part of this store).
export function migrate({ runtime = {}, types, at }) {
  const doc = emptyMemory();
  let records = [];
  const parts = { bank: runtime.bank, choices: runtime.choiceMemory, types };
  for (const [name, value] of Object.entries(parts)) {
    if (name === "types" && value === undefined) continue;
    const result = syncCollection(name, records, value, { by: "migration", at });
    records = result.records;
    doc.meta.layout[name] = result.layout;
    doc.meta.mirror[name] = sha(value);
  }
  const known = new Set(records.map((r) => r.id));
  for (const record of supplementRecords(runtime, { at }))
    if (!known.has(record.id)) records.push(record);
  doc.records = records;
  doc.meta.migratedAt = at;
  doc.meta.migratedFrom = { bank: sha(parts.bank), types: sha(types), choices: sha(parts.choices) };
  return doc;
}
