import { scryptSync, timingSafeEqual } from 'node:crypto';

// Staff sessions are independent of the patient QR portal. Passwords and
// session secrets are never stored in plaintext or returned to the browser.
// Existing lab portals transition to managed access when the server upgrades or an owner issues a plan.
const labAccess = `l.active=1 AND l.online_ids_enabled=1 AND NOT EXISTS (
  SELECT 1 FROM management_license_bindings b LEFT JOIN management_licenses c ON c.lab_id=b.lab_id
  WHERE b.lab_id=l.lab_id AND (b.paired_at IS NULL OR c.license_id IS NULL OR b.plan IS NULL OR c.status='blocked' OR b.plan='basic'
    OR (b.plan='forever_free' AND (b.last_check_at IS NULL OR date(b.last_check_at/1000,'unixepoch','+330 minutes','+37 days')<date('now','+330 minutes')))
    OR c.issued_on>date('now','+330 minutes') OR c.expires_on<date('now','+330 minutes','-7 days'))
)`;
const encoder = new TextEncoder();
const COOKIE = '__Host-labshield_session';
// Keep users signed in for up to 1 year (within Chromium's 400-day cookie cap)
// until they explicitly sign out or their account/lab is deactivated or blocked.
const SESSION_MS = 365 * 24 * 60 * 60 * 1000;
// Fixed, versioned parameters: input records cannot choose their own work factor.
const SCRYPT_OPTIONS = { N:16384, r:8, p:5, maxmem:64*1024*1024 };
const HASH_PREFIX = 'scrypt-v1';
const DUMMY_HASH = `${HASH_PREFIX}:${'0'.repeat(32)}:${'0'.repeat(64)}`;
const WINDOW_MS = 15 * 60 * 1000;
const USERNAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/;
const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const unhex = value => new Uint8Array(value.match(/../g).map(b => parseInt(b, 16)));
const sha = async value => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
const response = (status, data, extra = {}) => new Response(JSON.stringify(data), { status, headers: { ...headers, ...extra } });
export const sameOrigin = request => {
  try { return new URL(request.headers.get('origin')).origin === new URL(request.url).origin; } catch { return false; }
};

export async function hashManagementPassword(password) {
  if (typeof password !== 'string' || password.length < 4 || password.length > 128) throw new Error('Password must be 4 to 128 characters');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const value = scryptSync(password, salt, 32, SCRYPT_OPTIONS);
  return `${HASH_PREFIX}:${hex(salt)}:${hex(value)}`;
}

async function verifyPassword(password, stored) {
  const match = /^scrypt-v1:([0-9a-f]{32}):([0-9a-f]{64})$/.exec(stored || '');
  if (!match) return false;
  const actual = scryptSync(password, unhex(match[1]), 32, SCRYPT_OPTIONS);
  const expected = unhex(match[2]);
  return timingSafeEqual(actual, expected);
}

async function limited(db, name, now, max) {
  const key = await sha(name);
  const row = await db.prepare(`INSERT INTO management_login_limits(key_hash, window_started, attempts) VALUES (?, ?, 1)
    ON CONFLICT(key_hash) DO UPDATE SET attempts = CASE WHEN window_started <= ? THEN 1 ELSE attempts + 1 END,
    window_started = CASE WHEN window_started <= ? THEN excluded.window_started ELSE window_started END
    RETURNING attempts`).bind(key, now, now - WINDOW_MS, now - WINDOW_MS).first();
  return !row || row.attempts > max;
}

export async function accountForRequest(request, env, now = Date.now()) {
  const match = (request.headers.get('cookie') || '').split(';').map(x => x.trim()).find(x => x.startsWith(`${COOKIE}=`));
  const token = match ? match.slice(COOKIE.length + 1) : '';
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  return env.DB.prepare(`SELECT a.id, a.username, a.role, a.lab_id, a.local_role, a.permissions_json, a.access_controls_json,
    (SELECT plan FROM management_license_bindings WHERE lab_id=a.lab_id) AS plan FROM management_sessions s
    JOIN management_accounts a ON a.id = s.account_id
    LEFT JOIN management_labs l ON l.lab_id = a.lab_id
    WHERE s.session_hash = ? AND s.expires_at > ? AND a.active = 1 AND (a.role = 'owner' OR (${labAccess}))`)
    .bind(await sha(token), now).first();
}

export async function readSmallJson(request, maxBytes = 1024) {
  if (!request.body) throw new Error('Missing body');
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { await reader.cancel(); throw new Error('Body too large'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function handleManagementAuth(request, env, now = Date.now()) {
  const path = new URL(request.url).pathname;
  if (!path.startsWith('/api/management/')) return null;
  if (path === '/api/management/availability' && request.method === 'GET') return response(200, { available: true });
  if (path === '/api/management/session' && request.method === 'POST') {
    if (!sameOrigin(request)) return response(403, { message: 'Forbidden' });
    if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) return response(415, { message: 'Invalid request' });
    if (Number(request.headers.get('content-length') || 0) > 1024) return response(413, { message: 'Invalid request' });
    let data;
    try { data = await readSmallJson(request); } catch { return response(400, { message: 'Invalid request' }); }
    const username = String(data?.username || '').trim();
    const password = data?.password;
    if (!USERNAME.test(username) || typeof password !== 'string' || password.length > 128) return response(401, { message: 'Invalid username or password' });
    const ip = request.headers.get('cf-connecting-ip') || 'unknown';
    if (await limited(env.DB, `user:${username.toLowerCase()}`, now, 8) || await limited(env.DB, `ip:${ip}`, now, 40)) return response(429, { message: 'Too many attempts. Try again later.' });
    const account = await env.DB.prepare(`SELECT a.id, a.password_hash FROM management_accounts a
      LEFT JOIN management_labs l ON l.lab_id = a.lab_id
      WHERE a.username = ? COLLATE NOCASE AND a.active = 1 AND (a.role = 'owner' OR (${labAccess}))`).bind(username).first();
    const passwordValid = await verifyPassword(password, account?.password_hash || DUMMY_HASH);
    if (!account || !passwordValid) return response(401, { message: 'Invalid username or password' });
    const token = hex(crypto.getRandomValues(new Uint8Array(32)));
    await env.DB.prepare('INSERT INTO management_sessions(session_hash, account_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .bind(await sha(token), account.id, now + SESSION_MS, now).run();
    return response(200, { authenticated: true }, { 'set-cookie': `${COOKIE}=${token}; Path=/; Max-Age=${SESSION_MS / 1000}; Secure; HttpOnly; SameSite=Strict` });
  }
  if (path === '/api/management/session' && request.method === 'GET') {
    const account = await accountForRequest(request, env, now);
    if (!account) return response(401, { authenticated: false });
    let permissions = [];
    try { const parsed = JSON.parse(account.permissions_json); if (Array.isArray(parsed)) permissions = parsed.filter(value => typeof value === 'string'); } catch { /* Fail closed. */ }
    let accessControls = {};
    try { const parsed=JSON.parse(account.access_controls_json || '{}'); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) accessControls=parsed; } catch { /* Fail closed. */ }
    return response(200, { authenticated: true, account: { id: account.id, username: account.username, role: account.role, labId: account.lab_id, permissions, accessControls, ...(account.plan==='forever_free'?{plan:account.plan}:{}) } });
  }
  if (path === '/api/management/session' && request.method === 'DELETE') {
    if (!sameOrigin(request)) return response(403, { message: 'Forbidden' });
    const raw = (request.headers.get('cookie') || '').split(';').map(x => x.trim()).find(x => x.startsWith(`${COOKIE}=`));
    const token = raw ? raw.slice(COOKIE.length + 1) : '';
    if (/^[0-9a-f]{64}$/.test(token)) await env.DB.prepare('DELETE FROM management_sessions WHERE session_hash = ?').bind(await sha(token)).run();
    return response(200, { authenticated: false }, { 'set-cookie': `${COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict` });
  }
  return response(404, { message: 'Not found' });
}

export async function cleanupManagementAuth(env, now = Date.now()) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM management_sessions WHERE expires_at <= ?').bind(now),
    env.DB.prepare('DELETE FROM management_login_limits WHERE window_started <= ?').bind(now - 24 * 60 * 60 * 1000),
  ]);
}
