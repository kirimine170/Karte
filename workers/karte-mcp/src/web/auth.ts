import { base64url, createRemoteJWKSet, jwtVerify } from "jose";
import { decode, encode, object, type Env } from "../shared";

export const sessionCookie = "__Host-karte_session";
export const loginCookie = "__Host-karte_login";
const loginAge = 600;
const sessionAge = 8 * 60 * 60;
const googleKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
const seconds = () => Math.floor(Date.now() / 1000);
const random = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
const list = (value?: string) => new Set((value ?? "").split(",").map(item => item.trim().toLowerCase()).filter(Boolean));

export function webConfig(env: Env, request: Request, url: URL) {
  const { WEB_HOST: host, GOOGLE_OAUTH_CLIENT_ID: clientId, GOOGLE_OAUTH_CLIENT_SECRET: clientSecret,
    WEB_SESSION_SECRET: secret } = env;
  const emails = list(env.WEB_ALLOWED_EMAILS);
  const domains = list(env.WEB_ALLOWED_DOMAINS);
  if (!host || !clientId?.trim() || !clientSecret?.trim() || !secret?.trim() || !(emails.size || domains.size) ||
      url.protocol !== "https:" || url.host !== host ||
      (request.headers.get("Host") ?? url.host).toLowerCase() !== host) return;
  return { clientId, clientSecret, secret, emails, domains, redirectUri: `https://${host}/auth/callback` };
}

type Config = NonNullable<ReturnType<typeof webConfig>>;
type Purpose = "login" | "email" | "domain";

function macKey(config: Config) {
  return crypto.subtle.importKey("raw", encode(config.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function signedData(config: Config, purpose: Purpose, payload: string) {
  return encode(JSON.stringify([config.redirectUri, config.clientId, purpose, payload]));
}

async function seal(config: Config, purpose: Purpose, value: object) {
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

async function unseal(request: Request, name: string, config: Config, purposes: Purpose[]) {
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

function emailDomain(email: string) {
  return /^[^\s@]+@([^\s@]+)$/.exec(email)?.[1] ?? "";
}

export async function session(request: Request, config: Config) {
  const verified = await unseal(request, sessionCookie, config, ["domain", "email"]);
  const email = verified?.claims.email;
  if (typeof email !== "string") return;
  if (config.emails.has(email) || (verified?.purpose === "domain" && config.domains.has(emailDomain(email)))) return email;
}

export async function login(config: Config) {
  const state = random();
  const nonce = random();
  const verifier = random();
  const challenge = await crypto.subtle.digest("SHA-256", encode(verifier));
  const authorize = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authorize.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: config.redirectUri, response_type: "code", scope: "openid email profile",
    state, nonce, code_challenge: base64url.encode(new Uint8Array(challenge)), code_challenge_method: "S256",
  }).toString();
  const value = await seal(config, "login", { state, nonce, verifier, exp: seconds() + loginAge });
  return { location: authorize.href, cookie: cookie(loginCookie, value, loginAge) };
}

export async function callback(request: Request, url: URL, config: Config) {
  const pending = (await unseal(request, loginCookie, config, ["login"]))?.claims;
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
  if (!config.emails.has(email) && !(hosted && config.domains.has(domain))) return;
  // The signature records whether Google verified the domain. The payload stays the same.
  const value = await seal(config, hosted ? "domain" : "email", { email, exp: seconds() + sessionAge });
  return cookie(sessionCookie, value, sessionAge);
}
