CREATE TABLE docs (
  drive_file_id TEXT PRIMARY KEY,
  path TEXT NOT NULL CHECK (path GLOB 'content/*'),
  doc_id TEXT NOT NULL,
  title TEXT NOT NULL,
  project TEXT NOT NULL,
  kind TEXT NOT NULL,
  sensitivity TEXT NOT NULL,
  tags TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  md5 TEXT NOT NULL,
  size INTEGER NOT NULL,
  body TEXT NOT NULL,
  title_lower TEXT NOT NULL,
  tags_lower TEXT NOT NULL,
  policy_tags TEXT NOT NULL,
  project_lower TEXT NOT NULL,
  kind_lower TEXT NOT NULL,
  indexed_at TEXT NOT NULL,
  scan_generation INTEGER NOT NULL
);
CREATE INDEX docs_by_id ON docs(doc_id);

-- Keep the two copies of the body in separate rows for D1's row size limit.
CREATE TABLE search_bodies (
  drive_file_id TEXT PRIMARY KEY REFERENCES docs(drive_file_id) ON DELETE CASCADE,
  body_lower TEXT NOT NULL
);

CREATE TABLE folders (id TEXT PRIMARY KEY, path TEXT NOT NULL);
CREATE TABLE sync_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  page_token TEXT,
  scanning INTEGER NOT NULL DEFAULT 0,
  rebuild INTEGER NOT NULL DEFAULT 1,
  last_scan_at TEXT,
  generation INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0
);
INSERT INTO sync_state (id) VALUES (1);

CREATE TABLE scan_queue (
  seq INTEGER PRIMARY KEY,
  folder_id TEXT NOT NULL UNIQUE,
  path TEXT NOT NULL,
  page_token TEXT
);
CREATE TABLE pending_files (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  path TEXT NOT NULL,
  version TEXT,
  offset INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE file_chunks (
  file_id TEXT NOT NULL REFERENCES pending_files(id) ON DELETE CASCADE,
  offset INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (file_id, offset)
);
CREATE TABLE sync_diagnostics (
  file_id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  code TEXT NOT NULL,
  generation INTEGER NOT NULL
);
CREATE TABLE agent_tokens (
  agent TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT NOT NULL CHECK (json_valid(value)));
INSERT INTO config VALUES ('policy', '{"protocol_version":"1.0","actors":{}}');
CREATE TABLE google_token (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  access_token TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
