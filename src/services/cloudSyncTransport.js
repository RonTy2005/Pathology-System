// Transport is opt-in and deliberately not connected to app startup yet.
// Secrets are supplied by the caller and must never be embedded in installers.
// Electron 22 (Windows 7) uses Node 16, which has no built-in fetch.
function nodeFetch(url, options) {
  const client = require(new URL(url).protocol === 'https:' ? 'https' : 'http');
  return new Promise((resolve, reject) => {
    const request = client.request(url, { method: options.method, headers: options.headers, signal: options.signal }, (response) => {
      response.resume();
      response.once('end', () => resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode }));
      response.once('error', reject);
    });
    request.once('error', reject);
    request.end(options.body);
  });
}

function createCloudSyncTransport({ endpoint, credential, fetchImpl = globalThis.fetch || nodeFetch, timeoutMs = 30000, allowLocalHttp = false }) {
  const url = new URL(endpoint);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(allowLocalHttp && local && url.protocol === 'http:')) {
    throw new Error('Cloud sync requires an HTTPS endpoint');
  }
  if (url.username || url.password || url.search || url.hash) throw new Error('Invalid cloud sync endpoint');
  if (typeof credential !== 'string' || credential.length < 32) throw new Error('A unique cloud sync credential is required');
  if (typeof fetchImpl !== 'function') throw new Error('Cloud sync transport is unavailable');

  async function sendSnapshot(snapshot) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url.toString(), {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${credential}` },
        body: JSON.stringify(snapshot),
        signal: controller.signal,
        redirect: 'error',
      });
      // Never acknowledge a snapshot when the server is unavailable or rejects it.
      if (!response.ok) throw new Error(`Cloud sync failed with HTTP ${response.status}`);
    } finally {
      clearTimeout(timeout);
    }
  }
  return { sendSnapshot };
}

module.exports = { createCloudSyncTransport };
