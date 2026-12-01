ALTER TABLE write_audit_events ADD COLUMN member_id TEXT;
ALTER TABLE write_audit_events ADD COLUMN self_declared INTEGER CHECK (self_declared IN (0, 1));
