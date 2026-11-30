import { app, BrowserWindow, session, shell } from "electron";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { readPage } from "./jobstreet.js";
import { safeSourceUrl, readPortal, readMyCareersFuture, sources } from "./sources.js";
import { startWorkbench } from "./server.js";
import { fixtureHtml } from "./applications/fixtures.js";
import { inspectForm } from "./applications/fields.js";

// `node --env-file=... --run desktop` does not pass the file on to Electron, which then
// silently starts without Dify. Load env files given as `--env=<path>` here instead.
for (const arg of process.argv) if (arg.startsWith("--env=")) process.loadEnvFile(arg.slice(6));

const userData = new URL("../.data/electron/", import.meta.url);
mkdirSync(userData, { recursive: true });
app.setPath("userData", fileURLToPath(userData));
await app.whenReady();
const showWindows = process.env.CAREER_RADAR_DIFY_HIDE_WINDOWS !== "1";
const windows = new Map();
let quitting = false;
app.on("before-quit", () => {
  quitting = true;
});

function sourceWindow(source) {
  const existing = windows.get(source.id);
  if (existing && !existing.isDestroyed()) return existing;
  const partition = session.fromPartition(
    `persist:${source.id === "sg-jobstreet" ? "jobstreet-sg" : source.id}`,
  );
  partition.setPermissionRequestHandler((_web, _permission, callback) => callback(false));
  partition.setPermissionCheckHandler(() => false);
  const window = new BrowserWindow({
    show: false,
    width: 1120,
    height: 850,
    webPreferences: {
      session: partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  for (const event of ["will-navigate", "will-redirect"]) {
    window.webContents.on(event, (details, destination) => {
      if (!safeSourceUrl(source, details.url ?? destination)) details.preventDefault();
    });
  }
  window.on("close", (event) => {
    if (!quitting) {
      event.preventDefault();
      window.hide();
    }
  });
  windows.set(source.id, window);
  return window;
}

function driverFor(source, window, timing = { navigateMs: 0, scriptMs: 0 }) {
  async function evaluate(script) {
    let timer;
    const started = performance.now();
    try {
      return await Promise.race([
        window.webContents.executeJavaScript(script),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Source browser script timed out")), 10000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      timing.scriptMs += performance.now() - started;
    }
  }
  return {
    async navigate(url) {
      if (!safeSourceUrl(source, url)) throw new Error("Invalid source URL");
      let timer;
      const started = performance.now();
      try {
        await Promise.race([
          window.loadURL(url).catch((error) => {
            if (error.code !== "ERR_ABORTED") throw error;
          }),
          new Promise((resolve) => {
            timer = setTimeout(() => {
              window.webContents.stop();
              resolve();
            }, 9500);
          }),
        ]);
      } finally {
        clearTimeout(timer);
        timing.navigateMs += performance.now() - started;
      }
    },
    async waitForReady() {},
    snapshot: evaluate,
    act: evaluate,
  };
}

async function readJobStreet(url, window, driver) {
  try {
    await driver.navigate(url);
    let snapshot;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      snapshot = await driver.snapshot(`(${readPage.toString()})()`);
      if (snapshot.slots || snapshot.empty || snapshot.auth || snapshot.blocked) break;
      await delay(500);
    }
    if (process.env.CAREER_RADAR_DIFY_TRACE_SOURCE === "1" && snapshot) {
      const { cards, pageTitle, articleCount, titleLinkCount, ...state } = snapshot;
      console.log(
        JSON.stringify({
          ...state,
          pageTitle,
          articleCount,
          titleLinkCount,
          validTitles: cards.filter((card) => card.title).length,
          validCompanies: cards.filter((card) => card.company).length,
          firstLink: cards[0]?.url,
        }),
      );
    }
    if (showWindows && (snapshot?.auth || snapshot?.blocked)) window.show();
    return snapshot;
  } finally {
    if (window.webContents.isLoading()) window.webContents.stop();
  }
}

async function readSource(source, scan) {
  if (source.id === "sg-mcf") return readMyCareersFuture(source, scan);
  const window = sourceWindow(source);
  const timing = { navigateMs: 0, scriptMs: 0 };
  const driver = driverFor(source, window, timing);
  if (source.id === "sg-jobstreet") {
    const snapshot = await readJobStreet(scan.next, window, driver);
    return snapshot && { ...snapshot, timing };
  }
  const result = await readPortal(source, scan, driver);
  if (showWindows && ["login_required", "verification_required"].includes(result.status))
    window.show();
  return { ...result, timing };
}

const fixtureSession = session.fromPartition("career-radar-simulated-applications");
fixtureSession.setPermissionRequestHandler((_web, _permission, done) => done(false));
fixtureSession.setPermissionCheckHandler(() => false);
fixtureSession.webRequest.onBeforeRequest(
  { urls: ["http://*/*", "https://*/*", "file:///*", "ws://*/*", "wss://*/*"] },
  (_details, done) => done({ cancel: true }),
);

async function readFixture(id, answers) {
  const html = fixtureHtml(id);
  const preview = new BrowserWindow({
    show: false,
    webPreferences: {
      session: fixtureSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: true,
    },
  });
  preview.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  for (const event of ["will-navigate", "will-redirect"]) {
    preview.webContents.on(event, (details) => details.preventDefault());
  }
  try {
    await preview.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    return await preview.webContents.executeJavaScript(
      `(${inspectForm.toString()})(${JSON.stringify(answers ?? {})})`,
    );
  } finally {
    preview.destroy();
  }
}

const { server, origin } = startWorkbench({ readSource, readFixture });
const window = new BrowserWindow({
  show: showWindows,
  width: 1200,
  height: 850,
  webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
});
window.webContents.on("will-navigate", (event, url) => {
  if (url.startsWith(`${origin}/`)) return;
  event.preventDefault();
  if (sources.some((source) => safeSourceUrl(source, url))) void shell.openExternal(url);
});
window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
server.once("listening", () => window.loadURL(`${origin}/sources`));
window.on("closed", () => app.quit());
