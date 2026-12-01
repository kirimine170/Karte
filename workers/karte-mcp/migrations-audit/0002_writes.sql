-- M1 can keep inserting read events while the new Worker is being deployed.
CREATE TABLE write_audit_events (
  audit_version TEXT NOT NULL,
  event_id TEXT PRIMARY KEY,
  correlation_sha256 TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  actor_id_sha256 TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation = 'write'),
  status TEXT NOT NULL,
  result_count INTEGER NOT NULL,
  error_code TEXT,
  recorded_at TEXT NOT NULL,
  path TEXT,
  sha256 TEXT
);
