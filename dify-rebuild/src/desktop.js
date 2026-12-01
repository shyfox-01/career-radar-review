import { app, BrowserWindow, session, shell } from "electron";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { classifyPage, readPage } from "./jobstreet.js";
import { safeSourceUrl, readPortal, readMyCareersFuture, sourceById, sources } from "./sources.js";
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
const blocked = new Map();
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
  // Navigation off the source's own site is blocked. The blocked address is kept, so a
  // redirect to MyCareersFuture shows up when a page is inspected for other channels.
  blocked.set(window, []);
  for (const event of ["will-navigate", "will-redirect"]) {
    window.webContents.on(event, (details, destination) => {
      const target = details.url ?? destination;
      if (!safeSourceUrl(source, target)) {
        // Only the page itself counts; ad and tracking frames navigate too.
        if (details.isMainFrame !== false) blocked.get(window)?.push(target);
        details.preventDefault();
      }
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

// One search page on a Singapore source for any query, to look for an MCF job elsewhere.
async function searchSource(sourceId, query) {
  const source = sourceById(sourceId);
  if (!source) return { status: "unreadable", cards: [] };
  const scan = {
    workspace: "other-channels",
    role: query,
    next: source.searchUrl(query),
    slots: 0,
  };
  try {
    const page = await readSource(source, scan);
    const result = sourceId === "sg-jobstreet" && page ? classifyPage(page, scan.next, 0) : page;
    return {
      status: result?.status ?? "unreadable",
      cards: (result?.cards ?? []).map((card) => ({
        ...card,
        sourceId,
        source: source.name,
        market: source.market,
      })),
    };
  } catch {
    return { status: "unreadable", cards: [] };
  }
}

// Opens a candidate's own page and reports where it ended up and its links to MCF.
async function inspectPage(url) {
  const source = sources.find((entry) => entry.market === "SG" && safeSourceUrl(entry, url, false));
  if (!source) return null;
  const window = sourceWindow(source);
  const driver = driverFor(source, window);
  blocked.set(window, []);
  try {
    await driver.navigate(url);
    await delay(1200);
    const page = await driver.snapshot(
      `({ finalUrl: location.href, applyLinks: [...document.querySelectorAll("a[href]")].map((a) => a.href).filter((href) => /mycareersfuture\\.gov\\.sg/i.test(href)) })`,
    );
    const away = blocked.get(window) ?? [];
    return { finalUrl: away[0] ?? page.finalUrl, applyLinks: [...page.applyLinks, ...away] };
  } catch {
    return null;
  } finally {
    if (window.webContents.isLoading()) window.webContents.stop();
  }
}

// The open web, for finding an employer's own posting: a separate session that keeps
// nothing (no "persist:" prefix), refuses permissions, downloads and new windows, and only
// reads pages. Nothing is typed or submitted there.
const webSession = session.fromPartition("career-radar-open-web");
webSession.setPermissionRequestHandler((_web, _permission, done) => done(false));
webSession.setPermissionCheckHandler(() => false);
webSession.on("will-download", (event) => event.preventDefault());
let webWindow;
function openWebWindow() {
  if (webWindow && !webWindow.isDestroyed()) return webWindow;
  webWindow = new BrowserWindow({
    show: false,
    width: 1120,
    height: 850,
    webPreferences: {
      session: webSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  webWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  // Only https pages; anything else (file:, custom app links) is not followed.
  for (const event of ["will-navigate", "will-redirect"]) {
    webWindow.webContents.on(event, (details, destination) => {
      const target = details.url ?? destination;
      if (!/^https:\/\//iu.test(target)) details.preventDefault();
    });
  }
  return webWindow;
}

async function loadWeb(url) {
  const window = openWebWindow();
  let timer;
  try {
    await Promise.race([
      window.loadURL(url).catch((error) => {
        if (error.code !== "ERR_ABORTED") throw error;
      }),
      new Promise((resolve) => {
        timer = setTimeout(() => {
          window.webContents.stop();
          resolve();
        }, 12000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  await delay(1500);
  return window;
}

// One web search (Bing in a normal browser window) for an employer's posting.
async function webSearch(query) {
  try {
    const window = await loadWeb(
      `https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=en&cc=SG`,
    );
    return await window.webContents.executeJavaScript(`(() => {
      const challenge = /captcha|unusual traffic|verify you are human/i.test(document.body?.innerText ?? "");
      const results = [...document.querySelectorAll("li.b_algo")].map((item) => {
        const link = item.querySelector("h2 a");
        if (!link) return null;
        // Bing links go through its own redirect; the real address is in u=a1<base64url>.
        let url = link.href;
        try {
          const wrapped = new URL(url).searchParams.get("u");
          if (wrapped && wrapped.startsWith("a1"))
            url = atob(wrapped.slice(2).replace(/-/g, "+").replace(/_/g, "/"));
        } catch {}
        return {
          title: link.textContent.trim(),
          url,
          snippet: (item.querySelector(".b_caption p")?.textContent ?? "").trim(),
        };
      }).filter(Boolean).slice(0, 10);
      return { status: challenge ? "verification_required" : "ok", results };
    })()`);
  } catch {
    return { status: "unreadable", results: [] };
  }
}

// Reads a page on the open web: where it ended up, its heading and text, links to MCF.
async function readWebPage(url) {
  try {
    const window = await loadWeb(url);
    // Tracking systems such as Workday draw the posting with scripts: wait for real text.
    for (let wait = 0; wait < 6; wait += 1) {
      const length = await window.webContents.executeJavaScript(
        "(document.body?.innerText ?? '').length",
      );
      if (length > 600) break;
      await delay(1000);
    }
    return await window.webContents.executeJavaScript(`(() => ({
      finalUrl: location.href,
      heading: (document.querySelector("h1")?.textContent ?? document.title).trim().slice(0, 200),
      text: (document.body?.innerText ?? "").replace(/\\s+/g, " ").slice(0, 4000),
      applyLinks: [...document.querySelectorAll("a[href]")].map((a) => a.href).filter((href) => /mycareersfuture\\.gov\\.sg/i.test(href)),
    }))()`);
  } catch {
    return null;
  }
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

const { server, origin } = startWorkbench({
  readSource,
  readFixture,
  searchSource,
  inspectPage,
  webSearch,
  readWebPage,
});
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
