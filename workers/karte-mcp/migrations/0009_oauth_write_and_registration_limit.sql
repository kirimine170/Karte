CREATE TABLE oauth_write_members (
  email TEXT PRIMARY KEY NOT NULL,
  member_id TEXT NOT NULL UNIQUE CHECK (
    member_id GLOB 'KT-[0-9][0-9][0-9][0-9]' OR member_id GLOB 'KTM-[0-9][0-9][0-9][0-9]'
  )
);

ALTER TABLE oauth_grants ADD COLUMN write_member TEXT;

CREATE TABLE oauth_registration_limit (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  window INTEGER NOT NULL,
  registrations INTEGER NOT NULL
);
