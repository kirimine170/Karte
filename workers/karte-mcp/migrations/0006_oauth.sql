CREATE TABLE oauth_clients (
  client_id TEXT PRIMARY KEY NOT NULL,
  redirect_uris TEXT NOT NULL
);

CREATE TABLE oauth_grants (
  id INTEGER PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  resource TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL,
  code_hash TEXT UNIQUE,
  code_expires INTEGER NOT NULL,
  access_hash TEXT UNIQUE,
  access_expires INTEGER,
  refresh_hash TEXT UNIQUE,
  refresh_expires INTEGER
);

CREATE INDEX oauth_grants_email ON oauth_grants(email);
