-- Run once immediately before replacing the 90-day Worker. Replaying the
-- migration must never subtract the difference from an already migrated row.
CREATE TABLE IF NOT EXISTS portal_policy_migrations (
  name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER IF NOT EXISTS portal_apply_30_days
AFTER INSERT ON portal_policy_migrations WHEN NEW.name='retention-30-days'
BEGIN
  UPDATE portal_visits SET expires_at=expires_at-60*86400000 WHERE expires_at IS NOT NULL;
  UPDATE management_collector_bookings SET expires_at=min(expires_at,created_at+30*86400000);
  UPDATE management_collection_requests SET expires_at=min(expires_at,created_at+30*86400000);
END;
INSERT OR IGNORE INTO portal_policy_migrations(name) VALUES ('retention-30-days');
DROP TRIGGER IF EXISTS portal_apply_30_days;
