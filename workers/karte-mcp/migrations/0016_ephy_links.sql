CREATE TABLE ephy_links (
  id TEXT PRIMARY KEY,
  owner_handle TEXT NOT NULL REFERENCES personal_users(handle) ON DELETE CASCADE,
  owner_email TEXT NOT NULL CHECK (owner_email = lower(owner_email)),
  ephy_email TEXT NOT NULL CHECK (ephy_email = owner_email),
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT,
  hosted INTEGER NOT NULL DEFAULT 0 CHECK (hosted IN (0, 1))
);

CREATE INDEX ephy_links_by_owner ON ephy_links(owner_handle, revoked_at);
CREATE UNIQUE INDEX ephy_links_active_owner ON ephy_links(owner_handle) WHERE revoked_at IS NULL;
