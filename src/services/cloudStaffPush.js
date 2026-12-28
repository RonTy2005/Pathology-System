const { createCloudStaffIdentity } = require('./cloudStaffIdentity');
const { normalizeCloudStaff, staffFingerprint } = require('./cloudStaffApply');
const { ACCESS_CONTROLS } = require('../config/constants');

// Pending snapshots and revocations are durable. Conflicting changes stop the
// relevant sync instead of replacing a newer account silently.
function createCloudStaffPush({run,get,all,send,revoke}) {
  const identities=createCloudStaffIdentity({run,get});
  let running=false;
  async function initialize() {
    await identities.initialize();
    await run('CREATE TABLE IF NOT EXISTS cloud_staff_sync_state(source_user_key TEXT PRIMARY KEY,revision INTEGER NOT NULL,applied_hash TEXT NOT NULL)');
    await run('CREATE TABLE IF NOT EXISTS cloud_staff_pending_push(source_user_key TEXT PRIMARY KEY,base_revision INTEGER NOT NULL,desired_hash TEXT NOT NULL,payload TEXT NOT NULL)');
    await run('CREATE TABLE IF NOT EXISTS cloud_staff_revocations(source_user_key TEXT PRIMARY KEY,revision INTEGER NOT NULL,conflict INTEGER NOT NULL DEFAULT 0)');
    const columns=await all('PRAGMA table_info(cloud_staff_revocations)');
    if (!columns.some(column=>column.name==='conflict')) await run('ALTER TABLE cloud_staff_revocations ADD COLUMN conflict INTEGER NOT NULL DEFAULT 0');
  }
  async function flush() {
    if (running) return {busy:true,sent:0};
    running=true;let sent=0,needsPassword=0,needsReview=0;
    try {
      const orphans=await all(`SELECT i.source_user_key,s.revision,p.base_revision,p.desired_hash FROM cloud_staff_identity i
        LEFT JOIN users u ON u.id=i.user_id LEFT JOIN cloud_staff_sync_state s ON s.source_user_key=i.source_user_key
        LEFT JOIN cloud_staff_pending_push p ON p.source_user_key=i.source_user_key
        LEFT JOIN cloud_staff_revocations r ON r.source_user_key=i.source_user_key
        WHERE u.id IS NULL AND r.source_user_key IS NULL AND (s.source_user_key IS NOT NULL OR p.source_user_key IS NOT NULL)`);
      for (const orphan of orphans) {
        if (typeof revoke!=='function') throw new Error('Staff revocation transport is unavailable');
        const result=await revoke({sourceUserKey:orphan.source_user_key,baseRevision:orphan.base_revision ?? orphan.revision ?? 0,pendingHash:orphan.desired_hash || null});
        if (!result || result.revoked!==true || !Number.isSafeInteger(result.revision) || result.revision<0) throw new Error('Invalid cloud staff revocation response');
        await run('INSERT OR REPLACE INTO cloud_staff_revocations(source_user_key,revision,conflict) VALUES (?,?,?)',[orphan.source_user_key,result.revision,result.conflict?1:0]);
        await run('DELETE FROM cloud_staff_pending_push WHERE source_user_key=?',[orphan.source_user_key]);
      }
      const revocationReviews=await get('SELECT count(*) AS count FROM cloud_staff_revocations WHERE conflict=1');
      needsReview+=Number(revocationReviews?.count||0);
      const users=await all('SELECT id,password FROM users u WHERE NOT EXISTS (SELECT 1 FROM online_associate_links o WHERE o.audit_user_id=u.id) AND NOT EXISTS (SELECT 1 FROM retired_online_links t WHERE t.user_id=u.id AND t.role=\'associate\') ORDER BY id');
      for (const user of users) {
        const identity=await identities.describe(user.id);
        if (identity?.status==='manual_setup_required') continue;
        if (!identity || identity.status!=='ready') {needsReview++;continue;}
        let state=await get('SELECT revision,applied_hash FROM cloud_staff_sync_state WHERE source_user_key=?',[identity.sourceUserKey]);
        let pending=await get('SELECT base_revision,desired_hash,payload FROM cloud_staff_pending_push WHERE source_user_key=?',[identity.sourceUserKey]);
        if (state?.applied_hash==='conflict') {needsReview++;continue;}
        const controls=Object.fromEntries(Object.values(ACCESS_CONTROLS).sort().map(key=>[key,identity.accessControls[key]===true]));
        const candidate={sourceUserKey:identity.sourceUserKey,baseRevision:state?.revision||0,username:identity.username,passwordHash:user.password,
          role:identity.role,fullName:identity.fullName,permissions:identity.permissions,accessControls:controls,modalities:identity.modalities,active:identity.active};
        let desired;
        try {desired=normalizeCloudStaff({...candidate,revision:candidate.baseRevision+1});} catch { desired=null; }
        const candidateHash=desired ? staffFingerprint(desired) : null;
        if (pending && state?.applied_hash===pending.desired_hash && state.revision>pending.base_revision) {
          await run('DELETE FROM cloud_staff_pending_push WHERE source_user_key=? AND base_revision=? AND desired_hash=?',[identity.sourceUserKey,pending.base_revision,pending.desired_hash]);
          pending=null;
        }
        if ((!desired && (state || pending) && state?.applied_hash!=='revoked') || (pending && pending.desired_hash!==candidateHash)) {
          if (typeof revoke!=='function') throw new Error('Staff revocation transport is unavailable');
          const result=await revoke({sourceUserKey:identity.sourceUserKey,baseRevision:pending?.base_revision ?? state?.revision ?? 0,pendingHash:pending?.desired_hash || null});
          if (!result || result.revoked!==true || !Number.isSafeInteger(result.revision) || result.revision<0) throw new Error('Invalid cloud staff revocation response');
          const status=result.conflict?'conflict':'revoked';
          await run(`INSERT INTO cloud_staff_sync_state(source_user_key,revision,applied_hash) VALUES (?,?,?)
            ON CONFLICT(source_user_key) DO UPDATE SET revision=excluded.revision,applied_hash=excluded.applied_hash
            WHERE excluded.revision>=cloud_staff_sync_state.revision`,[identity.sourceUserKey,result.revision,status]);
          if (pending) await run('DELETE FROM cloud_staff_pending_push WHERE source_user_key=? AND base_revision=? AND desired_hash=?',[identity.sourceUserKey,pending.base_revision,pending.desired_hash]);
          pending=null;state={revision:result.revision,applied_hash:status};
          if (result.conflict) {needsReview++;continue;}
        }
        if (!desired) {
          if (!/^scrypt-v1:[a-f0-9]{32}:[a-f0-9]{64}$/.test(user.password||'')) needsPassword++;
          else needsReview++;
          continue;
        }
        if (pending) {
          const response=await send(JSON.parse(pending.payload));
          if (!response || response.synced!==true || !Number.isSafeInteger(response.revision) || response.revision<1) throw new Error('Invalid cloud staff response');
          await run(`INSERT INTO cloud_staff_sync_state(source_user_key,revision,applied_hash) VALUES (?,?,?)
            ON CONFLICT(source_user_key) DO UPDATE SET revision=excluded.revision,applied_hash=excluded.applied_hash
            WHERE excluded.revision>=cloud_staff_sync_state.revision`,[identity.sourceUserKey,response.revision,pending.desired_hash]);
          await run('DELETE FROM cloud_staff_pending_push WHERE source_user_key=? AND base_revision=? AND desired_hash=?',[identity.sourceUserKey,pending.base_revision,pending.desired_hash]);
          sent++;
          state=await get('SELECT revision,applied_hash FROM cloud_staff_sync_state WHERE source_user_key=?',[identity.sourceUserKey]);
        }
        const account={sourceUserKey:identity.sourceUserKey,baseRevision:state?.revision||0,username:identity.username,passwordHash:user.password,
          role:identity.role,fullName:identity.fullName,permissions:identity.permissions,accessControls:controls,modalities:identity.modalities,active:identity.active};
        const hash=staffFingerprint(desired);
        if (state?.applied_hash===hash) continue;
        const queued=await run('INSERT OR IGNORE INTO cloud_staff_pending_push(source_user_key,base_revision,desired_hash,payload) VALUES (?,?,?,?)',
          [identity.sourceUserKey,account.baseRevision,hash,JSON.stringify(account)]);
        if (!queued.changes) continue;
        const result=await send(account);
        if (!result || result.synced!==true || !Number.isSafeInteger(result.revision) || result.revision<1) throw new Error('Invalid cloud staff response');
        await run(`INSERT INTO cloud_staff_sync_state(source_user_key,revision,applied_hash) VALUES (?,?,?)
          ON CONFLICT(source_user_key) DO UPDATE SET revision=excluded.revision,applied_hash=excluded.applied_hash
          WHERE excluded.revision>=cloud_staff_sync_state.revision`,[identity.sourceUserKey,result.revision,hash]);
        await run('DELETE FROM cloud_staff_pending_push WHERE source_user_key=? AND base_revision=? AND desired_hash=?',[identity.sourceUserKey,account.baseRevision,hash]);
        sent++;
      }
      return {sent,needsPassword,needsReview};
    } finally {running=false;}
  }
  return {initialize,flush};
}
module.exports={createCloudStaffPush};
