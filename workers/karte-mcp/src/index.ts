import { desktopManifest } from "./desktop";
import { Budget } from "./drive/access";
import { connectDrive } from "./drive/connect";
import { mcp } from "./mcp";
import { personalMcp } from "./personal-mcp";
import { personalSync } from "./personal-sync";
import { oauth, oauthCallback } from "./oauth";
import type { Env } from "./shared";
import { errorReason } from "./sync/errors";
import { sync } from "./sync/sync";
import { syncHealth } from "./sync/health";
import { web, webFallback } from "./web";
import { response as webResponse } from "./web/layout";
import { mermaidStart } from "./web/mermaid";

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    const webPath = ["/", "/about", "/guide", "/connect", "/onboarding", "/register", "/theme", mermaidStart].includes(url.pathname) ||
      ["/doc/", "/auth/", "/assets/", "/@"].some(prefix => url.pathname.startsWith(prefix)) ||
      ["/favicon.svg", "/favicon.ico", "/favicon-32x32.png", "/apple-touch-icon.png"].includes(url.pathname);
    if (env.BETA_HOST !== undefined && url.origin !== `https://${env.BETA_HOST}`) {
      return webPath ? webResponse(null, 404) : new Response(null, { status: 404 });
    }
    if (url.pathname === "/desktop" || url.pathname.startsWith("/desktop/")) {
      return desktopManifest(request, url);
    }
    if (env.BETA_HOST !== undefined && request.method === "GET" && url.pathname === "/healthz") {
      const headers = { "Cache-Control": "no-store" };
      const health = await syncHealth(env.DB);
      return Response.json(health, { headers, status: health.ok ? 200 : 503 });
    }
    const personalEndpoint = /^\/@([^/]+)\/mcp$/.exec(url.pathname);
    const syncEndpoint = /^\/@([^/]+)\/api\/docs(?:\/([^/]+))?$/.exec(url.pathname);
    if (personalEndpoint || syncEndpoint) {
      if (!env.WEB_HOST || url.origin !== `https://${env.WEB_HOST}` ||
          (request.headers.get("Host") ?? url.host).toLowerCase() !== env.WEB_HOST) return webResponse(null, 404);
      if (personalEndpoint) return personalMcp(request, env, personalEndpoint[1]);
      if (syncEndpoint) return personalSync(request, env, syncEndpoint[1], syncEndpoint[2], url.searchParams.get("after") ?? "");
    }
    const response = await oauth(request, env, url);
    if (response) return response;
    if (url.pathname === "/auth/callback") {
      const callback = await oauthCallback(request, env, url).catch(() => webResponse(null, 500));
      if (callback) return callback;
    }
    const personalHead = request.method === "HEAD" && url.pathname.startsWith("/@");
    if (webPath && !personalHead) return web(request, env, url);
    if (!/^\/(?:\.well-known|api|assets|healthz|mcp|oauth)(?:\/|$)/.test(url.pathname)) {
      const page = await webFallback(request, env, url);
      if (page) return page;
    }
    return mcp(request, env);
  },
  async scheduled(_event, env) {
    const budget = new Budget();
    try {
      await sync(env.DB, () => connectDrive(env, budget), env.DRIVE_ROOT_FOLDER_ID, budget);
    } catch (error) {
      console.error(`Could not access sync state: ${errorReason(error)}`.slice(0, 200));
    }
  },
} satisfies ExportedHandler<Env>;
