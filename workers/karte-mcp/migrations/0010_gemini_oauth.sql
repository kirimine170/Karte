ALTER TABLE oauth_clients ADD COLUMN gemini_email TEXT;
ALTER TABLE oauth_clients ADD COLUMN gemini_member_id TEXT
  CHECK (gemini_member_id IS NULL OR gemini_member_id GLOB 'KTG-[0-9][0-9][0-9][0-9]');
ALTER TABLE oauth_clients ADD COLUMN client_secret_sha256 TEXT CHECK (
  (gemini_email IS NULL AND gemini_member_id IS NULL AND client_secret_sha256 IS NULL) OR
  (gemini_email IS NOT NULL AND gemini_member_id IS NOT NULL AND client_secret_sha256 IS NOT NULL
    AND length(client_secret_sha256) = 64 AND client_secret_sha256 NOT GLOB '*[^0-9a-f]*')
);
CREATE UNIQUE INDEX oauth_gemini_member ON oauth_clients(gemini_member_id);
