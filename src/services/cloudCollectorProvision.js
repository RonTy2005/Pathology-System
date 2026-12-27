// Pending requests contain a password hash, never the collector's plaintext
// password. Keep the exact request after a failed response so retry is safe.
function createCloudCollectorProvision({all,run,transport}) {
  let running=false;
  let lastChecked=0;
  async function flush() {
    if (running) return {busy:true,activated:0,conflicts:0};
    running=true;let activated=0,conflicts=0,pendingApproval=0;
    try {
      const rows=await all(`SELECT r.staff_user_id,r.collector_username,r.source_associate_key,r.password_hash,u.full_name,u.username
        FROM collector_online_requests r JOIN users u ON u.id=r.staff_user_id
        JOIN associates a ON a.id=r.associate_id AND a.active=1
        WHERE r.status='pending' AND u.active=1 ORDER BY r.staff_user_id<=?,r.staff_user_id LIMIT 25`,[lastChecked]);
      for (const row of rows) {
        const payload={sourceAssociateKey:row.source_associate_key,username:row.collector_username,
          fullName:row.full_name || row.username,passwordHash:row.password_hash};
        try {
          const result=await transport.provisionCollector(payload);
          lastChecked=row.staff_user_id;
          if (result?.pendingApproval===true && result.activated===false) { pendingApproval++; continue; }
          if (result?.activated!==true) throw new Error('Invalid collector activation response');
          const updated=await run(`UPDATE collector_online_requests SET status='active'
            WHERE staff_user_id=? AND status='pending' AND source_associate_key=? AND collector_username=? AND password_hash=?`,
          [row.staff_user_id,row.source_associate_key,row.collector_username,row.password_hash]);
          activated+=Number(updated.changes||0);
        } catch(error) {
          if (error?.code==='username_conflict' || error?.code==='revision_conflict') {
            await run("UPDATE collector_online_requests SET status='conflict' WHERE staff_user_id=? AND status='pending' AND source_associate_key=?",[row.staff_user_id,row.source_associate_key]);
            conflicts++;continue;
          }
          throw error;
        }
      }
      return {activated,conflicts,pendingApproval};
    } finally {running=false;}
  }
  return {flush};
}
module.exports={createCloudCollectorProvision};
