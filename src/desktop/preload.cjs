const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("careerRadarDesktop", {
  onExportSaved(callback) {
    ipcRenderer.on("export-saved", (_event, result) => callback(result));
  },
  onExportError(callback) {
    ipcRenderer.on("export-error", (_event, message) => callback(message));
  },
  showExportInFolder(id) {
    return ipcRenderer.invoke("show-export-in-folder", id);
  },
});
