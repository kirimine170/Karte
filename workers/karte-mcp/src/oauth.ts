import { base64url } from "jose";
import { validateHandle } from "./personal";
import { geminiRedirectPattern } from "./policy-schema.mjs";
import { encode, object, requestText, sha256, strings, type Env } from "./shared";
import { cookie, googleConfig, googleIdentity, isSameOrigin, list, login, mcpCookie, personalAllowed, random, seal, seconds, unseal } from "./web/auth";
import { escape, page, requestTheme } from "./web/layout";

const resourcePath = "/.well-known/oauth-protected-resource";
const serverPath = "/.well-known/oauth-authorization-server";
const authorizePath = "/oauth/authorize";
const startPath = authorizePath + "/start";
const cancelPath = authorizePath + "/cancel";
const tokenPath = "/oauth/token";
const registerPath = "/oauth/register";
const readScope = "karte.read";
const writeScope = "karte.write";
const scopes = [readScope, writeScope];
const registrationLimit = 60;
const registrationWindow = 60;
const grantTypes = ["authorization_code", "refresh_token"];
const chatgptRedirect = /^https:\/\/chatgpt\.com\/(?:connector\/oauth\/[A-Za-z0-9_-]{1,256}|connector_platform_oauth_redirect)(?![\s\S])/;
const claudeRedirect = /^https:\/\/claude\.ai\/api\/mcp\/auth_callback(?![\s\S])/;
const grokRedirect = /^http:\/\/localhost:8787\/callback(?![\s\S])/;
const secretPattern = /^[\w-]{43}$/;
const confirmAge = 300;
const accessAge = 3600;
const refreshAge = 30 * 86400;
const noStore = { "Cache-Control": "no-store" };
const browserHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};

export function oauthConfig(env: Env, request: Request, url = new URL(request.url)) {
  if (env.MCP_OAUTH !== "on" || /(?:^|\.)workers\.dev\.?$/.test(url.hostname)) return;
  const google = googleConfig(env, request, url);
  const emails = list(env.MCP_OAUTH_ALLOWED_EMAILS);
  if (google) return { google, emails, issuer: url.origin, resource: url.origin + "/mcp" };
}

type Config = NonNullable<ReturnType<typeof oauthConfig>>;

export const bearerChallenge = (config?: Config) =>
  config ? `Bearer resource_metadata="${config.issuer}${resourcePath}", scope="${readScope}"` : "Bearer";

const personalPath = /^\/@([^/]+)\/mcp$/;
const hostedPrefix = "hosted:";

function validHandle(handle: string) {
  return validateHandle(handle).handle === handle;
}

function parseResource(config: Config, value: string) {
  if (value === config.resource) return { value, handle: null };
  if (!value.startsWith(config.issuer)) return;
  const handle = personalPath.exec(value.slice(config.issuer.length))?.[1];
  if (handle && validHandle(handle) && value === `${config.issuer}/@${handle}/mcp`) return { value, handle };
}

export function personalChallenge(config: Config | undefined, handle: string) {
  return config && validHandle(handle)
    ? `Bearer resource_metadata="${config.issuer}${resourcePath}/@${handle}/mcp", scope="${readScope}"`
    : "Bearer";
}

type Client = { redirect_uris: string; gemini_email: string | null; gemini_member_id: string | null; client_secret_sha256: string | null };

function clientRecord(db: D1Database, id: string) {
  return db.prepare("SELECT redirect_uris, gemini_email, gemini_member_id, client_secret_sha256 FROM oauth_clients WHERE client_id = ?")
    .bind(id).first<Client>();
}

function validRedirect(client: Client, uri: string) {
  if (!(JSON.parse(client.redirect_uris) as string[]).includes(uri)) return false;
  return client.gemini_email !== null ? geminiRedirectPattern.test(uri)
    : chatgptRedirect.test(uri) || claudeRedirect.test(uri) || grokRedirect.test(uri);
}

// A Gemini client has its own member assignment, independent of the shared email mapping.
const activeWriteMember = `(SELECT COALESCE(c.gemini_member_id, w.member_id) FROM oauth_clients c
  LEFT JOIN oauth_write_members w ON c.gemini_member_id IS NULL AND w.email = oauth_grants.email
  WHERE c.client_id = oauth_grants.client_id AND (c.gemini_email IS NULL OR c.gemini_email = oauth_grants.email)
    AND COALESCE(c.gemini_member_id, w.member_id) = oauth_grants.write_member)`;

export async function oauthIdentity(db: D1Database, config: Config, authorization: string) {
  const token = /^Bearer (kmo_[\w-]{43})$/i.exec(authorization)?.[1];
  if (!token?.startsWith("kmo_")) return;
  const hash = await sha256(token);
  const row = await db.prepare(`SELECT email, c.gemini_email, c.gemini_member_id, ${activeWriteMember} AS member
    FROM oauth_grants JOIN oauth_clients c USING (client_id)
    WHERE access_hash = ? AND access_expires > ? AND resource = ?`)
    .bind(hash, seconds(), config.resource).first<Pick<Client, "gemini_email" | "gemini_member_id"> & { email: string; member: string | null }>();
  if (!row || !config.emails.has(row.email) || (row.gemini_email && row.gemini_email !== row.email)) return;
  return row.gemini_member_id
    ? { agent: "agent:gemini:" + row.gemini_member_id.toLowerCase(), member: row.member, gemini: true }
    : { agent: "user:" + row.email, member: row.member, gemini: false };
}

export async function oauthPersonalIdentity(env: Env, config: Config, handle: string, authorization: string) {
  const token = /^Bearer (kmo_[\w-]{43})$/i.exec(authorization)?.[1];
  if (!token?.startsWith("kmo_") || !validHandle(handle)) return false;
  const row = await env.DB.prepare(`SELECT g.email, g.challenge FROM oauth_grants g
    JOIN oauth_clients c USING (client_id)
    JOIN personal_users u ON u.handle = ? AND u.email = g.email
    WHERE c.gemini_email IS NULL AND g.resource = ? AND g.access_hash = ? AND g.access_expires > ?`)
    .bind(handle, `${config.issuer}/@${handle}/mcp`, await sha256(token), seconds())
    .first<{ email: string; challenge: string }>();
  return !!row && personalAllowed(env, row.email, row.challenge.startsWith(hostedPrefix));
}

function json(data: object, status = 200) {
  return Response.json(data, { status, headers: noStore });
}

function failure(error: string) {
  return json({ error }, 400);
}

function browserError(status = 400) {
  return new Response("Karte に接続できませんでした．", {
    status, headers: { ...browserHeaders, "Content-Type": "text/plain; charset=utf-8" },
  });
}

function redirect(location: string, value?: string) {
  const headers = new Headers({ ...browserHeaders, Location: location });
  if (value) headers.set("Set-Cookie", value);
  return new Response(null, { status: 302, headers });
}

type Pending = { client: string; redirectUri: string; state: string | null; challenge: string; resource: string; write: boolean };

function authorizationResponse(config: Config, uri: string, state: string | null, result: Record<string, string>, value?: string) {
  const target = new URL(uri);
  for (const [name, param] of Object.entries(result)) target.searchParams.set(name, param);
  if (state !== null) target.searchParams.set("state", state);
  target.searchParams.set("iss", config.issuer);
  return redirect(target.href, value);
}

async function register(request: Request, db: D1Database) {
  let data: unknown;
  try {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") ?? "")) return failure("invalid_client_metadata");
    data = JSON.parse(await requestText(request, 8192));
  } catch {
    return failure("invalid_client_metadata");
  }
  if (!object(data)) return failure("invalid_client_metadata");
  const uris = data.redirect_uris;
  if (!strings(uris) || !uris.length || uris.length > 4) {
    return failure("invalid_redirect_uri");
  }
  const claude = uris.every(uri => claudeRedirect.test(uri));
  const grok = uris.every(uri => grokRedirect.test(uri));
  if (!claude && !grok && !uris.every(uri => chatgptRedirect.test(uri))) {
    return failure("invalid_redirect_uri");
  }
  const name = data.client_name;
  if (name !== undefined && (typeof name !== "string" || name.length > 128)) return failure("invalid_client_metadata");
  const method = data.token_endpoint_auth_method;
  if (method !== undefined && method !== "none" && method !== "client_secret_post" && method !== "client_secret_basic") {
    return failure("invalid_client_metadata");
  }
  const grants = data.grant_types === undefined ? ["authorization_code"] : data.grant_types;
  const responses = data.response_types ?? ["code"];
  if (!strings(grants) || !grants.includes("authorization_code") ||
      grants.some(grant => !grantTypes.includes(grant)) ||
      !strings(responses) || responses.length !== 1 || responses[0] !== "code") return failure("invalid_client_metadata");
  const now = seconds();
  const window = Math.floor(now / registrationWindow);
  const slot = await db.prepare(`INSERT INTO oauth_registration_limit VALUES (1, ?1, 1)
    ON CONFLICT(id) DO UPDATE SET window = excluded.window,
      registrations = CASE WHEN window = excluded.window THEN registrations + 1 ELSE 1 END
    WHERE window < excluded.window OR (window = excluded.window AND registrations < ?2)
    RETURNING registrations`).bind(window, registrationLimit).first<number>("registrations");
  if (slot === null) return Response.json({ error: "temporarily_unavailable" }, { status: 429, headers: {
    ...noStore, "Retry-After": String(registrationWindow - now % registrationWindow),
  } });
  const client = random();
  await db.prepare("INSERT INTO oauth_clients (client_id, redirect_uris) VALUES (?, ?)").bind(client, JSON.stringify(uris)).run();
  return json({
    client_id: client, redirect_uris: uris, client_name: claude ? "Claude" : grok ? "Grok Bot" : name,
    token_endpoint_auth_method: "none",
    grant_types: grantTypes, response_types: ["code"],
  }, 201);
}

function validParams(params: URLSearchParams) {
  const keys = [...params.keys()];
  return keys.length === new Set(keys).size;
}

function requestedScopes(value: string | null) {
  const requested = new Set((value ?? "").split(" ").filter(Boolean));
  if ([...requested].some(item => !scopes.includes(item)) || (requested.has(writeScope) && !requested.has(readScope))) return;
  return { write: requested.has(writeScope) };
}

async function form(request: Request) {
  if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(request.headers.get("Content-Type") ?? "")) return;
  try {
    const params = new URLSearchParams(await requestText(request, 8192));
    if (validParams(params)) return params;
  } catch {
    return;
  }
}

async function authorize(request: Request, url: URL, db: D1Database, config: Config) {
  const params = url.searchParams;
  const client = params.get("client_id") ?? "";
  const uri = params.get("redirect_uri") ?? "";
  if (!validParams(params) || !secretPattern.test(client)) return browserError();
  const stored = await clientRecord(db, client);
  const resource = parseResource(config, params.get("resource") ?? config.resource);
  if (!stored || !validRedirect(stored, uri)) return browserError();
  const state = params.get("state");
  if (state && encode(JSON.stringify(state)).length > 1024) return browserError();
  const error = (value: string) => authorizationResponse(config, uri, state, { error: value });
  if (params.get("response_type") !== "code") return error("unsupported_response_type");
  const challenge = params.get("code_challenge") ?? "";
  if (!resource || params.get("code_challenge_method") !== "S256" ||
      !/^[\w-]{42}[AEIMQUYcgkosw048]$/.test(challenge)) return error("invalid_request");
  if (resource.handle && stored.gemini_email !== null) return error("invalid_target");
  const requested = requestedScopes(params.get("scope"));
  if (!requested) return error("invalid_scope");
  const pending: Pending = { client, redirectUri: uri, state, challenge, resource: resource.value, write: requested.write };
  const clientName = stored.gemini_email !== null ? "Gemini" : claudeRedirect.test(uri) ? "Claude"
    : grokRedirect.test(uri) ? "Grok Bot" : "ChatGPT";
  const confirm = random();
  const value = await seal(config.google, "confirm", { pending, confirm, exp: seconds() + confirmAge });
  const product = resource.handle ? "Karte Personal" : "Karte Team";
  return page(`${product} への接続`, `<main class="message">
  <h1>${clientName} からの接続を許可しますか？</h1>
  <p>${resource.handle ? `${clientName} に，${product}（@${escape(resource.handle)}）のノートを読んだり書いたりすることを許可します．`
    : `${clientName} に，${product} の文書を読むこと${pending.write
      ? "と，この Google アカウントに割り当てられたメンバーとして日報・メモを書くこと" : ""}を許可します．`}</p>
  <p>ログイン後は ${clientName} に戻ります．</p>
  <form class="actions" method="post" action="${startPath}">
    <input type="hidden" name="confirm" value="${confirm}">
    <button class="button primary" type="submit">許可して Google でログイン</button>
    <button class="button secondary" type="submit" formaction="${cancelPath}">キャンセル</button>
  </form>
</main>`, { url, theme: requestTheme(request) }, {
    plainHeader: true,
    // Chromium also checks the redirect after a form submission against form-action.
    formTargets: ["https://accounts.google.com", new URL(uri).origin],
    headers: { "Set-Cookie": cookie(mcpCookie, value, confirmAge) },
  });
}

async function authorizeDecision(request: Request, db: D1Database, config: Config, cancel: boolean) {
  if (!isSameOrigin(request, config.issuer)) return browserError(403);
  const params = await form(request);
  const signed = (await unseal(request, mcpCookie, config.google, ["confirm"]))?.claims;
  if (!signed || params?.get("confirm") !== signed.confirm) return browserError(403);
  const pending = signed.pending as Pending;
  if (!parseResource(config, pending.resource)) return browserError();
  if (cancel) {
    const client = await clientRecord(db, pending.client);
    if (!client || !validRedirect(client, pending.redirectUri)) return browserError();
    return authorizationResponse(config, pending.redirectUri, pending.state,
      { error: "access_denied" }, cookie(mcpCookie));
  }
  const start = await login(config.google, pending);
  return redirect(start.location, start.cookie);
}

export async function oauthCallback(request: Request, env: Env, url: URL) {
  const config = oauthConfig(env, request, url);
  if (!config || request.method !== "GET") return;
  const signed = (await unseal(request, mcpCookie, config.google, ["mcp"]))?.claims;
  if (!signed || signed.state !== url.searchParams.get("state")) return;
  const pending = signed.pending as Pending;
  const resource = parseResource(config, pending.resource);
  if (!resource) return browserError();
  const client = await clientRecord(env.DB, pending.client);
  if (!client || !validRedirect(client, pending.redirectUri)) return browserError();
  const finish = (result: Record<string, string>) =>
    authorizationResponse(config, pending.redirectUri, pending.state, result, cookie(mcpCookie));
  const identity = await googleIdentity(url, config.google, signed).catch(() => undefined);
  if (!identity) return finish({ error: "access_denied" });
  if (resource.handle) {
    if (client.gemini_email !== null || !personalAllowed(env, identity.email, identity.hosted)) {
      return finish({ error: "access_denied" });
    }
  } else if (!identity.hosted || !config.emails.has(identity.email) ||
      (client.gemini_email && client.gemini_email !== identity.email)) return finish({ error: "access_denied" });
  // The Google code can only be exchanged once. This code is independently bound to the MCP client.
  const code = random();
  try {
    const member = resource.handle || !pending.write ? null : client.gemini_member_id ??
      await env.DB.prepare("SELECT member_id FROM oauth_write_members WHERE email = ?").bind(identity.email).first<string>("member_id");
    if (!resource.handle && pending.write && !member) return finish({ error: "access_denied" });
    // Keep the verified Google Workspace claim with the PKCE challenge for later permission checks.
    const challenge = resource.handle && identity.hosted ? hostedPrefix + pending.challenge : pending.challenge;
    const granted = await env.DB.prepare(`INSERT INTO oauth_grants
      (client_id, email, resource, redirect_uri, challenge, code_hash, code_expires, write_member)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
      WHERE EXISTS (SELECT 1 FROM oauth_clients c WHERE c.client_id = ?1 AND c.redirect_uris = ?9
        AND (c.gemini_email IS NULL OR (?10 IS NULL AND c.gemini_email = ?2))
        AND (?8 IS NULL OR c.gemini_member_id = ?8 OR
          (c.gemini_member_id IS NULL AND EXISTS (SELECT 1 FROM oauth_write_members WHERE email = ?2 AND member_id = ?8))))
        AND (?10 IS NULL OR EXISTS (SELECT 1 FROM personal_users WHERE handle = ?10 AND email = ?2))`)
      .bind(pending.client, identity.email, resource.value, pending.redirectUri, challenge,
        await sha256(code), seconds() + 300, member, client.redirect_uris, resource.handle).run();
    if (!granted.meta.changes) return finish({ error: "access_denied" });
  } catch {
    return finish({ error: "server_error" });
  }
  return finish({ code });
}

function tokenClient(request: Request, params: URLSearchParams) {
  const client = params.get("client_id");
  const authorization = request.headers.get("Authorization");
  if (authorization === null) return client;
  const basic = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(authorization);
  if (!basic) return;
  try {
    const decoded = /^([\w-]{43}):$/.exec(atob(basic[1]));
    if (decoded && (client === null || client === decoded[1])) return decoded[1];
  } catch {
    return;
  }
}

async function token(request: Request, env: Env, config: Config) {
  const db = env.DB;
  const params = await form(request);
  if (!params) return failure("invalid_request");
  const target = params.get("resource");
  if (target !== null && !parseResource(config, target)) return failure("invalid_target");
  const client = tokenClient(request, params);
  if (!client || !secretPattern.test(client)) return failure("invalid_client");
  const registered = await clientRecord(db, client);
  if (!registered) return failure("invalid_grant");
  const clientSecret = params.get("client_secret");
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual(a: BufferSource, b: BufferSource): boolean };
  if (registered.client_secret_sha256) {
    if (request.headers.has("Authorization") || !clientSecret || !secretPattern.test(clientSecret) ||
        !subtle.timingSafeEqual(encode(await sha256(clientSecret)), encode(registered.client_secret_sha256))) {
      return failure("invalid_client");
    }
  } else if (clientSecret) return failure("invalid_request");

  const type = params.get("grant_type");
  const isCode = type === "authorization_code";
  if (!isCode && type !== "refresh_token") return failure("unsupported_grant_type");
  const requested = requestedScopes(params.get("scope"));
  if (!requested) return failure("invalid_scope");
  const secret = params.get(isCode ? "code" : "refresh_token") ?? "";
  if (!secretPattern.test(secret)) return failure("invalid_grant");
  const hash = await sha256(secret);
  const keepRefresh = !isCode && registered.gemini_email !== null;
  const column = isCode ? "code_hash" : "refresh_hash";
  const expiry = isCode ? "code_expires" : "refresh_expires";
  const usedRefresh = "id = (SELECT grant_id FROM oauth_used_refresh WHERE hash = ?3)";
  const owner = "client_id = ?1 AND resource = ?2";
  const grant = await db.prepare(`SELECT email, redirect_uri, challenge, resource,
      ${activeWriteMember} AS member
    FROM oauth_grants
    WHERE client_id = ?1 AND (?2 IS NULL OR resource = ?2)
      AND (${column} = ?3 ${isCode || keepRefresh ? "" : `OR ${usedRefresh}`})`)
    .bind(client, target, hash)
    .first<{ email: string; redirect_uri: string; challenge: string; resource: string; member: string | null }>();
  const resource = grant && parseResource(config, grant.resource);
  if (!grant || !resource || !validRedirect(registered, grant.redirect_uri)) return failure("invalid_grant");
  const hosted = resource.handle !== null && grant.challenge.startsWith(hostedPrefix);
  if (resource.handle) {
    if (registered.gemini_email !== null || !personalAllowed(env, grant.email, hosted) ||
        !await db.prepare("SELECT 1 FROM personal_users WHERE handle = ? AND email = ?")
          .bind(resource.handle, grant.email).first()) return failure("invalid_grant");
  } else if (!config.emails.has(grant.email) || (registered.gemini_email && registered.gemini_email !== grant.email)) {
    return failure("invalid_grant");
  }
  const binding = [client, resource.value, hash];
  if (resource.handle === null && requested.write && !grant.member) return failure("invalid_scope");
  const member = params.has("scope") && !requested.write ? null : grant.member;
  if (isCode) {
    const verifier = params.get("code_verifier") ?? "";
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || params.get("redirect_uri") !== grant.redirect_uri) {
      return failure("invalid_grant");
    }
    const challenge = base64url.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", encode(verifier))));
    const expected = hosted ? grant.challenge.slice(hostedPrefix.length) : grant.challenge;
    if (!subtle.timingSafeEqual(encode(challenge), encode(expected))) return failure("invalid_grant");
  }
  const access = "kmo_" + random();
  const refresh = keepRefresh ? secret : random();
  const [accessHash, refreshHash] = await Promise.all([sha256(access), sha256(refresh)]);
  const now = seconds();
  const current = `${owner} AND ${column} = ?3 AND ${expiry} > ?4`;
  // Bind the same email and Google claim checked above, then verify ownership again in the update.
  const personalGuard = (email: number, challenge: number, handle: number) => resource.handle
    ? `AND email = ?${email} AND challenge = ?${challenge}
    AND EXISTS (SELECT 1 FROM personal_users WHERE handle = ?${handle} AND email = ?${email})
    AND EXISTS (SELECT 1 FROM oauth_clients WHERE client_id = ?1 AND gemini_email IS NULL)` : "";
  const personalBinding = resource.handle ? [grant.email, grant.challenge, resource.handle] : [];
  const issue = db.prepare(`UPDATE oauth_grants
    SET code_used = 1, access_hash = ?5, access_expires = ?6, refresh_hash = ?7, refresh_expires = ?8,
      write_member = CASE WHEN write_member = ?9 THEN ${activeWriteMember} END
    WHERE ${current} ${isCode ? "AND code_used = 0" : ""} ${personalGuard(10, 11, 12)}
    RETURNING write_member`)
    .bind(...binding, now, accessHash, now + accessAge, refreshHash, now + refreshAge, member, ...personalBinding);
  const revoke = db.prepare(`UPDATE oauth_grants
    SET access_hash = NULL, access_expires = NULL, refresh_hash = NULL, refresh_expires = NULL
    WHERE ${owner} AND ${isCode ? "code_hash = ?3 AND code_used = 1" : usedRefresh}`).bind(...binding);
  let update;
  if (isCode) {
    update = await issue.run<{ write_member: string | null }>();
    if (!update.meta.changes) await revoke.run();
  } else if (keepRefresh) {
    // Google Account Linking retains the refresh token across exchanges.
    update = await issue.run<{ write_member: string | null }>();
  } else {
    // Check for replay before recording this rotation, all in the same transaction.
    const [, , rotated] = await db.batch<{ write_member: string | null }>([
      revoke,
      db.prepare(`INSERT INTO oauth_used_refresh (hash, grant_id)
        SELECT refresh_hash, id FROM oauth_grants WHERE ${current} ${personalGuard(5, 6, 7)}`)
        .bind(...binding, now, ...personalBinding),
      issue,
    ]);
    update = rotated;
  }
  if (!update.meta.changes) {
    return failure("invalid_grant");
  }
  const write = resource.handle !== null ? requested.write : Boolean(update.results[0]?.write_member);
  return json({ access_token: access, token_type: "Bearer", expires_in: accessAge, refresh_token: refresh,
    scope: write ? scopes.join(" ") : readScope });
}

export async function oauth(request: Request, env: Env, url: URL) {
  const path = url.pathname;
  const personal = path.startsWith(resourcePath + "/") && personalPath.test(path.slice(resourcePath.length));
  const get = personal || [resourcePath, resourcePath + "/mcp", serverPath, authorizePath].includes(path);
  const decision = path === startPath || path === cancelPath;
  if (!get && path !== tokenPath && path !== registerPath && !decision) return;
  const config = oauthConfig(env, request, url);
  if (!config) return;
  const method = get ? "GET" : "POST";
  if (request.method !== method) {
    const headers = path === authorizePath || decision ? browserHeaders : noStore;
    return new Response(null, { status: 405, headers: { ...headers, Allow: method } });
  }
  try {
    if (path === authorizePath) return await authorize(request, url, env.DB, config);
    if (decision) return await authorizeDecision(request, env.DB, config, path === cancelPath);
    if (path === tokenPath) return await token(request, env, config);
    if (path === registerPath) return await register(request, env.DB);
    if (path === serverPath) return json({
      issuer: config.issuer,
      authorization_endpoint: config.issuer + authorizePath,
      token_endpoint: config.issuer + tokenPath,
      registration_endpoint: config.issuer + registerPath,
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
      response_types_supported: ["code"],
      grant_types_supported: grantTypes,
      scopes_supported: scopes,
      authorization_response_iss_parameter_supported: true,
    });
    const resource = personal ? parseResource(config, config.issuer + path.slice(resourcePath.length))?.value : config.resource;
    if (!resource) return new Response(null, { status: 404, headers: noStore });
    return json({
      resource, authorization_servers: [config.issuer],
      scopes_supported: [readScope], bearer_methods_supported: ["header"],
    });
  } catch {
    return get || decision ? browserError(500) : json({ error: "server_error" }, 500);
  }
}
