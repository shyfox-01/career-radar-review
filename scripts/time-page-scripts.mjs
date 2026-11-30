// Times the app's own page scripts on live job pages, in hidden windows with a temporary
// profile, with each of the application window's extras switched on in turn (the network
// debugger, the send guard, the shadow-root observer), to find what makes a page stop
// answering. It reads only: nothing is clicked, filled or sent.
//   npx electron scripts/time-page-scripts.mjs [--follow=<link words>] <url> [<url> …]
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pageCall } from "../src/apply/page/page-call.js";
import {
  readApplicationPage,
  listControls,
  controlLink,
  declineCookies,
  installShadowObserver,
} from "../src/apply/page/form-script.js";

const argument = (name) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;

if (process.versions.electron)
  run().catch(async (error) => {
    process.stderr.write(`${error.stack}\n`);
    (await import("electron")).app.exit(1);
  });

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function run() {
  const { app, BrowserWindow, session } = await import("electron");
  setTimeout(() => app.exit(3), 15 * 60_000).unref();
  const work = await mkdtemp(path.join(tmpdir(), "career-radar-timing-"));
  app.setPath("userData", work);
  app.on("window-all-closed", () => {});
  await app.whenReady();
  const follow = argument("follow");
  const modes = [[], ["debugger"], ["guard"], ["observer"], ["debugger", "guard", "observer"]];
  for (const url of process.argv.filter((a) => /^https:\/\//u.test(a)))
    for (const [n, mode] of modes.entries()) {
      const partition = `timing-${n}-${Date.now()}`;
      const isolated = session.fromPartition(partition);
      if (mode.includes("guard"))
        // As the application window's send guard: a page load that posts is held back.
        isolated.webRequest.onBeforeRequest((details, callback) =>
          callback({
            cancel:
              ["POST", "PUT", "PATCH", "DELETE"].includes(details.method) &&
              ["mainFrame", "subFrame"].includes(details.resourceType),
          }),
        );
      const window = new BrowserWindow({
        show: false,
        webPreferences: {
          partition,
          sandbox: true,
          contextIsolation: true,
          backgroundThrottling: false,
        },
      });
      const contents = window.webContents;
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      if (mode.includes("observer"))
        contents.on("dom-ready", () => {
          void contents.executeJavaScript(pageCall(installShadowObserver)).catch(() => {});
        });
      if (mode.includes("debugger")) {
        await window.loadURL("about:blank");
        contents.debugger.attach("1.3");
        await contents.debugger.sendCommand("Network.enable", {}).catch(() => {});
      }
      const time = async (name, code) => {
        const started = Date.now();
        try {
          await Promise.race([
            contents.executeJavaScript(code, true),
            new Promise((_, reject) => setTimeout(() => reject(new Error("over 25s")), 25_000)),
          ]);
          return `${name}=${Date.now() - started}ms`;
        } catch (error) {
          return `${name}=${String(error.message)}`;
        }
      };
      await window.loadURL(url).catch(() => {});
      await wait(5000);
      let where = "job";
      if (follow) {
        const list = await contents.executeJavaScript(pageCall(listControls), true).catch(() => []);
        const pick = list.find((c) => new RegExp(follow, "iu").test(c.text));
        const link = pick
          ? await contents.executeJavaScript(pageCall(controlLink, pick.text), true)
          : null;
        if (link?.ok) {
          await window.loadURL(link.href).catch(() => {});
          await wait(5000);
          where = "form";
        } else where = `job (no link: ${JSON.stringify(link ?? pick ?? null).slice(0, 60)})`;
      }
      const results = [
        await time("plain", "document.querySelectorAll('*').length"),
        await time("cookies", pageCall(declineCookies)),
        await time("read", pageCall(readApplicationPage, {})),
        await time("controls", pageCall(listControls)),
      ];
      process.stdout.write(
        `${url.slice(8, 60)} [${mode.join("+") || "plain window"}] on ${where}: ${results.join(" ")}\n`,
      );
      if (contents.debugger.isAttached()) contents.debugger.detach();
      window.destroy();
    }
  await rm(work, { recursive: true, force: true }).catch(() => {});
  app.exit(0);
}
