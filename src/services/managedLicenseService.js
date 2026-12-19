const { verify } = require('node:crypto');
const { normalizeExpiryDate } = require('./subscriptionService');

const LAB_ID = /^lab_[a-f0-9]{32}$/;

// Verify an owner-issued, installation-bound grant. This module does not enable
// enforcement on an installation by itself; activation and rollout are separate.
function verifyManagedLicense(token, { publicKey, labId, today, lastSeenDate = null }) {
  if (!LAB_ID.test(String(labId || ''))) throw new Error('Invalid installation identity');
  const parts = String(token || '').split('.');
  if (parts.length !== 2 || !parts.every(part => /^[A-Za-z0-9_-]+$/.test(part))) throw new Error('Invalid license');
  const payloadBytes = Buffer.from(parts[0], 'base64url');
  const signature = Buffer.from(parts[1], 'base64url');
  if (payloadBytes.length > 4096 || signature.length > 1024 || !verify('sha256', payloadBytes, publicKey, signature)) throw new Error('Invalid license signature');
  let grant;
  try { grant = JSON.parse(payloadBytes.toString('utf8')); } catch (_) { throw new Error('Invalid license'); }
  if (!grant || grant.version !== 1 || grant.labId !== labId || typeof grant.licenseId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(grant.licenseId)) throw new Error('License is not valid for this installation');
  const expiresOn = normalizeExpiryDate(grant.expiresOn);
  const issuedOn = normalizeExpiryDate(grant.issuedOn);
  const current = normalizeExpiryDate(today);
  const last = lastSeenDate ? normalizeExpiryDate(lastSeenDate) : null;
  if (!expiresOn || !issuedOn || !current || issuedOn > expiresOn || (lastSeenDate && !last)) throw new Error('Invalid license dates');
  const effectiveToday = last && last > current ? last : current;
  if (issuedOn > effectiveToday) throw new Error('License is not yet valid');
  const elapsed = Math.round((Date.parse(`${effectiveToday}T00:00:00Z`) - Date.parse(`${expiresOn}T00:00:00Z`)) / 86400000);
  const mode = elapsed <= 0 ? 'active' : elapsed <= 7 ? 'grace' : 'read_only';
  return { licenseId: grant.licenseId, labId, issuedOn, expiresOn, effectiveToday, mode, daysPastExpiry: Math.max(0, elapsed) };
}

module.exports = { verifyManagedLicense };
