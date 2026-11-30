// Measures the application agent through the app's own path: the runner with the agent on,
// the AI manager's tiers, wallets and budget, the agent model's CLI (or the local model) with
// the app's MCP tools, over the saved public pages in test/fixtures/apply/real and the
// synthetic forms in test/fixtures/apply. Each page is applied to once per made-up resume (the
// business student and the staff nurse, with made-up contact details, their resume in chunks
// and a short job description). Nothing is approved, so nothing is sent.
//
//   npx electron scripts/measure-apply-agent.mjs --provider=claude-cli --model=claude-haiku-5-5
//     --effort=low --pages=vams-job,raine-form,sierra-form --resumes=nurse --max-usd=0.10
//     [--ceiling=claude-sonnet-5-5] [--out=<file>]
//   npx electron scripts/measure-apply-agent.mjs --provider=ollama --model=qwen3.5:9b
//
// Saved pages are served at their own addresses from the saved files with page scripts off,
// the synthetic forms at a local address; every other request gets an empty 404, so nothing
// leaves this computer except the model's own calls. The run's data (settings, wallets,
// ledger) is in a temporary folder, never the person's; --max-usd is the plan wallet's daily
// allowance for the run, so the app's own wallet stops it there. One record per application
// in the output file (default: the temp folder), with what the agent wrote (contact values
// masked), what it left, the review list's marks, the tool calls and what it cost.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { createApplyStore } from "../src/apply/storage.js";
import { createElectronApplySessions, hashResumeFile } from "../src/desktop/apply-sessions.js";
import { createAiManager } from "../src/ai/manager.js";
import { createOllamaProvider } from "../src/providers/ollama.js";
import { createMemoryStore } from "../src/apply/memory/store.js";
import { buildJobContext, createJobContextStore } from "../src/apply/job-context.js";
import { chunkResume } from "../src/apply/resume-chunks.js";
import { putFact } from "../src/apply/answer-bank.js";
import { COMMON_QUESTIONS } from "../src/apply/common-questions.js";
import { REAL_PAGES_DIR, REAL_PAGES_LIST } from "./real-pages.mjs";
import { RESUMES } from "../test/fixtures/apply/drafts.js";
import { NURSE_RESUME, STUDENT_RESUME } from "../test/fixtures/apply/resumes/index.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const LOCAL_PAGES = [
  "agent/agent-form.html",
  "lever-like.html",
  "greenhouse-like.html",
  "greenhouse-embedded.html",
  "ashby-like.html",
  "workday-like.html",
  "generic-basic.html",
  "generic-multistep.html",
  "shadow-dom.html",
];
const CONTACT = {
  student: { email: "jiahui.lim@example.com", phone: "+65 9123 4567" },
  nurse: { email: "priya.nair@example.com", phone: "+65 9876 5432" },
};
const JOBS = {
  student: {
    title: "Finance Intern",
    description:
      "Responsibilities\nSupport the finance team with month-end reporting, budgeting and analysis.\n\nRequirements\nCurrently pursuing a degree in finance, accounting or business. Strong Excel skills.",
  },
  nurse: {
    title: "Staff Nurse",
    description:
      "Responsibilities\nProvide patient care on the ward, give medication and keep care records.\n\nRequirements\nRegistered Nurse with the Singapore Nursing Board. BCLS certified.",
  },
};
const RESUME_TEXT = { student: STUDENT_RESUME, nurse: NURSE_RESUME };
const REAL_CSP =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'";
const LOCAL_CSP =
  "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'none'; connect-src 'self'";
const MASK = /@|\+65|\d{4} \d{4}/u;

const argument = (name) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;

// Electron's ready event waits for module evaluation. Never top-level-await run().
if (process.versions.electron)
  run().catch(async (error) => {
    process.stderr.write(`${error.stack}\n`);
    (await import("electron")).app.exit(1);
  });

function withContact(bank, who) {
  for (const [commonId, value] of Object.entries(CONTACT[who])) {
    const common = COMMON_QUESTIONS.find((c) => c.id === commonId);
    bank = putFact(
      bank,
      {
        id: `resume:applicant:self:${commonId}`,
        commonId,
        kind: common.kind,
        valueType: common.valueType,
        value,
        scope: "global",
        sectionCategory: "applicant",
        repeatIndex: null,
        market: null,
        source: "resume-confirmed",
        phrasings: common.phrasings,
      },
      { at: "2026-11-01T00:00:00.000Z" },
    );
  }
  return bank;
}

async function run() {
  const { app, BrowserWindow, session } = await import("electron");
  const watchdog = setTimeout(() => {
    process.stderr.write("measure-apply-agent: watchdog fired\n");
    app.exit(3);
  }, 90 * 60_000);
  const provider = argument("provider") ?? "claude-cli";
  const model = argument("model") ?? (provider === "ollama" ? "qwen3.5:9b" : "claude-haiku-5-5");
  const effort = argument("effort") ?? "low";
  const ceilingModel = argument("ceiling") ?? model;
  const maxUsd = Number(argument("max-usd") ?? 0.1);
  const only = argument("pages")?.split(",") ?? null;
  const resumes = (argument("resumes") ?? "student,nurse").split(",");
  const work = await mkdtemp(path.join(tmpdir(), "career-radar-measure-"));
  const out = path.resolve(
    argument("out") ?? path.join(work, "..", `agent-measure-${Date.now()}.json`),
  );
  app.setPath("userData", path.join(work, "profile"));
  app.setPath("sessionData", path.join(work, "session"));
  app.on("window-all-closed", () => {});

  const pages = [];
  const bodies = new Map();
  for (const page of JSON.parse(await readFile(REAL_PAGES_LIST, "utf8"))) {
    const url = page.finalUrl ?? page.url;
    bodies.set(url.replace(/#.*$/u, ""), {
      body: await readFile(path.join(REAL_PAGES_DIR, `${page.id}.html`)),
      csp: REAL_CSP,
    });
    pages.push({ id: page.id, url });
  }
  const LOCAL_ORIGIN = "http://127.0.0.1:47917";
  for (const name of LOCAL_PAGES) {
    const url = `${LOCAL_ORIGIN}/${name}`;
    bodies.set(url, {
      body: await readFile(path.join(ROOT, "test", "fixtures", "apply", name)),
      csp: LOCAL_CSP,
    });
    pages.push({ id: name.replace(/^agent\//u, "").replace(/\.html$/u, ""), url });
  }
  const chosen = pages.filter((p) => !only || only.includes(p.id));
  const lookup = (url) => {
    const plain = url.replace(/#.*$/u, "");
    if (bodies.has(plain)) return bodies.get(plain);
    const parsed = new URL(plain);
    for (const [known, value] of bodies) {
      const k = new URL(known);
      if (`${k.origin}${k.pathname}` === `${parsed.origin}${parsed.pathname}`) return value;
    }
    return null;
  };
  const notSaved = [];
  const serve = (request) => {
    const found = lookup(request.url);
    if (!found) {
      if (
        request.destination === "document" ||
        /\.html?$|\/[^.]*$/u.test(new URL(request.url).pathname)
      )
        notSaved.push(request.url.slice(0, 160));
      return new Response("", { status: 404 });
    }
    return new Response(found.body, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": found.csp },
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
    codexUsage: { read: async () => ({ ok: false, reason: "not_used" }) },
  });
  const tier = (m) => ({ provider, model: m, ...(provider === "ollama" ? {} : { effort }) });
  await manager.update({ provider });
  await manager.updateTiers({
    tiers: { floor: tier(model), ceiling: tier(ceilingModel), allowPlanFacts: true },
    agent: true,
    ...(provider === "claude-cli"
      ? { wallets: { "claude-plan": { dailyAllowance: maxUsd } } }
      : {}),
  });
  const records = [];
  try {
    for (const resume of resumes)
      for (const page of chosen) {
        const record = await measureOne({ page, resume, windows, work, manager });
        records.push(record);
        await writeFile(
          out,
          `${JSON.stringify({ provider, model, effort, ceilingModel, records }, null, 1)}\n`,
        );
        process.stdout.write(
          `${page.id} ${resume}: ${record.end} sessions=${record.sessions} tools=${record.toolCalls} fills=${record.fills.length} left=${record.left} $${record.usd.toFixed(4)} ${record.seconds}s\n`,
        );
      }
  } finally {
    const wallet = await manager.walletStatus().catch(() => null);
    process.stdout.write(
      `Wallet: ${JSON.stringify(wallet?.wallet ? { id: wallet.wallet.id, usedToday: wallet.wallet.usedToday, allowanceToday: wallet.wallet.allowanceToday } : null)}\nNot saved (404): ${[...new Set(notSaved)].slice(0, 8).join(" | ")}\nRecords in ${out}\n`,
    );
    await windows.shutdown().catch(() => {});
    await manager.provider.agentModels?.().close?.();
    clearTimeout(watchdog);
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
  app.exit(0);
}

async function measureOne({ page, resume, windows, work, manager }) {
  const id = `${page.id}-${resume}`;
  const initial = initialApplyState();
  initial.bank = withContact(RESUMES[resume].bank(), resume);
  const folder = path.join(work, "apply", id);
  await mkdir(folder, { recursive: true });
  const resumeFile = path.join(folder, `${resume}-resume.txt`);
  await writeFile(resumeFile, RESUME_TEXT[resume]);
  const memory = createMemoryStore();
  const jobContexts = createJobContextStore();
  const job = JOBS[resume];
  await jobContexts.save(
    id,
    buildJobContext({ app: { id, title: job.title, org: "Fixture Co" }, job }),
  );
  const runner = createApplyRunner({
    repository: createApplyStore(folder, "runtime.json", initial),
    memory,
    jobContexts,
    driverFactory: windows.createDriver,
    resolveEntry: async (application) => ({ url: application.entryUrl }),
    hashResume: hashResumeFile,
    agent: {
      models: manager.provider.agentModels(),
      enabled: () => manager.provider.agentEnabled(),
      limits: () => manager.provider.agentLimits(),
      tiers: () => manager.provider.agentTiers(),
    },
  });
  const started = Date.now();
  let error = null;
  try {
    await runner.setResume({ path: resumeFile, filename: path.basename(resumeFile) });
    const chunks = await chunkResume(RESUME_TEXT[resume]);
    if (Array.isArray(chunks?.chunks))
      await memory.setResumeChunks({
        resumeSha256: await hashResumeFile({ path: resumeFile }),
        chunks: chunks.chunks,
        layoutUncertain: false,
        method: chunks.method ?? null,
      });
    await runner.queue([{ id, org: "Fixture Co", title: job.title, entryUrl: page.url }]);
    await runner.run();
    for (let i = 0; i < 6; i++) await runner.waitIdle();
  } catch (e) {
    error = String(e?.message ?? e).slice(0, 300);
  }
  const state = await runner.state();
  const a = state.applications.find((x) => x.id === id) ?? {};
  const review = state.todo.find((t) => t.type === "review" && t.applicationId === id);
  await runner.shutdown().catch(() => {});
  const masked = (value) => (MASK.test(JSON.stringify(value)) ? "[contact]" : value);
  return {
    page: page.id,
    resume,
    end: `${a.state ?? "none"}${a.reason ? `/${a.reason}` : ""}`,
    error,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    sessions: a.agent?.limits?.sessions ?? 0,
    toolCalls: a.agent?.limits?.toolCalls ?? 0,
    usd: a.agent?.limits?.paid?.usd ?? 0,
    percent: a.agent?.limits?.paid?.percent ?? 0,
    stop: a.agent?.stop?.reason ?? null,
    fills: (a.agentFills ?? []).map((f) => ({
      question: f.question,
      how: f.how,
      value: masked(f.value),
      basis: f.basis ?? null,
    })),
    left: (a.agentWork?.left ?? []).length,
    proposed: (a.agentWork?.proposed ?? []).length,
    review: (review?.rows ?? []).map((r) => ({
      question: r.question.slice(0, 120),
      source: r.source,
      mark: r.mark,
      reasons: r.reasons,
    })),
    tools: (a.steps ?? [])
      .filter((s) => s.kind === "tool")
      .map((s) => `${s.name}:${s.outcome ?? ""}`),
  };
}
