const { createApp } = require("./src/app");
const { initializeDatabase } = require("./src/db/init");
const { startLanDiscoveryService } = require("./src/services/lanDiscoveryService");
const os = require("os");
const net = require("net");

const PORT = process.env.PORT || 3000;
// 0.0.0.0 makes the one server instance available to devices on the private LAN.
const HOST = process.env.HOST || "0.0.0.0";

function getLanUrls(port) {
  const addresses = Object.values(os.networkInterfaces()).flat();
  return Array.from(new Set(
    addresses
      .filter((address) => address && !address.internal && (address.family === "IPv4" || address.family === 4))
      .map((address) => `http://${address.address}:${port}`)
  ));
}

async function bootstrap() {
  // Reserve the service port before starting database or cloud workers. A
  // second start must not run a hidden sync loop against the same database.
  const reservation=net.createServer(socket=>socket.destroy());
  await new Promise((resolve,reject)=>{reservation.once('error',reject);reservation.listen(PORT,HOST,resolve);});
  try {
  await initializeDatabase();
  const portalUrl = process.env.LABSHIELD_CLOUD_SYNC_URL || 'https://labsheild.nexorawebstudios.xyz';
  const licence = await require('./src/services/installationLicense').createInstallationLicense({
    ...require('./src/db/helpers'),portalUrl
  });
  require('./src/services/subscriptionService').setInstallationLicense(licence);
  const stopLicenceChecks = licence.start();
  const app = createApp();
  let cloudPilot = null;

  // Off by default. The single-visit pilot is for fictional test data only;
  // it must not change existing report URLs or start a bulk migration.
  if (process.env.LABSHIELD_CLOUD_PILOT === '1') {
    try {
      const { run, get, all } = require('./src/db/helpers');
      const { getBillBundle, getReportBundle } = require('./src/routes/visitRoutes');
      const { getBusinessSettings } = require('./src/services/businessSettingsService');
      const { buildBillHtml } = require('./src/utils/billFormatter');
      const { buildReportHtml } = require('./src/utils/reportFormatter');
      const { buildImagingTextReportHtml } = require('./src/utils/imagingTextReportFormatter');
      const portal = require('./src/utils/patientPortal');
      const { startCloudSyncPilot } = require('./src/services/cloudSyncPilot');
      cloudPilot = await startCloudSyncPilot({ run, get, all,
        portalUrl: process.env.LABSHIELD_CLOUD_PILOT_URL,
        labId: process.env.LABSHIELD_CLOUD_PILOT_LAB,
        credential: process.env.LABSHIELD_CLOUD_PILOT_CREDENTIAL,
        visitId: Number(process.env.LABSHIELD_CLOUD_PILOT_VISIT_ID),
        dependencies: { getBillBundle, getReportBundle, getBusinessSettings, buildBillHtml, buildReportHtml, buildImagingTextReportHtml, ...portal },
        onError: () => console.warn('Cloud pilot upload failed; the test visit remains queued.'),
      });
      portal.setPilotPatientPortal(cloudPilot.portalToken, process.env.LABSHIELD_CLOUD_PILOT_URL);
      cloudPilot.flush().catch(() => console.warn('Cloud pilot upload failed; the test visit remains queued.'));
      console.log('Cloud synchronization pilot enabled for one test visit.');
    } catch (_error) {
      console.warn('Cloud synchronization pilot could not start; existing local workflows remain available.');
    }
  }

  // Cloud sync is enabled for new visits by default. The opt-out remains useful
  // for offline maintenance; existing visits keep their earlier portal links.
  if (process.env.LABSHIELD_CLOUD_PILOT !== '1' && process.env.LABSHIELD_CLOUD_SYNC !== '0') {
    require('./src/utils/patientPortal').requireCloudPatientPortal();
    try {
      const { run, get, all, transaction } = require('./src/db/helpers');
      const { getBillBundle, getReportBundle } = require('./src/routes/visitRoutes');
      const { getBusinessSettings } = require('./src/services/businessSettingsService');
      const { buildBillHtml } = require('./src/utils/billFormatter');
      const { buildReportHtml } = require('./src/utils/reportFormatter');
      const { buildImagingTextReportHtml } = require('./src/utils/imagingTextReportFormatter');
      const portal = require('./src/utils/patientPortal');
      const { startCloudSyncService } = require('./src/services/cloudSyncService');
      const { createCloudSnapshotBuilder } = require('./src/services/cloudSnapshot');
      const { withCloudSnapshotRead } = require('./src/services/cloudSnapshotRead');
      const { getDatabasePath } = require('./src/db/connection');
      const setting = await get('SELECT enabled FROM cloud_management_settings WHERE id=1');
      const linked = Number(setting?.enabled) === 1;
      const discoverLabLink = !linked && process.env.LABSHIELD_MANAGEMENT_SYNC === undefined;
      const managementFlags = require('./src/services/cloudManagementSettings').resolveCloudManagementFlags(process.env, linked || discoverLabLink);
      cloudPilot = await startCloudSyncService({ run, get, all, transaction, portalUrl,
        ...managementFlags, licenseStatus:licence.status,
        discoverLabLink,
        enableStaffSync: process.env.LABSHIELD_STAFF_SYNC === '1',
        dependencies: { getBillBundle, getReportBundle, getBusinessSettings, buildBillHtml, buildReportHtml, buildImagingTextReportHtml, ...portal },
        readQueue: (work) => withCloudSnapshotRead(getDatabasePath(), work),
        buildSnapshot: (id, revision, url) => withCloudSnapshotRead(getDatabasePath(), (reader) => createCloudSnapshotBuilder({
          ...reader, getBillBundle: (visitId) => getBillBundle(visitId, reader), getReportBundle: (visitId) => getReportBundle(visitId, reader),
          getBusinessSettings: (options) => getBusinessSettings(options, reader.get), buildBillHtml, buildReportHtml, buildImagingTextReportHtml, ...portal,
        })(id, revision, url)),
        onError: () => console.warn('Cloud synchronization failed; changes remain queued.'),
      });
      portal.setCloudPatientPortal(portalUrl, cloudPilot.tokens);
      require('./src/services/cloudSyncNotifier').setCloudSyncNotifier(() => cloudPilot.flush());
      require('./src/services/cloudSyncRuntime').setCloudSyncService(cloudPilot);
      cloudPilot.flush().catch(() => console.warn('Cloud enrollment failed; changes remain queued.'));
      console.log('Cloud synchronization enabled for new visits.');
    } catch (_error) {
      console.warn('Cloud synchronization could not start; existing local workflows remain available.');
    }
  }

  await new Promise((resolve,reject)=>reservation.close(error=>error?reject(error):resolve()));
  const httpServer = app.listen(PORT, HOST, () => {
    const discovery = startLanDiscoveryService({
      httpPort: PORT,
      onError: (message) => console.warn(message),
    });
    console.log(`LabShield server running on http://localhost:${PORT}`);
    if (HOST === "0.0.0.0" || HOST === "::") {
      for (const url of getLanUrls(PORT)) {
        console.log(`LAN access: ${url}`);
      }
    }
    console.log("LAN auto-discovery is ready on UDP port " + discovery.port + ".");

    httpServer.labLmsDiscovery = discovery;
  });

  httpServer.once("close",stopLicenceChecks);
  const shutdown = () => {
    cloudPilot?.stop();
    httpServer.labLmsDiscovery?.stop?.().finally(() => {
      httpServer.close(() => process.exit(0));
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  return httpServer;
  } finally {
    if (reservation.listening) await new Promise(resolve=>reservation.close(()=>resolve()));
  }
}

if (require.main === module) {
  bootstrap().catch((error) => {
    console.error("Failed to start LabShield:", error);
    process.exit(1);
  });
}

module.exports = { bootstrap, getLanUrls };
