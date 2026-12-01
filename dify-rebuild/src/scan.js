import { createHash } from "node:crypto";
import { classifyPage, searchUrl } from "./jobstreet.js";
import { fitBatch, listJobs, screenBatch } from "./screening.js";
import { sourceById } from "./sources.js";

export function createScans(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS scans (
    workspace TEXT PRIMARY KEY, role TEXT NOT NULL, resume TEXT NOT NULL,
    revision TEXT NOT NULL, next TEXT, pages INTEGER NOT NULL, slots INTEGER NOT NULL, status TEXT NOT NULL
  )`);
  const columns = new Set(
    db
      .prepare("PRAGMA table_info(scans)")
      .all()
      .map(({ name }) => name),
  );
  if (!columns.has("eligibility")) db.exec("ALTER TABLE scans ADD COLUMN eligibility TEXT");
  if (!columns.has("evidence")) db.exec("ALTER TABLE scans ADD COLUMN evidence TEXT");
  // Why screening stopped, as JSON {reason, at}; null while screening may run.
  if (!columns.has("halt")) db.exec("ALTER TABLE scans ADD COLUMN halt TEXT");
  db.exec(`CREATE TABLE IF NOT EXISTS timings (
    workspace TEXT NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, status TEXT,
    read_ms REAL, navigate_ms REAL, script_ms REAL, save_ms REAL, screen_ms REAL,
    cards INTEGER, new_cards INTEGER, screened INTEGER, workflow_error INTEGER
  )`);
  const timingColumns = new Set(
    db
      .prepare("PRAGMA table_info(timings)")
      .all()
      .map(({ name }) => name),
  );
  if (!timingColumns.has("model_unanswered"))
    db.exec("ALTER TABLE timings ADD COLUMN model_unanswered INTEGER");
  return db.prepare("SELECT * FROM scans WHERE workspace=?");
}

// A screening result that is not a normal run: Dify failed, or Dify "succeeded" while its
// model step gave no verdicts. Either one stops screening until the person retries, so a
// broken model never quietly turns a whole search into "pending".
export function screeningFailure(result) {
  if (result.workflowError) return "dify";
  if (result.modelUnanswered) return "model";
  return null;
}

export function haltScreening(db, workspace, reason) {
  db.prepare("UPDATE scans SET halt=? WHERE workspace=?").run(
    reason ? JSON.stringify({ reason, at: new Date().toISOString() }) : null,
    workspace,
  );
}

export function screeningHalt(scan) {
  return scan?.halt ? JSON.parse(scan.halt) : null;
}

// One row per page read or screening action, so speed can be broken down by stage:
// reading the source (page load vs. in-page extraction), saving, and the Dify call.
function recordTiming(db, workspace, kind, row) {
  db.prepare(
    `INSERT INTO timings (workspace,at,kind,status,read_ms,navigate_ms,script_ms,save_ms,screen_ms,
      cards,new_cards,screened,workflow_error,model_unanswered) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    workspace,
    new Date().toISOString(),
    kind,
    row.status ?? null,
    row.read_ms ?? null,
    row.navigate_ms ?? null,
    row.script_ms ?? null,
    row.save_ms ?? null,
    row.screen_ms ?? null,
    row.cards ?? null,
    row.new_cards ?? null,
    row.screened ?? null,
    row.workflow_error == null ? null : Number(row.workflow_error),
    row.model_unanswered ?? null,
  );
}

export function configure(
  db,
  workspace,
  role,
  resume,
  sourceId = "sg-jobstreet",
  eligibility = "",
) {
  const source = sourceById(sourceId);
  if (!source || !role.trim() || role.length > 80) throw new Error("请填写 1–80 字的目标岗位。");
  if (sourceId === "sg-mcf" && !["citizen", "pr", "other"].includes(eligibility)) {
    throw new Error("请先确认新加坡公民或永久居民资格。");
  }
  const next = sourceId === "sg-jobstreet" ? searchUrl(role) : source.searchUrl(role);
  const revision = createHash("sha256")
    .update(JSON.stringify([role, resume]))
    .digest("hex");
  const current = createScans(db).get(workspace);
  if (current && current.revision !== revision) {
    throw new Error("本轮搜索已保存。要换岗位或简历，请打开一个新的工作区。");
  }
  db.prepare(
    `INSERT OR IGNORE INTO scans (workspace,role,resume,revision,next,pages,slots,status,eligibility)
    VALUES (?, ?, ?, ?, ?, 0, 0, 'ready', ?)`,
  ).run(workspace, role, resume, revision, next, eligibility);
}

export async function readNext(
  db,
  workspace,
  read,
  run,
  sourceId = "sg-jobstreet",
  { background = false } = {},
) {
  const scans = createScans(db);
  const scan = scans.get(workspace);
  if (!scan?.next) return scan;
  let page;
  const started = performance.now();
  try {
    page = await read(scan.next, scan);
  } catch {
    page = null;
  }
  const readMs = performance.now() - started;
  const driverTiming = page?.timing ?? {};
  const result = !page
    ? { status: "unreadable" }
    : sourceId === "sg-jobstreet"
      ? classifyPage(page, scan.next, scan.slots)
      : page;
  const priorEvidence = JSON.parse(scan.evidence ?? "{}");
  const signature = result.cards?.length
    ? createHash("sha256")
        .update(JSON.stringify(result.cards.map(({ url }) => url).sort()))
        .digest("hex")
    : null;
  const repeated = Boolean(signature && signature === priorEvidence.lastPageSignature);
  const progressed =
    !repeated && (result.progressed ?? ["more", "complete"].includes(result.status));
  const source = sourceById(sourceId);
  const saveStarted = performance.now();
  let newCards = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = scans.get(workspace);
    if (
      current.pages !== scan.pages ||
      current.next !== scan.next ||
      current.revision !== scan.revision
    ) {
      db.exec("COMMIT");
      return current;
    }
    const store = db.prepare(`INSERT INTO jobs(workspace,url,card,revision,status,reason)
      VALUES (?,?,?,?,'pending','等候筛选') ON CONFLICT(workspace,url) DO NOTHING`);
    for (const card of result.cards ?? []) {
      newCards += store.run(
        workspace,
        card.url,
        JSON.stringify({
          ...card,
          market: source.market,
          sourceId,
          roleTitle: scan.role,
        }),
        scan.revision,
      ).changes;
    }
    db.prepare("UPDATE scans SET next=?,pages=?,slots=?,status=?,evidence=? WHERE workspace=?").run(
      progressed ? result.next : scan.next,
      scan.pages + Number(progressed),
      scan.slots + (progressed ? (result.slots ?? result.cards?.length ?? 0) : 0),
      repeated ? "end_unconfirmed" : result.status,
      JSON.stringify({
        reason: repeated ? "pagination_loop" : result.reason,
        capability: result.capability,
        lastPageSignature: progressed ? signature : priorEvidence.lastPageSignature,
      }),
      workspace,
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  const saveMs = performance.now() - saveStarted;
  const screenStarted = performance.now();
  let screened = null;
  // After a failure, pages are still read and saved, but nothing is screened until the
  // person retries; the saved cards wait as "等候筛选".
  if (result.cards?.length && run && !screeningHalt(scans.get(workspace))) {
    // In the background, screening this page overlaps with reading the next one.
    if (background) screenInBackground(db, workspace, run);
    else {
      screened = await screenSaved(db, workspace, run, { newOnly: true, record: false });
      haltScreening(db, workspace, screeningFailure(screened));
    }
  }
  recordTiming(db, workspace, "page", {
    status: repeated ? "end_unconfirmed" : result.status,
    read_ms: readMs,
    navigate_ms: driverTiming.navigateMs,
    script_ms: driverTiming.scriptMs,
    save_ms: saveMs,
    screen_ms: screened ? performance.now() - screenStarted : null,
    cards: result.cards?.length ?? 0,
    new_cards: newCards,
    screened: screened?.processed ?? 0,
    workflow_error: screened?.workflowError,
    model_unanswered: screened?.modelUnanswered,
  });
  return scans.get(workspace);
}

// One background screener per workspace. It works through newly saved cards one batch
// at a time until none are left, so a page saved mid-run is picked up by the same loop.
const screening = new Map();

export function isScreening(workspace) {
  return screening.has(workspace);
}

export function waitForScreening(workspace) {
  return screening.get(workspace)?.done ?? Promise.resolve();
}

export function screenInBackground(db, workspace, run) {
  const running = screening.get(workspace);
  if (running) {
    running.again = true;
    return running.done;
  }
  const entry = { again: false };
  entry.done = (async () => {
    try {
      for (;;) {
        const result = await screenSaved(db, workspace, run, { newOnly: true });
        // Stop at the first failed batch instead of sending more. The cards stay pending,
        // the reason is saved for the workbench, and a manual retry clears it.
        const failure = screeningFailure(result);
        if (failure) {
          haltScreening(db, workspace, failure);
          break;
        }
        if (!result.processed) {
          if (!entry.again) break;
          entry.again = false;
        }
      }
    } catch {
      // Unscreened cards stay "等候筛选" and are picked up by the next page or a manual screen.
    } finally {
      screening.delete(workspace);
    }
  })();
  screening.set(workspace, entry);
  return entry.done;
}

export async function screenSaved(db, workspace, run, { newOnly = false, record = true } = {}) {
  const scan = createScans(db).get(workspace);
  if (!scan || !run) return { workflowError: false, processed: 0 };
  const started = performance.now();
  const result = await screenPending(db, scan, workspace, run, newOnly);
  if (record && result.processed) {
    recordTiming(db, workspace, "screen", {
      screen_ms: performance.now() - started,
      screened: result.processed,
      workflow_error: result.workflowError,
      model_unanswered: result.modelUnanswered,
    });
  }
  return result;
}

function screenPending(db, scan, workspace, run, newOnly) {
  const pending = listJobs(db, workspace)
    .filter((job) => canScreen(job) && (!newOnly || job.reason === "等候筛选"))
    .sort((left, right) => Number(right.reason === "等候筛选") - Number(left.reason === "等候筛选"))
    .map(({ status, reason, ...card }) => card);
  const batch = pending.slice(0, fitBatch(scan.resume, pending));
  return screenBatch(
    db,
    {
      workspace_ref: workspace,
      input_revision: scan.revision,
      schema_version: "1",
      resume: scan.resume,
      role: scan.role,
      cards: batch,
    },
    run,
  );
}

export function canScreen({ status, reason, sourceId }) {
  return (
    status === "pending" &&
    reason !== "待人工判断" &&
    (reason !== "职位资料不足" || Boolean(sourceId && sourceId !== "sg-mcf"))
  );
}
