CREATE TABLE personal_mcp_tokens (
  id TEXT PRIMARY KEY,
  owner_handle TEXT NOT NULL REFERENCES personal_users(handle) ON DELETE CASCADE,
  owner_email TEXT NOT NULL,
  hosted INTEGER NOT NULL DEFAULT 0 CHECK (hosted IN (0, 1)),
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE INDEX personal_mcp_tokens_by_owner ON personal_mcp_tokens(owner_handle, revoked_at, created_at DESC);
