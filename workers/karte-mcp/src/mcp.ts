import { syncNotice } from "./sync/health";
import { read, search } from "./documents";
import { edit, type EditArgs } from "./edit";
import { history } from "./history";
import { bearerChallenge, oauthConfig, oauthIdentity } from "./oauth";
import { actorGrant, agentPattern, baseAgent, resolve, type Grant } from "./policy";
import { geminiMemberPattern } from "./policy-schema.mjs";
import { callPostPreview, postPreviewPath, postPreviewToolName, uploadPostPreview } from "./post-preview";
import { encode, now, object, requestText, sha256, type Env } from "./shared";
import { editToolName, historyToolName, supersedeToolName, tools, validateArguments, writeRules } from "./tools";
import { supersede, type SupersedeArgs } from "./supersede";
import { save, WriteError, type Kind, type WriteArgs } from "./writes";

const currentVersion = "2025-11-25";
const supportedVersions = new Set([currentVersion, "2025-06-18", "2025-03-26"]);
const browserOrigins = new Set(["https://chatgpt.com", "https://muse.ai", "https://agent.meta.ai", "https://gemini.google.com"]);

const oauthGrant: Grant = { sensitivity_ceiling: "confidential", projects: ["*"], capabilities: ["search", "read"] };
const oauthWriteGrant: Grant = { ...oauthGrant, capabilities: ["search", "read", "write"] };

async function authenticate(db: D1Database, authorization: string) {
  // The final character must have zero padding bits for a canonical 32-byte token.
  const parts = /^Bearer ([^. ]+)\.[\w-]{42}[AEIMQUYcgkosw048]$/i.exec(authorization);
  if (!parts || !agentPattern.test(parts[1])) return;
  const token = authorization.slice(8 + parts[1].length);
  if (!/[AEIMQUYcgkosw048]$/.test(token)) return;
  const agent = parts[1];
  const row = await db.prepare("SELECT sha256, revoked_at, member_id FROM agent_tokens WHERE agent = ?").bind(agent)
    .first<{ sha256: string; revoked_at: string | null; member_id: string | null }>();
  if (!row || row.revoked_at !== null ||
      (agent.startsWith("agent:gemini:") && !geminiMemberPattern.test(row.member_id ?? ""))) return;
  const secret = Uint8Array.from(atob(token.replace(/-/g, "+").replace(/_/g, "/") + "="), char => char.charCodeAt(0));
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual(a: BufferSource, b: BufferSource): boolean };
  if (subtle.timingSafeEqual(encode(await sha256(secret)), encode(row.sha256))) return { agent, member: row.member_id };
}

function plain(status: number, message: string | null, headers?: Record<string, string>) {
  return new Response(message === null ? null : message + "\n", { status, headers: {
    "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", ...headers,
  } });
}

export async function mcp(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const upload = url.pathname === postPreviewPath;
  if (url.pathname !== "/mcp" && !upload) return plain(404, "404 page not found");
  const origin = request.headers.get("Origin");
  if (origin === null) return post(request, env, upload);
  if (origin !== url.origin && !browserOrigins.has(origin)) return plain(403, "Origin is not allowed");
  const response = request.method === "OPTIONS"
    ? new Response(null, { status: 204, headers: {
      "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
    } })
    : await post(request, env, upload);
  response.headers.set("Access-Control-Allow-Origin", origin);
  response.headers.set("Access-Control-Expose-Headers", "WWW-Authenticate");
  response.headers.append("Vary", "Origin");
  return response;
}

function previewBrowser(env: Env, agent: string, grant: Grant) {
  return baseAgent(agent) === "agent:muse" && grant.capabilities?.includes("read") ? env.POST_PREVIEW_BROWSER : undefined;
}

async function post(request: Request, env: Env, upload: boolean): Promise<Response> {
  try {
    const config = oauthConfig(env, request);
    const unauthorized = () => plain(401, request.method === "HEAD" ? null : "Unauthorized", {
      "WWW-Authenticate": bearerChallenge(config),
    });
    const authorization = request.headers.get("Authorization") ?? "";
    if (request.method !== "POST") {
      // Some clients probe the endpoint for the OAuth challenge before issuing an MCP POST.
      if (config && !authorization && (request.method === "GET" || request.method === "HEAD")) return unauthorized();
      return plain(405, request.method === "HEAD" ? null : "Method not allowed", { Allow: "POST" });
    }
    const user = config && await oauthIdentity(env.DB, config, authorization);
    const identity = user ?? await authenticate(env.DB, authorization);
    if (!identity) return unauthorized();
    const { agent, member } = identity;
    const raw = !user || user.gemini ? await env.DB.prepare("SELECT value FROM config WHERE key = 'policy'").first<string>("value") : null;
    let grant = user && !user.gemini ? (user.member ? oauthWriteGrant : oauthGrant) :
      raw ? actorGrant(JSON.parse(raw), agent) : undefined;
    if (!grant) return unauthorized();
    if (user?.gemini && !member) grant = { ...grant, capabilities: grant.capabilities?.filter(capability => capability !== "write") };
    const browser = previewBrowser(env, agent, grant);
    if (upload) return browser ? uploadPostPreview(request, browser) : plain(403, "投稿プレビューの権限がありません．");
    const version = request.headers.get("MCP-Protocol-Version");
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
    return await dispatch(input, env, agent, member, grant, version);
  } catch {
    return plain(500, "MCP processing failed");
  }
}

async function dispatch(input: string, env: Env, agent: string, member: string | null, grant: Grant, version: string | null) {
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
  if (req.method !== "initialize" && version !== null && !supportedVersions.has(version)) {
    return plain(400, "Unsupported MCP protocol version", { "MCP-Protocol-Version": currentVersion });
  }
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
        protocolVersion: typeof params.protocolVersion === "string" && supportedVersions.has(params.protocolVersion)
          ? params.protocolVersion : currentVersion,
        serverInfo: { name: "karte-context", version: "0.1.0" },
        capabilities: { tools: { listChanged: false } },
        instructions: "許可された文書を検索して読み、書き込みが許可されていれば日報やノートを書けます。\n" + writeRules,
      } });
    case "ping":
      return reply({ result: {} });
    case "tools/list": {
      const allowed = tools.filter(({ name }) => {
        if (name === postPreviewToolName) return Boolean(previewBrowser(env, agent, grant));
        const capability = name === historyToolName ? "read" :
          (name === editToolName || name === supersedeToolName || name.startsWith("karte_write_")) ? "write" : name.slice(6);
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
      if (name === postPreviewToolName) {
        const browser = previewBrowser(env, agent, grant);
        if (!browser) return error(-32602, `unknown tool: ${name}`);
        if (invalid || !object(params.arguments)) {
          return reply({ result: { isError: true, content: [{ type: "text", text: `入力が正しくありません．${invalid}` }] } });
        }
        return reply({ result: await callPostPreview(browser, params.arguments) });
      }
      if (name === "karte_write_report" || name === "karte_write_note") {
        return reply({ result: await writeCall(env, agent, member, grant, name === "karte_write_report" ? "report" : "note",
          params.arguments, invalid) });
      }
      if (name === editToolName) return reply({ result: await writeCall(env, agent, member, grant, "edit", params.arguments, invalid) });
      if (name === supersedeToolName) return reply({ result: await writeCall(env, agent, member, grant, "supersede", params.arguments, invalid) });
      const operation = name === historyToolName ? "history" : name === "karte_search" ? "search" : "read";
      return reply({ result: await call(env, agent, grant, operation,
        params.arguments, invalid) });
    }
    default:
      return error(-32601, `method not found: ${req.method ?? ""}`);
  }
}

type Operation = "search" | "read";

async function call(env: Env, agent: string, grant: Grant, operation: Operation | "history", args: unknown, invalid: string | undefined) {
  const capability = operation === "history" ? "read" : operation;
  let status = "invalid";
  let count = 0;
  let code = invalid ? "invalid_arguments" : null;
  let content = [{ type: "text", text: invalid ? `invalid arguments: ${invalid}` : "processing failed" }];
  if (!invalid && object(args)) {
    try {
      const scope = resolve(grant, capability, args.projects as string[] ?? [], args.tags as string[] ?? [],
        args.sensitivity as string ?? grant.sensitivity_ceiling);
      const payload = operation === "search"
        ? await search(env.DB, scope, args.query as string, args.top_k as number ?? 10, agent, args.include_superseded === true)
        : operation === "history" ? await history(env.DB, scope, agent, {
          doc_id: args.doc_id as string, limit: args.limit as number | undefined, version: args.version as number | undefined,
        })
        : await read(env.DB, scope, args.doc_id as string, agent);
      status = payload.status;
      count = "results" in payload && payload.results ? payload.results.length
        : Number("document" in payload ? !!payload.document : "revision" in payload && !!payload.revision);
      const notice = operation === "history" ? undefined : await syncNotice(env.DB).catch(() => undefined);
      const result = notice && "diagnostics" in payload
        ? { ...payload, diagnostics: [...payload.diagnostics, notice] } : payload;
      content = [{ type: "text", text: JSON.stringify(result) }];
    } catch {
      code = "processing_failed";
    }
  }
  try {
    await audit(env.AUDIT, agent, capability, status, count, code);
  } catch {
    return { content: [{ type: "text", text: "processing failed" }], isError: true };
  }
  return code ? { content, isError: true } : { content };
}

async function writeCall(env: Env, agent: string, member: string | null, grant: Grant, kind: Kind | "edit" | "supersede", args: unknown, invalid?: string) {
  let path: string | undefined;
  const memberID = invalid ? undefined : (args as WriteArgs).member_id;
  const selfDeclared = memberID === undefined ? null : Number(member === null);
  let payload;
  let failure: WriteError | undefined;
  try {
    if (invalid) throw new WriteError("invalid", "invalid_arguments");
    const onPath = (value: string) => { path = value; };
    payload = kind === "edit"
      ? await edit(env, agent, member, grant, args as EditArgs, onPath)
      : kind === "supersede" ? await supersede(env, agent, member, grant, args as SupersedeArgs, onPath)
      : await save(env, agent, member, grant, kind, args as WriteArgs, onPath);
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
  const text = (kind === "report" || kind === "note") && invalid === "member_id: required" ? `invalid arguments: ${invalid}` : JSON.stringify(payload);
  return { content: [{ type: "text", text }], ...(failure && { isError: true }) };
}

export async function audit(db: D1Database, agent: string, operation: Operation | "write", status: string, count: number,
  code: string | null, path?: string, hash?: string, memberID?: string, selfDeclared: number | null = null) {
  const [correlation, actorHash] = await Promise.all([sha256(crypto.randomUUID()), sha256(agent)]);
  const event = await sha256([correlation, "tool", actorHash, operation, status, count, code ?? ""].join("\0"));
  const actorID = agent.startsWith("web:") || agent.startsWith("user:") || baseAgent(agent) !== agent ? agent : null;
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
