const { createApp } = require("./src/app");
const { initializeDatabase } = require("./src/db/init");
const { startLanDiscoveryService } = require("./src/services/lanDiscoveryService");
const os = require("os");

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
  await initializeDatabase();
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
      cloudPilot.flush().catch(() => console.warn('Cloud pilot upload failed; the test visit remains queued.'));
      console.log('Cloud synchronization pilot enabled for one test visit.');
    } catch (_error) {
      console.warn('Cloud synchronization pilot could not start; existing local workflows remain available.');
    }
  }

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

  const shutdown = () => {
    cloudPilot?.stop();
    httpServer.labLmsDiscovery?.stop?.().finally(() => {
      httpServer.close(() => process.exit(0));
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  return httpServer;
}

if (require.main === module) {
  bootstrap().catch((error) => {
    console.error("Failed to start LabShield:", error);
    process.exit(1);
  });
}

module.exports = { bootstrap, getLanUrls };
