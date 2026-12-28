const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const os = require("os");

const appRoot = path.resolve(__dirname, "..");
const programDataDir = process.env.ProgramData || process.env.ALLUSERSPROFILE || "C:\\ProgramData";
const sharedDataDir = process.env.LAB_LMS_DATA_DIR || path.join(programDataDir, "LabShield Server");
const logPath = path.join(sharedDataDir, "server-service.log");
const MAX_LOG_BYTES = 5 * 1024 * 1024;

function rotateLogIfNeeded() {
  try {
    const stat = fs.statSync(logPath);
    if (stat.size > MAX_LOG_BYTES) {
      const backup = `${logPath}.old`;
      try { fs.unlinkSync(backup); } catch (_e) { /* ignore */ }
      fs.renameSync(logPath, backup);
    }
  } catch (_e) { /* ignore */ }
}

function writeLog(level, message) {
  try {
    fs.mkdirSync(sharedDataDir, { recursive: true });
    rotateLogIfNeeded();
    const line = `[${new Date().toISOString()}] [${level}] ${message}${os.EOL}`;
    fs.appendFileSync(logPath, line, "utf8");
  } catch (_e) { /* ignore logging failures */ }
}

const origLog = console.log.bind(console);
const origWarn = console.warn.bind(console);
const origError = console.error.bind(console);
console.log = (...args) => { writeLog("INFO", args.join(" ")); origLog(...args); };
console.warn = (...args) => { writeLog("WARN", args.join(" ")); origWarn(...args); };
console.error = (...args) => { writeLog("ERROR", args.join(" ")); origError(...args); };

function findUserAppDataDirs() {
  const dirs = [];
  if (process.env.APPDATA) dirs.push(process.env.APPDATA);
  try {
    const usersRoot = path.join(path.parse(programDataDir).root || "C:\\", "Users");
    if (fs.existsSync(usersRoot)) {
      for (const entry of fs.readdirSync(usersRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const candidate = path.join(usersRoot, entry.name, "AppData", "Roaming");
        if (fs.existsSync(candidate) && !dirs.some((d) => d.toLowerCase() === candidate.toLowerCase())) {
          dirs.push(candidate);
        }
      }
    }
  } catch (_e) { /* ignore enumeration failures */ }
  return dirs;
}

async function migrateExistingUserDatabaseIfNeeded() {
  const targetDb = path.join(sharedDataDir, "lab-lms.db");
  if (fs.existsSync(targetDb)) {
    const stat = fs.statSync(targetDb);
    if (stat.isFile() && stat.size > 0) return { initializedFromSeed: false, existing: true };
  }

  // Search existing per-user AppData folders so upgrading to the background
  // service preserves all patients, visits, bills, reports, and settings.
  const { prepareServerDatabase } = require("./dataMigration");
  const packageMetadata = require(path.join(appRoot, "package.json"));
  const sqlite3 = require(path.join(appRoot, "node_modules", "sqlite3")).verbose();
  const seedCandidates = [
    path.join(process.resourcesPath || "", "labshield-catalogue.db"),
    path.join(appRoot, "desktop", "assets", "labshield-catalogue.db"),
    path.join(appRoot, "labshield-catalogue.db"),
  ].filter(Boolean);
  const packagedCataloguePath = seedCandidates.find((p) => fs.existsSync(p)) || seedCandidates[0];
  const candidateAppDataDirs = findUserAppDataDirs();
  for (const appDataDir of candidateAppDataDirs) {
    const candidateDb = path.join(appDataDir, "LabShield Server", "lab-lms.db");
    if (fs.existsSync(candidateDb) && fs.statSync(candidateDb).size > 0) {
      writeLog("INFO", `Migrating existing database from ${candidateDb} to ${sharedDataDir}`);
      return prepareServerDatabase({
        appDataDirectory: appDataDir,
        dataDirectory: sharedDataDir,
        packagedCataloguePath,
        sqlite3,
        appVersion: packageMetadata.version,
      });
    }
  }

  return prepareServerDatabase({
    appDataDirectory: candidateAppDataDirs[0] || sharedDataDir,
    dataDirectory: sharedDataDir,
    packagedCataloguePath,
    sqlite3,
    appVersion: packageMetadata.version,
  });
}

let serverInstance = null;
let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  writeLog("INFO", `Received ${signal}, shutting down LabShield headless server…`);
  try { serverInstance?.labLmsDiscovery?.stop?.(); } catch (_e) { /* ignore */ }
  try {
    if (serverInstance?.close) {
      await new Promise((resolve) => serverInstance.close(() => resolve()));
    }
  } catch (_e) { /* ignore */ }
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("uncaughtException", (err) => {
  writeLog("ERROR", `Uncaught exception: ${err?.stack || err}`);
});
process.on("unhandledRejection", (err) => {
  writeLog("ERROR", `Unhandled rejection: ${err?.stack || err}`);
});

(async () => {
  await fsp.mkdir(sharedDataDir, { recursive: true });
  writeLog("INFO", `Starting LabShield headless background service (dataDir=${sharedDataDir})`);
  const databasePreparation = await migrateExistingUserDatabaseIfNeeded();
  process.env.LAB_LMS_APP_ROOT = appRoot;
  process.env.LAB_LMS_DATA_DIR = sharedDataDir;
  if (databasePreparation?.initializedFromSeed) process.env.LAB_LMS_FRESH_CATALOGUE = "1";
  else delete process.env.LAB_LMS_FRESH_CATALOGUE;

  const { bootstrap } = require(path.join(appRoot, "server.js"));
  serverInstance = await bootstrap();
  writeLog("INFO", "LabShield headless background service is ready on port " + (process.env.PORT || 3000));
})().catch((err) => {
  const code = err?.code || "";
  if (code === "EADDRINUSE") {
    writeLog("INFO", "Port already in use; another LabShield server instance is already running.");
    process.exit(0);
  }
  writeLog("ERROR", `Headless server failed to start: ${err?.stack || err}`);
  process.exit(1);
});
