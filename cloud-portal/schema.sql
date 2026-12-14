-- Multi-lab portal schema. Existing visit records and indexes are retained.
CREATE TABLE IF NOT EXISTS portal_visits (
  token_hash TEXT PRIMARY KEY,
  lab_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  snapshot_hash TEXT NOT NULL,
  object_key TEXT NOT NULL,
  expires_at INTEGER,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS portal_visits_lab ON portal_visits(lab_id);
CREATE INDEX IF NOT EXISTS portal_visits_expiry ON portal_visits(expires_at);

-- Each installation proves ownership with a randomly generated credential.
-- Store only its digest, never the credential itself.
CREATE TABLE IF NOT EXISTS portal_labs (
  lab_id TEXT PRIMARY KEY,
  credential_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS portal_revocations (
  token_hash TEXT PRIMARY KEY,
  lab_id TEXT NOT NULL,
  revoked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
