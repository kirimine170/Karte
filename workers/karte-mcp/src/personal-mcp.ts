import { ephyToken, findEphyAuth, useEphyLink } from "./ephy-links";
import { oauthConfig, oauthPersonalIdentity, personalChallenge } from "./oauth";
import { audit } from "./mcp";
import { authenticateKey } from "./personal-keys";
import { bodyLimit, personalCreate, personalList, personalRead, personalUpdate, queryLimit, titleLimit } from "./personal";
import { dispatch, jsonMedia, plain, withCors } from "./rpc";
import { object, requestText, type Env } from "./shared";

const idFields = { id: { type: "string" }, doc_id: { type: "string" } };
const noteFields = { title: { type: "string", maxLength: titleLimit }, body: { type: "string", maxLength: bodyLimit } };
const noteRequired = ["title", "body"];
const idRequired = [{ required: ["id"] }, { required: ["doc_id"] }];
const prefixPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/;
const prefixRules = "先頭は半角英数字です．半角英数字と _ と - が使えます．16文字までです．";
const tools = [
  {
    name: "karte_search", description: "自分のノートを検索します．",
    inputSchema: { type: "object", properties: { query: { type: "string", maxLength: queryLimit } } },
  },
  {
    name: "karte_read", description: "自分のノートを ID で開きます．",
    inputSchema: { type: "object", properties: idFields, anyOf: idRequired },
  },
  {
    name: "karte_write_note",
    description: "自分の Karte にノートを作ります．prefix を指定すると，ID は prefix-UUID になります．省略すると UUID のみになります．",
    inputSchema: {
      type: "object",
      properties: {
        ...noteFields,
        prefix: {
          type: "string",
          description: "前後の空白を取り除き，空なら省略と同じです．" + prefixRules +
            "ハイフンは末尾に置いたり，続けたりできます．大文字と小文字はそのまま使います．",
        },
      },
      required: noteRequired,
    },
  },
  {
    name: "karte_edit", description: "自分のノートのタイトルと本文を更新します．",
    inputSchema: { type: "object", properties: { ...idFields, ...noteFields }, required: noteRequired, anyOf: idRequired },
  },
];

const operations = {
  karte_search: "search", karte_read: "read", karte_write_note: "write", karte_edit: "write",
} as const;

type ToolName = keyof typeof operations;

function toolError(status: string, code: string, message: string) {
  return { payload: { status, message }, count: 0, code };
}

const invalid = toolError("invalid", "invalid_arguments", "入力が正しくありません．");
const invalidPrefix = toolError("invalid", "invalid_arguments", "prefix は文字列で指定してください．" + prefixRules);
const missing = toolError("not_found", "not_found", "ノートが見つかりません．");

async function runTool(db: D1Database, handle: string, name: ToolName, args: unknown) {
  const input = name === "karte_search" && args === undefined ? {} : args;
  if (!object(input)) return invalid;
  if (name === "karte_search") {
    const query = input.query === undefined ? "" : input.query;
    if (typeof query !== "string" || query.length > queryLimit) return invalid;
    const results = (await personalList(db, handle, query.trim())).map(({ doc_id, title }) => ({ doc_id, title }));
    return { payload: { status: "ok", results }, count: results.length, code: null };
  }

  const id = input.id ?? input.doc_id;
  if (name !== "karte_write_note" &&
      Object.hasOwn(input, "id") && Object.hasOwn(input, "doc_id") && input.id !== input.doc_id) return invalid;
  if (name === "karte_read") {
    if (typeof id !== "string" || !id) return invalid;
    const note = await personalRead(db, handle, id);
    return note ? { payload: { status: "ok", document: { doc_id: id, ...note } }, count: 1, code: null } : missing;
  }

  const title = typeof input.title === "string" ? input.title.trim() : "";
  const body = typeof input.body === "string" ? input.body.replace(/\r\n/g, "\n") : undefined;
  if (!title || title.length > titleLimit || body === undefined || body.length > bodyLimit) return invalid;

  const note = { title, body };
  if (name === "karte_write_note") {
    const rawPrefix = input.prefix === undefined ? "" : input.prefix;
    if (typeof rawPrefix !== "string") return invalidPrefix;
    const prefix = rawPrefix.trim();
    if (prefix && !prefixPattern.test(prefix)) return invalidPrefix;
    const docId = await personalCreate(db, handle, note, prefix);
    return { payload: { status: "ok", doc_id: docId }, count: 1, code: null };
  }
  if (typeof id !== "string" || !id) return invalid;
  const updated = await personalUpdate(db, handle, id, note);
  return updated ? { payload: { status: "ok", doc_id: id }, count: 1, code: null } : missing;
}

async function callTool(env: Env, handle: string, name: string, args: unknown) {
  if (!Object.hasOwn(operations, name)) return;
  const tool = name as ToolName;
  const { payload, count, code } = await runTool(env.DB, handle, tool, args)
    .catch(() => toolError("error", "processing_failed", "処理できませんでした．"));
  try {
    await audit(env.AUDIT, "personal:" + handle, operations[tool], payload.status, count, code);
  } catch {
    // A failure in the audit database must not make a saved note appear unsaved.
    console.error("Could not record personal MCP audit event");
  }
  return { content: [{ type: "text", text: JSON.stringify(payload) }], ...(code && { isError: true }) };
}

export function personalMcp(request: Request, env: Env, handle: string) {
  return withCors(request, () => post(request, env, handle));
}

async function post(request: Request, env: Env, handle: string) {
  if (request.method !== "POST") {
    return plain(405, request.method === "HEAD" ? null : "Method not allowed", { Allow: "POST" });
  }
  try {
    const authorization = request.headers.get("Authorization") ?? "";
    const token = ephyToken(authorization);
    const unauthorized = (config: ReturnType<typeof oauthConfig>) =>
      plain(401, "Unauthorized", { "WWW-Authenticate": personalChallenge(config, handle) });
    const ephy = token ? await findEphyAuth(env, handle, token) : undefined;
    if (token) {
      if (!ephy) return unauthorized(oauthConfig(env, request));
    } else if (!await authenticateKey(env, handle, authorization)) {
      const config = oauthConfig(env, request);
      if (!config || !await oauthPersonalIdentity(env, config, handle, authorization)) {
        return unauthorized(config);
      }
    }
    const media = jsonMedia(request);
    // A JSON string can encode each UTF-16 unit as six bytes.
    const input = media ? await requestText(request, 6 * (titleLimit + bodyLimit) + 4096).catch(() => undefined) : undefined;
    // 本文を待っている間に解除された連携も拒否する．
    if (ephy && !await useEphyLink(env.DB, ephy)) {
      return unauthorized(oauthConfig(env, request));
    }
    if (!media) return plain(415, "Expected application/json");
    if (input === undefined) return plain(400, "Invalid request body");
    return await dispatch(input, request.headers.get("MCP-Protocol-Version"), {
      name: "karte-personal",
      instructions: "自分のノートを検索し，読んだり書いたりできます．",
      list: () => tools,
      call: (name, args) => callTool(env, handle, name, args),
    });
  } catch {
    return plain(500, "MCP processing failed");
  }
}
