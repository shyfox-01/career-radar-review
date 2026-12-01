import { createHash } from "node:crypto";
import { compressDescription } from "./screening.js";

// Suggestions for jobs that screening already kept. They live in their own table, keyed by
// the job and the resume they were written for, and nothing reads them back into screening
// or ranking: the decision comes first and the explanation cannot move it.
export function createNotes(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS notes (
    workspace TEXT NOT NULL, url TEXT NOT NULL, revision TEXT NOT NULL,
    fit TEXT NOT NULL, gap TEXT NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY (workspace, url)
  )`);
}

export function readNotes(db, workspace, revision) {
  createNotes(db);
  return new Map(
    db
      .prepare("SELECT url, fit, gap FROM notes WHERE workspace=? AND revision=?")
      .all(workspace, revision)
      .map(({ url, fit, gap }) => [url, { fit, gap }]),
  );
}

// jobs: kept jobs from one workspace, in shortlist order. Writes at most `limit` notes.
export async function writeNotes(db, scan, jobs, run, { limit = 12, batch = 6 } = {}) {
  createNotes(db);
  const existing = readNotes(db, scan.workspace, scan.revision);
  const todo = jobs
    .filter(({ status, url }) => status === "keep" && !existing.has(url))
    .slice(0, limit);
  let written = 0;
  let failed = 0;
  for (let offset = 0; offset < todo.length; offset += batch) {
    const slice = todo.slice(offset, offset + batch);
    const inputs = {
      schema_version: "1",
      workspace_ref: scan.workspace,
      resume: scan.resume,
      role: scan.role,
      // The prompt alone did not keep the language: name it, from the resume itself.
      language:
        (scan.resume.match(/[一-鿿]/gu) ?? []).length > scan.resume.length / 3
          ? "简体中文"
          : "English",
      jobs_json: JSON.stringify(
        slice.map(({ title, company, description }, index) => ({
          id: String(index + 1),
          title,
          company,
          description: compressDescription(description ?? "", 700),
        })),
      ),
    };
    inputs.operation_id = createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
    let notes;
    try {
      const output = await run(inputs);
      if (output.workspace_ref !== scan.workspace) throw new Error("Unexpected notes result");
      notes = JSON.parse(output.notes_json);
    } catch {
      failed += slice.length;
      continue;
    }
    const save =
      db.prepare(`INSERT INTO notes (workspace,url,revision,fit,gap,at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(workspace,url) DO UPDATE SET revision=excluded.revision, fit=excluded.fit,
      gap=excluded.gap, at=excluded.at`);
    for (const { id, fit, gap } of notes) {
      const job = slice[Number(id) - 1];
      if (!job) continue;
      save.run(scan.workspace, job.url, scan.revision, fit, gap, new Date().toISOString());
      written += 1;
    }
  }
  return { written, failed, asked: todo.length };
}
