import { base64url, createRemoteJWKSet, jwtVerify } from "jose";
import { webQueryLimit } from "../documents";
import { decode, encode, object, type Env } from "../shared";

export const sessionCookie = "__Host-karte_session";
export const loginCookie = "__Host-karte_login";
export const mcpCookie = "__Host-karte_mcp";
const loginAge = 600;
const sessionAge = 8 * 60 * 60;
const nextLimit = 512;
const docNextLimit = 8192;
// Leave room in the 4 KiB cookie for base64, login claims, signature and attributes.
const nextCookieBytes = 2700;
const nextOrigin = "https://karte.invalid";
const unsafeChar = /[\\\u0000-\u001f\u007f-\u009f]/u;
const encodedControl = /%(?:25)*(?:[01][0-9a-f]|7f|c2%(?:25)*(?:8|9)[0-9a-f])/i;
const encodedSlash = /%(?:25)*2f/i;
const encodedBackslash = /%(?:25)*5c/i;
const googleKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
export const seconds = () => Math.floor(Date.now() / 1000);
export const random = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
export const list = (value?: string) => new Set((value ?? "").split(",").map(item => item.trim().toLowerCase()).filter(Boolean));

export function personalAllowed(env: Env, email: string, hosted: boolean) {
  return env.PERSONAL_OPEN_SIGNUP === "on" ||
    list(env.WEB_ALLOWED_EMAILS).has(email) || list(env.PERSONAL_ALLOWED_EMAILS).has(email) ||
    (hosted && list(env.WEB_ALLOWED_DOMAINS).has(emailDomain(email)));
}

export function googleConfig(env: Env, request: Request, url: URL) {
  const { WEB_HOST: host, GOOGLE_OAUTH_CLIENT_ID: clientId, GOOGLE_OAUTH_CLIENT_SECRET: clientSecret,
    WEB_SESSION_SECRET: secret } = env;
  if (!host || !clientId?.trim() || !clientSecret?.trim() || !secret?.trim() ||
      url.protocol !== "https:" || url.host !== host ||
      (request.headers.get("Host") ?? url.host).toLowerCase() !== host) return;
  return { clientId, clientSecret, secret, redirectUri: `https://${host}/auth/callback` };
}

export function webConfig(env: Env, request: Request, url: URL) {
  const config = googleConfig(env, request, url);
  const emails = list(env.WEB_ALLOWED_EMAILS);
  const domains = list(env.WEB_ALLOWED_DOMAINS);
  const personal = list(env.PERSONAL_ALLOWED_EMAILS);
  const openSignup = env.PERSONAL_OPEN_SIGNUP === "on";
  if (config && (emails.size || domains.size || personal.size || openSignup)) {
    return { ...config, emails, domains, personal, openSignup };
  }
}

type Config = NonNullable<ReturnType<typeof googleConfig>>;
type WebConfig = NonNullable<ReturnType<typeof webConfig>>;
type Purpose = "login" | "mcp" | "confirm" | "email" | "domain";

function macKey(config: Config) {
  return crypto.subtle.importKey("raw", encode(config.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function signedData(config: Config, purpose: Purpose, payload: string) {
  return encode(JSON.stringify([config.redirectUri, config.clientId, purpose, payload]));
}

export async function seal(config: Config, purpose: Purpose, value: object) {
  const payload = base64url.encode(JSON.stringify(value));
  const signature = await crypto.subtle.sign("HMAC", await macKey(config), signedData(config, purpose, payload));
  return payload + "." + base64url.encode(new Uint8Array(signature));
}

export function cookieValue(request: Request, name: string) {
  return request.headers.get("Cookie")?.split(";").map(part => part.trim())
    .find(part => part.startsWith(name + "="))?.slice(name.length + 1);
}

export function cookie(name: string, value = "", age = 0) {
  return `${name}=${value}; Max-Age=${age}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

export async function unseal(request: Request, name: string, config: Config, purposes: Purpose[]) {
  const value = cookieValue(request, name);
  if (!value || value.length > 4096 || !/^[\w-]+\.[\w-]+$/.test(value) || !purposes.length) return;
  const [payload, signature] = value.split(".");
  try {
    const key = await macKey(config);
    const bytes = new Uint8Array(base64url.decode(signature));
    if (base64url.encode(bytes) !== signature) return;
    for (const purpose of purposes) {
      if (!await crypto.subtle.verify("HMAC", key, bytes, signedData(config, purpose, payload))) continue;
      const claims: unknown = JSON.parse(decode(new Uint8Array(base64url.decode(payload))));
      if (object(claims) && typeof claims.exp === "number" && Number.isSafeInteger(claims.exp) && claims.exp > seconds()) {
        return { claims, purpose };
      }
    }
  } catch {
    return;
  }
}

export function emailDomain(email: string) {
  return /^[^\s@]+@([^\s@]+)$/.exec(email)?.[1] ?? "";
}

export async function session(request: Request, config: WebConfig) {
  const verified = await unseal(request, sessionCookie, config, ["domain", "email"]);
  if (typeof verified?.claims.email !== "string") return;
  const email = verified.claims.email.toLowerCase();
  const hosted = verified.purpose === "domain";
  const shared = config.emails.has(email) || (hosted && config.domains.has(emailDomain(email)));
  if (shared || config.openSignup || config.personal.has(email)) return { email, shared, hosted };
}

export function isSameOrigin(request: Request, origin: string) {
  const source = request.headers.get("Origin");
  return source === origin ||
    ((source === null || source === "null") && request.headers.get("Sec-Fetch-Site") === "same-origin");
}

function slashDocId(path: string) {
  const segment = /^\/doc\/([^/]+)$/.exec(path)?.[1];
  if (!segment) return false;
  try {
    const id = decodeURIComponent(segment);
    // The entire segment must be one ID encoded by the document link.
    const normalized = segment.replace(/%[0-9a-f]{2}/gi, match => match.toUpperCase());
    return id.includes("/") && encodeURIComponent(id) === normalized &&
      !unsafeChar.test(id) && !encodedControl.test(id) && !encodedSlash.test(id) && !encodedBackslash.test(id) &&
      id.split("/").every(part => part && !/^(?:\.|%(?:25)*2e){1,2}$/i.test(part));
  } catch {
    return false;
  }
}

export function safeNext(value: unknown, limit = nextLimit) {
  if (typeof value !== "string" || value.length > limit || !value.startsWith("/") ||
      value.startsWith("//") || unsafeChar.test(value) || encodedControl.test(value)) return;
  const target = new URL(value, nextOrigin);
  const path = target.pathname;
  if (target.origin !== nextOrigin || encodedBackslash.test(path) ||
      (encodedSlash.test(path) && (!value.startsWith("/doc/") || !slashDocId(path)))) return;
  if (path !== "/" && !["/about", "/admin", "/guide", "/connect", "/onboarding", "/register"].includes(path) &&
      !path.startsWith("/doc/") && !path.startsWith("/@")) return;
  const next = path + target.search + target.hash;
  if (next.length <= limit) return next;
}

export function loginNext(value: unknown) {
  const short = safeNext(value);
  if (short) return { target: short, stored: short };
  const target = safeNext(value, docNextLimit);
  if (!target?.startsWith("/doc/")) return;
  const query = new URL(target, nextOrigin).searchParams.get("q");
  if (!query || query.length > webQueryLimit) return;

  const fits = (next: string) => encode(JSON.stringify(next)).length <= nextCookieBytes;
  if (fits(target)) return { target, stored: target };
  // Store Unicode as UTF-8 in the cookie. URL serializes it again when we return.
  const stored = target.replace(/(?:%[89a-f][0-9a-f])+/gi, bytes => {
    try {
      return decodeURIComponent(bytes);
    } catch {
      return bytes;
    }
  });
  if (fits(stored)) return { target, stored };
}

export async function login(config: Config, pending?: object, next?: string | null) {
  const state = random();
  const nonce = random();
  const verifier = random();
  const challenge = await crypto.subtle.digest("SHA-256", encode(verifier));
  const authorize = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authorize.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: config.redirectUri, response_type: "code", scope: "openid email profile",
    state, nonce, code_challenge: base64url.encode(new Uint8Array(challenge)), code_challenge_method: "S256",
  }).toString();
  if (pending) authorize.searchParams.set("prompt", "select_account consent");
  const value = await seal(config, pending ? "mcp" : "login", {
    pending, next: pending ? undefined : loginNext(next)?.stored, state, nonce, verifier, exp: seconds() + loginAge,
  });
  return { location: authorize.href, cookie: cookie(pending ? mcpCookie : loginCookie, value, loginAge) };
}

export async function googleIdentity(url: URL, config: Config, pending?: Record<string, unknown>) {
  const code = url.searchParams.get("code");
  if (!pending || !code || url.searchParams.has("error") || pending.state !== url.searchParams.get("state") ||
      typeof pending.nonce !== "string" || typeof pending.verifier !== "string") return;
  // Manual mode works on this Workers runtime and keeps credentials off redirect targets.
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", redirect: "manual",
    body: new URLSearchParams({
      grant_type: "authorization_code", code, client_id: config.clientId, client_secret: config.clientSecret,
      redirect_uri: config.redirectUri, code_verifier: pending.verifier,
    }),
  });
  if (!response.ok) return;
  const token: unknown = await response.json();
  if (!object(token) || typeof token.id_token !== "string") return;
  const { payload } = await jwtVerify(token.id_token, googleKeys, {
    algorithms: ["RS256"], issuer: ["accounts.google.com", "https://accounts.google.com"],
    audience: config.clientId, requiredClaims: ["exp"],
  });
  if (payload.aud !== config.clientId || payload.nonce !== pending.nonce ||
      payload.email_verified !== true || typeof payload.email !== "string") return;
  const email = payload.email.toLowerCase();
  const domain = emailDomain(email);
  if (!domain) return;
  const hosted = typeof payload.hd === "string" && payload.hd.toLowerCase() === domain;
  return { email, domain, hosted };
}

export async function callback(request: Request, url: URL, config: WebConfig) {
  const pending = (await unseal(request, loginCookie, config, ["login"]))?.claims;
  const identity = await googleIdentity(url, config, pending);
  if (!identity) return;
  const { email, domain, hosted } = identity;
  const shared = config.emails.has(email) || (hosted && config.domains.has(domain));
  if (!shared && !config.openSignup && !config.personal.has(email)) return;
  // The signature records whether Google verified the domain. The payload stays the same.
  const value = await seal(config, hosted ? "domain" : "email", { email, exp: seconds() + sessionAge });
  return { email, shared, next: loginNext(pending?.next)?.target, cookie: cookie(sessionCookie, value, sessionAge) };
}
