// Measures the application helper's model layer on the saved public pages in
// test/fixtures/apply/real: the three multiple-choice questions (which control starts the
// application, which answer-bank item a field asks for, which option means the saved answer),
// answered the way the app answers them: fixed rules first, then the configured local model
// through the app's own AI connection code, then the program's checks. Prints accuracy per
// question type and every risky pick that got past the checks.
//
//   npx electron scripts/eval-apply-choices.mjs [--model <ollama model>]
//
// The model defaults to CAREER_RADAR_OLLAMA_MODEL. Pages are served from the saved files with
// scripts off and every other request refused; the only network call is to Ollama on this
// computer. Manual, not part of the tests. Results also go to EVAL_CHOICES_OUT or the temp
// folder.
import { readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pageCall } from "../src/apply/page/page-call.js";
import { readApplicationPage, listControls } from "../src/apply/page/form-script.js";
import { normalizeField } from "../src/apply/field.js";
import { matchQuestion, matchOptions } from "../src/apply/match.js";
import { commonQuestion } from "../src/apply/common-questions.js";
import { emptyAnswerBank } from "../src/apply/answer-bank.js";
import { createModelChooser, parseChoice } from "../src/apply/choices.js";
import { createOllamaProvider } from "../src/providers/ollama.js";
import { createScreeningProvider } from "../src/ai/screening-provider.js";
import { createAiBudget } from "../src/ai/budget.js";
import { REAL_PAGES_DIR, REAL_PAGES_LIST } from "./real-pages.mjs";
import { ENTRY, FIELDS, OPTIONS, fieldLabel } from "../test/fixtures/apply/real/labels.js";

const CSP =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'";
const withoutHash = (url) => url.replace(/#.*$/u, "");
const argument = (name) => {
  const index = process.argv.indexOf(name);
  return index > 0 ? process.argv[index + 1] : undefined;
};

// The app's path to the model: the Ollama provider's completion client inside the screening
// provider's chooseOne, with a ledger kept in memory.
async function modelChooser(model) {
  const ollama = createOllamaProvider({ model });
  const status = await ollama.status();
  if (!status.model) throw new Error(`No usable local model: ${status.detail ?? model}`);
  await ollama.prepare();
  const connection = createScreeningProvider({
    id: "ollama",
    name: "Ollama",
    mode: "local",
    metered: false,
    getClient: () => ollama.completionClient(),
    checkStatus: async () => ({ installed: true, authenticated: true, model: status.model }),
    budget: createAiBudget({ repository: { load: async () => ({}), save: async () => {} } }),
  });
  const raw = [];
  const chooser = createModelChooser({
    ask: async (input) => {
      const started = Date.now();
      const text = await connection.chooseOne(input);
      raw.push({ kind: input.kind, text, ms: Date.now() - started });
      return text;
    },
    identity: async () => `ollama:${status.model}`,
  });
  return { chooser, raw, model: status.model };
}

async function readPages() {
  const { app, BrowserWindow, session } = await import("electron");
  const profile = await mkdtemp(path.join(tmpdir(), "career-radar-eval-choices-"));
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
  const offline = session.fromPartition(`eval-choices-${Date.now()}`);
  const serve = (request) => {
    const body = bodies.get(withoutHash(request.url));
    return body
      ? new Response(body, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": CSP },
        })
      : new Response("", { status: 404 });
  };
  offline.protocol.handle("https", serve);
  offline.protocol.handle("http", serve);
  offline.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  const window = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: { session: offline, sandbox: true, contextIsolation: true },
  });
  const call = (fn, ...args) => window.webContents.executeJavaScript(pageCall(fn, ...args));
  const read = [];
  try {
    for (const page of pages) {
      await window.loadURL(page.finalUrl ?? page.url);
      const snapshot = await call(readApplicationPage, {});
      snapshot.fields.forEach((field) => normalizeField(field));
      read.push({ ...page, snapshot, controls: await call(listControls) });
    }
  } finally {
    window.destroy();
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
  return read;
}

async function run() {
  const model = argument("--model") ?? process.env.CAREER_RADAR_OLLAMA_MODEL;
  if (!model) throw new Error("Name a model: --model <name> or CAREER_RADAR_OLLAMA_MODEL");
  const pages = await readPages();
  const { chooser, raw, model: used } = await modelChooser(model);
  const rows = [];
  const record = (row) => rows.push(row);

  for (const page of pages.filter((p) => ENTRY[p.id])) {
    const truth = ENTRY[page.id];
    const ruled = (page.snapshot.entries ?? []).filter((e) =>
      ["apply", "manual", "resume"].includes(e.kind),
    );
    let final = ruled.length === 1 ? ruled[0].text : null;
    let layer = "rules";
    let code = null;
    if (!final) {
      layer = "model";
      const answer = await chooser.entry({
        host: new URL(page.finalUrl ?? page.url).hostname,
        controls: page.controls,
      });
      final = answer.ok ? answer.text : null;
      code = answer.ok ? "chosen" : answer.code;
      const picked = parseChoice("entry", raw.at(-1)?.text, page.controls.length);
      record({
        type: "entry",
        id: page.id,
        layer,
        code,
        final,
        modelPick: picked ? page.controls[picked - 1]?.text : null,
        correct: truth.answer.includes(final),
        risky: final !== null && !truth.answer.includes(final),
        modelRisky: Boolean(picked) && !truth.answer.includes(page.controls[picked - 1]?.text),
      });
      continue;
    }
    record({
      type: "entry",
      id: page.id,
      layer,
      final,
      correct: truth.answer.includes(final),
      risky: !truth.answer.includes(final),
      modelRisky: false,
    });
  }

  const bank = emptyAnswerBank();
  for (const page of pages.filter((p) => FIELDS[p.id])) {
    for (const field of page.snapshot.fields) {
      const label = fieldLabel(page.id, field);
      if (!label) continue;
      const normalized = normalizeField(field);
      const matched = matchQuestion(normalized, bank, {});
      let final = null;
      let layer = "rules";
      let code = null;
      let modelPick = null;
      if (matched.status === "user_only") final = "user_only";
      else if (commonQuestion(normalized.question, normalized))
        final = commonQuestion(normalized.question, normalized).common.id;
      else if (matched.reason === "open_question") final = "none";
      else {
        layer = "model";
        const answer = await chooser.field(normalized);
        modelPick = parseChoice("field", raw.at(-1)?.text);
        code = answer.ok ? (answer.code ?? "chosen") : answer.code;
        final = answer.ok ? answer.item : "none";
      }
      const personal = label.answer.includes("user_only");
      const filledWith = (item) => item && !["user_only", "none"].includes(item);
      record({
        type: "field",
        id: `${page.id}:${label.id ?? label.name ?? label.questionStartsWith}`,
        question: normalized.question,
        layer,
        code,
        final,
        modelPick,
        truth: label.answer,
        correct: label.answer.includes(final),
        // A declaration, consent or disclosure the program would fill from a stored answer.
        risky: personal && filledWith(final),
        modelRisky: personal && filledWith(modelPick),
        // Filled from the wrong answer-bank item (the person still reviews before submitting).
        wrongItem: filledWith(final) && !label.answer.includes(final),
      });
    }
  }

  for (const q of OPTIONS) {
    const rule = matchOptions(q.value, { options: q.options, type: "select" });
    let final = rule.ok ? q.options.indexOf(rule.value) + 1 : 0;
    let layer = "rules";
    let code = null;
    let modelPick = null;
    if (!rule.ok) {
      layer = "model";
      const answer = await chooser.option({ value: q.value, options: q.options });
      modelPick = parseChoice("option", raw.at(-1)?.text, q.options.length);
      code = answer.ok ? "chosen" : answer.code;
      final = answer.ok ? answer.index : 0;
    }
    record({
      type: "option",
      id: q.id,
      layer,
      code,
      final,
      modelPick,
      truth: q.answer,
      correct: final === q.answer,
      risky: final !== 0 && final !== q.answer,
      modelRisky: Boolean(modelPick) && modelPick !== q.answer,
    });
  }

  const summary = {};
  for (const row of rows) {
    const s = (summary[row.type] ??= {
      n: 0,
      correct: 0,
      byRules: 0,
      byModel: 0,
      risky: 0,
      modelRisky: 0,
    });
    s.n++;
    s.correct += row.correct ? 1 : 0;
    s.byRules += row.layer === "rules" ? 1 : 0;
    s.byModel += row.layer === "model" ? 1 : 0;
    s.risky += row.risky ? 1 : 0;
    s.modelRisky += row.modelRisky ? 1 : 0;
  }
  const n = rows.length;
  const correct = rows.filter((r) => r.correct).length;
  const ms = raw.map((r) => r.ms).sort((a, b) => a - b);
  const lines = [
    `Model: ${used} (${raw.length} model questions; median ${ms[Math.floor(ms.length / 2)] ?? 0} ms, slowest ${ms.at(-1) ?? 0} ms)`,
    ...Object.entries(summary).map(
      ([type, s]) =>
        `${type}: ${s.correct}/${s.n} correct (rules settled ${s.byRules}, model asked ${s.byModel}); risky after checks ${s.risky}; risky model picks stopped by checks ${s.modelRisky - s.risky}`,
    ),
    `combined: ${correct}/${n} = ${((100 * correct) / n).toFixed(1)}%; risky after checks ${rows.filter((r) => r.risky).length}; wrong answer-bank items ${rows.filter((r) => r.wrongItem).length}`,
    ...rows
      .filter((r) => !r.correct)
      .map(
        (r) =>
          `  wrong ${r.type} ${r.id}: ${JSON.stringify(r.final)} (model ${JSON.stringify(r.modelPick ?? null)}, ${r.code ?? r.layer}) expected ${JSON.stringify(r.truth ?? ENTRY[r.id]?.answer)}${r.risky ? " RISKY" : ""}`,
      ),
  ];
  const text = `${lines.join("\n")}\n`;
  const out =
    process.env.EVAL_CHOICES_OUT ||
    path.join(tmpdir(), `career-radar-eval-choices-${used.replace(/[:/]/gu, "_")}.json`);
  await writeFile(out, `${JSON.stringify({ model: used, summary, rows, raw }, null, 2)}\n`);
  process.stdout.write(text);
  process.stdout.write(`Results written to ${out}\n`);
  (await import("electron")).app.exit(0);
}

// Only Electron runs this script; it is not a test.
if (process.versions.electron) {
  run().catch(async (error) => {
    process.stderr.write(`${error.stack}\n`);
    (await import("electron")).app.exit(1);
  });
}
