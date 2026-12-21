import { accountForRequest } from './management-auth.mjs';

const LAB = /^lab_[a-f0-9]{32}$/;
const TEST = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_BYTES = 256 * 1024;
const MONEY_LIMIT = 100000000000;
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: {
  'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
} });

async function boundedJson(request) {
  if (!request.body || Number(request.headers.get('content-length') || 0) > MAX_BYTES) throw new Error('Invalid body');
  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > MAX_BYTES) { await reader.cancel(); throw new Error('Body too large'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

// The caller authenticates the lab installation. Never use this endpoint for
// values supplied by a collector or the public website.
export async function publishCatalogue(request, env, labId) {
  if (!LAB.test(labId || '') || !/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) return reply(400, { message: 'Invalid catalogue' });
  let input;
  try { input = await boundedJson(request); } catch { return reply(400, { message: 'Invalid catalogue' }); }
  if (!input || !Number.isSafeInteger(input.revision) || input.revision < 1 || !Array.isArray(input.items) || input.items.length > 1500
    || !Number.isSafeInteger(input.collectionFeePaise) || input.collectionFeePaise < 0 || input.collectionFeePaise > MONEY_LIMIT) return reply(400, { message: 'Invalid catalogue' });
  const keys = new Set();
  const items = [];
  for (const test of input.items) {
    if (!test || !TEST.test(test.testKey || '') || keys.has(test.testKey) || typeof test.name !== 'string' || !test.name.trim()
      || test.name.length > 200 || (test.code !== undefined && (typeof test.code !== 'string' || test.code.length > 100)) || !Number.isSafeInteger(test.pricePaise) || test.pricePaise < 0 || test.pricePaise > MONEY_LIMIT) return reply(400, { message: 'Invalid catalogue item' });
    keys.add(test.testKey);
    items.push({ testKey: test.testKey, name: test.name.trim(), ...(test.code !== undefined ? {code:test.code} : {}), pricePaise: test.pricePaise, active: true });
  }
  items.sort((a, b) => a.testKey.localeCompare(b.testKey, 'en'));
  const serialized = JSON.stringify(items);
  const hashBytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([input.collectionFeePaise, items])));
  const hash = Array.from(new Uint8Array(hashBytes), byte => byte.toString(16).padStart(2, '0')).join('');
  const lab = await env.DB.prepare('SELECT lab_id FROM management_labs WHERE lab_id = ? AND active = 1').bind(labId).first();
  if (!lab) return reply(404, { message: 'Lab not found' });
  await env.DB.prepare(`INSERT INTO management_catalogue_state (lab_id, revision, snapshot_hash, items_json, collection_fee_paise)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(lab_id) DO UPDATE SET revision=excluded.revision, snapshot_hash=excluded.snapshot_hash,
    items_json=excluded.items_json, collection_fee_paise=excluded.collection_fee_paise, updated_at=CURRENT_TIMESTAMP
    WHERE excluded.revision > management_catalogue_state.revision`).bind(labId, input.revision, hash, serialized, input.collectionFeePaise).run();
  const current = await env.DB.prepare('SELECT revision, snapshot_hash FROM management_catalogue_state WHERE lab_id = ?').bind(labId).first();
  if (!current || current.revision !== input.revision || current.snapshot_hash !== hash) return reply(409, { message: 'Catalogue revision is stale or conflicts' });
  return reply(200, { saved: true, revision: input.revision });
}

export async function readCollectorCatalogue(request, env) {
  const account = await accountForRequest(request, env);
  if (!account) return reply(401, { message: 'Sign in required' });
  let permissions;
  try { permissions = JSON.parse(account.permissions_json); } catch { permissions = []; }
  if (!['agent','associate'].includes(account.role) || !Array.isArray(permissions) || !permissions.includes('manage_patients') || !permissions.includes('manage_billing')) return reply(403, { message: 'Collector or associate billing access required' });
  const link = await env.DB.prepare('SELECT account_id FROM management_collector_links WHERE lab_id = ? AND account_id = ? AND active = 1').bind(account.lab_id, account.id).first();
  if (!link) return reply(403, { message: 'Collector is not linked to this lab' });
  const catalogue = await env.DB.prepare(`SELECT c.revision,c.items_json,c.collection_fee_paise,c.updated_at,l.display_name FROM management_catalogue_state c
    JOIN management_labs l ON l.lab_id=c.lab_id AND l.active=1 WHERE c.lab_id=?`).bind(account.lab_id).first();
  if (!catalogue) return reply(503, { message: 'The lab catalogue has not synchronized yet' });
  let items;
  try { items = JSON.parse(catalogue.items_json); } catch { return reply(503, { message: 'The lab catalogue is unavailable' }); }
  return reply(200, { labName:catalogue.display_name, revision: catalogue.revision, updatedAt:catalogue.updated_at, collectionFeePaise: catalogue.collection_fee_paise, items });
}
