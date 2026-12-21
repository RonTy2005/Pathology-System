const { createHash } = require('node:crypto');
const { ROLES, PERMISSIONS, ACCESS_CONTROLS } = require('../config/constants');
const { forTechnician } = require('../../frontend/scripts/diagnostic-modalities');
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const USERNAME=/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;
const HASH=/^scrypt-v1:[a-f0-9]{32}:[a-f0-9]{64}$/;
const ROLES_ALLOWED=new Set(Object.values(ROLES).filter(role=>role!==ROLES.SUPERADMIN));
const PERMISSION_SET=new Set(Object.values(PERMISSIONS));
const CONTROL_KEYS=Object.values(ACCESS_CONTROLS).sort();
const fingerprint=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

function normalized(data) {
  if (!data || !UUID.test(data.sourceUserKey||'') || !USERNAME.test(data.username||'') || !HASH.test(data.passwordHash||'')
    || !ROLES_ALLOWED.has(data.role) || typeof data.fullName!=='string' || !data.fullName.trim() || data.fullName.length>150
    || typeof data.active!=='boolean' || !Array.isArray(data.permissions) || data.permissions.some(value=>!PERMISSION_SET.has(value))
    || !data.accessControls || typeof data.accessControls!=='object' || Array.isArray(data.accessControls)
    || Object.keys(data.accessControls).sort().join(',')!==CONTROL_KEYS.join(',') || CONTROL_KEYS.some(key=>typeof data.accessControls[key]!=='boolean')
    || !Array.isArray(data.modalities) || !Number.isSafeInteger(data.revision) || data.revision<1) throw new Error('Invalid cloud staff account');
  const modalities=forTechnician(data.role,data.modalities);
  if (data.role===ROLES.DIAGNOSTIC_TECHNICIAN && (!modalities.length || modalities.length!==new Set(data.modalities).size)) throw new Error('Invalid technician modalities');
  if (data.role!==ROLES.DIAGNOSTIC_TECHNICIAN && modalities.length===0 && data.modalities.length) throw new Error('Invalid staff modalities');
  const permissions=[...new Set(data.permissions)].sort();
  if ((permissions.includes(PERMISSIONS.DOWNLOAD_REPORTS) || permissions.includes(PERMISSIONS.SHARE_WHATSAPP_PDF)) && !permissions.includes(PERMISSIONS.VIEW_REPORTS)) throw new Error('Invalid report permissions');
  const accessControls=Object.fromEntries(CONTROL_KEYS.map(key=>[key,data.accessControls[key]]));
  return {username:data.username, passwordHash:data.passwordHash, role:data.role, fullName:data.fullName.trim(),
    permissions,accessControls,modalities,active:data.active};
}

// The caller authenticates the cloud service and supplies an exclusive local
// transaction. It must invalidate local sessions after commit, before ack.
function createCloudStaffApplier({run,get,transaction}) {
  async function initialize() {
    await run('CREATE TABLE IF NOT EXISTS cloud_staff_identity(user_id INTEGER PRIMARY KEY,source_user_key TEXT NOT NULL UNIQUE)');
    await run('CREATE TABLE IF NOT EXISTS cloud_staff_sync_state(source_user_key TEXT PRIMARY KEY,revision INTEGER NOT NULL,applied_hash TEXT NOT NULL)');
  }
  async function apply(data) {
    const desired=normalized(data), desiredHash=fingerprint(desired);
    return transaction(async()=>{
      const identity=await get('SELECT user_id FROM cloud_staff_identity WHERE source_user_key=?',[data.sourceUserKey]);
      const state=await get('SELECT revision,applied_hash FROM cloud_staff_sync_state WHERE source_user_key=?',[data.sourceUserKey]);
      if (state && data.revision < state.revision) throw new Error('Cloud account revision is stale');
      if (state && data.revision === state.revision && desiredHash!==state.applied_hash) throw new Error('Cloud account revision conflicts');
      if (identity && !state) throw new Error('Existing local account requires explicit linking review');
      const duplicate=await get('SELECT id FROM users WHERE username=? COLLATE NOCASE',[desired.username]);
      if (duplicate && duplicate.id!==identity?.user_id) throw new Error('Username conflict: rename one account before synchronization');
      let id=identity?.user_id;
      if (id) {
        const current=await get('SELECT * FROM users WHERE id=?',[id]);
        if (!current) throw new Error('Linked local account is missing');
        let permissions,accessControls,modalities;
        try { permissions=JSON.parse(current.permissions);accessControls=JSON.parse(current.access_controls);modalities=JSON.parse(current.diagnostic_modalities||'[]'); }
        catch { throw new Error('Local account requires review'); }
        let existing;
        try { existing=normalized({sourceUserKey:data.sourceUserKey,revision:state.revision,username:current.username,passwordHash:current.password,
          role:current.role,fullName:current.full_name,permissions,accessControls,modalities,active:Number(current.active)===1}); }
        catch { throw new Error('Local account changed and requires conflict review'); }
        if (fingerprint(existing)!==state.applied_hash && fingerprint(existing)!==desiredHash) throw new Error('Local account changed and requires conflict review');
        if (data.revision===state.revision) return {userId:id,changed:false};
        await run('UPDATE users SET username=?,password=?,role=?,full_name=?,permissions=?,access_controls=?,diagnostic_modalities=?,active=? WHERE id=?',
          [desired.username,desired.passwordHash,desired.role,desired.fullName,JSON.stringify(desired.permissions),JSON.stringify(desired.accessControls),JSON.stringify(desired.modalities),desired.active?1:0,id]);
      } else {
        if (state) throw new Error('Cloud identity is missing its local account');
        const result=await run('INSERT INTO users(username,password,role,full_name,permissions,access_controls,diagnostic_modalities,active,created_at) VALUES (?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)',
          [desired.username,desired.passwordHash,desired.role,desired.fullName,JSON.stringify(desired.permissions),JSON.stringify(desired.accessControls),JSON.stringify(desired.modalities),desired.active?1:0]);
        id=result.id;
        await run('INSERT INTO cloud_staff_identity(user_id,source_user_key) VALUES (?,?)',[id,data.sourceUserKey]);
      }
      await run('INSERT INTO cloud_staff_sync_state(source_user_key,revision,applied_hash) VALUES (?,?,?) ON CONFLICT(source_user_key) DO UPDATE SET revision=excluded.revision,applied_hash=excluded.applied_hash',
        [data.sourceUserKey,data.revision,desiredHash]);
      await run('DELETE FROM user_sessions WHERE user_id=?',[id]);
      return {userId:id,changed:true};
    });
  }
  return {initialize,apply};
}
module.exports = { createCloudStaffApplier, normalizeCloudStaff:normalized, staffFingerprint:fingerprint };
