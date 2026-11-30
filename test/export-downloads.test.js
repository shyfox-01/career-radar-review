import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";
import { mkdir, mkdtemp, writeFile, readFile, rm, unlink } from "node:fs/promises";
import { exportFilename, exportDisposition } from "../src/domain/export-filename.js";
import { createExportDownloadHandler } from "../src/desktop/export-downloads.js";

const origin = "http://127.0.0.1:4317";
const url = `${origin}/api/workspaces/example/export.xlsx`;
const now = () => new Date(2026, 10, 9, 7, 5);
test("R21 filenames use the local calendar and RFC 5987 with an ASCII fallback", () => {
  for (const extension of ["xlsx", "csv"]) {
    assert.equal(
      exportFilename(extension, now()),
      `Career Radar 职位 2026-11-09 0705.${extension}`,
    );
    const header = exportDisposition(extension, now());
    assert.match(
      header,
      new RegExp(
        `^attachment; filename="career-radar-jobs-2026-11-09-0705\\.${extension}"; filename\\*=UTF-8''`,
      ),
    );
    assert.equal(
      decodeURIComponent(header.split("UTF-8''")[1]),
      `Career Radar 职位 2026-11-09 0705.${extension}`,
    );
    assert.doesNotMatch(header, /[^\x20-\x7e]/);
  }
});

class Item extends EventEmitter {
  constructor(url, chain = [url]) {
    super();
    this.url = url;
    this.chain = chain;
    this.cancelled = false;
  }
  getURL() {
    return this.url;
  }
  getURLChain() {
    return this.chain;
  }
  cancel() {
    this.cancelled = true;
  }
  setSavePath(value) {
    this.savePath = value;
  }
  getSavePath() {
    return this.savePath;
  }
  async finish(state = "completed") {
    for (const fn of this.listeners("done")) await fn({}, state);
  }
}
function fixture(options = {}) {
  const calls = {
    dialogs: [],
    downloads: [],
    removed: [],
    saved: [],
    errors: [],
    folders: [],
    settings: [],
  };
  const webContents = { downloadURL: (url) => calls.downloads.push(url), isDestroyed: () => false };
  const target = path.resolve("agent-notes/model-choice/tmp-21/exports/chosen.xlsx");
  const documentsDirectory = path.resolve("agent-notes/model-choice/tmp-21/documents");
  const handler = createExportDownloadHandler({
    origin,
    webContents,
    documentsDirectory,
    now,
    platform: "win32",
    showSaveDialog: async (config) => {
      calls.dialogs.push(config);
      return options.result ?? { canceled: false, filePath: target };
    },
    settings: {
      load: async () => options.settings ?? {},
      save: async (value) => calls.settings.push(value),
    },
    fs: {
      unlink: async (filename) => {
        calls.removed.push(filename);
        if (options.unlinkFails) throw new Error("denied");
      },
    },
    onSaved: (saved) => calls.saved.push(saved),
    onError: (error) => calls.errors.push(error),
    showItemInFolder: (filename) => calls.folders.push(filename),
    ...options.dependencies,
  });
  const event = {
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  };
  return { calls, webContents, target, documentsDirectory, handler, event };
}

test("R21 will-download leaves unrelated origins paths senders and redirects untouched", async () => {
  const f = fixture();
  for (const other of [
    "https://linkedin.com/export.xlsx",
    "http://127.0.0.1:9999/export.csv",
    `${origin}/other/export.xlsx`,
    `${origin}/api/workspaces/x/import-audit.csv`,
    `${url}/extra`,
    "not a url",
    `http://user:pass@127.0.0.1:4317/export.xlsx`,
  ]) {
    const item = new Item(other);
    await f.handler.onDownload(f.event, item, f.webContents);
    assert.equal(item.cancelled, false);
  }
  const redirected = new Item(url, ["https://example.test/export.xlsx", url]);
  await f.handler.onDownload(f.event, redirected, f.webContents);
  const foreign = new Item(url);
  await f.handler.onDownload(f.event, foreign, {});
  assert.equal(redirected.cancelled, false);
  assert.equal(foreign.cancelled, false);
  assert.equal(f.event.prevented, false);
  assert.equal(f.calls.dialogs.length, 0);
});

test("R21 save cancellation cancels the item without writing or retrying", async () => {
  const f = fixture({ result: { canceled: true } });
  const item = new Item(url);
  await f.handler.onDownload(f.event, item, f.webContents);
  assert.equal(item.cancelled, true);
  assert.equal(f.event.prevented, true);
  assert.equal(f.calls.downloads.length, 0);
  assert.equal(f.calls.removed.length, 0);
  assert.equal(f.calls.saved.length, 0);
  assert.equal(
    f.calls.dialogs[0].defaultPath,
    path.join(f.documentsDirectory, "Career Radar 职位 2026-11-09 0705.xlsx"),
  );
});

test("R21 chosen local export sets path synchronously, removes its zone and offers only its saved folder", async () => {
  const lastDirectory = path.resolve("agent-notes/model-choice/tmp-21/previous");
  const f = fixture({ settings: { lastDirectory }, unlinkFails: true });
  await f.handler.onDownload(f.event, new Item(url), f.webContents);
  assert.equal(
    f.calls.dialogs[0].defaultPath,
    path.join(lastDirectory, "Career Radar 职位 2026-11-09 0705.xlsx"),
  );
  assert.equal(f.calls.downloads.length, 1);
  const download = new Item(f.calls.downloads[0]);
  const pending = f.handler.onDownload(f.event, download, f.webContents);
  assert.equal(
    download.savePath,
    f.target,
    "must set path before the will-download callback returns",
  );
  await pending;
  assert.equal(f.calls.dialogs.length, 1);
  await download.finish();
  assert.deepEqual(f.calls.removed, [`${f.target}:Zone.Identifier`]);
  assert.deepEqual(f.calls.settings, [{ lastDirectory: path.dirname(f.target) }]);
  assert.equal(f.calls.saved[0].path, f.target);
  assert.equal(f.handler.reveal("arbitrary-path"), false);
  assert.equal(f.handler.reveal(f.calls.saved[0].id), true);
  assert.deepEqual(f.calls.folders, [f.target]);
  await f.handler.onDownload(f.event, new Item(`${origin}/export.csv`), f.webContents);
  assert.equal(
    f.calls.dialogs[1].defaultPath,
    path.join(path.dirname(f.target), "Career Radar 职位 2026-11-09 0705.csv"),
  );
});

test("R21 failed downloads never remove a zone or report success", async () => {
  for (const state of ["interrupted", "cancelled"]) {
    const f = fixture();
    await f.handler.onDownload(f.event, new Item(url), f.webContents);
    const download = new Item(f.calls.downloads[0]);
    await f.handler.onDownload(f.event, download, f.webContents);
    await download.finish(state);
    assert.equal(f.calls.removed.length, 0);
    assert.equal(f.calls.saved.length, 0);
    assert.equal(f.calls.settings.length, 0);
  }
});

test("R21 non-Windows saves skip ADS removal and preference failures do not hide successful saves", async () => {
  const f = fixture({
    dependencies: {
      platform: "darwin",
      settings: {
        load: async () => {
          throw new Error("no settings");
        },
        save: async () => {
          throw new Error("readonly");
        },
      },
    },
  });
  await f.handler.onDownload(f.event, new Item(url), f.webContents);
  const download = new Item(f.calls.downloads[0]);
  await f.handler.onDownload(f.event, download, f.webContents);
  await download.finish();
  assert.equal(f.calls.removed.length, 0);
  assert.equal(f.calls.saved.length, 1);
});

test(
  "R21 Windows completion removes a real NTFS zone stream without changing workbook bytes",
  { skip: process.platform !== "win32" },
  async (t) => {
    const parent = path.resolve("agent-notes/model-choice/tmp-21");
    await mkdir(parent, { recursive: true });
    const root = await mkdtemp(path.join(parent, "zone-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const filePath = path.join(root, "synthetic.xlsx");
    const bytes = Buffer.from("synthetic workbook bytes");
    await writeFile(filePath, bytes);
    await writeFile(`${filePath}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n");
    const f = fixture({ result: { canceled: false, filePath }, dependencies: { fs: { unlink } } });
    await f.handler.onDownload(f.event, new Item(url), f.webContents);
    const download = new Item(f.calls.downloads[0]);
    await f.handler.onDownload(f.event, download, f.webContents);
    await download.finish();
    await assert.rejects(readFile(`${filePath}:Zone.Identifier`), { code: "ENOENT" });
    assert.deepEqual(await readFile(filePath), bytes);
    assert.equal(f.calls.saved[0].path, filePath);
  },
);
