CREATE TABLE oauth_write_members_new (
  email TEXT PRIMARY KEY NOT NULL,
  member_id TEXT NOT NULL UNIQUE CHECK (
    member_id GLOB 'KT-[0-9][0-9][0-9][0-9]' OR
    member_id GLOB 'KTM-[0-9][0-9][0-9][0-9]' OR
    member_id GLOB 'KTO-[0-9][0-9][0-9][0-9]'
  )
);

INSERT INTO oauth_write_members_new (email, member_id)
SELECT email, member_id FROM oauth_write_members;
DROP TABLE oauth_write_members;
ALTER TABLE oauth_write_members_new RENAME TO oauth_write_members;
