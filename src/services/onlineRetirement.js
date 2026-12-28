const {randomUUID}=require('node:crypto');

// Called within the caller's transaction. Keep only attribution for bills that
// were already made and a temporary roster exclusion while deletion is queued.
async function retireLocal({get,run},id,remoteKey=null) {
  const link=await get(`SELECT c.source_associate_key,s.staff_user_id,o.audit_user_id,
    COALESCE(s.collector_username,o.online_username) AS username FROM associates a
    LEFT JOIN cloud_collector_identity c ON c.associate_id=a.id
    LEFT JOIN staff_collector_links s ON s.associate_id=a.id
    LEFT JOIN online_associate_links o ON o.associate_id=a.id WHERE a.id=?`,[id]);
  if (!link?.username || (remoteKey && remoteKey!==link.source_associate_key)) return;
  const key=link.source_associate_key || randomUUID();
  const role=link.staff_user_id ? 'agent' : 'associate';
  await run('INSERT INTO retired_online_links VALUES (?,?,?,?,?)',
    [key,id,link.staff_user_id || link.audit_user_id,role,remoteKey ? null : link.username]);
  await run('DELETE FROM online_collection_assignees WHERE username=? COLLATE NOCASE AND role=?',[link.username,role]);
  await run('DELETE FROM collector_password_vault WHERE staff_user_id=?',[link.staff_user_id]);
  for (const table of ['collector_online_requests','associate_online_requests','staff_collector_links','online_associate_links','cloud_collector_identity']) {
    await run('DELETE FROM '+table+' WHERE associate_id=?',[id]);
  }
  return key;
}

function createRetirementSync({get,all,run,transaction,send}) {
  let running=false, lastCheck=0, cursor=0;
  return async function flush(force=false) {
    if (running) return;
    running=true;
    try {
      const pending=await all('SELECT source_associate_key FROM retired_online_links WHERE pending_username IS NOT NULL LIMIT 20');
      for (const {source_associate_key:key} of pending) {
        const result=await send({action:'retire',sourceAssociateKey:key});
        if (result?.retired!==true) throw new Error('Online login deletion was not confirmed');
        await run('UPDATE retired_online_links SET pending_username=NULL WHERE source_associate_key=?',[key]);
      }
      if (!force && Date.now()-lastCheck<60000) return;
      lastCheck=Date.now();
      const links=await all('SELECT associate_id,source_associate_key FROM cloud_collector_identity ORDER BY associate_id<=?,associate_id LIMIT 20',[cursor]);
      if (!links.length) return;
      const keys=links.map(row=>row.source_associate_key);
      const result=await send({action:'checkRetired',keys});
      if (!Array.isArray(result?.retired)) throw new Error('Invalid online login status');
      for (const row of links) {
        if (result.retired.includes(row.source_associate_key))
          await transaction(()=>retireLocal({get,run},row.associate_id,row.source_associate_key));
      }
      cursor=links[links.length-1].associate_id;
    } finally { running=false; }
  };
}
module.exports={retireLocal,createRetirementSync};
