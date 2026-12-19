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
