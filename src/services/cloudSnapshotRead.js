const sqlite3 = require('sqlite3');

// A dedicated read transaction cannot observe another request's uncommitted
// registration or report edits, and doesn't join the app's write transaction.
async function withCloudSnapshotRead(databasePath, work) {
  const db = await new Promise((resolve, reject) => {
    const connection = new sqlite3.Database(databasePath, sqlite3.OPEN_READONLY, (error) => error ? reject(error) : resolve(connection));
  });
  const execute = (sql, params = []) => new Promise((resolve, reject) => db.run(sql, params, (error) => error ? reject(error) : resolve()));
  const reader = {
    get: (sql, params = []) => new Promise((resolve, reject) => db.get(sql, params, (error, row) => error ? reject(error) : resolve(row))),
    all: (sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows))),
  };
  try {
    await execute('PRAGMA busy_timeout = 2000');
    await execute('BEGIN');
    const result = await work(reader);
    await execute('COMMIT');
    return result;
  } catch (error) {
    await execute('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await new Promise((resolve) => db.close(resolve));
  }
}

module.exports = { withCloudSnapshotRead };
