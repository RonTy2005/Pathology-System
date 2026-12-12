const crypto = require("crypto");
const os = require("os");
const { buildQrCodeDataUrl } = require("./qrCode");

function createPatientPortalToken() {
  return crypto.randomBytes(32).toString("base64url");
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
  return `${getPatientPortalBaseUrl(req, savedBaseUrl)}/report-status.html?token=${encodeURIComponent(token)}`;
}

function getPatientPortalReportUrl(req, token, savedBaseUrl, reportTest = null) {
  const reportUrl = new URL(
    `${getPatientPortalBaseUrl(req, savedBaseUrl)}/api/patient-reports/${encodeURIComponent(token)}/report`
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
  return `${getPatientPortalBaseUrl(req, savedBaseUrl)}/api/patient-reports/${encodeURIComponent(token)}/imaging-text-reports/${encodeURIComponent(String(visitTestId))}`;
}

function shouldIncludePortalLetterhead(letterheadDataUrl) {
  // Public patient reports always carry the laboratory's uploaded pad. This is
  // intentionally independent of the staff-facing print style, which may be
  // switched between letterhead and plain output for each printed copy.
  return Boolean(String(letterheadDataUrl || "").trim());
}

function getPatientPortalBillUrl(req, token, savedBaseUrl) {
  return `${getPatientPortalBaseUrl(req, savedBaseUrl)}/api/patient-reports/${encodeURIComponent(token)}/bill`;
}

function getTestReportPreviewUrl(req, testId, savedBaseUrl) {
  return `${getPatientPortalBaseUrl(req, savedBaseUrl)}/api/patient-reports/sample/test/${encodeURIComponent(String(testId))}/report`;
}

function getPatientPortalQrUrl(portalUrl) {
  return buildQrCodeDataUrl(portalUrl);
}

module.exports = {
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
