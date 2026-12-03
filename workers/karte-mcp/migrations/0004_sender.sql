ALTER TABLE docs ADD COLUMN sender_id TEXT;
UPDATE sync_state SET rebuild = 1;
