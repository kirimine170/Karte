import { DriveFailure, DriveRelogin } from "../drive/access";
import { missingSettings, userOAuthErrors } from "../drive/user-oauth";
import { now } from "../shared";

type Reason = "relogin" | "drive" | "other";

export function syncReason(error: unknown): Reason {
  if (error instanceof DriveRelogin) return "relogin";
  return error instanceof DriveFailure ? "drive" : "other";
}

const lastSuccess = `coalesce(json_extract(value, '$.lastSuccessAt'),
  CASE WHEN json_extract(value, '$.ok') = 1 THEN json_extract(value, '$.lastSyncAt') END)`;

export async function recordSync(db: D1Database, lease: string, error: string | null, reason: Reason | null) {
  await db.batch([
    db.prepare(`UPDATE sync_state
      SET failures = CASE WHEN ?1 IS NULL THEN 0 ELSE failures + 1 END, last_error = ?1 WHERE lease = ?2`)
      .bind(error, lease),
    db.prepare(`INSERT INTO config (key, value)
      SELECT 'sync_health', json_object('lastSyncAt', ?1, 'ok', json(?2), 'reason', ?3,
        'lastSuccessAt', CASE WHEN ?3 IS NULL THEN ?1 ELSE (
          SELECT ${lastSuccess} FROM config WHERE key = 'sync_health'
        ) END)
      FROM sync_state WHERE lease = ?4
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .bind(now(), JSON.stringify(error === null), reason, lease),
  ]);
}

function publicReason(reason: unknown): Reason | null {
  return reason === "relogin" || reason === "drive" || reason === "other" ? reason : null;
}

export async function syncHealth(db: D1Database) {
  const empty = { lastSyncAt: null, ok: null, reason: null };
  try {
    const row = await db.prepare(`SELECT json_extract(value, '$.lastSyncAt') AS lastSyncAt,
      json_extract(value, '$.ok') AS ok, json_extract(value, '$.reason') AS reason
      FROM config WHERE key = 'sync_health'`).first<{ lastSyncAt: string; ok: number; reason: unknown }>();
    return row ? { lastSyncAt: row.lastSyncAt, ok: row.ok === 1, reason: publicReason(row.reason) } : empty;
  } catch {
    return empty;
  }
}

const staleAfter = 30 * 60 * 1000;
const oldRelogin = new Set([missingSettings, ...Object.values(userOAuthErrors)].map(message => "Sync failed: " + message));

export async function syncNotice(db: D1Database) {
  const state = await db.prepare(`SELECT failures, last_error, ${lastSuccess} AS lastSuccessAt,
    json_extract(value, '$.reason') AS reason
    FROM sync_state LEFT JOIN config ON key = 'sync_health'`)
    .first<{ failures: number; last_error: string | null; lastSuccessAt: string | null; reason: unknown }>();
  if (!state) return;
  if (state.failures > 0 && (state.reason === "relogin" || (state.last_error && oldRelogin.has(state.last_error)))) {
    return { code: "sync_relogin", message: "Google の許可が切れました。運用者に連絡してください。" };
  }
  if (state.failures > 0 || (state.lastSuccessAt && Date.now() - Date.parse(state.lastSuccessAt) >= staleAfter)) {
    return { code: "sync_stale", message: "Drive との同期が止まっています。表示が古いかもしれません。" };
  }
}
