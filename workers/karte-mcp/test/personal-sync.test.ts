import { expect, test } from "vitest";
import { issueKey, activeKeys, revokeKey } from "../src/personal-keys";
import { personalUpdate, registerHandle } from "../src/personal";
import { db, email, env, request } from "./web-fixtures";

const handle = "sync-reader";
const docs = "/@" + handle + "/api/docs";
const clientID = "10000000-0000-4000-8000-000000000000";
const personal = { ...env, PERSONAL_ALLOWED_EMAILS: email };

async function key() {
  await registerHandle(db.DB, email, handle);
  return (await issueKey(db.DB, handle, email, false, "Desktop"))!;
}

function api(secret: string, method = "GET", path = docs, input?: unknown) {
  return request(path, {
    method, headers: { Authorization: "Bearer " + secret, "Content-Type": "application/json" },
    body: input === undefined ? undefined : JSON.stringify(input),
  }, personal);
}

test("syncs notes using Personal keys and rejects stale writes and deletions", async () => {
  const secret = await key();
  const create = await api(secret, "POST", docs, { doc_id: clientID, title: "  はじめのノート  ", body: "a\r\nb\r\n" });
  expect(create.status).toBe(201);
  expect(create.headers.get("Cache-Control")).toBe("no-store");
  const first = await create.json<{ doc_id: string; updated_at: string }>();
  expect(first.doc_id).toBe(clientID);
  const path = docs + "/" + first.doc_id;
  expect(await (await api(secret)).json()).toEqual({ docs: [{ ...first, title: "はじめのノート" }], next: null });
  expect(await (await api(secret, "GET", path)).json()).toEqual({ ...first, title: "はじめのノート", body: "a\nb\n" });
  expect((await api(secret, "POST", docs, { doc_id: clientID, title: "duplicate", body: "" })).status).toBe(409);

  // Simulate a Web or MCP write before the Desktop push, with the clock behind the stored version.
  const future = "2099-01-01T00:00:00.999Z";
  await db.DB.prepare("UPDATE personal_docs SET updated_at = ? WHERE owner_handle = ?").bind(future, handle).run();
  const web = await personalUpdate(db.DB, handle, first.doc_id, { title: "Web", body: "web edit" });
  expect(web?.updated_at).toBe("2099-01-01T00:00:01.000Z");
  expect((await api(secret, "PUT", path, { ...first, title: "stale", body: "" })).status).toBe(409);
  expect((await api(secret, "DELETE", path, { updated_at: first.updated_at })).status).toBe(409);
  expect(await (await api(secret, "GET", path)).json()).toMatchObject({ title: "Web", body: "web edit" });

  const update = await api(secret, "PUT", path, { ...web, title: "  最新  ", body: "" });
  expect(update.status).toBe(200);
  const saved = await update.json<{ updated_at: string }>();
  expect(saved.updated_at).toBe("2099-01-01T00:00:01.001Z");
  expect((await api(secret, "DELETE", path, saved)).status).toBe(204);
  expect((await api(secret, "GET", path)).status).toBe(404);
  expect(await (await api(secret)).json()).toEqual({ docs: [], next: null });

  const audit = await db.AUDIT.prepare("SELECT operation, status FROM write_audit_events WHERE status IN ('ok', 'conflict')").all();
  expect(audit.results.filter(row => row.status === "ok")).toHaveLength(3);
  expect(audit.results.filter(row => row.status === "conflict")).toHaveLength(3);
});

test("enforces the Personal key owner, allow list, host and revocation", async () => {
  const secret = await key();
  const auth = { Authorization: "Bearer " + secret };
  expect((await api(secret)).status).toBe(200);
  expect((await request(docs)).status).toBe(401);
  expect((await api("kme_" + secret.slice(3))).status).toBe(401);
  expect((await api(secret, "GET", "/@other-user/api/docs")).status).toBe(401);
  expect((await request(docs, { headers: auth }, { ...env, WEB_ALLOWED_DOMAINS: "", PERSONAL_OPEN_SIGNUP: "off" })).status).toBe(401);
  expect((await request(docs, { headers: { ...auth, Host: "other.example.test" } })).status).toBe(404);
  expect((await request("https://other.example.test" + docs, { headers: auth })).status).toBe(404);

  const [issued] = await activeKeys(db.DB, handle);
  expect(issued.last_used_at).toBeTruthy();
  await revokeKey(db.DB, handle, issued.id);
  expect((await api(secret)).status).toBe(401);
});

test("validates input and pages metadata across existing IDs", async () => {
  const secret = await key();
  for (const input of [{ title: " ", body: "" }, { title: "a".repeat(201), body: "" },
    { title: "ok", body: "a".repeat(200001) }, { title: "ok", body: "", doc_id: "../notes" }]) {
    expect((await api(secret, "POST", docs, input)).status).toBe(400);
  }
  expect((await api(secret, "DELETE", docs + "/" + clientID, {})).status).toBe(400);
  expect((await api(secret, "GET", docs + "/%E0")).status).toBe(400);
  expect((await api(secret, "PATCH")).headers.get("Allow")).toBe("GET, POST");

  const stamp = "2026-01-01T00:00:00.000Z";
  await db.DB.batch(Array.from({ length: 201 }, (_, index) => db.DB.prepare(`INSERT INTO personal_docs
    (owner_handle, doc_id, title, body, title_lower, body_lower, created_at, updated_at)
    VALUES (?, ?, 'Title', 'Secret body', 'title', 'secret body', ?3, ?3)`)
    .bind(handle, "prefix-" + String(index).padStart(3, "0"), stamp)));
  const first = await (await api(secret)).json<{ docs: unknown[]; next: string }>();
  expect(first.docs).toHaveLength(200);
  expect(first.next).toBe("prefix-199");
  expect(await (await api(secret, "GET", docs + "?after=" + first.next)).json()).toEqual({
    docs: [{ doc_id: "prefix-200", title: "Title", updated_at: stamp }], next: null,
  });
  expect(await (await api(secret, "GET", docs + "/prefix-200")).json()).toMatchObject({ body: "Secret body" });
});
