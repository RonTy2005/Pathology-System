const { contextBridge, ipcRenderer } = require("electron");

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

// Chromium can omit text/rtf on Windows. Only supply Word's alternate
// clipboard format during a real paste into the report writing area.
let canReadWordPaste = false;
window.addEventListener("paste", (event) => {
  canReadWordPaste = event.isTrusted && !!event.target?.closest?.("#imagingTextReportBody");
  if (canReadWordPaste) setTimeout(() => { canReadWordPaste = false; }, 0);
}, true);

contextBridge.exposeInMainWorld("labLmsDesktop", {
  takeWordPaste: () => {
    if (!canReadWordPaste) return null;
    canReadWordPaste = false;
    return ipcRenderer.invoke("lab-lms:word-paste").catch(() => null);
  },
  legacyWindows: process.platform === "win32" && process.argv.includes("--labshield-legacy-windows"),
  saveReportPdf: (html, fileName) => ipcRenderer.invoke("lab-lms:save-report-pdf", { html, fileName }),
  saveBillPdf: (html, fileName) => ipcRenderer.invoke("lab-lms:save-report-pdf", { html, fileName, kind: "bill" }),
  requestRepaint: () => ipcRenderer.send("lab-lms:request-repaint"),
});
