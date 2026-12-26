import { applyD1Migrations, type D1Migration, reset } from "cloudflare:test";
import { env as bindings } from "cloudflare:workers";
import { base64url, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import worker from "../src/index";
import { decode, encode, type Env } from "../src/shared";
import { loginCookie, sessionCookie } from "../src/web/auth";

export const db = bindings as Env & { DOC_MIGRATIONS: D1Migration[]; AUDIT_MIGRATIONS: D1Migration[] };
export const host = "karte.example.test";
export const origin = "https://" + host;
export const email = "reader@example.test";
export const clientId = "synthetic-client";
export const clientSecret = "synthetic-client-secret";
export const env: Env = {
  ...db, WEB_HOST: host, GOOGLE_OAUTH_CLIENT_ID: clientId, GOOGLE_OAUTH_CLIENT_SECRET: clientSecret,
  WEB_SESSION_SECRET: "synthetic-session-secret", WEB_ALLOWED_DOMAINS: " EXAMPLE.TEST ",
  PERSONAL_OPEN_SIGNUP: undefined,
};

let keys: Awaited<ReturnType<typeof generateKeyPair>>;
let jwk: Awaited<ReturnType<typeof exportJWK>>;

beforeAll(async () => {
  keys = await generateKeyPair("RS256", { extractable: true });
  jwk = { ...await exportJWK(keys.publicKey), kid: "synthetic", alg: "RS256" };
});

beforeEach(async () => {
  await reset();
  await applyD1Migrations(db.DB, db.DOC_MIGRATIONS);
  await applyD1Migrations(db.AUDIT, db.AUDIT_MIGRATIONS);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

export function request(path: string, init?: RequestInit, config = env) {
  return worker.fetch(new Request(new URL(path, origin), init), config);
}

export function getCookie(response: Response, name: string) {
  return response.headers.getSetCookie().find(value => value.startsWith(name + "="))?.split(";")[0] ?? "";
}

export async function start(config = env, next?: string) {
  const query = next === undefined ? "" : "?" + new URLSearchParams({ next });
  const response = await request("/auth/login" + query, undefined, config);
  expect(response.status).toBe(302);
  return { response, login: getCookie(response, loginCookie), google: new URL(response.headers.get("Location")!) };
}

export async function complete(overrides: JWTPayload = {}, config = env, state?: string, badSignature = false, next?: string) {
  const flow = await start(config, next);
  const outbound = await mockGoogle(flow.google, overrides, badSignature);
  const query = new URLSearchParams({ code: "synthetic-code", state: state ?? flow.google.searchParams.get("state")! });
  const response = await request("/auth/callback?" + query, { headers: { Cookie: flow.login } }, config);
  if (state === undefined) expect(outbound.mock.calls.some(([url]) => url === "https://oauth2.googleapis.com/token")).toBe(true);
  else expect(outbound).not.toHaveBeenCalled();
  return { response, cookie: getCookie(response, sessionCookie) };
}

export async function mockGoogle(google: URL, overrides: JWTPayload = {}, badSignature = false) {
  const signingKey = badSignature ? (await generateKeyPair("RS256")).privateKey : keys.privateKey;
  const idToken = await new SignJWT({
    iss: "https://accounts.google.com", aud: clientId, exp: Math.floor(Date.now() / 1000) + 3600,
    nonce: google.searchParams.get("nonce"), email, email_verified: true, hd: "example.test", ...overrides,
  }).setProtectedHeader({ alg: "RS256", kid: "synthetic" }).sign(signingKey);
  const outbound = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url) === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [jwk] });
    expect(url).toBe("https://oauth2.googleapis.com/token");
    const exchange = new Request(url, init);
    expect(exchange.method).toBe("POST");
    expect(exchange.redirect).toBe("manual");
    const params = new URLSearchParams(decode(await exchange.arrayBuffer()));
    expect(Object.fromEntries(params)).toMatchObject({
      grant_type: "authorization_code", client_id: clientId, client_secret: clientSecret,
      redirect_uri: origin + "/auth/callback", code: "synthetic-code",
    });
    const challenge = await crypto.subtle.digest("SHA-256", encode(params.get("code_verifier")!));
    expect(base64url.encode(new Uint8Array(challenge))).toBe(google.searchParams.get("code_challenge"));
    return Response.json({ id_token: idToken });
  });
  vi.stubGlobal("fetch", outbound);
  return outbound;
}

export function assertSecurity(response: Response) {
  expect(response.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
  expect(response.headers.get("Content-Security-Policy")).not.toContain("unsafe-inline");
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  const policy = response.headers.get("Referrer-Policy");
  if (response.headers.get("Content-Type")?.startsWith("text/html")) {
    expect(["no-referrer", "same-origin"]).toContain(policy);
  } else {
    expect(policy).toBe("no-referrer");
  }
  expect(response.headers.get("X-Frame-Options")).toBe("DENY");
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
}
