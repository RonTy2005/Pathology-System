const { test } = require('node:test');
const assert = require('node:assert/strict');
const portal = require('../src/utils/patientPortal');

test('a cloud-enabled installation never silently issues a new legacy-domain QR', () => {
  const req = { headers: {}, protocol: 'https', get: () => 'legacy.example' };
  const old = portal.createPatientPortalToken();
  portal.requireCloudPatientPortal();
  assert.throws(() => portal.createPatientPortalToken({ cloud: true }), { statusCode: 503 });
  portal.setCloudPatientPortal('https://labsheild.nexorawebstudios.xyz');
  const token = portal.createPatientPortalToken({ cloud: true });
  for (const url of [portal.getPatientPortalBillUrl(req, token, 'https://legacy.example'),
    portal.getPatientPortalReportUrl(req, token, 'https://legacy.example'),
    portal.getPatientPortalImagingTextReportUrl(req, token, 'https://legacy.example', 12)]) {
    assert.equal(new URL(url).hostname, 'labsheild.nexorawebstudios.xyz');
  }
  assert.match(portal.getPatientPortalBillUrl(req, old, 'https://legacy.example'), /^https:\/\/legacy\.example\//);
});
