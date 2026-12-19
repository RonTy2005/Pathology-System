const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, sign } = require('node:crypto');
const { verifyManagedLicense } = require('../src/services/managedLicenseService');

test('signed licenses bind to one lab and enter read-only after seven grace days', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const labId = 'lab_' + 'a'.repeat(32);
  const payload = Buffer.from(JSON.stringify({ version:1, licenseId:'license_123', labId, issuedOn:'2026-12-01', expiresOn:'2026-12-15' }));
  const token = payload.toString('base64url') + '.' + sign('sha256', payload, privateKey).toString('base64url');
  const status = (today, extra = {}) => verifyManagedLicense(token, { publicKey, labId, today, ...extra });
  assert.equal(status('2026-12-15').mode, 'active');
  assert.equal(status('2026-12-22').mode, 'grace');
  assert.equal(status('2026-12-23').mode, 'read_only');
  assert.equal(status('2026-12-15', { lastSeenDate:'2026-12-23' }).mode, 'read_only');
  assert.throws(() => status('2026-11-30'), /not yet valid/);
  assert.throws(() => verifyManagedLicense(token, { publicKey, labId:'lab_'+'b'.repeat(32), today:'2026-12-15' }), /installation/);
  const altered = Buffer.from(payload.toString().replace('2026-12-15','2030-12-15')).toString('base64url') + '.' + token.split('.')[1];
  assert.throws(() => verifyManagedLicense(altered, { publicKey, labId, today:'2026-12-15' }), /signature/);
});
