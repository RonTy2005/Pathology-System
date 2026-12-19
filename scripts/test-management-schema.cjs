const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3');

test('management schema keeps agent assignments within their lab', async () => {
  const db = new sqlite3.Database(':memory:');
  const exec = sql => new Promise((resolve,reject) => db.exec(sql, error => error ? reject(error) : resolve()));
  try {
    await exec('PRAGMA foreign_keys = ON');
    await exec(fs.readFileSync(path.join(__dirname, '../cloud-portal/management-schema.sql'), 'utf8'));
    await exec("INSERT INTO management_labs(lab_id,display_name) VALUES ('a','A'),('b','B')");
    await exec("INSERT INTO management_accounts(id,username,password_hash,role,lab_id) VALUES (1,'agent','hash','agent','a'),(2,'admin','hash','lab_admin','a')");
    await exec("INSERT INTO management_case_assignments VALUES ('token','a',1)");
    await assert.rejects(exec("INSERT INTO management_case_assignments VALUES ('token','b',1)"));
    await assert.rejects(exec("INSERT INTO management_case_assignments VALUES ('token','a',2)"));
    await exec("INSERT INTO management_collector_links VALUES ('a',1,'associate-key-a',1)");
    await assert.rejects(exec("INSERT INTO management_collector_links VALUES ('b',1,'associate-key-b',1)"));
    await assert.rejects(exec("INSERT INTO management_collector_links VALUES ('a',2,'associate-key-c',1)"));
  } finally { await new Promise(resolve => db.close(resolve)); }
});
