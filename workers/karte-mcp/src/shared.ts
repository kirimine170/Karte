export interface Env {
  ASSETS?: Fetcher;
  DB: D1Database;
  AUDIT: D1Database;
  POST_PREVIEW_BROWSER?: Pick<BrowserRun, "quickAction">;
  DRIVE_ID: string;
  DRIVE_KIND?: string;
  DRIVE_ROOT_FOLDER_ID: string;
  GOOGLE_SERVICE_ACCOUNT_JSON?: string;
  GOOGLE_OAUTH_CLIENT_ID?: string;
  GOOGLE_OAUTH_CLIENT_SECRET?: string;
  GOOGLE_DRIVE_REFRESH_TOKEN?: string;
  GOOGLE_DRIVE_OAUTH_CLIENT_ID?: string;
  GOOGLE_DRIVE_OAUTH_CLIENT_SECRET?: string;
  DRIVE_AUTH?: string;
  WEB_SESSION_SECRET?: string;
  WEB_HOST?: string;
  BETA_HOST?: string;
  MCP_OAUTH?: string;
  MCP_OAUTH_ALLOWED_EMAILS?: string;
  WEB_ALLOWED_EMAILS?: string;
  ADMIN_EMAILS?: string;
  PERSONAL_ALLOWED_EMAILS?: string;
  PERSONAL_OPEN_SIGNUP?: string;
  WEB_ALLOWED_DOMAINS?: string;
  EPHY_ORIGIN?: string;
}

export const encode = (value: string) => new TextEncoder().encode(value);
export const decode = (value: BufferSource) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(value);

export async function sha256(value: string | BufferSource) {
  const hash = await crypto.subtle.digest("SHA-256", typeof value === "string" ? encode(value) : value);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

export { lower, normalize, trim } from "./text-normalization.mjs";
export const now = () => new Date().toISOString();

export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}

export async function bodyBytes(message: Request | Response, maxBytes: number) {
  const reader = message.body?.getReader();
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
  return bytes.subarray(0, size);
}

export async function requestText(request: Request, maxBytes = 1024 * 1024) {
  return decode(await bodyBytes(request, maxBytes));
}
