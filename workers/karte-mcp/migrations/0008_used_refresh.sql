CREATE TABLE oauth_used_refresh (
  hash TEXT PRIMARY KEY NOT NULL,
  grant_id INTEGER NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE
);

CREATE INDEX oauth_used_refresh_grant ON oauth_used_refresh(grant_id);
