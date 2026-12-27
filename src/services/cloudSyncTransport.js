// Secrets are supplied by the caller and must never be embedded in installers.
// Electron 22 (Windows 7) uses Node 16, which has no built-in fetch.
function nodeFetch(url, options) {
  const client = require(new URL(url).protocol === 'https:' ? 'https' : 'http');
  return new Promise((resolve, reject) => {
    const request = client.request(url, { method: options.method, headers: options.headers, signal: options.signal }, (response) => {
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > 65536) response.destroy(new Error('Cloud response is too large'));
        else chunks.push(chunk);
      });
      response.once('end', () => resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode,
        json: async () => JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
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

  async function send(method, body, target = url, returnJson = false) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(target.toString(), {
        method,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${credential}` },
        body: method === 'GET' ? undefined : JSON.stringify(body),
        signal: controller.signal,
        redirect: 'error',
      });
      // Never acknowledge a snapshot when the server is unavailable or rejects it.
      if (!response.ok) {
        const error = new Error(`Cloud sync failed with HTTP ${response.status}`);
        error.status = response.status;
        if (response.status === 410) error.expiredOrRevoked = true;
        if (response.status === 409 && typeof response.json === 'function') {
          try {
            const body = await response.json();
            if (Number.isSafeInteger(body?.currentRevision) && body.currentRevision > 0 && body.currentRevision < Number.MAX_SAFE_INTEGER) error.remoteRevision = body.currentRevision;
            if (['username_conflict','revision_conflict'].includes(body?.code)) error.code = body.code;
          } catch { /* A malformed error response is retried normally. */ }
        }
        throw error;
      }
      if (returnJson) {
        if (typeof response.json !== 'function') throw new Error('Invalid cloud response');
        return response.json();
      }
    } finally {
      clearTimeout(timeout);
    }
  }
  async function sendSnapshot(snapshot) {
    let payload = snapshot;
    if (Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > 12 * 1024 * 1024 && Array.isArray(snapshot.reports)) {
      const match = url.pathname.match(/^\/internal\/sync\/([a-z0-9][a-z0-9_-]{0,63})$/);
      if (!match) throw new Error('Cloud file upload endpoint is unavailable');
      const filesUrl = new URL(`/internal/files/${match[1]}`, url.origin);
      const reports = [];
      for (const report of snapshot.reports) {
        if (typeof report.contentBase64 !== 'string') { reports.push(report); continue; }
        const contentHash = require('crypto').createHash('sha256').update(report.contentBase64).digest('hex');
        await send('POST', { token: snapshot.token, contentType: report.contentType, contentBase64: report.contentBase64, contentHash }, filesUrl);
        const { contentBase64: _content, ...metadata } = report;
        reports.push({ ...metadata, contentHash });
      }
      payload = { ...snapshot, reports };
    }
    return send('POST', payload);
  }
  return { sendSnapshot, putSnapshot: (snapshot) => send('PUT', snapshot), checkIdentity: (identity) => send('POST', identity, url, true),
    linkCollector: (collector) => send('POST', collector, url, true),
    provisionCollector: (collector) => send('POST', collector, url, true),
    pushStaff: (account) => send('POST', account, url, true),
    revokeStaff: (identity) => send('POST', identity, url, true),
    receiveBooking: () => send('GET', undefined, url, true), acknowledgeBooking: (receipt) => send('POST', receipt),
    receiveCollectionRequest: () => send('GET', undefined, url, true), pushCollectionRequest: (item) => send('PUT', item, url, true),
    acknowledgeCollectionRequest: (receipt) => send('POST', receipt, url, true), readCollectionAssignees: () => send('GET', undefined, url, true),
    receiveStaff: () => send('GET', undefined, url, true), acknowledgeStaff: (receipt) => send('POST', receipt),
    submitTransfer: (request) => send('POST', request, new URL(url.pathname + '/registration-payment',url), true),
    checkLicense: (request) => send('POST', request, url, true),
    enroll: (readLink = false, details = {}) => send('PUT', details, url, readLink),
    revoke: (token) => send('POST', { token }) };
}

module.exports = { createCloudSyncTransport };
