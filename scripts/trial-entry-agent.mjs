// Real-site trial of the agent's own way to the application form (prd-apply-entry-agent 6.1):
// live public job pages, the runner with the agent on the local model, hidden windows. It stops
// as soon as a form is open (one page only: nothing is filled) and approves nothing, so nothing
// is sent. The person's own data and sign-ins are never used: a temporary profile, no accounts.
//
//   npx electron scripts/trial-entry-agent.mjs --model=gemma4:26b-a4b-it-qat
//     [--urls=<file with one job address per line>] [--out=<file>]
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createApplyRunner, initialApplyState } from "../src/apply/runner.js";
import { createApplyStore } from "../src/apply/storage.js";
import { createElectronApplySessions, hashResumeFile } from "../src/desktop/apply-sessions.js";
import { createAiManager } from "../src/ai/manager.js";
import { createOllamaProvider } from "../src/providers/ollama.js";
import { createEntryResolver } from "../src/apply/entry.js";

const DEFAULT_URLS = [
  "https://ocbc.wd102.myworkdayjobs.com/External/job/OCBC-Singapore/Internship--Global-Markets--Corporate-Sales---Structuring--Jan---Jun-2027-_JR00011351",
  "https://eyglobal.yello.co/jobs/Lko_Jl4A9cd8kudLoLRXFw?job_board_id=c1riT--B2O-KySgYWsZO1Q",
  "https://careers.marriott.com/intern-area-operations-sales-marketing-distribution-jan-june-2027/job/PDX_MI_DF734B71-1903-4840-A8F9-D640C498A237_22331756",
  "https://jobs.lever.co/raine/7ce3c933-b860-4a6f-8c2a-a83d51608972",
  "https://jobs.smartrecruiters.com/VAMS/743999657226968-data-analyst-for-singapore",
];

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
      process.stderr.write("trial-entry-agent: watchdog fired\n");
      app.exit(3);
    },
    Number(argument("minutes") ?? 40) * 60_000,
  );
  const model = argument("model") ?? "gemma4:26b-a4b-it-qat";
  const urls = argument("urls")
    ? (await readFile(argument("urls"), "utf8"))
        .split(/\r?\n/u)
        .filter((l) => /^https:\/\//u.test(l))
    : DEFAULT_URLS;
  const work = await mkdtemp(path.join(tmpdir(), "career-radar-entry-trial-"));
  const out = path.resolve(
    argument("out") ?? path.join(work, "..", `entry-trial-${Date.now()}.json`),
  );
  app.setPath("userData", path.join(work, "profile"));
  app.setPath("sessionData", path.join(work, "session"));
  app.on("window-all-closed", () => {});
  await app.whenReady();
  const opened = [];
  const windows = createElectronApplySessions({
    BrowserWindow,
    session,
    // Nothing of a trial is put on the screen, and nothing opens the browser.
    hidden: true,
    shell: { openExternal: async (url) => opened.push(String(url).slice(0, 120)) },
  });
  const dataRoot = path.join(work, "data");
  await mkdir(dataRoot, { recursive: true });
  const manager = createAiManager({
    dataRoot,
    ollama: createOllamaProvider({ model }),
    codexUsage: { read: async () => ({ ok: false, reason: "not_used" }) },
  });
  await manager.update({ provider: "ollama" });
  await manager.updateTiers({
    tiers: {
      floor: { provider: "ollama", model },
      ceiling: { provider: "ollama", model },
      allowPlanFacts: false,
    },
    agent: true,
  });
  const resumeFile = path.join(work, "resume.txt");
  await writeFile(resumeFile, "Made-up resume for an entry trial. Nothing is filled.");
  const records = [];
  const calls = [];
  try {
    for (const [i, url] of urls.entries()) {
      const id = `trial-${i + 1}`;
      const folder = path.join(work, "apply", id);
      await mkdir(folder, { recursive: true });
      const runner = createApplyRunner({
        repository: createApplyStore(folder, "runtime.json", initialApplyState()),
        driverFactory: windows.createDriver,
        resolveEntry: createEntryResolver(),
        hashResume: hashResumeFile,
        // One page: the run ends as soon as the form is open, before anything is filled.
        maxPages: 1,
        trace: (name) =>
          process.stdout.write(`  · ${new Date().toISOString().slice(11, 19)} ${name}
`),
        agent: {
          models: logging(manager.provider.agentModels(), calls),
          enabled: () => manager.provider.agentEnabled(),
          limits: () => manager.provider.agentLimits(),
          tiers: () => manager.provider.agentTiers(),
        },
      });
      calls.length = 0;
      const started = Date.now();
      let error = null;
      try {
        await runner.setResume({ path: resumeFile, filename: "resume.txt" });
        await runner.queue([{ id, org: "Trial", title: "Trial job", entryUrl: url }]);
        await runner.run();
        for (let k = 0; k < 6; k++) await runner.waitIdle();
      } catch (e) {
        error = String(e?.message ?? e).slice(0, 200);
      }
      const state = await runner.state();
      const a = state.applications.find((x) => x.id === id) ?? {};
      await runner.shutdown().catch(() => {});
      const record = {
        url: url.replace(/[?#].*$/u, ""),
        end: `${a.state ?? "none"}${a.reason ? `/${a.reason}` : ""}`,
        formReached: a.reason === "page_limit" || a.state === "waiting_answers",
        route: a.route ?? [],
        entrySteps: a.entryWalk?.steps ?? 0,
        toolCalls: a.agent?.limits?.toolCalls ?? 0,
        seconds: Math.round((Date.now() - started) / 100) / 10,
        tools: (a.steps ?? [])
          .filter((s) => s.kind === "tool" || s.name === "entry" || s.name === "navigate")
          .map((s) => `${s.name}:${s.outcome ?? s.kind ?? ""}`),
        error,
        // Each tool call the agent made and the first words of what it was told back.
        calls: calls.map((c) => `${c.name}(${c.args}) → ${c.code}: ${c.text}`),
      };
      records.push(record);
      await writeFile(out, `${JSON.stringify({ model, records, opened }, null, 1)}\n`);
      process.stdout.write(
        `${record.url}\n  ${record.end} steps=${record.entrySteps} tools=${record.toolCalls} ${record.seconds}s route=${record.route.join(" > ")}\n`,
      );
    }
  } finally {
    process.stdout.write(`Opened outside: ${opened.length}\nRecords in ${out}\n`);
    await windows.shutdown().catch(() => {});
    await manager.provider.agentModels?.().close?.();
    clearTimeout(watchdog);
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
  app.exit(0);
}

// The agent's model session with each tool call written down (name, arguments, the result's
// first words), for reading the trial afterwards.
function logging(models, calls) {
  return {
    ...models,
    session: async (input) => {
      const tools = input.tools;
      const wrapped = Object.create(tools);
      wrapped.call = async (name, args) => {
        const out = await tools.call(name, args);
        process.stdout.write(`  [${new Date().toISOString().slice(11, 19)}] ${name} → ${out?.code}
`);
        calls.push({
          name,
          args: JSON.stringify(args ?? {}).slice(0, 60),
          code: out?.code,
          text: String(out?.text ?? "")
            .replace(/\s+/gu, " ")
            .slice(0, 400),
        });
        return out;
      };
      return models.session({ ...input, tools: wrapped });
    },
  };
}
