import { randomUUID } from "node:crypto";
import * as filesystem from "node:fs/promises";
import path from "node:path";
import { exportFilename } from "../domain/export-filename.js";

const requestKey = "careerRadarDownload";

export function createExportDownloadHandler({
  origin,
  webContents,
  documentsDirectory,
  showSaveDialog,
  settings,
  showItemInFolder,
  onSaved,
  onError = () => {},
  fs = filesystem,
  platform = process.platform,
  now = () => new Date(),
}) {
  const pending = new Map();
  let lastDirectory;
  let lastSaved;
  const exportUrl = (value) => {
    try {
      const url = new URL(value);
      if (
        url.origin === origin &&
        !url.username &&
        !url.password &&
        /^(?:\/api\/workspaces\/[^/]+)?\/export\.(xlsx|csv)$/u.test(url.pathname)
      )
        return url;
    } catch {}
    return null;
  };

  const completed = async (item, state, id) => {
    if (state !== "completed") {
      if (state !== "cancelled") onError("保存失败，请重新导出。");
      return;
    }
    const filePath = item.getSavePath();
    lastDirectory = path.dirname(filePath);
    if (platform === "win32") {
      try {
        await fs.unlink(`${filePath}:Zone.Identifier`);
      } catch {}
    }
    try {
      await settings.save({ lastDirectory });
    } catch {}
    lastSaved = { id, path: filePath };
    onSaved(lastSaved);
  };

  return {
    async onDownload(event, item, sender) {
      if (sender !== webContents) return;
      const url = exportUrl(item.getURL());
      if (!url || !item.getURLChain().every(exportUrl)) return;
      const id = url.searchParams.get(requestKey);
      if (id) {
        const request = pending.get(id);
        pending.delete(id);
        if (!request || request.url !== url.href) {
          item.cancel();
          event.preventDefault();
          return;
        }
        // Electron only accepts the path synchronously inside will-download.
        item.setSavePath(request.filePath);
        item.once("done", (_, state) => completed(item, state, id));
        return;
      }
      // Do not leave Electron's automatic save dialog racing our asynchronous dialog.
      item.cancel();
      event.preventDefault();
      try {
        if (!lastDirectory) {
          try {
            const stored = await settings.load();
            if (typeof stored.lastDirectory === "string" && path.isAbsolute(stored.lastDirectory))
              lastDirectory = stored.lastDirectory;
          } catch {}
        }
        const extension = url.pathname.endsWith(".xlsx") ? "xlsx" : "csv";
        const result = await showSaveDialog({
          title: "保存职位文件",
          defaultPath: path.join(
            lastDirectory || documentsDirectory,
            exportFilename(extension, now()),
          ),
          filters: [
            { name: extension === "xlsx" ? "Excel 工作簿" : "CSV 文件", extensions: [extension] },
          ],
        });
        if (result.canceled || !result.filePath || webContents.isDestroyed()) return;
        const id = randomUUID();
        url.searchParams.set(requestKey, id);
        pending.set(id, { url: url.href, filePath: result.filePath });
        try {
          webContents.downloadURL(url.href);
        } catch (error) {
          pending.delete(id);
          throw error;
        }
      } catch {
        onError("无法保存文件，请重新导出。");
      }
    },
    reveal(id) {
      if (!lastSaved || id !== lastSaved.id) return false;
      showItemInFolder(lastSaved.path);
      return true;
    },
  };
}
