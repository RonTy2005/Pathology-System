let notify = null;

function setCloudSyncNotifier(callback) {
  notify = typeof callback === 'function' ? callback : null;
}

// Called only after a registration transaction commits. The queue remains
// authoritative; this just starts delivery sooner than the periodic retry.
function notifyCloudSync() {
  if (notify) setImmediate(() => Promise.resolve(notify()).catch(() => {}));
}

module.exports = { setCloudSyncNotifier, notifyCloudSync };
