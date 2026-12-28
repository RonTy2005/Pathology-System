const { PERMISSIONS } = require('../config/constants');
const crypto = require('node:crypto');

function error(message, statusCode = 400) { const e = new Error(message); e.statusCode = statusCode; return e; }

async function onlineIdInUse(get,username,exceptUserId=0) {
  return get(`SELECT 1 FROM staff_collector_links WHERE collector_username=? COLLATE NOCASE AND staff_user_id<>?
    UNION ALL SELECT 1 FROM online_associate_links WHERE online_username=? COLLATE NOCASE
    UNION ALL SELECT 1 FROM associate_login_changes WHERE username=? COLLATE NOCASE`,[username,exceptUserId,username,username]);
}

// Called inside the employee transaction. This creates a new zero-commission
// collector record; it never attaches an existing associate. The password has
// already been hashed and is only a pending request, not an activated login.
async function linkStaffCollector({ run, get, userId, setup, actor }) {
  if (!Array.isArray(actor?.permissions) || !actor.permissions.includes(PERMISSIONS.MANAGE_USERS)) throw error('User management permission is required',403);
  if (!Number.isSafeInteger(userId) || userId < 1 || !setup || typeof setup !== 'object' || Array.isArray(setup)) throw error('Invalid collector setup');
  const username = typeof setup.username === 'string' ? setup.username.trim() : '';
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(username)) throw error('Enter a collector username using 3 to 64 letters, numbers, dots, underscores or hyphens');
  if (setup.mode !== undefined || setup.associateId !== undefined) throw error('Collector records are created automatically; selecting an existing associate is not supported');
  if (!/^scrypt-v1:[a-f0-9]{32}:[a-f0-9]{64}$/.test(setup.passwordHash || '')) throw error('Invalid collector password');
  const user=await get('SELECT id, username, full_name FROM users WHERE id=?',[userId]);
  if (!user) throw error('Employee not found',404);
  if (await get('SELECT staff_user_id FROM staff_collector_links WHERE staff_user_id=?',[userId])) throw error('This employee already has a collector record');
  if (await onlineIdInUse(get,username)) throw error('Collector username is already in use');
  const max=await get("SELECT COALESCE(MAX(CAST(SUBSTR(associate_code,5) AS INTEGER)),0) AS value FROM associates WHERE associate_code GLOB 'ASC-[0-9]*'");
  const code=`ASC-${String(Number(max.value)+1).padStart(4,'0')}`;
  const created=await run("INSERT INTO associates(associate_code,name,associate_type,commission_percent,active,created_at) VALUES (?,?,'collector',0,1,CURRENT_TIMESTAMP)",[code,user.full_name || user.username]);
  const sourceKey=crypto.randomUUID();
  await run('INSERT INTO cloud_collector_identity(associate_id,source_associate_key) VALUES (?,?)',[created.id,sourceKey]);
  await run('INSERT INTO staff_collector_links(staff_user_id,associate_id,collector_username) VALUES (?,?,?)',[userId,created.id,username]);
  await run('INSERT INTO collector_online_requests(staff_user_id,associate_id,source_associate_key,collector_username,password_hash) VALUES (?,?,?,?,?)',[userId,created.id,sourceKey,username,setup.passwordHash]);
  return { associateId:created.id, username, onlineStatus:'pending' };
}
module.exports={linkStaffCollector,onlineIdInUse};
