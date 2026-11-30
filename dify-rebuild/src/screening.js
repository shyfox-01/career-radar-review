import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { finalize, prepare, simulate } from "../workflow/logic.js";

export function createStore(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      workspace TEXT NOT NULL, url TEXT NOT NULL, card TEXT NOT NULL,
      revision TEXT NOT NULL, status TEXT NOT NULL, reason TEXT NOT NULL,
      PRIMARY KEY (workspace, url)
    )
  `);
  return db;
}

export function listJobs(db, workspace) {
  return db
    .prepare("SELECT card, status, reason FROM jobs WHERE workspace = ? ORDER BY rowid")
    .all(workspace)
    .map(({ card, status, reason }) => ({ ...JSON.parse(card), status, reason }));
}

// Resume plus descriptions stay under this many characters, so a full batch of 12 cards
// with a 4,000-character resume still fits the model's context window.
const promptBudget = 7000;

export function workflowInputs(batch, cards, scenario) {
  const perCard = Math.max(
    160,
    Math.min(
      700,
      Math.floor((promptBudget - (batch.resume ?? "").length) / Math.max(cards.length, 1)),
    ),
  );
  const inputs = {
    schema_version: batch.schema_version,
    workspace_ref: batch.workspace_ref,
    input_revision: batch.input_revision,
    resume: batch.resume,
    role: batch.role,
    cards_json: JSON.stringify(
      cards.map(({ title, company, description, sourceId, minimumYearsExperience }, index) => ({
        id: String(index + 1),
        title,
        company,
        description: (description ?? "").slice(0, perCard),
        card_only: Boolean(sourceId && sourceId !== "sg-mcf"),
        minimum_years: sourceId === "sg-mcf" ? (minimumYearsExperience ?? null) : null,
      })),
    ),
    scenario,
  };
  inputs.operation_id = createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
  return inputs;
}

export function uniqueCards(cards) {
  const unique = new Map();
  for (const card of cards) {
    if (!unique.has(card.url)) unique.set(card.url, card);
  }
  return [...unique.values()];
}

export async function screenBatch(db, batch, run, scenario = "normal") {
  const unique = uniqueCards(batch.cards);
  const existing = db.prepare(
    "SELECT rowid, revision, status, card, reason FROM jobs WHERE workspace = ? AND url = ?",
  );
  const priors = new Map(unique.map(({ url }) => [url, existing.get(batch.workspace_ref, url)]));
  const cards = unique.filter((card) => {
    const prior = priors.get(card.url);
    if (prior?.revision !== batch.input_revision) return true;
    if (prior.status !== "pending") return false;
    return (
      (card.sourceId && card.sourceId !== "sg-mcf") ||
      prior.reason !== "职位资料不足" ||
      prior.card !== JSON.stringify(card)
    );
  });
  if (!cards.length) return { jobs: listJobs(db, batch.workspace_ref), processed: 0 };

  const inputs = workflowInputs(batch, cards, scenario);
  const modelCards = JSON.parse(inputs.cards_json);
  let results;
  let workflowError = false;
  try {
    const output = await run(inputs);
    for (const key of ["schema_version", "workspace_ref", "operation_id", "input_revision"]) {
      if (output[key] !== inputs[key]) throw new Error("Unexpected workflow result");
    }
    results = validate(output.decisions_json, modelCards);
  } catch {
    workflowError = true;
    const { candidates_json, fixed_json } = prepare(inputs.cards_json);
    results = validate(finalize(candidates_json, fixed_json, "").decisions_json, modelCards);
  }
  const write = db.prepare(`
    INSERT INTO jobs (workspace, url, card, revision, status, reason) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(workspace, url) DO UPDATE SET card=excluded.card, revision=excluded.revision,
      status=excluded.status, reason=excluded.reason
    WHERE jobs.rowid=? AND jobs.revision=? AND jobs.status=?
  `);
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const [index, card] of cards.entries()) {
      const { status, reason } = results.get(modelCards[index].id);
      const prior = priors.get(card.url);
      write.run(
        batch.workspace_ref,
        card.url,
        JSON.stringify(card),
        batch.input_revision,
        status,
        reason,
        prior?.rowid ?? null,
        prior?.revision ?? null,
        prior?.status ?? null,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  // Dify can finish "succeeded" while its LLM node fell back to the default value. Count
  // those cards so the workbench does not report a silent model failure as a normal run.
  const modelUnanswered = workflowError
    ? 0
    : [...results.values()].filter(({ reason }) => reason === "模型失败或输出不完整").length;
  return {
    jobs: listJobs(db, batch.workspace_ref),
    processed: cards.length,
    workflowError,
    modelUnanswered,
  };
}

function validate(json, cards) {
  const decisions = JSON.parse(json);
  const allowed = new Set(cards.map(({ id }) => id));
  if (!Array.isArray(decisions) || decisions.length !== allowed.size)
    throw new Error("Incomplete results");
  const valid = new Map();
  for (const { id, status, reason } of decisions) {
    if (
      !allowed.has(id) ||
      valid.has(id) ||
      !["keep", "drop", "pending"].includes(status) ||
      typeof reason !== "string" ||
      reason.length > 120
    )
      throw new Error("Invalid result");
    valid.set(id, { status, reason });
  }
  return valid;
}

export async function simulateWorkflow(inputs) {
  const { candidates_json, fixed_json } = prepare(inputs.cards_json);
  const { text } = simulate(candidates_json, inputs.scenario);
  return { ...inputs, ...finalize(candidates_json, fixed_json, text) };
}

export function connectDify(base, key, fetcher = fetch) {
  const url = new URL(`${base.replace(/\/+$/u, "")}/workflows/run`);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
  ) {
    throw new Error("Dify URL must use local HTTP or HTTPS");
  }
  return async (inputs) => {
    const response = await fetcher(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(90_000),
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        inputs,
        response_mode: "blocking",
        user: `career-radar-${inputs.workspace_ref}`,
      }),
    });
    if (!response.ok) throw new Error(`Dify HTTP ${response.status}`);
    const { data } = await response.json();
    if (data?.status !== "succeeded" || !data.outputs) throw new Error("Dify workflow failed");
    return data.outputs;
  };
}
