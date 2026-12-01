ALTER TABLE agent_tokens ADD COLUMN member_id TEXT;
ALTER TABLE sync_state ADD COLUMN root_id TEXT;

-- Preserve the index when upgrading an existing installation.
UPDATE sync_state SET root_id = (SELECT id FROM folders WHERE path = 'content');
-- Keep the previous cache available until the old Worker is replaced.
CREATE TABLE drive_token (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  access_token TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE write_lease (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  owner TEXT,
  expires_at INTEGER NOT NULL DEFAULT 0
);
INSERT INTO write_lease (id) VALUES (1);

CREATE INDEX docs_by_path ON docs(path);
CREATE INDEX folders_by_path ON folders(path);
