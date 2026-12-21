-- Management data is separate from the patient-report snapshot storage. This
-- schema is not applied automatically; production rollout requires migration.
CREATE TABLE IF NOT EXISTS management_labs (
  lab_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  contact_name TEXT,
  contact_phone TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  online_ids_enabled INTEGER NOT NULL DEFAULT 1 CHECK (online_ids_enabled IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS management_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'lab_admin', 'agent', 'associate', 'staff')),
  lab_id TEXT REFERENCES management_labs(lab_id),
  source_user_key TEXT,
  permissions_json TEXT NOT NULL DEFAULT '[]',
  local_role TEXT,
  full_name TEXT,
  access_controls_json TEXT NOT NULL DEFAULT '{}',
  modalities_json TEXT NOT NULL DEFAULT '[]',
  sync_revision INTEGER NOT NULL DEFAULT 1,
  sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending','applied','conflict')),
  sync_hash TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (id, lab_id),
  UNIQUE (lab_id, source_user_key),
  CHECK ((role = 'owner' AND lab_id IS NULL) OR (role <> 'owner' AND lab_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS management_licenses (
  license_id TEXT PRIMARY KEY,
  lab_id TEXT NOT NULL UNIQUE REFERENCES management_labs(lab_id),
  issued_on TEXT NOT NULL,
  expires_on TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'blocked')),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS management_licenses_lab ON management_licenses(lab_id);

-- Catalogue snapshots are scoped to the lab and are never priced by browsers.
CREATE TABLE IF NOT EXISTS management_catalogue_state (
  lab_id TEXT PRIMARY KEY REFERENCES management_labs(lab_id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  snapshot_hash TEXT NOT NULL,
  items_json TEXT NOT NULL,
  collection_fee_paise INTEGER NOT NULL CHECK (collection_fee_paise >= 0),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS management_sessions (
  session_hash TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES management_accounts(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS management_sessions_account ON management_sessions(account_id);
CREATE INDEX IF NOT EXISTS management_sessions_expiry ON management_sessions(expires_at);

CREATE TABLE IF NOT EXISTS management_login_limits (
  key_hash TEXT PRIMARY KEY,
  window_started INTEGER NOT NULL,
  attempts INTEGER NOT NULL
);

-- Only aggregate monitoring data is stored here. Patient report snapshots
-- continue to follow their separate 90-day retention policy.
CREATE TABLE IF NOT EXISTS management_monitoring (
  lab_id TEXT PRIMARY KEY REFERENCES management_labs(lab_id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  source_at TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  patients_today INTEGER NOT NULL CHECK (patients_today >= 0),
  visits_pending INTEGER NOT NULL CHECK (visits_pending >= 0),
  visits_reported INTEGER NOT NULL CHECK (visits_reported >= 0)
);

-- Values are stored as integer paise; records are never treated as proof of a
-- bank transfer without the owner's manual confirmation.
CREATE TABLE IF NOT EXISTS management_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lab_id TEXT NOT NULL REFERENCES management_labs(lab_id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  paid_on TEXT NOT NULL,
  method TEXT NOT NULL,
  reference TEXT,
  note TEXT,
  recorded_by INTEGER NOT NULL REFERENCES management_accounts(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS management_payments_lab ON management_payments(lab_id, paid_on);

-- A collector login is explicitly linked to its own associate record in the
-- same lab. Names and usernames are not used to infer the link.
CREATE TABLE IF NOT EXISTS management_collector_links (
  lab_id TEXT NOT NULL REFERENCES management_labs(lab_id),
  account_id INTEGER NOT NULL,
  source_associate_key TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  PRIMARY KEY (lab_id, account_id),
  UNIQUE (lab_id, source_associate_key),
  FOREIGN KEY (account_id, lab_id) REFERENCES management_accounts(id, lab_id)
);

-- Online bills retain the exact prices charged and expire 90 days after the
-- bill was created. A unique request id makes retries safe across disconnects.
CREATE TABLE IF NOT EXISTS management_collector_bookings (
  booking_id TEXT PRIMARY KEY,
  lab_id TEXT NOT NULL REFERENCES management_labs(lab_id),
  collector_account_id INTEGER NOT NULL,
  request_hash TEXT NOT NULL,
  bill_no TEXT NOT NULL UNIQUE,
  data_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending','applied')),
  FOREIGN KEY (collector_account_id, lab_id) REFERENCES management_accounts(id, lab_id)
);
CREATE INDEX IF NOT EXISTS management_collector_bookings_owner ON management_collector_bookings(lab_id, collector_account_id, created_at);
CREATE INDEX IF NOT EXISTS management_collector_bookings_expiry ON management_collector_bookings(expires_at);
CREATE TRIGGER IF NOT EXISTS management_collector_link_role
BEFORE INSERT ON management_collector_links
WHEN NOT EXISTS (SELECT 1 FROM management_accounts WHERE id = NEW.account_id AND lab_id = NEW.lab_id AND role IN ('agent','associate') AND active = 1)
BEGIN SELECT RAISE(ABORT, 'Collector or associate must be active in the same lab'); END;

-- Idempotency receipts are scoped to the installation and contain no password.
CREATE TABLE IF NOT EXISTS management_collector_provisions (
  lab_id TEXT NOT NULL REFERENCES management_labs(lab_id),
  source_associate_key TEXT NOT NULL,
  account_id INTEGER NOT NULL,
  request_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (lab_id, source_associate_key),
  FOREIGN KEY (account_id, lab_id) REFERENCES management_accounts(id, lab_id)
);

CREATE TABLE IF NOT EXISTS management_case_assignments (
  token_hash TEXT NOT NULL,
  lab_id TEXT NOT NULL REFERENCES management_labs(lab_id),
  agent_id INTEGER NOT NULL,
  PRIMARY KEY (token_hash, lab_id, agent_id),
  FOREIGN KEY (agent_id, lab_id) REFERENCES management_accounts(id, lab_id)
);
CREATE INDEX IF NOT EXISTS management_assignments_agent ON management_case_assignments(lab_id, agent_id);
CREATE TRIGGER IF NOT EXISTS management_assignments_agent_role
BEFORE INSERT ON management_case_assignments
WHEN NOT EXISTS (SELECT 1 FROM management_accounts WHERE id = NEW.agent_id AND lab_id = NEW.lab_id AND role IN ('agent','associate') AND active = 1)
BEGIN SELECT RAISE(ABORT, 'Assignment requires an active collector or associate in the same lab'); END;

-- A collection request is created before any bill. The request ID stays
-- stable across retries and uniquely links a later bill to the same patient.
CREATE TABLE IF NOT EXISTS management_collection_requests (
  request_id TEXT PRIMARY KEY,
  lab_id TEXT NOT NULL REFERENCES management_labs(lab_id),
  assignee_id INTEGER NOT NULL,
  patient_json TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned','accepted','billed')),
  bill_booking_id TEXT UNIQUE,
  local_patient_code TEXT,
  local_sync_status TEXT NOT NULL DEFAULT 'pending' CHECK (local_sync_status IN ('pending','applied')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (assignee_id, lab_id) REFERENCES management_accounts(id, lab_id)
);
CREATE INDEX IF NOT EXISTS management_collection_requests_assignee ON management_collection_requests(lab_id,assignee_id,created_at);
CREATE INDEX IF NOT EXISTS management_collection_requests_sync ON management_collection_requests(lab_id,local_sync_status,created_at);
CREATE INDEX IF NOT EXISTS management_collection_requests_expiry ON management_collection_requests(expires_at);

CREATE TABLE IF NOT EXISTS management_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id INTEGER NOT NULL REFERENCES management_accounts(id),
  lab_id TEXT,
  action TEXT NOT NULL,
  target_id TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS management_sync_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lab_id TEXT NOT NULL REFERENCES management_labs(lab_id),
  source_user_key TEXT NOT NULL,
  revision INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
