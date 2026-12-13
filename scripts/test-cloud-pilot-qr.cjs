const { test } = require('node:test');
const assert = require('node:assert/strict');
const portal = require('../src/utils/patientPortal');

test('only the chosen pilot visit uses the cloud for its bill and report links', () => {
  const token = 'A'.repeat(43);
  const other = 'B'.repeat(43);
  const req = { headers: {}, protocol: 'https', get: () => 'legacy.example' };
  portal.setPilotPatientPortal(token, 'https://pilot.example');
  assert.equal(portal.getPatientPortalBillUrl(req, token, 'https://legacy.example'), `https://pilot.example/api/patient-reports/${token}/bill`);
  assert.match(portal.getPatientPortalReportUrl(req, token, 'https://legacy.example'), /^https:\/\/pilot\.example\//);
  assert.equal(portal.getPatientPortalBillUrl(req, other, 'https://legacy.example'), `https://legacy.example/api/patient-reports/${other}/bill`);
  assert.throws(() => portal.setPilotPatientPortal(token, 'http://pilot.example'));
});

test('new cloud visits use the shared domain without changing older tokens', () => {
  const req = { headers: {}, protocol: 'https', get: () => 'legacy.example' };
  const old = portal.createPatientPortalToken();
  portal.setCloudPatientPortal('https://pilot.example');
  const created = portal.createPatientPortalToken({ cloud: true });
  assert.match(portal.getPatientPortalBillUrl(req, created, 'https://legacy.example'), /^https:\/\/pilot\.example\//);
  assert.match(portal.getPatientPortalBillUrl(req, old, 'https://legacy.example'), /^https:\/\/legacy\.example\//);
});
