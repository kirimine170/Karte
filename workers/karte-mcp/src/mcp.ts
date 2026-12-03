import { read, search } from "./documents";
import { actorGrant, agentPattern, baseAgent, resolve, type Grant } from "./policy";
import { decode, encode, now, object, sha256, type Env } from "./shared";
import { tools, validateArguments } from "./tools";

import { save, WriteError, type Kind, type WriteArgs } from "./writes";

const currentVersion = "2025-06-18";
const earlierVersion = "2025-03-26";
const maxBytes = 1024 * 1024;

async function authenticate(db: D1Database, authorization: string) {
  // The final character must have zero padding bits for a canonical 32-byte token.
  const parts = /^Bearer ([^. ]+)\.[\w-]{42}[AEIMQUYcgkosw048]$/i.exec(authorization);
  if (!parts || !agentPattern.test(parts[1])) return;
  const token = authorization.slice(8 + parts[1].length);
  if (!/[AEIMQUYcgkosw048]$/.test(token)) return;
  const agent = parts[1];
  const row = await db.prepare("SELECT sha256, revoked_at, member_id FROM agent_tokens WHERE agent = ?").bind(agent)
    .first<{ sha256: string; revoked_at: string | null; member_id: string | null }>();
  if (!row || row.revoked_at !== null) return;
  const secret = Uint8Array.from(atob(token.replace(/-/g, "+").replace(/_/g, "/") + "="), char => char.charCodeAt(0));
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual(a: BufferSource, b: BufferSource): boolean };
  if (subtle.timingSafeEqual(encode(await sha256(secret)), encode(row.sha256))) return { agent, member: row.member_id };
}

function plain(status: number, message: string, headers?: Record<string, string>) {
  return new Response(message + "\n", { status, headers: {
    "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", ...headers,
  } });
}

async function requestText(request: Request) {
  const reader = request.body?.getReader();
  const bytes = new Uint8Array(maxBytes);
  let size = 0;
  if (reader) {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (size + value.length > maxBytes) {
          await reader.cancel();
          throw new Error("body limit");
        }
        bytes.set(value, size);
        size += value.length;
      }
    } finally {
      reader.releaseLock();
    }
  }
  return decode(bytes.subarray(0, size));
}

export async function mcp(request: Request, env: Env): Promise<Response> {
  if (new URL(request.url).pathname !== "/mcp") return plain(404, "404 page not found");
  if (request.headers.has("Origin")) return plain(403, "Origin is not allowed");
  if (request.method !== "POST") return plain(405, "Method not allowed", { Allow: "POST" });
  try {
    const identity = await authenticate(env.DB, request.headers.get("Authorization") ?? "");
    if (!identity) return plain(401, "Unauthorized", { "WWW-Authenticate": "Bearer" });
    const { agent, member } = identity;
    const raw = await env.DB.prepare("SELECT value FROM config WHERE key = 'policy'").first<string>("value");
    const grant = raw ? actorGrant(JSON.parse(raw), agent) : undefined;
    if (!grant) return plain(401, "Unauthorized", { "WWW-Authenticate": "Bearer" });
    const version = request.headers.get("MCP-Protocol-Version");
    if (version && version !== currentVersion && version !== earlierVersion) {
      return plain(400, "Unsupported MCP protocol version");
    }
    const media = request.headers.get("Content-Type") ?? "";
    if (!/^application\/json\s*(?:;\s*[\w!#$%&'*+.^`|~-]+\s*=\s*(?:"(?:[^"\\]|\\.)*"|[\w!#$%&'*+.^`|~-]+)\s*)*;?$/i.test(media)) {
      return plain(415, "Expected application/json");
    }
    let input;
    try {
      input = await requestText(request);
    } catch {
      return plain(400, "Invalid request body");
    }
    return await dispatch(input, env, agent, member, grant);
  } catch {
    return plain(500, "MCP processing failed");
  }
}

async function dispatch(input: string, env: Env, agent: string, member: string | null, grant: Grant) {
  const headers = { "Cache-Control": "no-store" };
  let id: unknown = null;
  const reply = (data: object) => Response.json({ jsonrpc: "2.0", id, ...data }, { headers });
  const error = (code: number, message: string) => reply({ error: { code, message } });
  let req: unknown;
  try {
    req = JSON.parse(input) ?? {};
  } catch {
    return error(-32700, "parse error");
  }
  if (!object(req) || (req.jsonrpc != null && typeof req.jsonrpc !== "string") ||
      (req.method != null && typeof req.method !== "string")) return error(-32700, "parse error");
  id = req.id ?? null;
  if (req.jsonrpc !== "2.0") return error(-32600, "invalid request: jsonrpc must be 2.0");
  if (!Object.hasOwn(req, "id") || req.method === "notifications/initialized") {
    return new Response(null, { status: 202, headers });
  }
  const params = req.params ?? {};
  switch (req.method) {
    case "initialize":
      if (!object(params) || (params.protocolVersion != null && typeof params.protocolVersion !== "string")) {
        return error(-32602, "invalid initialize params");
      }
      return reply({ result: {
        protocolVersion: params.protocolVersion === earlierVersion ? earlierVersion : currentVersion,
        serverInfo: { name: "karte-context", version: "0.1.0" },
        capabilities: { tools: { listChanged: false } },
        instructions: "Search and read authorized Workspace Markdown. Write reports and notes when authorized.",
      } });
    case "ping":
      return reply({ result: {} });
    case "tools/list": {
      const allowed = tools.filter(({ name }) => {
        const capability = name.startsWith("karte_write_") ? "write" : name.slice(6);
        return grant.capabilities?.includes(capability);
      });
      return reply({ result: { tools: allowed } });
    }
    case "tools/call": {
      if (!Object.hasOwn(req, "params") || !object(params) || (params.name != null && typeof params.name !== "string")) {
        return error(-32602, "invalid params");
      }
      const name = params.name ?? "";
      const tool = tools.find(tool => tool.name === name);
      if (!tool) return error(-32602, `unknown tool: ${name}`);
      const invalid = validateArguments(tool.inputSchema, params.arguments);
      if (name === "karte_write_report" || name === "karte_write_note") {
        return reply({ result: await writeCall(env, agent, member, grant, name === "karte_write_report" ? "report" : "note",
          params.arguments, invalid) });
      }
      return reply({ result: await call(env, agent, grant, tool.name === "karte_search" ? "search" : "read",
        params.arguments, invalid) });
    }
    default:
      return error(-32601, `method not found: ${req.method ?? ""}`);
  }
}

type Operation = "search" | "read";

async function call(env: Env, agent: string, grant: Grant, operation: Operation, args: unknown, invalid: string | undefined) {
  let status = "invalid";
  let count = 0;
  let code = invalid ? "invalid_arguments" : null;
  let content = [{ type: "text", text: invalid ? `invalid arguments: ${invalid}` : "processing failed" }];
  if (!invalid && object(args)) {
    try {
      const scope = resolve(grant, operation, args.projects as string[] ?? [], args.tags as string[] ?? [],
        args.sensitivity as string ?? grant.sensitivity_ceiling);
      const payload = operation === "search"
        ? await search(env.DB, scope, args.query as string, args.top_k as number ?? 10, agent)
        : await read(env.DB, scope, args.doc_id as string, agent);
      status = payload.status;
      count = "results" in payload ? payload.results.length : Number(!!payload.document);
      content = [{ type: "text", text: JSON.stringify(payload) }];
    } catch {
      code = "processing_failed";
    }
  }
  try {
    await audit(env.AUDIT, agent, operation, status, count, code);
  } catch {
    return { content: [{ type: "text", text: "processing failed" }], isError: true };
  }
  return code ? { content, isError: true } : { content };
}

async function writeCall(env: Env, agent: string, member: string | null, grant: Grant, kind: Kind, args: unknown, invalid?: string) {
  let path: string | undefined;
  const memberID = invalid ? undefined : (args as WriteArgs).member_id;
  const selfDeclared = memberID === undefined ? null : Number(member === null);
  let payload;
  let failure: WriteError | undefined;
  try {
    if (invalid) throw new WriteError("invalid", "invalid_arguments");
    payload = await save(env, agent, member, grant, kind, args as WriteArgs, value => { path = value; });
  } catch (error) {
    failure = error instanceof WriteError ? error : new WriteError("error", kind + "_failed");
    payload = failure.payload();
  }
  try {
    await audit(env.AUDIT, agent, "write", payload.status, failure ? 0 : 1, failure?.code ?? null,
      path, payload.sha256, memberID, selfDeclared);
  } catch {
    return { content: [{ type: "text", text: "processing failed" }], isError: true };
  }
  const text = invalid === "member_id: required" ? `invalid arguments: ${invalid}` : JSON.stringify(payload);
  return { content: [{ type: "text", text }], ...(failure && { isError: true }) };
}

export async function audit(db: D1Database, agent: string, operation: Operation | "write", status: string, count: number,
  code: string | null, path?: string, hash?: string, memberID?: string, selfDeclared: number | null = null) {
  const [correlation, actorHash] = await Promise.all([sha256(crypto.randomUUID()), sha256(agent)]);
  const event = await sha256([correlation, "tool", actorHash, operation, status, count, code ?? ""].join("\0"));
  const actorID = agent.startsWith("web:") || baseAgent(agent) !== agent ? agent : null;
  const values = [event, correlation, actorID, actorHash, operation, status, count, code, now()];
  if (operation === "write") {
    await db.prepare(`INSERT INTO write_audit_events
      (audit_version, event_id, correlation_sha256, actor_type, actor_id, actor_id_sha256, operation,
       status, result_count, error_code, recorded_at, path, sha256, member_id, self_declared)
      VALUES ('1.0', ?, ?, 'tool', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(...values, path ?? null, hash ?? null, memberID ?? null, selfDeclared).run();
  } else {
    await db.prepare("INSERT INTO audit_events VALUES ('1.0', ?, ?, 'tool', ?, ?, ?, ?, ?, ?, ?)")
      .bind(...values).run();
  }
}
