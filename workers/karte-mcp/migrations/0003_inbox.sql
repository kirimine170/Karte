DELETE FROM docs WHERE lower(path) LIKE 'content/inbox/%';
DELETE FROM pending_files WHERE lower(path) LIKE 'content/inbox/%';
DELETE FROM sync_diagnostics WHERE lower(path) LIKE 'content/inbox/%';
DELETE FROM scan_queue WHERE lower(path) = 'content/inbox' OR lower(path) LIKE 'content/inbox/%';
DELETE FROM folders WHERE lower(path) = 'content/inbox' OR lower(path) LIKE 'content/inbox/%';
