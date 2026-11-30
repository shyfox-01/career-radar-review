// Reads the saved public pages in test/fixtures/apply/real with the app's page reader and
// reports, per page, how many fields it found, how many have no readable question, and how
// many ways to start an application. Each snapshot is served at its own address from the
// saved file, so site rules see the same host; every other request is refused, page scripts
// are off, and nothing leaves this computer. It fails when MAX_UNREADABLE or more questions
// on the application forms cannot be read (the target is fewer than 5 of the 68), when a
// hand-written question in labels.js is read differently, when a hand-labelled field is no
// longer found, or when a start button the reader found at capture time is missing.
//
//   npm run test:real-pages        (results also go to REAL_PAGES_OUT or the temp folder)
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pageCall } from "../src/apply/page/page-call.js";
import { readApplicationPage } from "../src/apply/page/form-script.js";
import { normalizeField } from "../src/apply/field.js";
import { REAL_PAGES_DIR, REAL_PAGES_LIST, pagePlaceholders, summarizePage } from "./real-pages.mjs";
import {
  ENTRY,
  FIELDS,
  QUESTIONS,
  fieldLabel,
  questionField,
} from "../test/fixtures/apply/real/labels.js";

const MAX_UNREADABLE = 5;
const MIN_FIELDS = 68;

// Node's default test discovery can import test-*.mjs. Only Electron owns this script.
if (process.versions.electron) {
  run().catch(async (error) => {
    process.stderr.write(`${error.stack}\n`);
    (await import("electron")).app.exit(1);
  });
}

const CSP =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'";

const withoutHash = (url) => url.replace(/#.*$/u, "");

async function run() {
  const { app, BrowserWindow, session } = await import("electron");
  // A run that hangs ends itself instead of leaving a window open.
  setTimeout(() => {
    console.error("FAIL real pages: watchdog fired");
    app.exit(3);
  }, 15 * 60_000).unref();
  const profile = await mkdtemp(path.join(tmpdir(), "career-radar-real-pages-"));
  app.setPath("userData", profile);
  app.setPath("sessionData", path.join(profile, "session"));
  app.on("window-all-closed", () => {});
  await app.whenReady();
  const pages = JSON.parse(await readFile(REAL_PAGES_LIST, "utf8"));
  const bodies = new Map();
  for (const page of pages)
    bodies.set(
      withoutHash(page.finalUrl ?? page.url),
      await readFile(path.join(REAL_PAGES_DIR, `${page.id}.html`)),
    );
  const offline = session.fromPartition(`real-pages-${Date.now()}`);
  let refused = 0;
  const serve = (request) => {
    const body = bodies.get(withoutHash(request.url));
    if (!body) {
      refused++;
      return new Response("", { status: 404 });
    }
    return new Response(body, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": CSP },
    });
  };
  offline.protocol.handle("https", serve);
  offline.protocol.handle("http", serve);
  offline.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));

  const rows = [];
  let failures = 0;
  const window = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      session: offline,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const call = (fn, ...args) => window.webContents.executeJavaScript(pageCall(fn, ...args));
  try {
    for (const page of pages) {
      try {
        await window.loadURL(page.finalUrl ?? page.url);
        const snapshot = await call(readApplicationPage, {});
        snapshot.fields.forEach((field) => normalizeField(field));
        const summary = summarizePage(snapshot, await call(pagePlaceholders));
        // How many hand-labelled fields and expected start controls the reader still finds.
        const labelled = FIELDS[page.id]
          ? {
              labelled: FIELDS[page.id].length,
              labelledFound: new Set(
                snapshot.fields.map((field) => fieldLabel(page.id, field)).filter(Boolean),
              ).size,
            }
          : {};
        const entry = ENTRY[page.id]
          ? {
              entryFound: snapshot.entries.some((found) =>
                ENTRY[page.id].answer.includes(found.text),
              ),
            }
          : {};
        // Each hand-written question must be read exactly as the page shows it.
        const wrongQuestions = (QUESTIONS[page.id] ?? [])
          .map((expected) => ({ expected, field: questionField(snapshot.fields, expected) }))
          .filter(
            ({ expected, field }) =>
              !field ||
              field.question !== expected.question ||
              (expected.options &&
                JSON.stringify(field.options) !== JSON.stringify(expected.options)),
          )
          .map(({ expected, field }) => ({
            expected: expected.question,
            read: field ? field.question : null,
          }));
        rows.push({
          id: page.id,
          kind: page.kind,
          live: page.live ?? null,
          ...summary,
          ...labelled,
          ...entry,
          questionsChecked: (QUESTIONS[page.id] ?? []).length,
          wrongQuestions,
        });
      } catch (error) {
        failures++;
        rows.push({ id: page.id, kind: page.kind, error: String(error.message).slice(0, 200) });
      }
    }
  } finally {
    window.destroy();
  }

  const forms = rows.filter((row) => !row.error);
  const total = (key) => forms.reduce((sum, row) => sum + (row[key] ?? 0), 0);
  const lines = rows.map((row) =>
    row.error
      ? `${row.id}: could not read (${row.error})`
      : `${row.id}: platform=${row.platform} fields=${row.fields} unreadable=${row.unreadable} entries=${row.entries}` +
        (row.labelled != null ? ` labelled=${row.labelledFound}/${row.labelled}` : "") +
        (row.entryFound != null ? ` start=${row.entryFound ? "found" : "missing"}` : "") +
        (row.live ? ` (when captured: fields=${row.live.fields} entries=${row.live.entries})` : ""),
  );
  for (const row of forms)
    for (const field of row.unreadableFields)
      lines.push(`  ${row.id} unreadable [${field.reason}] ${field.type}: ${field.question}`);
  for (const row of forms)
    for (const wrong of row.wrongQuestions)
      lines.push(
        `  ${row.id} question read as ${JSON.stringify(wrong.read)}, page shows ${JSON.stringify(wrong.expected)}`,
      );
  const unreadable = forms
    .filter((row) => row.kind === "form")
    .reduce((sum, row) => sum + row.unreadable, 0);
  const wrong = forms.reduce((sum, row) => sum + row.wrongQuestions.length, 0);
  lines.push(
    `Real pages: ${forms.length} of ${rows.length} read; fields=${total("fields")} unreadable=${total("unreadable")} entries=${total("entries")}; other requests refused=${refused}.`,
    `Questions: unreadable on forms ${unreadable} (fewer than ${MAX_UNREADABLE}); hand-written questions ${total("questionsChecked") - wrong} of ${total("questionsChecked")} read as shown.`,
  );
  // Fewer unreadable questions must not come from fields or start buttons no longer found.
  const lost = forms.filter(
    (row) =>
      (row.labelled != null && row.labelledFound !== row.labelled) ||
      (row.entryFound === false && (row.live?.entries ?? 0) > 0),
  );
  for (const row of lost) lines.push(`  ${row.id} lost a labelled field or its start button`);
  if (total("fields") < MIN_FIELDS)
    lines.push(`  fields read ${total("fields")}, at least ${MIN_FIELDS}`);
  if (unreadable >= MAX_UNREADABLE || wrong || lost.length || total("fields") < MIN_FIELDS)
    failures++;
  const text = `${lines.join("\n")}\n`;
  const out = process.env.REAL_PAGES_OUT || path.join(tmpdir(), "career-radar-real-pages.json");
  await writeFile(out, `${JSON.stringify({ rows, refused }, null, 2)}\n`);
  await writeFile(out.replace(/\.json$/u, "") + ".txt", text);
  process.stdout.write(text);
  process.stdout.write(`Results written to ${out}\n`);
  await rm(profile, { recursive: true, force: true }).catch(() => {});
  app.exit(failures ? 1 : 0);
}
