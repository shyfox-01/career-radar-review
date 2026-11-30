import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  Notification,
  safeStorage,
  session,
  shell,
} from "electron";
import electronUpdater from "electron-updater";

import { createCareerRadarServer } from "../server.js";
import { classifyNavigation } from "./navigation.js";
import { resolveDesktopDataRoot } from "./paths.js";
import { createJsonFileRepository } from "../store/json-file.js";
import { createElectronSourceSessionController } from "./source-sessions.js";
import { disablePlatformPasskeyPrompt } from "./passkey-prompt.js";
import { APP_ID, shouldCheckForUpdates, startUpdateChecks } from "./updates.js";
import { macMenuTemplate } from "./app-menu.js";
import { electronCipher } from "../ai/secrets.js";
import { createExportDownloadHandler } from "./export-downloads.js";
import { createDesktopApplyController } from "./apply-controller.js";

disablePlatformPasskeyPrompt(app.commandLine);
if (process.platform === "win32") app.setAppUserModelId(APP_ID);

let server;
let mainWindow;
const isSmokeTest = process.argv.includes("--smoke-test");

async function openExternalSafely(target, origin) {
  if (classifyNavigation(target, origin) === "external") {
    await shell.openExternal(target);
  }
}

function announceDownloadedUpdate(version) {
  if (!Notification.isSupported()) return;
  new Notification({
    title: "Career Radar update ready / 新版本已下载",
    body: `Version ${version} installs when you close the app. 关闭程序后会自动安装。`,
  }).show();
}

// An application-helper wallet reached its daily allowance or reserve line: one notice,
// and the banner on the Applications page says the rest.
function announceWalletPause({ message, resetsAt } = {}) {
  if (!Notification.isSupported() || !message) return;
  const reset = resetsAt ? new Date(resetsAt) : null;
  const when =
    reset && Number.isFinite(reset.getTime())
      ? `${reset.getMonth() + 1} 月 ${reset.getDate()} 日 ${String(reset.getHours()).padStart(2, "0")}:${String(reset.getMinutes()).padStart(2, "0")} 重置。`
      : "";
  new Notification({
    title: "申请助手已暂停 / Application helper paused",
    body: `${message}。${when}到「申请」页选择怎么继续。`,
  }).show();
}

function checkForUpdates() {
  const wanted = shouldCheckForUpdates({
    platform: process.platform,
    isPackaged: app.isPackaged,
    portableDirectory: process.env.PORTABLE_EXECUTABLE_DIR,
    isSmokeTest,
  });
  if (!wanted) return;
  try {
    void startUpdateChecks(electronUpdater.autoUpdater, announceDownloadedUpdate);
  } catch {
    // The window is already open; a broken updater must not turn into a start-up error.
  }
}

async function createMainWindow() {
  const accessToken = randomBytes(32).toString("base64url");
  const dataRoot = resolveDesktopDataRoot({
    configuredRoot: process.env.CAREER_RADAR_DATA_DIR,
    portableDirectory: process.env.PORTABLE_EXECUTABLE_DIR,
    userDataDirectory: app.getPath("userData"),
  });
  const sourceSessionController = createElectronSourceSessionController({
    BrowserWindow,
    session,
    shell,
    dialog,
    Menu,
    metadataRepository: createJsonFileRepository(path.join(dataRoot, "source-connections.json")),
  });
  app.on("before-quit", () => sourceSessionController.shutdown());
  const applyController = createDesktopApplyController({
    BrowserWindow,
    session,
    shell,
    dialog,
    dataRoot,
    sourceSessionController,
  });
  let applyStopped = false;
  let applyStopping;
  app.on("before-quit", (event) => {
    if (applyStopped) return;
    event.preventDefault();
    applyStopping ??= applyController.shutdown().finally(() => {
      applyStopped = true;
      app.quit();
    });
  });
  server = createCareerRadarServer({
    accessToken,
    dataRoot,
    sourceSessionController,
    applyController,
    aiCipher: electronCipher(safeStorage),
    onWalletPaused: announceWalletPause,
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: "#f3f0e6",
    show: false,
    title: "Career Radar",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: fileURLToPath(new URL("./preload.cjs", import.meta.url)),
      devTools: !app.isPackaged,
    },
  });

  const contents = mainWindow.webContents;
  const downloads = createExportDownloadHandler({
    origin,
    webContents: contents,
    documentsDirectory: app.getPath("documents"),
    showSaveDialog: (options) => dialog.showSaveDialog(mainWindow, options),
    settings: createJsonFileRepository(path.join(dataRoot, "export-settings.json")),
    showItemInFolder: (filename) => shell.showItemInFolder(filename),
    onSaved: (result) => {
      if (!contents.isDestroyed()) contents.send("export-saved", result);
    },
    onError: (message) => {
      if (!contents.isDestroyed()) contents.send("export-error", message);
    },
  });
  const downloadListener = (event, item, sender) => {
    void downloads.onDownload(event, item, sender);
  };
  const downloadSession = contents.session;
  downloadSession.on("will-download", downloadListener);
  ipcMain.handle("show-export-in-folder", (event, id) => {
    if (event.sender !== contents || event.senderFrame !== contents.mainFrame) return false;
    if (new URL(event.senderFrame.url).origin !== origin) return false;
    return downloads.reveal(id);
  });
  mainWindow.once("closed", () => {
    downloadSession.removeListener("will-download", downloadListener);
    ipcMain.removeHandler("show-export-in-folder");
  });

  await mainWindow.webContents.session.cookies.set({
    url: origin,
    name: "career_radar_session",
    value: accessToken,
    httpOnly: true,
    sameSite: "strict",
    secure: false,
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void openExternalSafely(url, origin);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (classifyNavigation(url, origin) !== "internal") {
      event.preventDefault();
      void openExternalSafely(url, origin);
    }
  });
  if (!isSmokeTest) {
    mainWindow.once("ready-to-show", () => mainWindow.show());
  }
  mainWindow.on("closed", () => {
    mainWindow = null;
    sourceSessionController.shutdown();
    app.quit();
  });
  await mainWindow.loadURL(origin);
  if (isSmokeTest) {
    if (process.env.CAREER_RADAR_SMOKE_MARKER) {
      await writeFile(
        process.env.CAREER_RADAR_SMOKE_MARKER,
        JSON.stringify({ ok: true, origin, dataRoot }, null, 2),
        "utf8",
      );
    }
    console.log(`CAREER_RADAR_SMOKE_OK ${origin}`);
    app.quit();
  }
}

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app
    .whenReady()
    .then(() => {
      if (process.platform === "darwin") {
        const template = macMenuTemplate(() => BrowserWindow.getFocusedWindow());
        Menu.setApplicationMenu(Menu.buildFromTemplate(template));
      }
    })
    .then(createMainWindow)
    .then(checkForUpdates)
    .catch((error) => {
      dialog.showErrorBox("Career Radar could not start", error.message);
      app.quit();
    });
}

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
  if (server?.listening) server.close();
});
