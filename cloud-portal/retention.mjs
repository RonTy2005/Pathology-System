// Expiry is measured in elapsed 24-hour days in UTC, independently of the
// time zone of the lab or patient. Missing/invalid dates must never be guessed.
export const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export function retentionDeadline(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time + RETENTION_MS : null;
}

export function hasExpired(value, now = Date.now()) {
  const deadline = retentionDeadline(value);
  return deadline !== null && now >= deadline;
}

// Existing snapshots may predate explicit visit dates; their first known cloud
// update is the conservative fallback until the source sends its billing date.
export function snapshotDeadline(snapshot, fallbackTime) {
  return retentionDeadline(snapshot?.registeredAt) ?? retentionDeadline(fallbackTime);
}
