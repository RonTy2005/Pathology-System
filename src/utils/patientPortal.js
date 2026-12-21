const crypto = require("crypto");
const os = require("os");
const { buildQrCodeDataUrl } = require("./qrCode");

// A single explicitly selected pilot visit may use the cloud without changing
// the laboratory's existing portal address for any other patient.
let pilotPortal = null;
let cloudPortal = null;
let cloudPortalRequired = false;
function requireCloudPatientPortal() {
  cloudPortalRequired = true;
}
function isCloudPatientPortalRequired() {
  return cloudPortalRequired;
}
function setPilotPatientPortal(token, baseUrl) {
  if (!/^[A-Za-z0-9_-]{40,128}$/.test(String(token || ""))) throw new Error("Invalid pilot portal token");
  const url = new URL(baseUrl);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Invalid pilot portal URL");
  pilotPortal = { token, baseUrl: url.origin };
}

function portalBaseForToken(req, token, savedBaseUrl) {
  if (pilotPortal && pilotPortal.token === token) return pilotPortal.baseUrl;
  if (cloudPortal && cloudPortal.tokens.has(token)) return cloudPortal.baseUrl;
  return getPatientPortalBaseUrl(req, savedBaseUrl);
}

function setCloudPatientPortal(baseUrl, tokens = []) {
  const url = new URL(baseUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid cloud portal URL');
  cloudPortal = { baseUrl: url.origin, tokens: new Set(tokens) };
}

function addCloudPatientPortalToken(token) {
  if (!cloudPortal || !/^[A-Za-z0-9_-]{40,128}$/.test(String(token || ''))) throw new Error('Cloud report service is unavailable');
  cloudPortal.tokens.add(token);
}

function createPatientPortalToken({ cloud = false } = {}) {
  if (cloud && cloudPortalRequired && !cloudPortal) {
    const error = new Error('Cloud report service is unavailable. Restart the LabShield server before registering a new visit.');
    error.statusCode = 503;
    throw error;
  }
  const token = crypto.randomBytes(32).toString("base64url");
  if (cloud && cloudPortal) cloudPortal.tokens.add(token);
  return token;
}

function getLanIpv4Address() {
  const addresses = Object.values(os.networkInterfaces()).flat()
    .filter((address) => address && !address.internal
      && (address.family === "IPv4" || address.family === 4))
    .map((address) => address.address)
    .filter((address) => {
      const [first, second] = address.split(".").map(Number);
      return first === 10
        || (first === 192 && second === 168)
        || (first === 172 && second >= 16 && second <= 31);
    });

  return addresses.find((address) => address.startsWith("192.168."))
    || addresses.find((address) => address.startsWith("10."))
    || addresses[0]
    || null;
}

function isLocalHost(host) {
  const hostname = String(host || "").trim().toLowerCase()
    .replace(/^\[/, "")
    .replace(/\].*$/, "")
    .replace(/:\d+$/, "");
  return hostname === "localhost" || hostname === "::1" || hostname.startsWith("127.");
}

function getPatientPortalBaseUrl(req, savedBaseUrl = "") {
  const configuredBaseUrl = String(savedBaseUrl || process.env.PATIENT_PORTAL_BASE_URL || "").trim().replace(/\/+$/, "");
  if (/^https?:\/\/[^/]+(?:\/.*)?$/i.test(configuredBaseUrl)) {
    return configuredBaseUrl;
  }

  const forwardedProtocol = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  const protocol = forwardedProtocol || req.protocol || "http";
  const host = req.get("host") || "";
  if (isLocalHost(host)) {
    const lanAddress = getLanIpv4Address();
    const port = Number(req.socket?.localPort) || 3000;
    if (lanAddress) return `${protocol}://${lanAddress}:${port}`;
  }

  return `${protocol}://${host}`;
}

function getPatientPortalUrl(req, token, savedBaseUrl) {
  return `${portalBaseForToken(req, token, savedBaseUrl)}/report-status.html?token=${encodeURIComponent(token)}`;
}

function getPatientPortalReportUrl(req, token, savedBaseUrl, reportTest = null) {
  const reportUrl = new URL(
    `${portalBaseForToken(req, token, savedBaseUrl)}/api/patient-reports/${encodeURIComponent(token)}/report`
  );
  const visitTestId = Number(reportTest?.visitTestId ?? reportTest?.visit_test_id);
  const testId = Number(reportTest?.testId ?? reportTest?.test_id);

  // A token identifies one visit. Adding the immutable visit-test id makes a
  // QR printed on an individual report page reopen that exact report rather
  // than the complete visit report when several tests were registered.
  if (Number.isSafeInteger(visitTestId) && visitTestId > 0
    && Number.isSafeInteger(testId) && testId > 0) {
    reportUrl.searchParams.set("visitTestId", String(visitTestId));
    reportUrl.searchParams.set("testId", String(testId));
  }

  return reportUrl.toString();
}

function getPatientPortalImagingTextReportUrl(req, token, savedBaseUrl, visitTestId) {
  return `${portalBaseForToken(req, token, savedBaseUrl)}/api/patient-reports/${encodeURIComponent(token)}/imaging-text-reports/${encodeURIComponent(String(visitTestId))}`;
}

function shouldIncludePortalLetterhead(letterheadDataUrl) {
  // Public patient reports always carry the laboratory's uploaded pad. This is
  // intentionally independent of the staff-facing print style, which may be
  // switched between letterhead and plain output for each printed copy.
  return Boolean(String(letterheadDataUrl || "").trim());
}

function getPatientPortalBillUrl(req, token, savedBaseUrl) {
  return `${portalBaseForToken(req, token, savedBaseUrl)}/api/patient-reports/${encodeURIComponent(token)}/bill`;
}

function getTestReportPreviewUrl(req, testId, savedBaseUrl) {
  return `${getPatientPortalBaseUrl(req, savedBaseUrl)}/api/patient-reports/sample/test/${encodeURIComponent(String(testId))}/report`;
}

function getPatientPortalQrUrl(portalUrl) {
  return buildQrCodeDataUrl(portalUrl);
}

module.exports = {
  requireCloudPatientPortal,
  isCloudPatientPortalRequired,
  setCloudPatientPortal,
  addCloudPatientPortalToken,
  setPilotPatientPortal,
  createPatientPortalToken,
  getPatientPortalBaseUrl,
  getPatientPortalUrl,
  getPatientPortalReportUrl,
  getPatientPortalImagingTextReportUrl,
  shouldIncludePortalLetterhead,
  getPatientPortalBillUrl,
  getTestReportPreviewUrl,
  getPatientPortalQrUrl,
};
