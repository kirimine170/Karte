CREATE TABLE doc_history (
  doc_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  member_id TEXT NOT NULL,
  actor TEXT,
  change_summary TEXT,
  created_at TEXT NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY (doc_id, version)
);
CREATE INDEX doc_history_by_sha256 ON doc_history(doc_id, sha256);

ALTER TABLE docs ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE docs ADD COLUMN superseded_by TEXT;
CREATE INDEX docs_by_replacement ON docs(superseded_by) WHERE status = 'superseded';
