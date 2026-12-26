import { now, sha256, type Env } from "./shared";
import { personalAllowed, random } from "./web/auth";

type EphyLink = { id: string; ephy_email: string; token_prefix: string; created_at: string; last_used_at: string | null };
type EphyAuth = { id: string; handle: string; email: string; hosted: number; hash: string };
const linkFields = "id, ephy_email, token_prefix, created_at, last_used_at";

export function ephyOrigin(value?: string) {
  if (!value || !/^https:\/\/[^/?#@\\\s\p{Cc}]+\/?$/iu.test(value)) return;
  try {
    return new URL(value).origin;
  } catch {
    return;
  }
}

export function ephyAskUrl(origin: string, prompt?: string) {
  const url = new URL("/", origin);
  url.searchParams.set("from", "karte");
  if (prompt) url.searchParams.set("prompt", prompt);
  return url.href;
}

export function activeEphyLink(db: D1Database, handle: string) {
  return db.prepare(`SELECT ${linkFields}
    FROM ephy_links WHERE owner_handle = ? AND revoked_at IS NULL`).bind(handle)
    .first<EphyLink>();
}

export async function issueEphyLink(db: D1Database, handle: string, user: { email: string; hosted: boolean }) {
  const token = "kme_" + random();
  const link = await db.prepare(`INSERT INTO ephy_links
    (id, owner_handle, owner_email, ephy_email, token_hash, token_prefix, created_at, hosted)
    SELECT ?, handle, email, email, ?, ?, ?, ? FROM personal_users WHERE handle = ? AND email = ?
    ON CONFLICT(owner_handle) WHERE revoked_at IS NULL DO NOTHING
    RETURNING ${linkFields}`)
    .bind(crypto.randomUUID(), await sha256(token), token.slice(0, 10), now(), Number(user.hosted), handle, user.email.toLowerCase())
    .first<EphyLink>();
  if (link) return { link, token };
}

export function revokeEphyLink(db: D1Database, handle: string, id: string) {
  return db.prepare("UPDATE ephy_links SET revoked_at = ? WHERE owner_handle = ? AND id = ? AND revoked_at IS NULL")
    .bind(now(), handle, id).run();
}

export function ephyToken(authorization: string) {
  const parts = /^(\S+) +(kme_[\w-]{42}[AEIMQUYcgkosw048])$/.exec(authorization);
  if (parts?.[1].toLowerCase() === "bearer") return parts[2];
}

export async function findEphyAuth(env: Env, handle: string, token: string): Promise<EphyAuth | undefined> {
  const hash = await sha256(token);
  const row = await env.DB.prepare(`SELECT l.id, u.email, l.hosted FROM ephy_links l
    JOIN personal_users u ON u.handle = l.owner_handle AND u.email = l.owner_email
    WHERE l.token_hash = ? AND l.owner_handle = ? AND l.owner_email = l.ephy_email AND l.revoked_at IS NULL`)
    .bind(hash, handle).first<{ id: string; email: string; hosted: number }>();
  if (row && personalAllowed(env, row.email, Boolean(row.hosted))) return { ...row, handle, hash };
}

export async function useEphyLink(db: D1Database, { id, handle, email, hosted, hash }: EphyAuth) {
  // 確認の直後に解除されたトークンも拒否する．
  const result = await db.prepare(`UPDATE ephy_links SET last_used_at = max(coalesce(last_used_at, ''), ?)
    WHERE id = ? AND token_hash = ? AND owner_handle = ? AND owner_email = ? AND ephy_email = ? AND hosted = ? AND revoked_at IS NULL
      AND EXISTS (SELECT 1 FROM personal_users WHERE handle = ? AND email = ?)`)
    .bind(now(), id, hash, handle, email, email, hosted, handle, email).run();
  return result.meta.changes > 0;
}
