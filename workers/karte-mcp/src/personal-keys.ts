import { now, sha256, type Env } from "./shared";
import { personalAllowed, random } from "./web/auth";

export const keyLimit = 5;

export async function issueKey(db: D1Database, handle: string, email: string, hosted: boolean, label: string) {
  const key = "kp_" + random();
  // Count and insert in one statement so concurrent requests share the same limit.
  const result = await db.prepare(`INSERT INTO personal_mcp_tokens
    (id, owner_handle, owner_email, hosted, label, token_hash, token_prefix, created_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE (
      SELECT count(*) FROM personal_mcp_tokens WHERE owner_handle = ? AND revoked_at IS NULL
    ) < ?`).bind(crypto.randomUUID(), handle, email.toLowerCase(), Number(hosted), label, await sha256(key), key.slice(0, 10), now(), handle, keyLimit).run();
  if (result.meta.changes) return key;
}

export async function activeKeys(db: D1Database, handle: string) {
  const { results } = await db.prepare(`SELECT id, label, token_prefix, created_at, last_used_at
    FROM personal_mcp_tokens WHERE owner_handle = ? AND revoked_at IS NULL ORDER BY created_at DESC, id`).bind(handle)
    .all<{ id: string; label: string; token_prefix: string; created_at: string; last_used_at: string | null }>();
  return results;
}

export function findKey(db: D1Database, handle: string, id: string) {
  return db.prepare("SELECT label, token_prefix, revoked_at FROM personal_mcp_tokens WHERE owner_handle = ? AND id = ?")
    .bind(handle, id).first<{ label: string; token_prefix: string; revoked_at: string | null }>();
}

export function revokeKey(db: D1Database, handle: string, id: string) {
  return db.prepare("UPDATE personal_mcp_tokens SET revoked_at = ? WHERE owner_handle = ? AND id = ? AND revoked_at IS NULL")
    .bind(now(), handle, id).run();
}

export async function authenticateKey(env: Env, handle: string, authorization: string) {
  const parts = /^(\S+) +(kp_[\w-]{42}[AEIMQUYcgkosw048])$/.exec(authorization);
  if (!parts || parts[1].toLowerCase() !== "bearer") return false;
  // Look up the full key digest. The prefix is only used for display.
  const hash = await sha256(parts[2]);
  const row = await env.DB.prepare(`SELECT t.id, u.email, t.hosted FROM personal_mcp_tokens t
    JOIN personal_users u ON u.handle = t.owner_handle AND u.email = t.owner_email
    WHERE t.token_hash = ? AND t.owner_handle = ? AND t.revoked_at IS NULL`).bind(hash, handle)
    .first<{ id: string; email: string; hosted: number }>();
  if (!row) return false;
  const { email, hosted } = row;
  if (!personalAllowed(env, email, Boolean(hosted))) return false;

  const result = await env.DB.prepare(`UPDATE personal_mcp_tokens SET last_used_at = max(coalesce(last_used_at, ''), ?)
    WHERE id = ? AND token_hash = ? AND owner_handle = ? AND owner_email = ? AND hosted = ? AND revoked_at IS NULL
      AND EXISTS (SELECT 1 FROM personal_users WHERE handle = ? AND email = ?)`)
    .bind(now(), row.id, hash, handle, email, hosted, handle, email).run();
  return result.meta.changes > 0;
}
