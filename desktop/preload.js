const { contextBridge, ipcRenderer } = require("electron");
const os = require("os");

contextBridge.exposeInMainWorld("labLmsConnection", {
  getStatus: () => ipcRenderer.invoke("lab-lms:connection-status"),
  retry: () => ipcRenderer.invoke("lab-lms:retry-connection"),
  useServer: (serverUrl) => ipcRenderer.invoke("lab-lms:use-server", serverUrl),
  onStatusChanged: (callback) => {
    const handler = (_event, status) => callback(status);
    ipcRenderer.on("lab-lms:connection-changed", handler);
    return () => ipcRenderer.removeListener("lab-lms:connection-changed", handler);
  },
});

contextBridge.exposeInMainWorld("labLmsDesktop", {
  legacyWindows: process.platform === "win32" && /^6\.1(?:\.|$)/.test(os.release()),
  saveReportPdf: (html, fileName) => ipcRenderer.invoke("lab-lms:save-report-pdf", { html, fileName }),
  saveBillPdf: (html, fileName) => ipcRenderer.invoke("lab-lms:save-report-pdf", { html, fileName, kind: "bill" }),
  requestRepaint: () => ipcRenderer.send("lab-lms:request-repaint"),
});
