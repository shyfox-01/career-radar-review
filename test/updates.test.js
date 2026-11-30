import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { readFileSync } from "node:fs";

import { APP_ID, shouldCheckForUpdates, startUpdateChecks } from "../src/desktop/updates.js";

function fakeUpdater(check) {
  const updater = new EventEmitter();
  updater.checkForUpdates = check;
  return updater;
}

test("only the installed Windows app checks for updates", () => {
  const installed = { platform: "win32", isPackaged: true };
  assert.equal(shouldCheckForUpdates(installed), true);
  assert.equal(shouldCheckForUpdates({ ...installed, isPackaged: false }), false);
  assert.equal(shouldCheckForUpdates({ ...installed, portableDirectory: "E:\\portable" }), false);
  assert.equal(shouldCheckForUpdates({ ...installed, isSmokeTest: true }), false);
  assert.equal(shouldCheckForUpdates({ ...installed, platform: "darwin" }), false);
});

test("an update downloads in the background and installs when the app quits", async () => {
  const downloaded = [];
  const updater = fakeUpdater(async () => ({ downloadPromise: Promise.resolve([]) }));
  await startUpdateChecks(updater, (version) => downloaded.push(version));
  assert.equal(updater.autoDownload, true);
  assert.equal(updater.autoInstallOnAppQuit, true);
  updater.emit("update-downloaded", { version: "9.9.9" });
  assert.deepEqual(downloaded, ["9.9.9"]);
});

test("update checks carry no ID that links one computer's checks together", async () => {
  const updater = fakeUpdater(async () => null);
  updater.requestHeaders = { Accept: "application/xml" };
  await startUpdateChecks(updater, () => {});
  assert.equal(updater.requestHeaders.Accept, "application/xml");
  assert.match(updater.requestHeaders["x-user-staging-id"], /^[0-]+$/);
});

test("the notification app ID matches the installer's", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(APP_ID, pkg.build.appId);
});

test("a failed check or download does not reach the user", async () => {
  const offline = fakeUpdater(async () => {
    throw new Error("net::ERR_INTERNET_DISCONNECTED");
  });
  assert.equal(await startUpdateChecks(offline, () => {}), null);
  assert.doesNotThrow(() => offline.emit("error", new Error("no release yet")));

  const unhandled = [];
  const record = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", record);
  const brokenDownload = fakeUpdater(async () => ({
    downloadPromise: Promise.reject(new Error("download failed")),
  }));
  await startUpdateChecks(brokenDownload, () => {});
  await new Promise((resolve) => setImmediate(resolve));
  process.off("unhandledRejection", record);
  assert.deepEqual(unhandled, []);
});

test("an updater that throws before checking is contained too", async () => {
  const updater = fakeUpdater(() => {
    throw new Error("no app-update.yml");
  });
  assert.equal(await startUpdateChecks(updater, () => {}), null);
});
