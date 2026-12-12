-- Pilot schema. Apply only to a separate test database until the complete
-- client synchronization and deployment have been reviewed and tested.
CREATE TABLE IF NOT EXISTS portal_visits (
  token_hash TEXT PRIMARY KEY,
  lab_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  snapshot_hash TEXT NOT NULL,
  object_key TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS portal_visits_lab ON portal_visits(lab_id);
