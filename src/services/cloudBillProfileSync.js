const {createHash}=require('node:crypto');

// Write only when the lab's own bill details change. The R2 endpoint is
// idempotent, so a retry after a lost acknowledgement is safe.
function createCloudBillProfileSync({run,get,readProfile,sendProfile}) {
  let tail=Promise.resolve();
  async function initialize() {
    await run('CREATE TABLE IF NOT EXISTS cloud_bill_profile_state (id INTEGER PRIMARY KEY CHECK(id=1), sent_hash TEXT, sent_online_ids_enabled INTEGER)');
    const column=await get("SELECT name FROM pragma_table_info('cloud_bill_profile_state') WHERE name='sent_online_ids_enabled'");
    if (!column) await run('ALTER TABLE cloud_bill_profile_state ADD COLUMN sent_online_ids_enabled INTEGER');
    await run('INSERT OR IGNORE INTO cloud_bill_profile_state(id) VALUES (1)');
  }
  async function performFlush() {
      const profile=await readProfile();
      if (!profile) return {configured:false};
      const hash=createHash('sha256').update(JSON.stringify(profile)).digest('hex');
      const state=await get('SELECT sent_hash FROM cloud_bill_profile_state WHERE id=1');
      if (state?.sent_hash===hash) return {unchanged:true,onlineIdsEnabled:profile.onlineIdsEnabled};
      await sendProfile(profile);
      await run('UPDATE cloud_bill_profile_state SET sent_hash=?, sent_online_ids_enabled=? WHERE id=1',[hash,profile.onlineIdsEnabled == null ? null : (profile.onlineIdsEnabled ? 1 : 0)]);
      return {sent:true,onlineIdsEnabled:profile.onlineIdsEnabled};
  }
  function flush() { const next=tail.catch(()=>{}).then(performFlush);tail=next;return next; }
  return {initialize,flush};
}
module.exports={createCloudBillProfileSync};
