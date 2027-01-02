import { object } from "./shared";

const manifestPath = "/desktop/latest.json";
const repository = "kirimine170/Karte";
const downloadRoot = `https://github.com/${repository}/releases/download/`;
const notesRoot = `https://github.com/${repository}/releases/tag/`;
const releasesUrl = `https://api.github.com/repos/${repository}/releases`;
const userAgent = "Karte-Desktop-Worker";
const stableTag = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?$/;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

type Release = { tag: string; version: bigint[]; assets: unknown };

function newer(version: bigint[], current: bigint[]) {
  for (const [index, part] of version.entries()) {
    if (part !== current[index]) return part > current[index];
  }
  return false;
}

async function latestRelease() {
  let latest: Release | undefined;
  for (let page = 1; ; page++) {
    const response = await fetch(`${releasesUrl}?per_page=100&page=${page}`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": userAgent },
    });
    if (!response.ok) throw new Error("GitHub のリリース一覧を取得できませんでした．");
    const releases: unknown = await response.json();
    if (!Array.isArray(releases)) throw new Error("GitHub のリリース一覧を読み取れませんでした．");
    for (const release of releases) {
      if (!object(release) || typeof release.tag_name !== "string" ||
          typeof release.draft !== "boolean" || typeof release.prerelease !== "boolean") {
        throw new Error("GitHub のリリース情報を読み取れませんでした．");
      }
      if (release.draft || release.prerelease) continue;
      const match = stableTag.exec(release.tag_name);
      if (!match) continue;
      const version = match.slice(1, 4).map(BigInt);
      if (!latest || newer(version, latest.version)) latest = { tag: release.tag_name, version, assets: release.assets };
    }
    if (!/<[^>]+>;\s*rel="next"/.test(response.headers.get("Link") ?? "")) return latest;
  }
}

function validAsset(asset: unknown) {
  return object(asset) && typeof asset.name === "string" && asset.name.length > 0 &&
    typeof asset.url === "string" && asset.url.startsWith(downloadRoot) && URL.canParse(asset.url) &&
    new URL(asset.url).href.startsWith(downloadRoot) &&
    typeof asset.sha256 === "string" && /^[0-9a-f]{64}$/.test(asset.sha256) &&
    typeof asset.size === "number" && Number.isSafeInteger(asset.size) && asset.size >= 0;
}

function validManifest(value: unknown, tag: string) {
  return object(value) && value.schema === 1 && value.tag === tag && value.version === tag.slice(1) &&
    typeof value.commit === "string" && /^[0-9a-f]{40}$/.test(value.commit) &&
    typeof value.published_at === "string" && timestamp.test(value.published_at) && Number.isFinite(Date.parse(value.published_at)) &&
    (value.notes_url === notesRoot + tag || value.notes_url === notesRoot + encodeURIComponent(tag)) &&
    object(value.assets) && Object.keys(value.assets).length > 0 && Object.values(value.assets).every(validAsset);
}

function json(body: unknown, status: number, cache = "no-store", extra?: HeadersInit) {
  const headers = new Headers(extra);
  headers.set("Cache-Control", cache);
  headers.set("X-Content-Type-Options", "nosniff");
  return Response.json(body, { status, headers });
}

async function fetchManifest() {
  const release = await latestRelease();
  if (!release) return json({ error: "no_release" }, 404, "public, max-age=300");
  if (!Array.isArray(release.assets) || !release.assets.some(asset => object(asset) && asset.name === "latest.json")) {
    throw new Error("GitHub のリリースに latest.json がありません．");
  }
  const response = await fetch(`${downloadRoot}${encodeURIComponent(release.tag)}/latest.json`, {
    headers: { "User-Agent": userAgent },
  });
  if (!response.ok) throw new Error("GitHub の latest.json を取得できませんでした．");
  const manifest: unknown = await response.json();
  if (!validManifest(manifest, release.tag)) throw new Error("GitHub の latest.json の形式が正しくありません．");
  return json(manifest, 200, "public, max-age=600");
}

export async function desktopManifest(request: Request, url: URL): Promise<Response> {
  const head = request.method === "HEAD";
  if (url.pathname !== manifestPath) {
    const response = json({ error: "not_found" }, 404);
    return head ? new Response(null, response) : response;
  }
  if (request.method !== "GET" && !head) {
    return json({ error: "method_not_allowed" }, 405, "no-store", { Allow: "GET, HEAD" });
  }

  const key = new Request(new URL(manifestPath, url.origin));
  const cache = (caches as CacheStorage & { default: Cache }).default;
  let response = await cache.match(key).catch(() => undefined);
  if (!response) {
    response = await fetchManifest().catch(() => json({ error: "upstream_error" }, 502));
    if (response.status === 200 || response.status === 404) {
      await cache.put(key, response.clone()).catch(() => undefined);
    }
  }
  return head ? new Response(null, response) : response;
}
