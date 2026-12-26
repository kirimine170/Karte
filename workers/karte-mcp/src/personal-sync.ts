import { audit } from "./mcp";
import {
  bodyLimit, personalDelete, personalInsert, personalNote, personalReadVersion, personalUpdate, titleLimit,
  type PersonalVersion,
} from "./personal";
import { authenticateKey } from "./personal-keys";
import { jsonMedia } from "./rpc";
import { object, requestText, type Env } from "./shared";

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const pageSize = 200;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const version = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

function failure(status: number, error: string) {
  return { status, error, count: 0, value: { error } };
}

function success(value: unknown, count = 1, status = 200) {
  return { status, error: null, count, value };
}

async function syncRequest(request: Request, db: D1Database, handle: string, id: string | undefined, after: string) {
  if (request.method === "GET") {
    if (id !== undefined) {
      const doc = await personalReadVersion(db, handle, id);
      return doc ? success(doc) : failure(404, "not_found");
    }
    const { results } = await db.prepare(`SELECT doc_id, title, updated_at FROM personal_docs
      WHERE owner_handle = ? AND doc_id > ? ORDER BY doc_id LIMIT ?`).bind(handle, after, pageSize + 1)
      .all<PersonalVersion & { title: string }>();
    const more = results.length > pageSize;
    const docs = results.slice(0, pageSize);
    return success({ docs, next: more ? docs.at(-1)!.doc_id : null }, docs.length);
  }

  if (!jsonMedia(request)) return failure(415, "expected_json");
  let input: unknown;
  try {
    input = JSON.parse(await requestText(request, 6 * (titleLimit + bodyLimit) + 4096));
  } catch {
    return failure(400, "invalid_input");
  }
  if (!object(input)) return failure(400, "invalid_input");

  if (id === undefined) {
    const note = personalNote(input);
    if (!note) return failure(400, "invalid_input");
    // Clients can keep the same UUID when retrying a request whose result was lost.
    const docId = input.doc_id === undefined ? crypto.randomUUID() : input.doc_id;
    if (typeof docId !== "string" || !uuid.test(docId)) return failure(400, "invalid_id");
    const created = await personalInsert(db, handle, docId, note);
    return created ? success(created, 1, 201) : failure(409, "conflict");
  }

  const expected = input.updated_at;
  if (typeof expected !== "string" || !version.test(expected)) return failure(400, "invalid_version");
  if (request.method === "DELETE") {
    if (await personalDelete(db, handle, id, expected)) return success(null, 1, 204);
  } else {
    const note = personalNote(input);
    if (!note) return failure(400, "invalid_input");
    const updated = await personalUpdate(db, handle, id, note, expected);
    if (updated) return success(updated);
  }
  return await personalReadVersion(db, handle, id) ? failure(409, "conflict") : failure(404, "not_found");
}

export async function personalSync(request: Request, env: Env, handle: string, encodedId: string | undefined, after: string) {
  try {
    if (!await authenticateKey(env, handle, request.headers.get("Authorization") ?? "")) {
      return Response.json({ error: "unauthorized" }, { status: 401, headers: { ...headers, "WWW-Authenticate": "Bearer" } });
    }
    const allowed = encodedId === undefined ? ["GET", "POST"] : ["GET", "PUT", "DELETE"];
    if (!allowed.includes(request.method)) {
      return new Response(null, { status: 405, headers: { ...headers, Allow: allowed.join(", ") } });
    }
    let id: string | undefined;
    try {
      id = encodedId === undefined ? undefined : decodeURIComponent(encodedId);
    } catch {
      return Response.json({ error: "invalid_id" }, { status: 400, headers });
    }
    const result = await syncRequest(request, env.DB, handle, id, after);
    const operation = request.method === "GET" ? (id === undefined ? "search" : "read") : "write";
    try {
      await audit(env.AUDIT, "personal:" + handle, operation, result.error ?? "ok", result.count, result.error);
    } catch {
      console.error("Could not record personal sync audit event");
    }
    return result.status === 204 ? new Response(null, { status: 204, headers })
      : Response.json(result.value, { status: result.status, headers });
  } catch {
    return Response.json({ error: "processing_failed" }, { status: 500, headers });
  }
}
