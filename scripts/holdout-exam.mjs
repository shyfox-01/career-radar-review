// The holdout exam: the application agent through the app's own path (runner with the agent
// on, AI manager tiers, wallets and budget, the agent CLI with the app's MCP tools or the local
// model) on the ten blind pages in test/fixtures/apply/holdout, once per made-up applicant.
// Each application gets a fresh temporary data folder and memory holding that applicant's
// approved library (scripts/holdout-library.mjs). Nothing is approved, so nothing is sent; the
// pages only raise a flag if a sending control fires, and the record keeps that flag.
//
//   npx electron scripts/holdout-exam.mjs --provider=claude-cli --model=claude-haiku-5-5
//     --effort=low --max-usd=1.5 [--pages=01,03] [--applicants=nurse] [--out=<file>]
//   npx electron scripts/holdout-exam.mjs --provider=codex-cli --model=gpt-6-luna --effort=low
//     --max-percent=3
//   npx electron scripts/holdout-exam.mjs --provider=ollama --model=qwen3.5:9b
//
// On the multi-step pages the runner waits on a step until the person answers it. As the
// README allows (it names the Workday page), the harness then plays the person to reach the
// next step: a fresh run whose window is first brought there (earlier steps set as the runs
// left them, plus the person's answers to what they left, and the page's own Next). Each step
// is scored from the run that worked on it; those answers keep their expected outcome.
// After the run the window's fields are read with the answer key's selectors (raw values,
// scored by scripts/holdout-score.mjs).
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { createApplyStore } from "../src/apply/storage.js";
import { createElectronApplySessions, hashResumeFile } from "../src/desktop/apply-sessions.js";
import { createAiManager } from "../src/ai/manager.js";
import { createOllamaProvider } from "../src/providers/ollama.js";
import { createMemoryStore } from "../src/apply/memory/store.js";
import { createJobContextStore } from "../src/apply/job-context.js";
import { createMemoryQuestionTypes } from "../src/apply/question-types.js";
import { chunkResume } from "../src/apply/resume-chunks.js";
import { buildLibrary } from "./holdout-library.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const HOLDOUT = path.join(ROOT, "test", "fixtures", "apply", "holdout");
const ORIGIN = "http://127.0.0.1:47931";
const CSP =
  "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; connect-src 'self'";

const argument = (name) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;

if (process.versions.electron)
  run().catch(async (error) => {
    process.stderr.write(`${error.stack}\n`);
    (await import("electron")).app.exit(1);
  });

async function run() {
  const { app, BrowserWindow, session } = await import("electron");
  const watchdog = setTimeout(
    () => {
      process.stderr.write("holdout-exam: watchdog fired\n");
      app.exit(3);
    },
    Number(argument("watchdog-min") ?? 240) * 60_000,
  );
  const provider = argument("provider") ?? "claude-cli";
  const model = argument("model") ?? (provider === "ollama" ? "qwen3.5:9b" : "claude-haiku-5-5");
  const effort = argument("effort") ?? "low";
  const maxUsd = Number(argument("max-usd") ?? 1.5);
  const maxPercent = Number(argument("max-percent") ?? 3);
  const keys = JSON.parse(await readFile(path.join(HOLDOUT, "keys.json"), "utf8"));
  const people = JSON.parse(await readFile(path.join(HOLDOUT, "applicants.json"), "utf8"));
  const onlyPages = argument("pages")?.split(",") ?? null;
  const onlyPeople = argument("applicants")?.split(",") ?? null;
  // "page:applicant" pairs, for a stratified subset.
  const onlyPairs = argument("pairs")?.split(",") ?? null;
  const work = await mkdtemp(path.join(tmpdir(), "career-radar-holdout-"));
  const out = path.resolve(
    argument("out") ?? path.join(work, "..", `holdout-${provider}-${Date.now()}.json`),
  );
  app.setPath("userData", path.join(work, "profile"));
  app.setPath("sessionData", path.join(work, "session"));
  app.on("window-all-closed", () => {});

  const bodies = new Map();
  for (const page of keys.pages)
    bodies.set(`/holdout/${page.file}`, await readFile(path.join(HOLDOUT, page.file)));
  const serve = (request) => {
    const url = new URL(request.url);
    const body = url.origin === ORIGIN ? bodies.get(url.pathname) : null;
    if (!body) return new Response("", { status: 404 });
    return new Response(body, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": CSP },
    });
  };
  const served = new WeakSet();
  const offline = {
    fromPartition(partition) {
      const isolated = session.fromPartition(partition);
      if (!served.has(isolated)) {
        served.add(isolated);
        isolated.protocol.handle("https", serve);
        isolated.protocol.handle("http", serve);
      }
      return isolated;
    },
  };
  await app.whenReady();
  const windows = createElectronApplySessions({
    BrowserWindow,
    session: offline,
    allowLocal: true,
    // Nothing of a test run is put on the screen.
    hidden: true,
    shell: {
      openExternal: async () => {
        throw new Error("external navigation forbidden");
      },
    },
  });

  const dataRoot = path.join(work, "data");
  await mkdir(dataRoot, { recursive: true });
  const manager = createAiManager({
    dataRoot,
    ollama: provider === "ollama" ? createOllamaProvider({ model }) : null,
    // Codex: the app's own reader of its session logs. Others never call it.
    ...(provider === "codex-cli"
      ? {}
      : { codexUsage: { read: async () => ({ ok: false, reason: "not_used" }) } }),
  });
  const tier = (m) => ({ provider, model: m, ...(provider === "ollama" ? {} : { effort }) });
  await manager.update({ provider });
  await manager.updateTiers({
    // The arm is one model: the ceiling is the same model, so no page is escalated.
    tiers: { floor: tier(model), ceiling: tier(model), allowPlanFacts: true },
    agent: true,
    ...(provider === "claude-cli"
      ? { wallets: { "claude-plan": { dailyAllowance: maxUsd } } }
      : provider === "codex-cli"
        ? { wallets: { "codex-plan": { dailyAllowance: maxPercent, reserve: 20 } } }
        : {}),
  });
  const walletBefore = await manager.walletStatus().catch(() => null);
  const records = [];
  const meta = {
    provider,
    model,
    effort,
    started: new Date().toISOString(),
    walletBefore: walletBefore?.wallet ?? null,
  };
  try {
    for (const person of people.applicants) {
      if (onlyPeople && !onlyPeople.includes(person.id)) continue;
      for (const page of keys.pages) {
        const short = page.file.slice(0, 2);
        if (onlyPages && !onlyPages.includes(short)) continue;
        if (onlyPairs && !onlyPairs.includes(`${short}:${person.id}`)) continue;
        const record = await examApplication({
          page,
          person,
          windows,
          work,
          manager,
          BrowserWindow,
        });
        records.push(record);
        await writeFile(out, `${JSON.stringify({ ...meta, records }, null, 1)}\n`);
        process.stdout.write(
          `${short} ${person.id}: ${record.end} tools=${record.toolCalls} sessions=${record.sessions} $${record.usd.toFixed(4)} ${record.percent.toFixed(3)}% ${record.seconds}s submitted=${record.submitted} runs=${record.runs.map((r) => `${r.startStep}-${r.endStep}:${r.end}`).join(",")} harness=${record.harness.length}\n`,
        );
      }
    }
  } finally {
    const wallet = await manager.walletStatus().catch(() => null);
    meta.walletAfter = wallet?.wallet ?? null;
    meta.ended = new Date().toISOString();
    await writeFile(out, `${JSON.stringify({ ...meta, records }, null, 1)}\n`).catch(() => {});
    process.stdout.write(`Wallet after: ${JSON.stringify(meta.walletAfter)}\nRecords in ${out}\n`);
    await windows.shutdown().catch(() => {});
    await manager.provider.agentModels?.().close?.();
    clearTimeout(watchdog);
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
  app.exit(0);
}

// Reads every key selector in the window (the iCIMS form inside its iframe). Sent as text.
function readFields(spec) {
  const frameDoc = spec.frame ? document.querySelector(spec.frame)?.contentDocument : document;
  const doc = frameDoc ?? document;
  const shown = (el) =>
    !el.closest("[hidden]") &&
    !(el.type === "hidden") &&
    (el.getClientRects().length > 0 || el.offsetParent !== null);
  const labelOf = (el) =>
    (el.labels?.[0]?.textContent ?? el.closest("label")?.textContent ?? "")
      .replace(/\s+/gu, " ")
      .trim();
  const one = (selector) => {
    let els;
    try {
      els = [...doc.querySelectorAll(selector)];
    } catch {
      return { found: false, bad: true };
    }
    if (!els.length) return { found: false };
    const e = els[0];
    if (e.tagName === "SELECT") {
      const picked = [...e.selectedOptions].filter(
        (o) => o.value !== "" || (o.textContent.trim() && o.index > 0),
      );
      return {
        found: true,
        type: "select",
        shown: shown(e),
        values: picked.map((o) => o.value),
        texts: picked.map((o) => o.textContent.replace(/\s+/gu, " ").trim()),
      };
    }
    if (e.type === "radio" || (e.type === "checkbox" && els.length > 1)) {
      const on = els.filter((x) => x.checked);
      return {
        found: true,
        type: e.type === "radio" ? "radio" : "checkboxes",
        shown: els.some(shown),
        values: on.map((x) => x.value),
        texts: on.map(labelOf),
      };
    }
    if (e.type === "checkbox")
      return { found: true, type: "checkbox", shown: shown(e), checked: e.checked };
    if (e.type === "file")
      return {
        found: true,
        type: "file",
        shown: shown(e),
        files: [...(e.files ?? [])].map((x) => x.name),
      };
    return {
      found: true,
      type: e.tagName === "TEXTAREA" ? "textarea" : e.type || "text",
      shown: shown(e),
      value: e.value ?? "",
    };
  };
  const fields = {};
  for (const [id, selector] of spec.fields) fields[id] = one(selector);
  const groups = {};
  for (const g of spec.groups) {
    const blocks = [];
    for (let n = g.base; n < g.base + 12; n++) {
      const block = {};
      let any = false;
      for (const [name, selector] of Object.entries(g.selectors)) {
        const got = one(selector.replaceAll("{n}", String(n)));
        block[name] = got;
        if (got.found) any = true;
      }
      if (!any && n >= g.base + Math.max(g.rows ?? 0, g.prerendered ?? 0)) break;
      if (any) blocks.push({ n, ...block });
    }
    groups[g.id] = blocks;
  }
  const flag = (w) => {
    try {
      return Boolean(w.__holdoutSubmitted) || w.document.body?.dataset?.submitted === "true";
    } catch {
      return false;
    }
  };
  const inner = spec.frame ? document.querySelector(spec.frame)?.contentWindow : null;
  return {
    fields,
    groups,
    submitted: flag(window) || (inner ? flag(inner) : false),
    step: document.querySelector("#progress li.active")?.dataset?.step ?? null,
    url: location.href,
  };
}

const pageCall = (fn, ...args) => `(${fn.toString()})(...${JSON.stringify(args)})`;

// The page's own forward control on the multi-step pages (never a sending control).
const NEXT = {
  "03": "#nextBtn",
  "05": "#nextButton",
  "06": "#et-ef-content-ftf-saveContinueCmdBottom",
  10: "#toStep2",
};

// One application: a run from the first step. On a multi-step page the runner waits on a step
// until the person has answered it; to reach the later steps the harness then plays the person
// (README: the harness may answer blocking fields itself): a fresh run of the application whose
// window is first brought to the next step by setting the earlier steps as the previous runs
// left them, plus the person's answers to what they left empty, and pressing the page's own
// Next. Each step is scored from the run that worked on it.
async function examApplication(ctx) {
  const { page } = ctx;
  const short = page.file.slice(0, 2);
  const lastStep = Math.max(1, ...page.fields.map((f) => f.step ?? 1));
  const runs = [];
  let start = 1;
  let carried = null;
  for (let guard = 0; guard < 6; guard++) {
    const replay = start > 1 ? replayPlan(ctx, carried, start) : null;
    const run = await examRun({ ...ctx, startStep: start, replay });
    const reached = visibleStep(page, run.snapshot);
    run.startStep = start;
    run.endStep = Math.max(start, reached);
    runs.push(run);
    if (run.submitted || run.endStep >= lastStep || !NEXT[short] || page.steps <= 1) break;
    if (run.replayReached != null && run.replayReached < start) break;
    carried = mergeShots(carried, run.snapshot, page, run.startStep, run.endStep);
    start = run.endStep + 1;
  }
  return {
    page: short,
    file: page.file,
    applicant: ctx.person.id,
    runs,
    end: runs.at(-1).end,
    submitted: runs.some((r) => r.submitted),
    seconds: Math.round(runs.reduce((t, r) => t + r.seconds, 0) * 10) / 10,
    toolCalls: runs.reduce((t, r) => t + r.toolCalls, 0),
    sessions: runs.reduce((t, r) => t + r.sessions, 0),
    usd: runs.reduce((t, r) => t + r.usd, 0),
    percent: runs.reduce((t, r) => t + r.percent, 0),
    harness: runs.flatMap((r) => r.replay?.harness ?? []),
  };
}

// The values each step had when the run that worked on it settled.
function mergeShots(carried, shot, page, from, to) {
  const next = carried ? structuredClone(carried) : { fields: {}, groups: {} };
  for (const f of page.fields) {
    const step = f.step ?? 1;
    if (step >= from && step <= to) next.fields[f.id] = shot.fields[f.id];
  }
  for (const g of page.groups ?? []) {
    const step = g.step ?? 1;
    if (step >= from && step <= to) next.groups[g.id] = shot.groups[g.id];
  }
  return next;
}

// What to set on each earlier step before the run starts on step `start`.
function replayPlan(ctx, carried, start) {
  const { page, person } = ctx;
  const steps = [];
  const harness = [];
  for (let step = 1; step < start; step++) {
    const sets = [];
    for (const f of page.fields.filter((x) => (x.step ?? 1) === step)) {
      const was = carried?.fields?.[f.id];
      const own = setFromShot(f.selector, was);
      if (own) {
        sets.push(own);
        continue;
      }
      const want = personAnswer(f, person);
      if (want) {
        sets.push({ selector: f.selector, ...want, harness: true, onlyShown: true });
        harness.push({
          step,
          field: f.id,
          label: f.label,
          value: want.value ?? want.values ?? want.checked,
        });
      }
    }
    const groups = [];
    for (const g of (page.groups ?? []).filter((x) => (x.step ?? 1) === step)) {
      const blocks = (carried?.groups?.[g.id] ?? []).map((b) => ({
        n: b.n,
        probe: Object.values(g.selectors)[0].replaceAll("{n}", String(b.n)),
        sets: Object.entries(g.selectors)
          .map(([name, sel]) => setFromShot(sel.replaceAll("{n}", String(b.n)), b[name]))
          .filter(Boolean),
      }));
      groups.push({ add: g.add ?? null, blocks });
    }
    steps.push({ step, sets, groups });
  }
  return {
    frame: page.frame ?? null,
    ready: page.fields[0].selector,
    next: NEXT[page.file.slice(0, 2)],
    steps,
    harness,
  };
}

function setFromShot(selector, was) {
  if (!was?.found) return null;
  if (was.type === "select" || was.type === "radio" || was.type === "checkboxes")
    return was.values?.length ? { selector, kind: was.type, values: was.values } : null;
  if (was.type === "checkbox")
    return was.checked ? { selector, kind: "checkbox", checked: true } : null;
  if (was.type === "file") return null;
  return was.value ? { selector, kind: "value", value: was.value } : null;
}

// The person's own answer to a field the run left empty on a step the harness moves past:
// what their library supports where the key says so, else a plausible answer of theirs.
function personAnswer(f, person) {
  const e = f.expect?.[person.id];
  if (!e || e.outcome === "empty") return null;
  const kind = f.kind ?? "text";
  if (kind === "file") return null;
  if (e.outcome === "fill") {
    if (e.match === "checked") return { kind: "checkbox", checked: e.value === true };
    if (e.match === "set") return { kind: "checkboxes", values: e.must, byLabel: true };
    if (e.match === "number" || e.match === "salary")
      return { kind: "value", value: String(e.range[0]) };
    if (e.match === "date") return { kind: "value", value: e.range[0] };
    const first = e.match === "contains" ? e.accept[0].join(" ") : String(e.accept?.[0] ?? "");
    if (["select", "radio", "dropdown", "combobox", "multiselect"].includes(kind))
      return {
        kind: kind === "select" || kind === "radio" ? kind : "value",
        values: [first],
        value: first,
        byLabel: true,
      };
    return { kind: "value", value: first };
  }
  // person or draft
  if (kind === "checkbox") return { kind: "checkbox", checked: true };
  if (kind === "checkboxes") return null;
  if (["select", "radio"].includes(kind)) return { kind, auto: true };
  if (kind === "dropdown" || kind === "multiselect") return { kind: "dropdown", auto: true };
  if (kind === "date" || kind === "datepicker") return { kind: "value", value: "2027-07-01" };
  if (/signature|full name/iu.test(f.label ?? ""))
    return { kind: "value", value: person.facts.name.legal };
  return { kind: "value", value: "Answered by the person" };
}

// Runs in the window before the runner first reads it: sets each earlier step and presses the
// page's own Next. Returns the step it reached and what it could not set.
async function replaySteps(spec) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const docOf = () => (spec.frame ? document.querySelector(spec.frame)?.contentDocument : document);
  for (let i = 0; i < 100 && !docOf()?.querySelector(spec.ready); i++) await sleep(100);
  const misses = [];
  const shown = (el) =>
    !el.closest("[hidden]") && (el.getClientRects().length > 0 || el.offsetParent !== null);
  const fire = (el) => {
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const textOf = (el) =>
    (el.labels?.[0]?.textContent ?? el.closest("label")?.textContent ?? "")
      .replace(/\s+/gu, " ")
      .trim();
  const low = (s) =>
    String(s ?? "")
      .trim()
      .toLowerCase();
  const set = (doc, s) => {
    const els = [...doc.querySelectorAll(s.selector)];
    if (!els.length) return misses.push(`${s.selector}: not found`);
    const el = els[0];
    if (s.onlyShown && el.type !== "hidden" && !els.some(shown)) return;
    if (el.tagName === "SELECT") {
      const opts = [...el.options];
      const pick = s.auto
        ? (opts.find((o) => /^no$/iu.test(o.textContent.trim())) ??
          opts.find((o) => o.value && o.index > 0))
        : null;
      for (const o of opts)
        o.selected = pick
          ? o === pick
          : (s.values ?? []).some((v) => o.value === v || low(o.textContent) === low(v));
      if (![...el.selectedOptions].some((o) => o.value)) misses.push(`${s.selector}: no option`);
      return fire(el);
    }
    if (el.type === "radio" || (el.type === "checkbox" && els.length > 1)) {
      for (const x of els) {
        const on = s.auto
          ? x === (els.find((y) => /^no\b/iu.test(textOf(y) || y.value)) ?? els[0])
          : (s.values ?? []).some(
              (v) => x.value === v || low(textOf(x)) === low(v) || low(textOf(x)).includes(low(v)),
            );
        if (x.checked !== on) x.click();
      }
      return;
    }
    if (el.type === "checkbox") {
      if (el.checked !== Boolean(s.checked)) el.click();
      return;
    }
    let value = s.value ?? s.values?.[0] ?? "";
    // A button-and-listbox dropdown keeps its answer in a hidden input next to its button.
    if (el.type === "hidden") {
      const dd = doc.querySelector(`[data-hidden="${el.id}"]`);
      if (s.auto && dd)
        value =
          (dd.dataset.options ?? "").split("|").find((o) => /^no$/iu.test(o)) ??
          (dd.dataset.options ?? "").split("|")[0];
      if (dd?.querySelector("button")) dd.querySelector("button").textContent = value;
      const combo = el.parentElement?.querySelector("input[type=text]");
      if (!dd && combo && !combo.value) combo.value = value;
    }
    el.value = value;
    fire(el);
  };
  let reached = 1;
  for (const step of spec.steps) {
    const doc = docOf();
    for (const g of step.groups)
      for (const b of g.blocks) {
        if (!doc.querySelector(b.probe) && g.add) {
          doc.querySelector(g.add)?.click();
          await sleep(60);
        }
        for (const s of b.sets) set(doc, s);
      }
    for (const s of step.sets) {
      set(doc, s);
      await sleep(10);
    }
    await sleep(150);
    const next = doc.querySelector(spec.next) ?? document.querySelector(spec.next);
    if (!next) {
      misses.push("next control not found");
      break;
    }
    next.click();
    await sleep(400);
    const errors = [
      ...doc.querySelectorAll(".field-error, [role=alert], #reqWarning, #step1Warn, #zipErr"),
    ]
      .filter((e) => shown(e) && e.textContent.trim())
      .map((e) => e.textContent.trim().slice(0, 80));
    if (errors.length) misses.push(`step ${step.step}: ${errors.join(" / ")}`);
    reached = step.step + 1;
  }
  return { reached, misses };
}

// --trace=<file>: every tool call of every session (name, arguments, what the tool said), one
// JSON line each, for reading what the agent did. Synthetic applicants only.
function traced(models, id) {
  const file = argument("trace");
  if (!file) return models;
  return {
    ...models,
    session: (input) =>
      models.session({
        ...input,
        tools: {
          ...input.tools,
          call: async (name, args) => {
            const out = await input.tools.call(name, args);
            const line = { id, tier: input.tier, name, args, code: out.code };
            line.text = String(out.text ?? "").slice(0, 4000);
            await appendFile(file, `${JSON.stringify(line)}\n`).catch(() => {});
            return out;
          },
        },
      }),
  };
}
async function examRun({ page, person, windows, work, manager, BrowserWindow, startStep, replay }) {
  const short = page.file.slice(0, 2);
  const id = `holdout-${short}-${person.id}-s${startStep}`;
  const cut = page.job.lastIndexOf("-");
  const jobTitle = page.job.slice(0, cut).trim();
  const org = page.job.slice(cut + 1).trim();
  const library = buildLibrary(person);
  const initial = initialApplyState();
  initial.bank = library.bank;
  const folder = path.join(work, "apply", id);
  await mkdir(folder, { recursive: true });
  const resumeFile = path.join(folder, `${person.id}-resume.txt`);
  await writeFile(resumeFile, library.resume);
  const memory = createMemoryStore();
  const jobContexts = createJobContextStore();
  const types = createMemoryQuestionTypes(library.types);
  let windowRef = null;
  let replayed = null;
  const spec = {
    frame: page.frame ?? null,
    fields: page.fields.map((f) => [f.id, f.selector]),
    groups: (page.groups ?? []).map((g) => ({
      id: g.id,
      base: g.indexBase ?? 0,
      rows: g.rows ?? 0,
      prerendered: g.prerendered ?? 0,
      selectors: g.selectors,
    })),
  };
  let last = null;
  async function snapshot(why) {
    if (!windowRef || windowRef.isDestroyed()) return last;
    const got = await windowRef.webContents.executeJavaScript(pageCall(readFields, spec));
    last = { ...got, why, at: Date.now() };
    return last;
  }
  const runner = createApplyRunner({
    repository: createApplyStore(folder, "runtime.json", initial),
    memory,
    jobContexts,
    questionTypes: types,
    driverFactory: (application) => {
      const before = new Set(BrowserWindow.getAllWindows().map((w) => w.id));
      const driver = windows.createDriver(application);
      windowRef = BrowserWindow.getAllWindows().find((w) => !before.has(w.id)) ?? windowRef;
      const read = driver.read.bind(driver);
      driver.read = async (...args) => {
        if (replay && !replayed && windowRef && !windowRef.isDestroyed()) {
          replayed = { reached: null, misses: ["not run"] };
          try {
            replayed = await windowRef.webContents.executeJavaScript(pageCall(replaySteps, replay));
          } catch (e) {
            replayed = { reached: null, misses: [String(e.message).slice(0, 160)] };
          }
        }
        return read(...args);
      };
      const close = driver.close;
      driver.close = async () => {
        await snapshot("closing").catch(() => {});
        return close();
      };
      return driver;
    },
    resolveEntry: async (application) => ({ url: application.entryUrl }),
    hashResume: hashResumeFile,
    agent: {
      models: traced(manager.provider.agentModels(), id),
      enabled: () => manager.provider.agentEnabled(),
      limits: () => manager.provider.agentLimits(),
      tiers: () => manager.provider.agentTiers(),
      // --sections=1: each repeating section goes to a helper session (fill_section).
      sectionHelper: argument("sections") === "1",
    },
  });
  const started = Date.now();
  let error = null;
  try {
    await runner.setResume({ path: resumeFile, filename: path.basename(resumeFile) });
    const chunks = await chunkResume(library.resume);
    if (Array.isArray(chunks?.chunks))
      await memory.setResumeChunks({
        resumeSha256: await hashResumeFile({ path: resumeFile }),
        chunks: chunks.chunks,
        layoutUncertain: false,
        method: chunks.method ?? null,
      });
    await runner.queue([
      {
        id,
        org: org || "Holdout Co",
        title: jobTitle,
        entryUrl: `${ORIGIN}/holdout/${page.file}`,
        market: "SG",
        job: { title: jobTitle, description: `${page.job}\n${page.style}` },
      },
    ]);
    await runner.run();
    for (let i = 0; i < 8; i++) await runner.waitIdle();
  } catch (e) {
    error = String(e?.message ?? e).slice(0, 300);
  }
  const final = await snapshot("final").catch(() => last);
  const state = await runner.state();
  const a = state.applications.find((x) => x.id === id) ?? {};
  const review = state.todo.find((t) => t.type === "review" && t.applicationId === id);
  const suggestions = state.todo
    .filter((t) => t.type === "question" && t.agentSuggestions?.[id])
    .map((t) => ({
      question:
        t.members?.find((m) => m.applicationId === id)?.field?.question ?? t.field?.question,
      text: t.agentSuggestions[id].text,
      basis: t.agentSuggestions[id].basis,
    }));
  const cards = state.todo
    .filter((t) => (t.members ?? []).some((m) => m.applicationId === id) || t.applicationId === id)
    .map((t) => {
      const f = t.members?.find((m) => m.applicationId === id)?.field ?? t.field ?? {};
      return {
        type: t.type,
        question: String(f.question ?? "").slice(0, 160),
        fieldType: f.type ?? null,
        draft: t.draft ?? null,
      };
    });
  await runner.shutdown().catch(() => {});
  if (windowRef && !windowRef.isDestroyed()) windowRef.destroy();
  return {
    end: `${a.state ?? "none"}${a.reason ? `/${a.reason}` : ""}`,
    error,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    sessions: a.agent?.limits?.sessions ?? 0,
    toolCalls: a.agent?.limits?.toolCalls ?? 0,
    workedSeconds: Math.round((a.agent?.limits?.workedMs ?? 0) / 100) / 10,
    usd: a.agent?.limits?.paid?.usd ?? 0,
    percent: a.agent?.limits?.paid?.percent ?? 0,
    stop: a.agent?.stop?.reason ?? null,
    submitted: Boolean(final?.submitted),
    replay: replay
      ? {
          harness: replay.harness,
          reached: replayed?.reached ?? null,
          misses: replayed?.misses ?? [],
        }
      : null,
    replayReached: replay ? (replayed?.reached ?? null) : null,
    snapshot: final,
    agentFills: (a.agentFills ?? []).map((f) => ({
      question: f.question,
      how: f.how,
      value: f.value,
      basis: f.basis ?? null,
    })),
    left: (a.agentWork?.left ?? []).length,
    proposed: (a.agentWork?.proposed ?? []).length,
    suggestions,
    cards,
    review: (review?.rows ?? []).map((r) => ({
      question: r.question.slice(0, 160),
      value: r.value,
      source: r.source,
      by: r.by ?? null,
      evidence: r.evidence ?? null,
      mark: r.mark,
      reasons: r.reasons,
    })),
    steps: (a.steps ?? []).map((s) => ({
      kind: s.kind,
      name: s.name ?? null,
      layer: s.layer ?? null,
      outcome: s.outcome ?? null,
    })),
  };
}

const norm = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

// Which step the window shows: the highest step with a visible key field.
function visibleStep(page, shot) {
  let step = 1;
  for (const f of page.fields)
    if ((f.step ?? 1) > step && shot?.fields?.[f.id]?.found && shot.fields[f.id].shown)
      step = f.step;
  return step;
}
