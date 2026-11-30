import { read, search } from "./documents";
import { actorGrant, agentPattern, baseAgent, levels, projectPattern, resolve, type Grant } from "./policy";
import { decode, encode, now, object, sha256, strings, trim, type Env } from "./shared";
import { tools } from "./tools";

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
  const row = await db.prepare("SELECT sha256, revoked_at FROM agent_tokens WHERE agent = ?").bind(agent)
    .first<{ sha256: string; revoked_at: string | null }>();
  if (!row || row.revoked_at !== null) return;
  const secret = Uint8Array.from(atob(token.replace(/-/g, "+").replace(/_/g, "/") + "="), char => char.charCodeAt(0));
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual(a: BufferSource, b: BufferSource): boolean };
  if (subtle.timingSafeEqual(encode(await sha256(secret)), encode(row.sha256))) return agent;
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
    const agent = await authenticate(env.DB, request.headers.get("Authorization") ?? "");
    const raw = agent && await env.DB.prepare("SELECT value FROM config WHERE key = 'policy'").first<string>("value");
    const grant = agent && raw ? actorGrant(JSON.parse(raw), agent) : undefined;
    if (!agent || !grant) return plain(401, "Unauthorized", { "WWW-Authenticate": "Bearer" });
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
    return await dispatch(input, env, agent, grant);
  } catch {
    return plain(500, "MCP processing failed");
  }
}

async function dispatch(input: string, env: Env, agent: string, grant: Grant) {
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
        instructions: "Search and read authorized Workspace Markdown. Tools: karte_search, karte_read.",
      } });
    case "ping":
      return reply({ result: {} });
    case "tools/list":
      return reply({ result: { tools: tools.filter(tool => grant.capabilities?.includes(tool.name.slice(6))) } });
    case "tools/call": {
      if (!Object.hasOwn(req, "params") || !object(params) || (params.name != null && typeof params.name !== "string")) {
        return error(-32602, "invalid params");
      }
      const name = params.name ?? "";
      if (name !== "karte_search" && name !== "karte_read") return error(-32602, `unknown tool: ${name}`);
      return reply({ result: await call(env, agent, grant, name === "karte_search" ? "search" : "read", params.arguments) });
    }
    default:
      return error(-32601, `method not found: ${req.method ?? ""}`);
  }
}

type Operation = "search" | "read";

function invalidArguments(operation: Operation, args: Record<string, unknown>) {
  const allowed = operation === "search" ? ["query", "top_k", "projects", "tags", "sensitivity"] : ["doc_id"];
  if (Object.keys(args).some(key => !allowed.includes(key))) return "invalid_arguments";
  if (operation === "read") {
    if (typeof args.doc_id !== "string" || !trim(args.doc_id)) return "invalid_arguments";
    return [...args.doc_id].length > 256 ? "invalid_read" : null;
  }
  const { query, top_k, projects, tags, sensitivity } = args;
  if (typeof query !== "string" || !trim(query) ||
      (top_k !== undefined && (!Number.isInteger(top_k) || (top_k as number) < 1 || (top_k as number) > 20)) ||
      (projects !== undefined && (!strings(projects) || projects.length === 0)) ||
      (tags !== undefined && (!strings(tags) || tags.length === 0)) ||
      (sensitivity !== undefined && !levels.includes(sensitivity as string))) return "invalid_arguments";
  if ((strings(projects) && (projects.length > 64 || projects.some(project => project !== "*" && !projectPattern.test(project)))) ||
      (strings(tags) && (tags.length > 64 || tags.some(tag => !trim(tag) || [...tag].length > 128)))) return "invalid_scope";
  return [...query].length > 2048 ? "invalid_search" : null;
}

async function call(env: Env, agent: string, grant: Grant, operation: Operation, args: unknown) {
  const invalid = object(args) ? invalidArguments(operation, args) : "invalid_arguments";
  let status = "invalid";
  let count = 0;
  let code = invalid;
  let content = [{ type: "text", text: "processing failed" }];
  if (!invalid && object(args)) {
    try {
      const scope = resolve(grant, operation, args.projects as string[] ?? [], args.tags as string[] ?? [],
        args.sensitivity as string ?? grant.sensitivity_ceiling);
      const payload = operation === "search"
        ? await search(env.DB, scope, args.query as string, args.top_k as number ?? 10)
        : await read(env.DB, scope, args.doc_id as string);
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

async function audit(db: D1Database, agent: string, operation: Operation, status: string, count: number, code: string | null) {
  const [correlation, actorHash] = await Promise.all([sha256(crypto.randomUUID()), sha256(agent)]);
  const event = await sha256([correlation, "tool", actorHash, operation, status, count, code ?? ""].join("\0"));
  await db.prepare("INSERT INTO audit_events VALUES ('1.0', ?, ?, 'tool', ?, ?, ?, ?, ?, ?, ?)")
    .bind(event, correlation, baseAgent(agent) === agent ? null : agent, actorHash, operation, status, count, code, now()).run();
}
