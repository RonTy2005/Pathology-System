const { createHash } = require('node:crypto');

// A single durable outbox keeps retries identical and sends newer catalogue
// data only after an earlier snapshot is acknowledged. Configuration must be
// supplied by the lab; a missing collection fee never becomes an assumed zero.
function createCloudCatalogueSync({ run, get, readCatalogue, sendSnapshot }) {
  let running = false;
  async function initialize() {
    await run(`CREATE TABLE IF NOT EXISTS cloud_catalogue_outbox (
      id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL DEFAULT 0,
      payload TEXT, sent_hash TEXT
    )`);
    await run('INSERT OR IGNORE INTO cloud_catalogue_outbox (id, revision) VALUES (1, 0)');
  }
  async function flush() {
    if (running) return { busy: true };
    running = true;
    try {
      let row = await get('SELECT revision, payload, sent_hash FROM cloud_catalogue_outbox WHERE id = 1');
      if (!row) throw new Error('Catalogue outbox is not initialized');
      if (!row.payload) {
        const current = await readCatalogue();
        if (!current || !Number.isSafeInteger(current.collectionFeePaise) || current.collectionFeePaise < 0) return { configured: false };
        if (!Array.isArray(current.items)) throw new Error('Invalid lab catalogue');
        const items = current.items.map(item => ({ testKey: item.testKey, name: item.name, ...(item.code !== undefined ? {code:item.code} : {}), pricePaise: item.pricePaise }))
          .sort((a, b) => String(a.testKey).localeCompare(String(b.testKey), 'en'));
        const contents = { collectionFeePaise: current.collectionFeePaise, items };
        const hash = createHash('sha256').update(JSON.stringify(contents)).digest('hex');
        if (row.sent_hash === hash) return { unchanged: true };
        const payload = JSON.stringify({ revision: row.revision + 1, ...contents });
        await run('UPDATE cloud_catalogue_outbox SET revision = ?, payload = ? WHERE id = 1 AND revision = ? AND payload IS NULL', [row.revision + 1, payload, row.revision]);
        row = await get('SELECT revision, payload, sent_hash FROM cloud_catalogue_outbox WHERE id = 1');
      }
      if (!row?.payload) return { unchanged: true };
      const payload = JSON.parse(row.payload);
      await sendSnapshot(payload);
      const hash = createHash('sha256').update(JSON.stringify({ collectionFeePaise: payload.collectionFeePaise, items: payload.items })).digest('hex');
      await run('UPDATE cloud_catalogue_outbox SET payload = NULL, sent_hash = ? WHERE id = 1 AND revision = ? AND payload = ?', [hash, row.revision, row.payload]);
      return { sent: true, revision: row.revision };
    } finally { running = false; }
  }
  return { initialize, flush };
}
module.exports = { createCloudCatalogueSync };
