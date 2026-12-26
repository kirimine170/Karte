import { object } from "./shared";

const currentVersion = "2025-11-25";
const supportedVersions = new Set([currentVersion, "2025-06-18", "2025-03-26"]);

export function plain(status: number, message: string | null, headers?: Record<string, string>) {
  return new Response(message === null ? null : message + "\n", { status, headers: {
    "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", ...headers,
  } });
}

const browserOrigins = new Set(["https://chatgpt.com", "https://muse.ai", "https://agent.meta.ai", "https://gemini.google.com"]);

export async function withCors(request: Request, respond: () => Promise<Response>): Promise<Response> {
  const origin = request.headers.get("Origin");
  if (origin === null) return respond();
  if (origin !== new URL(request.url).origin && !browserOrigins.has(origin)) return plain(403, "Origin is not allowed");
  const response = request.method === "OPTIONS"
    ? new Response(null, { status: 204, headers: {
      "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
    } })
    : await respond();
  response.headers.set("Access-Control-Allow-Origin", origin);
  response.headers.set("Access-Control-Expose-Headers", "WWW-Authenticate");
  response.headers.append("Vary", "Origin");
  return response;
}

export function jsonMedia(request: Request) {
  const media = request.headers.get("Content-Type") ?? "";
  return /^application\/json\s*(?:;\s*[\w!#$%&'*+.^`|~-]+\s*=\s*(?:"(?:[^"\\]|\\.)*"|[\w!#$%&'*+.^`|~-]+)\s*)*;?$/i.test(media);
}

export async function dispatch(input: string, version: string | null, server: {
  name: string;
  instructions: string;
  list: () => unknown[];
  call: (name: string, args: unknown) => Promise<object | undefined>;
}) {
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
        serverInfo: { name: server.name, version: "0.1.0" },
        capabilities: { tools: { listChanged: false } },
        instructions: server.instructions,
      } });
    case "ping":
      return reply({ result: {} });
    case "tools/list":
      return reply({ result: { tools: server.list() } });
    case "tools/call": {
      if (!Object.hasOwn(req, "params") || !object(params) || (params.name != null && typeof params.name !== "string")) {
        return error(-32602, "invalid params");
      }
      const name = params.name ?? "";
      const result = await server.call(name, params.arguments);
      return result ? reply({ result }) : error(-32602, `unknown tool: ${name}`);
    }
    default:
      return error(-32601, `method not found: ${req.method ?? ""}`);
  }
}

