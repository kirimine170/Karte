CREATE TABLE personal_users (
  email TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE personal_docs (
  owner_handle TEXT NOT NULL REFERENCES personal_users(handle) ON DELETE CASCADE,
  doc_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  title_lower TEXT NOT NULL,
  body_lower TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_handle, doc_id)
);

CREATE INDEX personal_docs_by_owner_updated ON personal_docs(owner_handle, updated_at DESC, doc_id ASC);
