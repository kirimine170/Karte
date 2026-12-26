import { now } from "./shared";

const reserved = new Set(`admin api app assets auth beta billing blog cdn config connect contact dashboard dev doc docs
drive edit explore files guide health healthz help home index internal invite karte legal login logout mail mcp me members
new oauth onboarding org orgs personal pricing privacy profile public register root search settings setup shared shopping
signin signup static status support system team teams terms user users web well-known workspace www`.split(/\s+/));

export function validateHandle(input: string) {
  const trimmed = input.trim();
  const handle = trimmed.toLowerCase();
  if (handle.length < 3 || handle.length > handleLimit) return { error: "ID は3〜32文字で入力してください．" };
  if (!/^[A-Za-z0-9-]+$/.test(trimmed)) return { error: "ID には半角の英字，数字，ハイフンが使えます．" };
  if (handle.startsWith("-") || handle.endsWith("-") || handle.includes("--")) {
    return { error: "ハイフンは先頭や末尾に置いたり，続けたりできません．" };
  }
  if (reserved.has(handle)) return { error: "この ID は予約されています．別の ID を選んでください．" };
  return { handle };
}

export async function personalHandle(db: D1Database, email: string) {
  const row = await db.prepare("SELECT handle FROM personal_users WHERE email = ?").bind(email.toLowerCase())
    .first<{ handle: string }>();
  return row?.handle;
}

export async function registerHandle(db: D1Database, email: string, handle: string) {
  const date = now();
  await db.prepare(`INSERT INTO personal_users (email, handle, created_at, updated_at)
    VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`).bind(email.toLowerCase(), handle, date, date).run();
  // A simultaneous request for this email may already have registered an ID.
  return personalHandle(db, email);
}

export function personalPath(handle?: string) {
  return handle ? "/@" + handle : "/onboarding";
}

export const handleLimit = 32;
export const queryLimit = 500;
export const titleLimit = 200;
export const bodyLimit = 200000;

export type PersonalNote = { title: string; body: string };

export async function personalList(db: D1Database, handle: string, query: string) {
  const { results } = await db.prepare(`SELECT doc_id, title, updated_at FROM personal_docs WHERE owner_handle = ?1
    AND (?2 = '' OR instr(title_lower, ?2) > 0 OR instr(body_lower, ?2) > 0 OR instr(lower(doc_id), ?2) > 0)
    ORDER BY updated_at DESC, doc_id ASC`).bind(handle, query.toLowerCase())
    .all<{ doc_id: string; title: string; updated_at: string }>();
  return results;
}

export function personalRead(db: D1Database, handle: string, id: string) {
  return db.prepare("SELECT title, body FROM personal_docs WHERE owner_handle = ? AND doc_id = ?")
    .bind(handle, id).first<PersonalNote>();
}

export async function personalCreate(db: D1Database, handle: string, { title, body }: PersonalNote, prefix?: string) {
  const uuid = crypto.randomUUID();
  const id = prefix ? `${prefix}-${uuid}` : uuid;
  const date = now();
  await db.prepare(`INSERT INTO personal_docs
    (owner_handle, doc_id, title, body, title_lower, body_lower, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(handle, id, title, body, title.toLowerCase(), body.toLowerCase(), date, date).run();
  return id;
}

export async function personalUpdate(db: D1Database, handle: string, id: string, { title, body }: PersonalNote) {
  const result = await db.prepare(`UPDATE personal_docs SET title = ?, body = ?, title_lower = ?, body_lower = ?, updated_at = ?
    WHERE owner_handle = ? AND doc_id = ?`).bind(title, body, title.toLowerCase(), body.toLowerCase(), now(), handle, id).run();
  return result.meta.changes > 0;
}

export async function personalDelete(db: D1Database, handle: string, id: string) {
  const result = await db.prepare("DELETE FROM personal_docs WHERE owner_handle = ? AND doc_id = ?").bind(handle, id).run();
  return result.meta.changes > 0;
}
