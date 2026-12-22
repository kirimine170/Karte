CREATE TABLE csv_files (
  drive_file_id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  sensitivity TEXT NOT NULL CHECK (sensitivity IN ('public', 'internal')),
  body TEXT,
  issue TEXT CHECK (issue IN ('size', 'format')),
  scan_generation INTEGER NOT NULL
);
CREATE INDEX csv_by_path ON csv_files(path);

UPDATE sync_state SET rebuild = 1;
