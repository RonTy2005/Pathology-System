import { readSmallJson } from './management-auth.mjs';
const LAB_ID = /^lab_[a-f0-9]{32}$/;
const USER_KEY = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const USERNAME = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;

// Preflight only: account creation must still rely on the database's unique
// constraint, because two installations can check the same name concurrently.
// A matching username never proves that two accounts represent the same person.
export async function checkAccountIdentity(db, { labId, sourceUserKey, username }) {
  if (!LAB_ID.test(labId || '') || !USER_KEY.test(sourceUserKey || '') || !USERNAME.test(username || '')) {
    return { status: 'invalid' };
  }
  const linked = await db.prepare('SELECT id FROM management_accounts WHERE lab_id = ? AND source_user_key = ?')
    .bind(labId, sourceUserKey).first();
  const named = await db.prepare('SELECT id FROM management_accounts WHERE username = ? COLLATE NOCASE')
    .bind(username).first();
  if (named && (!linked || named.id !== linked.id)) return { status: 'username_conflict' };
  if (linked) return { status: 'linked' };
  return { status: 'available' };
}

// The Worker verifies the lab's installation credential before calling this.
// A preflight does not reserve a username or create or change any account.
export async function handleIdentityPreflight(request, env, labId) {
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
  } });
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) return reply(415, { message: 'Invalid request' });
  const lab = await env.DB.prepare('SELECT lab_id FROM management_labs WHERE lab_id = ? AND active = 1').bind(labId).first();
  if (!lab) return reply(403, { message: 'Lab is not enabled for online access' });
  let data;
  try { data = await readSmallJson(request); } catch { return reply(400, { message: 'Invalid request' }); }
  if (!data || typeof data !== 'object' || Array.isArray(data)
    || Object.keys(data).some(key => !['sourceUserKey', 'username'].includes(key))) return reply(400, { message: 'Invalid request' });
  const result = await checkAccountIdentity(env.DB, { labId, sourceUserKey: data.sourceUserKey, username: data.username });
  if (result.status === 'invalid') return reply(400, { message: 'Invalid account identity' });
  return reply(200, result);
}
