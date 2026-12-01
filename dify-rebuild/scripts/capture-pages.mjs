// Save page content (no browser frame) as PNG. Usage, from Electron:
//   electron scripts/capture-pages.mjs <out-dir> <name>=<url>[@<width>x<maxHeight>] ...
// For the local Dify console, set DIFY_CONSOLE_LOGIN=1 to sign in with .data/local-admin.json
// (the local test account) before loading pages on 127.0.0.1:4329.
import { app, BrowserWindow, session } from "electron";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [outDir, ...jobs] = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
mkdirSync(outDir, { recursive: true });
async function main() {
  await app.whenReady();
  const capture = session.fromPartition("career-radar-capture");

  if (process.env.DIFY_CONSOLE_LOGIN === "1") {
    const login = JSON.parse(readFileSync(new URL("../.data/local-admin.json", import.meta.url)));
    const response = await fetch("http://127.0.0.1:4329/console/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: login.email,
        password: Buffer.from(login.password).toString("base64"),
      }),
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const at = pair.indexOf("=");
      await capture.cookies.set({
        url: "http://127.0.0.1:4329",
        name: pair.slice(0, at),
        value: pair.slice(at + 1),
      });
    }
  }

  // DIFY_CONSOLE_LOCALE=en-US shows the Dify console in that language for this capture only;
  // the account setting is not changed.
  if (process.env.DIFY_CONSOLE_LOCALE) {
    await capture.cookies.set({
      url: "http://127.0.0.1:4329",
      name: "locale",
      value: process.env.DIFY_CONSOLE_LOCALE,
    });
  }
  for (const job of jobs) {
    const [name, rest] = job.split(/=(.*)/su);
    const [url, size] = rest.split(/@(?=\d+x\d+(?:,\d+)?$)/u);
    const [width, maxHeight, wait] = (size ?? "1280x1600").split(/[x,]/u).map(Number);
    const window = new BrowserWindow({
      show: false,
      width,
      height: 900,
      useContentSize: true,
      webPreferences: { session: capture, sandbox: true, contextIsolation: true, offscreen: false },
    });
    await window.loadURL(url);
    await window.webContents.insertCSS("::-webkit-scrollbar{display:none}");
    await delay(wait || (url.includes(":4329") ? 7000 : 800));
    // CAPTURE_SCRIPT: page script to run before capturing, for example opening a run's trace.
    if (process.env.CAPTURE_SCRIPT) {
      await window.webContents.executeJavaScript(process.env.CAPTURE_SCRIPT);
      await delay(4000);
    }
    const height = Math.min(
      maxHeight,
      await window.webContents.executeJavaScript(
        "Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0)",
      ),
    );
    window.setContentSize(width, height);
    await delay(600);
    // CAPTURE_CROP=x,y,width,height (CSS pixels) keeps only that part of the page.
    const crop = process.env.CAPTURE_CROP?.split(",").map(Number);
    const image = await window.webContents.capturePage(
      crop
        ? { x: crop[0], y: crop[1], width: crop[2], height: crop[3] }
        : { x: 0, y: 0, width, height },
    );
    writeFileSync(path.join(outDir, `${name}.png`), image.toPNG());
    console.log(name, `${width}x${height}`);
    window.destroy();
  }
  app.quit();
}

// Electron cannot become ready while the main module is still awaiting at the top level.
main().catch((error) => {
  console.error(error);
  app.exit(1);
});
