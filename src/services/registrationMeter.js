const { randomBytes } = require('node:crypto');

// A new counter on boot isolates restored backups. Replaying a previous
// counter can only advance that counter's high-water mark on the server.
async function createRegistrationMeter({run,get}, enabled) {
  const key=randomBytes(16).toString('hex');
  if (!await get("SELECT 1 FROM pragma_table_info('installation_license') WHERE name='meter_key'")) {
    await run('ALTER TABLE installation_license ADD COLUMN meter_key TEXT');
  }
  await run(`CREATE TABLE IF NOT EXISTS registration_usage (
    counter TEXT NOT NULL, month TEXT NOT NULL, registrations INTEGER NOT NULL,
    uploaded INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(counter,month))`);
  // Count a committed visit exactly once. Online bills are metered in the
  // portal. A visit's editable billing date has no effect on this ledger.
  const previous=await get("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='meter_registered_visit'");
  if (previous && !previous.sql.includes('OB-%')) await run('DROP TRIGGER IF EXISTS meter_registered_visit');
  await run(`CREATE TRIGGER IF NOT EXISTS meter_registered_visit AFTER INSERT ON visits
    WHEN NEW.bill_no NOT LIKE 'ONLINE-%' AND NEW.bill_no NOT LIKE 'OB-%' AND (SELECT meter_key FROM installation_license WHERE id=1) IS NOT NULL
    BEGIN
      INSERT INTO registration_usage(counter,month,registrations)
        VALUES ((SELECT meter_key FROM installation_license WHERE id=1),strftime('%Y-%m','now','+330 minutes'),1)
        ON CONFLICT(counter,month) DO UPDATE SET registrations=registrations+1;
    END`);
  await run('UPDATE installation_license SET meter_key=? WHERE id=1',[enabled?key:null]);
  await run('DELETE FROM registration_usage WHERE registrations=uploaded');
  async function pending() {
    const row=await get(`SELECT json_group_array(json_object('counter',counter,'month',month,'count',registrations)) AS usage
      FROM (SELECT counter,month,registrations FROM registration_usage WHERE registrations>uploaded ORDER BY month,rowid LIMIT 64)`);
    return JSON.parse(row.usage);
  }
  async function acknowledge(items) {
    if(!items.length)return;
    await run(`WITH sent AS (SELECT json_extract(value,'$.counter') AS counter,
      json_extract(value,'$.month') AS month,json_extract(value,'$.count') AS total FROM json_each(?))
      UPDATE registration_usage SET uploaded=(SELECT total FROM sent WHERE sent.counter=registration_usage.counter AND sent.month=registration_usage.month)
      WHERE (counter,month) IN (SELECT counter,month FROM sent)`,[JSON.stringify(items)]);
  }
  return {key,pending,acknowledge};
}

module.exports={createRegistrationMeter};
