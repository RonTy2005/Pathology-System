const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, powerMonitor, powerSaveBlocker, screen, shell } = require("electron");
const { autoUpdater } = require("electron-updater");
const os = require("os");
const fs = require("fs/promises");
const path = require("path");
const { createMandatoryUpdateController } = require("./mandatoryUpdateController");
const {
  configureStableUserDataPath,
  prepareServerDatabase: migrateServerDatabase,
  recoverClientConnection,
} = require("./dataMigration");
const { createReportPdfHandler } = require("./reportPdf");
const { ensureAutomaticStartup } = require("./automaticStartup");
const { ensureScheduledStartup } = require("./scheduledStartup");
const { createServerAvailabilityGuard } = require("./serverAvailability");
const { getInitialWindowBounds } = require("./windowSizing");
const { createLightweightMode } = require("./lightweightMode");

// Windows 7 (NT 6.1) graphics drivers commonly lose Chromium composited
// layers after a long scroll.  Let Chromium use its software renderer there:
// the app remains responsive and previously painted sections do not return as
// blank areas when the user scrolls back up.
const legacyWindows = process.platform === "win32" && /^6\.1(?:\.|$)/.test(os.release());
if (legacyWindows) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("disable-gpu-compositing");
}

const INITIAL_UPDATE_CHECK_DELAY_MS = 20 * 1000;
const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const CLIENT_HEALTH_CHECK_INTERVAL_MS = 15 * 1000;

const appRoot = app.isPackaged
  ? path.join(process.resourcesPath, "app")
  : path.resolve(__dirname, "..");
const packageMetadata = require(path.join(appRoot, "package.json"));
const commandLineMode = process.argv.includes("--server")
  ? "server"
  : (process.argv.includes("--client") ? "client" : null);
const appMode = commandLineMode || packageMetadata.labLmsMode || "client";
const desktopProductName = appMode === "server" ? "LabShield Server" : "LabShield";
if (legacyWindows && app.isPackaged && packageMetadata.labLmsAppId) {
  // Group running windows with the matching installer shortcut on the taskbar.
  app.setAppUserModelId(packageMetadata.labLmsAppId);
}
const stableUserDataPath = configureStableUserDataPath(app, appMode);
const serverAvailabilityGuard = createServerAvailabilityGuard({ appMode, powerSaveBlocker });

let mainWindow;
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    if (argv.includes("--autostart") || !mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
}
let serverInstance;
let retryTimer;
let updateCheckTimer;
let delayedUpdateCheckTimer;
let updateCheckInProgress = false;
let clientHealthCheckTimer;
let clientHealthCheckInProgress = false;
let clientHealthCheckFailures = 0;
let connectedServerUrl = null;
let mandatoryUpdateController;
let lastDesktopRepaintAt = 0;
let connectionStatus = {
  phase: "starting",
  message: appMode === "server" ? "Preparing laboratory data…" : "Connecting to your laboratory…",
  servers: [],
};

function clearAutomaticUpdateTimers() {
  if (updateCheckTimer) clearInterval(updateCheckTimer);
  if (delayedUpdateCheckTimer) clearTimeout(delayedUpdateCheckTimer);
  updateCheckTimer = null;
  delayedUpdateCheckTimer = null;
}

function clearClientHealthCheck() {
  if (clientHealthCheckTimer) clearInterval(clientHealthCheckTimer);
  clientHealthCheckTimer = null;
  clientHealthCheckInProgress = false;
  clientHealthCheckFailures = 0;
}

async function showUpdateCheckResult({ type = "info", title, message, detail }) {
  const options = { type, title, message, detail, buttons: ["OK"], noLink: true };
  if (mainWindow && !mainWindow.isDestroyed()) {
    return dialog.showMessageBox(mainWindow, options);
  }
  return dialog.showMessageBox(options);
}

async function checkForDesktopUpdate({ interactive = false } = {}) {
  if (!app.isPackaged || process.platform !== "win32") {
    if (interactive) {
      await showUpdateCheckResult({
        title: "Check for updates",
        message: "Updates are checked by the installed Windows app.",
        detail: "This development copy does not use the published update channel.",
      });
    }
    return { status: "unavailable" };
  }

  if (updateCheckInProgress) {
    if (interactive) {
      await showUpdateCheckResult({
        title: "Check for updates",
        message: "An update check is already in progress.",
        detail: "LabShield will let you know if a newer version is found.",
      });
    }
    return { status: "checking" };
  }

  if (typeof net.isOnline === "function" && !net.isOnline()) {
    if (interactive) {
      await showUpdateCheckResult({
        type: "warning",
        title: "Check for updates",
        message: "No internet connection is available.",
        detail: "Connect to the internet and try again.",
      });
    }
    return { status: "offline" };
  }

  updateCheckInProgress = true;
  try {
    const result = await autoUpdater.checkForUpdates();
    const availableVersion = result?.updateInfo?.version;
    const updateAvailable = Boolean(availableVersion && availableVersion !== app.getVersion());

    if (interactive) {
      await showUpdateCheckResult(updateAvailable
        ? {
          title: "Update found",
          message: `Version ${availableVersion} is available.`,
          detail: "It is downloading in the background. You will be notified when it is ready to install.",
        }
        : {
          title: "LabShield is up to date",
          message: `Version ${app.getVersion()} is the latest published version.`,
          detail: "LabShield will continue to check automatically while it is running.",
        });
    }
    return { status: updateAvailable ? "available" : "up-to-date", version: availableVersion || app.getVersion() };
  } catch (error) {
    // Updates are optional while offline. Keep the desktop app usable and retry later.
    console.warn("Automatic update check failed:", error?.message || error);
    if (interactive) {
      await showUpdateCheckResult({
        type: "error",
        title: "Unable to check for updates",
        message: "LabShield could not reach the update service.",
        detail: error?.message || "Please check the internet connection and try again.",
      });
    }
    return { status: "error", error: error?.message || "Unable to check for updates" };
  } finally {
    updateCheckInProgress = false;
  }
}

function createApplicationMenu(lightweightMode) {
  const menu = Menu.buildFromTemplate([
    {
      label: "File",
      submenu: [
        {
          label: "Check for updates",
          accelerator: "Ctrl+Shift+U",
          click: () => { void checkForDesktopUpdate({ interactive: true }); },
        },
        { type: "separator" },
        { role: "close" },
      ],
    },
    {
      label: "Edit",
      submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" }, { role: "forceReload" }, { type: "separator" },
        lightweightMode.menuItem, { type: "separator" },
        { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [{ role: "minimize" }, { role: "zoom" }, { type: "separator" }, { role: "close" }],
    },
  ]);
  Menu.setApplicationMenu(menu);
  // Bind the File menu directly to the current window as well, including
  // the Electron 22 client and server used by the Windows 7 installers.
  mainWindow.setMenu(menu);
  mainWindow.setAutoHideMenuBar(false);
  mainWindow.setMenuBarVisibility(true);
}

function scheduleAutomaticUpdateCheck(delay = INITIAL_UPDATE_CHECK_DELAY_MS) {
  if (delayedUpdateCheckTimer) clearTimeout(delayedUpdateCheckTimer);
  delayedUpdateCheckTimer = setTimeout(() => {
    delayedUpdateCheckTimer = null;
    void checkForDesktopUpdate();
  }, delay);
}

function startAutomaticUpdates() {
  // Development launches have no release metadata. Packaged Windows apps
  // obtain their mode-specific channel from electron-builder's app-update.yml.
  if (!app.isPackaged || process.platform !== "win32") return;

  mandatoryUpdateController = createMandatoryUpdateController({
    autoUpdater,
    dialog,
    getWindow: () => mainWindow,
    appMode,
    productName: desktopProductName,
  });
  mandatoryUpdateController.start();

  scheduleAutomaticUpdateCheck();
  updateCheckTimer = setInterval(() => void checkForDesktopUpdate(), UPDATE_CHECK_INTERVAL_MS);
  powerMonitor.on("resume", () => {
    mandatoryUpdateController?.enforceDeadline();
    scheduleAutomaticUpdateCheck();
    // A sleeping client keeps its current page. Only retry discovery when it
    // was already on the connection screen; a resume is not a disconnection.
    if (appMode === "client" && !connectedServerUrl) scheduleRetry(1500);
  });
}

function getConnectionPath() {
  return path.join(app.getPath("userData"), "server-connection.json");
}

async function prepareServerDatabase({ targetDataDir = stableUserDataPath } = {}) {
  const packagedCataloguePath = path.join(process.resourcesPath || appRoot, "labshield-catalogue.db");
  const sqlite3 = require(path.join(appRoot, "node_modules", "sqlite3")).verbose();
  return migrateServerDatabase({
    appDataDirectory: app.getPath("appData"),
    dataDirectory: targetDataDir,
    packagedCataloguePath,
    sqlite3,
    appVersion: app.getVersion(),
  });
}

async function readSavedServerUrl() {
  try {
    const saved = JSON.parse(await fs.readFile(getConnectionPath(), "utf8"));
    return saved?.serverUrl || null;
  } catch (_error) {
    return null;
  }
}

async function saveServerUrl(serverUrl) {
  await fs.mkdir(path.dirname(getConnectionPath()), { recursive: true });
  await fs.writeFile(
    getConnectionPath(),
    JSON.stringify({ serverUrl, savedAt: new Date().toISOString() }, null, 2),
    "utf8"
  );
}

function publishConnectionStatus(nextStatus) {
  connectionStatus = { ...connectionStatus, ...nextStatus };
  mainWindow?.webContents.send("lab-lms:connection-changed", connectionStatus);
}

function clearRetryTimer() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}

function scheduleRetry(delay = 8000) {
  clearRetryTimer();
  retryTimer = setTimeout(() => connectToLanServer(), delay);
}

function startClientHealthCheck(serverUrl) {
  if (appMode !== "client") return;
  clearClientHealthCheck();
  connectedServerUrl = serverUrl;
  clientHealthCheckTimer = setInterval(async () => {
    if (
      clientHealthCheckInProgress
      || !connectedServerUrl
      || (typeof net.isOnline === "function" && !net.isOnline())
    ) return;

    clientHealthCheckInProgress = true;
    try {
      const { isLabServer } = require(path.join(appRoot, "src", "services", "lanClientDiscovery"));
      if (await isLabServer(connectedServerUrl, 2200)) {
        if (clientHealthCheckFailures >= 2) {
          publishConnectionStatus({
            phase: "connected",
            message: `Connected to ${connectedServerUrl}`,
          });
        }
        clientHealthCheckFailures = 0;
        return;
      }

      clientHealthCheckFailures += 1;
      if (clientHealthCheckFailures === 2) {
        // The page and its entered data remain intact while the LAN is briefly
        // unavailable. HTTP requests resume working when the server returns.
        publishConnectionStatus({
          phase: "offline",
          message: "Connection to the laboratory server interrupted. This screen will stay open and reconnect automatically.",
        });
      }
    } finally {
      clientHealthCheckInProgress = false;
    }
  }, CLIENT_HEALTH_CHECK_INTERVAL_MS);
}

async function loadConnectingScreen() {
  if (!mainWindow || mainWindow.webContents.getURL().startsWith("file:")) return;
  await mainWindow.loadFile(path.join(__dirname, "connecting.html"));
}

async function useServer(serverUrl, { alreadyVerified = false } = {}) {
  const { isLabServer, normalizeServerUrl } = require(path.join(appRoot, "src", "services", "lanClientDiscovery"));
  const normalizedUrl = normalizeServerUrl(serverUrl);
  if (!normalizedUrl || (!alreadyVerified && !(await isLabServer(normalizedUrl)))) {
    throw new Error("That LabShield server could not be reached. Check the address and LAN connection.");
  }

  clearRetryTimer();
  await saveServerUrl(normalizedUrl);
  publishConnectionStatus({
    phase: "connected",
    message: `Connected to ${normalizedUrl}`,
    servers: [normalizedUrl],
  });
  await mainWindow.loadURL(`${normalizedUrl}/login.html`);
  startClientHealthCheck(normalizedUrl);
  return normalizedUrl;
}

async function connectToLanServer({ forceDiscovery = false } = {}) {
  if (appMode !== "client") return null;

  await loadConnectingScreen();
  const { discoverLabServers, isLabServer } = require(path.join(appRoot, "src", "services", "lanClientDiscovery"));
  const savedServerUrl = forceDiscovery ? null : await readSavedServerUrl();
  if (savedServerUrl) {
    publishConnectionStatus({
      phase: "connecting",
      message: "Connecting to your saved laboratory server…",
      servers: [],
    });
    if (await isLabServer(savedServerUrl)) return useServer(savedServerUrl, { alreadyVerified: true });
  }

  publishConnectionStatus({
    phase: "searching",
    message: "Searching this local network for the LabShield server…",
    servers: [],
  });
  const servers = await discoverLabServers();
  if (servers.length === 1) return useServer(servers[0], { alreadyVerified: true });

  if (servers.length > 1) {
    publishConnectionStatus({
      phase: "choose-server",
      message: "More than one LabShield server was found. Choose the central server for this installation.",
      servers,
    });
    return null;
  }

  publishConnectionStatus({
    phase: "not-found",
    message: "No LabShield server was found yet. Keep the server PC on and connected to this same private LAN; this app will keep retrying automatically.",
    servers: [],
  });
  scheduleRetry();
  return null;
}

async function startLocalServer() {
  const localUrl = "http://127.0.0.1:3000";
  const { isLabServer } = require(path.join(appRoot, "src", "services", "lanClientDiscovery"));

  // Prefer the headless Windows background service when it is already running.
  // That way opening or closing the LabShield Server window never disconnects
  // client PCs on the LAN.
  publishConnectionStatus({ phase: "starting", message: "Connecting to LabShield background service…" });
  if (await isLabServer(localUrl, 800)) {
    await mainWindow.loadURL(`${localUrl}/login.html`);
    return;
  }

  publishConnectionStatus({ phase: "starting", message: "Preparing laboratory data…" });
  const programDataDir = process.env.ProgramData || process.env.ALLUSERSPROFILE || "C:\\ProgramData";
  const sharedDataDir = path.join(programDataDir, "LabShield Server");
  const useSharedDataDir = process.platform === "win32" && app.isPackaged;
  const targetDataDir = useSharedDataDir ? sharedDataDir : app.getPath("userData");
  const databasePreparation = await prepareServerDatabase({ targetDataDir });
  process.env.LAB_LMS_APP_ROOT = appRoot;
  process.env.LAB_LMS_DATA_DIR = targetDataDir;
  if (databasePreparation?.initializedFromSeed) process.env.LAB_LMS_FRESH_CATALOGUE = "1";
  else delete process.env.LAB_LMS_FRESH_CATALOGUE;

  const { bootstrap } = require(path.join(appRoot, "server.js"));
  serverInstance = await bootstrap();
  publishConnectionStatus({ phase: "starting", message: "Starting the central LabShield server…" });

  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (await isLabServer(localUrl, 800)) {
      await mainWindow.loadURL(`${localUrl}/login.html`);
      if (databasePreparation?.recoveredFrom) {
        await dialog.showMessageBox(mainWindow, {
          type: "info",
          title: "Previous laboratory data restored",
          message: "LabShield found and restored the database from your earlier installation.",
          detail: "Registered users, patients, visits, results, settings, and report data remain in the restored database. A safety backup was also created before this version started.",
          buttons: ["OK"],
          noLink: true,
        });
      }
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error("The central LabShield server did not become ready.");
}

function createMainWindow() {
  const primaryWorkArea = screen.getPrimaryDisplay()?.workAreaSize || {};
  const windowBounds = getInitialWindowBounds(primaryWorkArea);
  mainWindow = new BrowserWindow({
    ...windowBounds,
    icon: path.join(__dirname, "assets", "labshield-icon.ico"),
    show: false,
    backgroundColor: "#f4f8f7",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      additionalArguments: legacyWindows ? ["--labshield-legacy-windows"] : [],
      preload: path.join(__dirname, "preload.js"),
    },
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
  mainWindow.webContents.on("did-fail-load", (_event, errorCode, _description, validatedURL, isMainFrame) => {
    // Reopen discovery only when the page itself cannot load, not when a
    // background health probe or an individual API request times out.
    if (appMode !== "client" || !isMainFrame || errorCode === -3 || !/^https?:/i.test(validatedURL || "")) return;
    connectedServerUrl = null;
    clearClientHealthCheck();
    scheduleRetry(500);
  });
  mainWindow.on("closed", () => { mainWindow = null; });
}

ipcMain.handle("lab-lms:connection-status", () => connectionStatus);
ipcMain.handle("lab-lms:retry-connection", () => connectToLanServer({ forceDiscovery: true }));
ipcMain.handle("lab-lms:use-server", async (_event, serverUrl) => useServer(serverUrl));
const saveReportPdf = createReportPdfHandler({
  BrowserWindow,
  dialog,
  fs,
  path,
  app,
  getParentWindow: () => mainWindow,
});
ipcMain.handle("lab-lms:word-paste", (event) => {
  const server = appMode === "server" ? "http://127.0.0.1:3000" : connectedServerUrl;
  if (!server || !mainWindow || event.sender !== mainWindow.webContents ||
      event.senderFrame !== event.sender.mainFrame) return null;
  const page = new URL(event.senderFrame.url);
  if (page.origin !== new URL(server).origin ||
      !/^\/(ct|mri|usg|diagnostic)_technician\.html$/.test(page.pathname)) return null;
  const rtf = clipboard.readRTF();
  return rtf.length <= 8 * 1024 * 1024 && /\{\\pict\b/i.test(rtf) ? rtf : null;
});

ipcMain.handle("lab-lms:save-report-pdf", (event, payload) => {
  if (!mainWindow || event.sender.id !== mainWindow.webContents.id) {
    throw new Error("PDF requests are only accepted from the LabShield window.");
  }
  return saveReportPdf(event, payload);
});
ipcMain.on("lab-lms:request-repaint", (event) => {
  // Older Windows display drivers can occasionally leave stale tiles after a
  // long scroll.  Let the renderer request a full repaint, but throttle it so
  // normal scrolling never turns into a stream of IPC calls.
  if (!mainWindow || event.sender.id !== mainWindow.webContents.id) return;
  const now = Date.now();
  if (now - lastDesktopRepaintAt < 350) return;
  lastDesktopRepaintAt = now;
  event.sender.invalidate?.();
});

if (hasSingleInstanceLock) app.whenReady().then(async () => {
  const startupRegistration = ensureAutomaticStartup({ app, shell, appMode });
  serverAvailabilityGuard.start();
  createMainWindow();
  const lightweightMode = await createLightweightMode(stableUserDataPath, legacyWindows, enabled => {
    mainWindow?.webContents.send("lab-lms:lightweight-mode", enabled);
  });
  mainWindow.webContents.on("dom-ready", lightweightMode.apply);
  createApplicationMenu(lightweightMode);
  await mainWindow.loadFile(path.join(__dirname, appMode === "server" ? "server-starting.html" : "connecting.html"));
  // A local startup screen must be visible even if an older graphics driver
  // never delivers Electron's ready-to-show event.
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
    mainWindow.show();
    mainWindow.focus();
  }
  startAutomaticUpdates();
  // Register in the actual signed-in account, not the installer's elevated
  // account. Do not hold up the visible UI, LAN retries or server startup.
  void ensureScheduledStartup({ app, appMode }).then(async scheduledTask => {
    if (!app.isPackaged || process.platform !== "win32") return;
    await fs.writeFile(path.join(stableUserDataPath, "startup-status.json"), JSON.stringify({
      checkedAt: new Date().toISOString(),
      executablePath: process.execPath,
      ...startupRegistration,
      scheduledTask,
      configured: startupRegistration.configured || scheduledTask.configured,
    }, null, 2));
  }).catch(error => console.warn("LabShield could not save startup diagnostics:", error.message));

  try {
    if (appMode === "server") {
      await startLocalServer();
    } else {
      await recoverClientConnection({
        appDataDirectory: app.getPath("appData"),
        dataDirectory: stableUserDataPath,
      });
      await connectToLanServer();
    }
  } catch (error) {
    publishConnectionStatus({
      phase: "error",
      message: error.message || "LabShield could not start.",
      servers: [],
    });
    await dialog.showMessageBox(mainWindow, {
      type: "error",
      title: "LabShield could not start",
      message: error.message || "An unexpected error occurred.",
    });
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  clearRetryTimer();
  clearClientHealthCheck();
  clearAutomaticUpdateTimers();
  serverAvailabilityGuard.stop();
  mandatoryUpdateController?.stop();
  serverInstance?.labLmsDiscovery?.stop?.();
  serverInstance?.close?.();
});
