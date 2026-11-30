// Reproduces, with the application window itself (createElectronApplySessions, hidden), the
// steps the agent takes on a job page: load it, read it, open one link, read again, timing each.
// It reads and follows a link only: nothing is pressed, filled or sent.
//   CAREER_RADAR_TRACE_SCRIPTS=1 npx electron scripts/repro-window-hang.mjs <url> --words=<link words>
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElectronApplySessions } from "../src/desktop/apply-sessions.js";

if (process.versions.electron)
  run().catch(async (error) => {
    process.stderr.write(`${error.stack}\n`);
    (await import("electron")).app.exit(1);
  });

async function run() {
  const { app, BrowserWindow, session } = await import("electron");
  setTimeout(() => app.exit(3), 6 * 60_000).unref();
  const work = await mkdtemp(path.join(tmpdir(), "career-radar-repro-"));
  app.setPath("userData", work);
  app.on("window-all-closed", () => {});
  await app.whenReady();
  const url = process.argv.find((a) => a.startsWith("https://"));
  const words = process.argv.find((a) => a.startsWith("--words="))?.slice(8) ?? "apply";
  const opened = [];
  const sessions = createElectronApplySessions({
    BrowserWindow,
    session,
    hidden: true,
    shell: { openExternal: async (u) => opened.push(u) },
  });
  const driver = sessions.createDriver({ id: "repro", entryUrl: url });
  const step = async (name, work) => {
    const started = Date.now();
    try {
      const out = await work();
      process.stdout.write(`${name}: ${Date.now() - started}ms\n`);
      return out;
    } catch (error) {
      process.stdout.write(`${name}: ${Date.now() - started}ms FAILED ${error.message}\n`);
      return null;
    }
  };
  await step("load", () => driver.load(url));
  const page = await step("read", () => driver.read());
  process.stdout.write(`  fields=${page?.fields?.length} url=${page?.url?.slice(0, 80)}\n`);
  // As the runner does after preparing: the window is hidden (it never was shown).
  if (process.argv.includes("--hide")) await step("hide", () => driver.hide());
  const controls = (await step("controls", () => driver.controls())) ?? [];
  const pick = controls.find((c) => new RegExp(words, "iu").test(c.text));
  process.stdout.write(`  picked ${JSON.stringify(pick?.text)}\n`);
  // As the agent does: think for a while on the job page before opening the link.
  const idle = Number(process.argv.find((x) => x.startsWith("--idle="))?.slice(7) ?? 0);
  if (idle) await new Promise((resolve) => setTimeout(resolve, idle * 1000));
  if (pick) {
    const result = await step("open link", () => driver.click("control", pick.text));
    process.stdout.write(`  ${JSON.stringify(result)}\n`);
    for (let i = 0; i < 3; i++) {
      const again = await step(`read ${i + 1}`, () => driver.read());
      process.stdout.write(`  fields=${again?.fields?.length} url=${again?.url?.slice(0, 80)}\n`);
    }
  }
  process.stdout.write(`opened outside: ${opened.length}\n`);
  await sessions.shutdown().catch(() => {});
  await rm(work, { recursive: true, force: true }).catch(() => {});
  app.exit(0);
}
