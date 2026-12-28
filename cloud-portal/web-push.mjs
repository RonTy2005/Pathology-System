import { Buffer } from 'node:buffer';
import { accountForRequest, readSmallJson, sameOrigin } from './management-auth.mjs';

const reply = (status, data) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
});

const b64url = bytes => Buffer.from(bytes).toString('base64url');
const fromB64url = str => Buffer.from(str, 'base64url');

function concat(...arrays) {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) { out.set(a, offset); offset += a.length; }
  return out;
}

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, { name: 'HKDF' }, false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8);
  return new Uint8Array(bits);
}

// RFC 8291 (aes128gcm) content encryption for Web Push payloads.
async function encryptPayload(payloadText, p256dhB64, authB64) {
  const uaPublic = fromB64url(p256dhB64);
  const authSecret = fromB64url(authB64);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const asKeyPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', asKeyPair.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const sharedSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, asKeyPair.privateKey, 256));

  const prkKeyInfo = concat(new TextEncoder().encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, sharedSecret, prkKeyInfo, 32);
  const cek = await hkdf(salt, ikm, new TextEncoder().encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, new TextEncoder().encode('Content-Encoding: nonce\0'), 12);

  const plaintext = concat(new TextEncoder().encode(payloadText), new Uint8Array([2]));
  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, plaintext));

  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);
  const header = concat(salt, rs, new Uint8Array([asPublic.length]), asPublic);
  return concat(header, ciphertext);
}

async function vapidJwt(endpoint, publicKeyB64, privateKeyJwk) {
  const origin = new URL(endpoint).origin;
  const header = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const claims = b64url(JSON.stringify({ aud: origin, exp, sub: 'mailto:support@nexorawebstudios.xyz' }));
  const signingInput = new TextEncoder().encode(`${header}.${claims}`);
  const key = await crypto.subtle.importKey('jwk', privateKeyJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, signingInput));
  return {
    token: `${header}.${claims}.${b64url(sig)}`,
    publicKey: publicKeyB64,
  };
}

export async function handlePushSubscription(request, env) {
  const actor = await accountForRequest(request, env);
  if (!actor) return reply(401, { message: 'Sign in required' });
  const configured = Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
  if (request.method === 'GET') {
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM management_push_subscriptions WHERE account_id=?').bind(actor.id).first();
    return reply(200, { configured, publicKey: configured ? env.VAPID_PUBLIC_KEY : null, count: row?.n || 0 });
  }
  if (!sameOrigin(request)) return reply(403, { message: 'Forbidden' });
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) return reply(415, { message: 'Invalid request' });
  let data;
  try { data = await readSmallJson(request, 4096); } catch { return reply(400, { message: 'Invalid request' }); }
  const endpoint = typeof data?.endpoint === 'string' ? data.endpoint.trim() : '';
  if (!endpoint.startsWith('https://') || endpoint.length > 1000) return reply(400, { message: 'Invalid push endpoint' });

  if (request.method === 'DELETE') {
    await env.DB.prepare('DELETE FROM management_push_subscriptions WHERE endpoint=? AND account_id=?').bind(endpoint, actor.id).run();
    return reply(200, { removed: true });
  }
  if (request.method === 'POST') {
    const p256dh = typeof data?.keys?.p256dh === 'string' ? data.keys.p256dh.trim() : '';
    const auth = typeof data?.keys?.auth === 'string' ? data.keys.auth.trim() : '';
    if (!p256dh || !auth || p256dh.length > 200 || auth.length > 100) return reply(400, { message: 'Invalid push keys' });
    await env.DB.prepare(`INSERT INTO management_push_subscriptions(endpoint,account_id,p256dh,auth)
      VALUES (?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET account_id=excluded.account_id, p256dh=excluded.p256dh, auth=excluded.auth`)
      .bind(endpoint, actor.id, p256dh, auth).run();
    return reply(201, { subscribed: true });
  }
  return reply(405, { message: 'Method not allowed' });
}

export async function notifyOwnersPush(env, payload) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return;
  let privateKeyJwk;
  try { privateKeyJwk = JSON.parse(env.VAPID_PRIVATE_KEY); } catch { return; }
  const { results = [] } = await env.DB.prepare(`SELECT s.endpoint, s.p256dh, s.auth
    FROM management_push_subscriptions s JOIN management_accounts a ON a.id=s.account_id
    WHERE a.role='owner' AND a.active=1 LIMIT 50`).all();
  if (!results.length) return;
  const text = JSON.stringify(payload);
  await Promise.allSettled(results.map(async sub => {
    try {
      const body = await encryptPayload(text, sub.p256dh, sub.auth);
      const { token, publicKey } = await vapidJwt(sub.endpoint, env.VAPID_PUBLIC_KEY, privateKeyJwk);
      const res = await fetch(sub.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'aes128gcm',
          'TTL': '86400',
          'Authorization': `vapid t=${token}, k=${publicKey}`,
        },
        body,
      });
      if (res.status === 404 || res.status === 410) {
        await env.DB.prepare('DELETE FROM management_push_subscriptions WHERE endpoint=?').bind(sub.endpoint).run();
      }
    } catch { /* Individual endpoint failure must not block payment submission. */ }
  }));
}
