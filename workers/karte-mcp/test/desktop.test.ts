import { env as bindings } from "cloudflare:workers";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/shared";

const origin = "https://karte.hacksick.com";
const path = "/desktop/latest.json";
const env: Env = { ...(bindings as Env), WEB_HOST: new URL(origin).host, MCP_OAUTH: "on" };
const releasesUrl = "https://api.github.com/repos/kirimine170/Karte/releases?per_page=100&page=";
const releaseRoot = "https://github.com/kirimine170/Karte/releases/";
const download = (tag: string) => `${releaseRoot}download/${encodeURIComponent(tag)}/latest.json`;
const release = (tag_name: string, options: { draft?: boolean; prerelease?: boolean; assets?: { name: string }[] } = {}) =>
  ({ tag_name, draft: false, prerelease: false, assets: [{ name: "latest.json" }], ...options });

function manifest(tag = "v0.9.0") {
  const asset = (name: string) => ({ name, url: `${releaseRoot}download/${tag}/${name}`, sha256: "a1".repeat(32), size: 12345 });
  return {
    schema: 1, version: tag.slice(1), tag, commit: "a1".repeat(20), published_at: "2027-01-02T03:00:00Z",
    notes_url: `${releaseRoot}tag/${tag}`,
    assets: {
      "darwin-arm64": asset("Karte-macOS-apple-silicon.zip"),
      "darwin-amd64": asset("Karte-macOS-intel.zip"),
      "linux-amd64": asset("Karte-linux-amd64.zip"),
      "windows-amd64": asset("Karte-windows-amd64.zip"),
    },
  };
}

function request(init?: RequestInit, pathname = path) {
  return worker.fetch(new Request(origin + pathname, init), env);
}

function mockGitHub(list = Response.json([release("v0.9.0")]), asset = Response.json(manifest())) {
  const outbound = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url === releasesUrl + "1") return list;
    if (url === download("v0.9.0")) return asset;
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", outbound);
  return outbound;
}

beforeEach(async () => {
  await (caches as CacheStorage & { default: Cache }).default.delete(new Request(origin + path));
});

afterEach(() => vi.unstubAllGlobals());

test("serves the highest stable version across all release pages without login", async () => {
  const expected = manifest("v0.10.0+build.1");
  const outbound = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url === releasesUrl + "1") {
      return Response.json([
        release("latest-main-successful-build", { assets: [] }),
        release("v9.0.0", { draft: true }),
        release("v8.0.0", { prerelease: true }),
        release("v7.0.0-rc.1"),
        release("v06.0.0"),
        release("v0.9.0"),
      ], { headers: { Link: '<https://api.github.com/repositories/123/releases?per_page=100&page=2>; rel="next"' } });
    }
    if (url === releasesUrl + "2") return Response.json([release(expected.tag), release("v0.2.0")]);
    if (url === download(expected.tag)) return Response.json(expected);
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", outbound);

  const response = await request({ headers: { Accept: "text/html", Authorization: "Bearer synthetic" } });
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe("application/json");
  expect(response.headers.get("Location")).toBeNull();
  expect(await response.json()).toEqual(expected);
  expect(outbound.mock.calls.map(([url]) => url)).toEqual([releasesUrl + "1", releasesUrl + "2", download(expected.tag)]);
  for (const [, init] of outbound.mock.calls) {
    const headers = new Headers(init?.headers);
    expect(headers.get("User-Agent")).toBe("Karte-Desktop-Worker");
    expect(headers.has("Authorization")).toBe(false);
  }
});

test("returns and caches a JSON 404 until a stable release exists", async () => {
  const outbound = mockGitHub(Response.json([release("latest-main-successful-build"), release("v0.9.0-rc.1")]));
  const response = await request();
  expect(response.status).toBe(404);
  expect(response.headers.get("Content-Type")).toBe("application/json");
  expect(response.headers.get("Cache-Control")).toBe("public, max-age=300");
  expect(await response.json()).toEqual({ error: "no_release" });

  const head = await request({ method: "HEAD" });
  expect(head.status).toBe(404);
  expect(await head.text()).toBe("");
  expect(outbound).toHaveBeenCalledTimes(1);
});

test("shares the GET cache with HEAD and ignores query strings and request headers", async () => {
  const outbound = mockGitHub();
  const head = await request({ method: "HEAD" }, path + "?refresh=1");
  expect(head.status).toBe(200);
  expect(head.headers.get("Content-Type")).toBe("application/json");
  expect(head.headers.get("Cache-Control")).toBe("public, max-age=600");
  expect(await head.text()).toBe("");

  const response = await request({ headers: { Range: "bytes=0-30", "Cache-Control": "no-cache" } }, path + "?refresh=2");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(manifest());
  expect(outbound).toHaveBeenCalledTimes(2);
});

test("returns a JSON 502 for broken JSON and retries the next request", async () => {
  const outbound = mockGitHub(undefined, new Response("{"));
  const response = await request();
  expect(response.status).toBe(502);
  expect(response.headers.get("Content-Type")).toBe("application/json");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toEqual({ error: "upstream_error" });
  expect(outbound).toHaveBeenCalledTimes(2);

  const retry = mockGitHub();
  expect((await request()).status).toBe(200);
  expect(retry).toHaveBeenCalledTimes(2);
});

test.each([
  "https://github.com.example/kirimine170/Karte/releases/download/v0.9.0/Karte-linux-amd64.zip",
  "https://github.com/another/Karte/releases/download/v0.9.0/Karte-linux-amd64.zip",
  `${releaseRoot}download/%2e%2e/latest/download/Karte-linux-amd64.zip`,
])("rejects an asset URL outside Karte's release downloads (%s)", async url => {
  const body = manifest();
  body.assets["linux-amd64"].url = url;
  mockGitHub(undefined, Response.json(body));
  expect((await request()).status).toBe(502);
});

test.each([
  { schema: 2 },
  { version: "0.09.0" },
  { version: "0.8.0" },
  { assets: {} },
  { assets: { "linux-amd64": { ...manifest().assets["linux-amd64"], sha256: "g1".repeat(32) } } },
])("rejects invalid manifest fields (%j)", async fields => {
  mockGitHub(undefined, Response.json({ ...manifest(), ...fields }));
  expect((await request()).status).toBe(502);
});

test("treats a missing manifest on the newest stable release as an upstream error", async () => {
  const outbound = mockGitHub(Response.json([release("v0.9.0"), release("v1.0.0", { assets: [] })]));
  const response = await request({ method: "HEAD" });
  expect(response.status).toBe(502);
  expect(await response.text()).toBe("");
  expect(outbound).toHaveBeenCalledTimes(1);
});

test("returns 502 when GitHub rate limits the release lookup", async () => {
  mockGitHub(new Response(null, { status: 429 }));
  const response = await request();
  expect(response.status).toBe(502);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
});

test("rejects other methods and keeps unknown desktop paths out of the web and MCP handlers", async () => {
  const outbound = mockGitHub();
  const headers = { Accept: "text/html" };
  for (const method of ["POST", "OPTIONS"]) {
    const response = await request({ method, headers });
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("GET, HEAD");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ error: "method_not_allowed" });
  }

  const response = await request({ headers }, "/desktop/unknown");
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "not_found" });
  expect(outbound).not.toHaveBeenCalled();
});
