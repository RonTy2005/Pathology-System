// One-at-a-time delivery. The payload builder and transport are injected so
// the queue can be tested without contacting Cloudflare or a patient database.
function createCloudSyncPump({ queue, buildSnapshot, sendSnapshot, now = Date.now, onError = () => {} }) {
  let running = false;
  let rerunRequested = false;

  async function flush() {
    if (running) {
      rerunRequested = true;
      return { busy: true, sent: 0, failed: 0 };
    }
    running = true;
    let sent = 0;
    let failed = 0;
    try {
      do {
        rerunRequested = false;
        const changes = await queue.pending(now());
        for (const change of changes) {
          try {
            const snapshot = await buildSnapshot(change.visit_id, change.revision);
            await sendSnapshot(snapshot);
            await queue.acknowledge(change.visit_id, change.revision);
            sent += 1;
          } catch (error) {
            if (error?.expiredOrRevoked) {
              // An expired or revoked link must never be recreated by automatic retry.
              await queue.acknowledge(change.visit_id, change.revision);
              continue;
            }
            failed += 1;
            await queue.retry(change.visit_id, change.revision, change.attempts, now());
            onError(error);
          }
        }
      } while (rerunRequested);
      return { busy: false, sent, failed };
    } finally {
      running = false;
    }
  }

  return { flush };
}

module.exports = { createCloudSyncPump };
