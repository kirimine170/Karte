CREATE TABLE drive_user_token (
  key TEXT PRIMARY KEY,
  access_token TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
