import MarkdownIt from "markdown-it";
import { postRatio, RULES, textStats } from "../../../frontend/public/postlab-renderer/renderer.mjs";
import { bodyBytes, decode, trim } from "./shared";

type PreviewBrowser = Pick<BrowserRun, "quickAction">;

export const postPreviewPath = "/api/post-preview";
export const postPreviewToolName = "karte_preview_instagram";
const imageTypes = ["image/jpeg", "image/png", "image/webp"];
const pngPrefix = "data:image/png;base64,";
const cardSelector = "#post-preview[data-image-ready]";
const cardWidth = 560;
const maxPhotoBytes = 5 * 1024 * 1024;
const maxMcpPhotoBytes = 704 * 1024;
export const maxImageDataLength = 4 * Math.ceil(maxMcpPhotoBytes / 3) + 23;
export const maxCaption = RULES.app.maxCaption;
export const maxTags = 30;
const tagPattern = /^#?[\p{L}\p{M}\p{N}_]{1,64}$/u;
const escape = new MarkdownIt().utils.escapeHtml;

class PreviewError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

function photoSignature(type: string, prefix: string) {
  switch (type) {
    case "image/jpeg": return prefix.startsWith("\xff\xd8\xff");
    case "image/png": return prefix.startsWith("\x89PNG\r\n\x1a\n");
    case "image/webp": return prefix.startsWith("RIFF") && prefix.slice(8, 12) === "WEBP";
    default: return false;
  }
}

function binaryPreviewImage(value: unknown) {
  if (typeof value === "string" && value.length <= maxImageDataLength) {
    const comma = value.indexOf(",");
    const type = value.slice(5, comma - 7);
    const data = value.slice(comma + 1);
    const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
    if (imageTypes.includes(type) && value.startsWith(`data:${type};base64,`) &&
        data.length >= 16 && data.length % 4 === 0 && data.length / 4 * 3 - padding <= maxMcpPhotoBytes &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(data) && photoSignature(type, atob(data.slice(0, 16)))) {
      return value;
    }
  }
  throw new PreviewError(`image_data に704 KiB以下のJPEG・PNG・WebPのdata URLを指定してください．写真ファイルは ${postPreviewPath} に送信できます．`);
}

function attachmentPreviewImage(type: string, bytes: Uint8Array) {
  const prefix = String.fromCharCode(...bytes.subarray(0, 12));
  const mimeType = imageTypes.find(candidate => photoSignature(candidate, prefix));
  if (!mimeType || (type && type !== "application/octet-stream" && type !== mimeType)) {
    throw new PreviewError("JPEG・PNG・WebPの写真ファイルを指定してください．");
  }
  let data = `data:${mimeType};base64,`;
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64;
  if (native) return data + native.call(bytes);
  // Encode chunks on three-byte boundaries so padding only appears at the end.
  const chunkBytes = 24 * 1024;
  for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
    data += btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkBytes)));
  }
  return data;
}

function cardHtml(source: string, caption: unknown, tags: unknown) {
  if (typeof caption !== "string" || caption.length > maxCaption * 2 ||
      (tags !== undefined && (!Array.isArray(tags) || tags.length > maxTags ||
      !tags.every(tag => typeof tag === "string" && tag.length <= 130 && tagPattern.test(trim(tag)))))) {
    throw new PreviewError("caption と tags を指定してください．タグは30個までで，文字・数字・アンダースコアが使えます．");
  }
  const hashtags = Array.from(new Set((tags ?? []).map((tag: string) => "#" + trim(tag).replace(/^#/, ""))));
  const stats = textStats(caption + (hashtags.length ? "\n\n" + hashtags.join(" ") : ""));
  if (stats.characters > maxCaption || stats.lines > 32) {
    throw new PreviewError(`本文とタグは合計${maxCaption}文字，32行までです．`);
  }
  const ratio = postRatio("0.8", "app");
  const nonce = crypto.randomUUID();
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<title>Karte 投稿プレビュー</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;background:#f4eff8;color:#292132;font:18px/1.55 'Noto Sans CJK JP','Noto Sans JP','Hiragino Sans',sans-serif}
  article{width:${cardWidth}px;padding:24px;background:#f4eff8}
  header{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin:0 0 16px}
  h1{margin:0;color:#48315d;font-size:24px;font-weight:650}
  .label{color:#65506f;font-size:13px;letter-spacing:.08em;font-weight:700}
  img{display:block;width:100%;aspect-ratio:${ratio};object-fit:cover;background:#e7ddef;border-radius:12px}
  p{margin:16px 0 0;overflow-wrap:anywhere;white-space:pre-wrap}
  .tags{color:#66448b;font-size:16px}
</style></head><body>
<article id="post-preview"><header><h1>Instagram投稿プレビュー</h1><span class="label">KARTE</span></header>
<img id="post-photo" src="${source}" alt="投稿写真">
${trim(caption) ? `<p>${escape(caption)}</p>` : ""}
${hashtags.length ? `<p class="tags">${escape(hashtags.join(" "))}</p>` : ""}
</article>
<script nonce="${nonce}">
  const photo = document.querySelector('#post-photo');
  Promise.all([photo.decode(), document.fonts.ready]).then(() => {
    if (photo.naturalWidth * photo.naturalHeight <= 40000000) {
      document.querySelector('#post-preview').setAttribute('data-image-ready', '');
    }
  }, () => {});
</script></body></html>`;
}

async function screenshot(browser: PreviewBrowser, html: string, encoding: "binary" | "base64") {
  const result = await browser.quickAction("screenshot", {
    html,
    selector: cardSelector,
    waitForSelector: { selector: cardSelector, timeout: 7000 },
    actionTimeout: 10000,
    viewport: { width: cardWidth, height: 960 },
    screenshotOptions: { type: "png", encoding, captureBeyondViewport: true },
    cacheTTL: 0,
  });
  if (!result.ok) {
    await result.body?.cancel();
    if (result.status === 429) throw new PreviewError("描画枠が混み合っています．少し待ってからもう一度試してください．", 429);
    if (result.status === 422) throw new PreviewError("写真を読み込めませんでした．JPEGなどで書き出し直すか，縮小して試してください．", 422);
    throw new PreviewError("投稿プレビューを作成できませんでした．", 502);
  }
  return result;
}

export async function callPostPreview(browser: PreviewBrowser, args: Record<string, unknown>) {
  try {
    const html = cardHtml(binaryPreviewImage(args.image_data), args.caption, args.tags);
    const response = await screenshot(browser, html, "base64");
    const data = decode(await bodyBytes(response, 6 * 1024 * 1024)).trim();
    if (!data.startsWith(pngPrefix + "iVBORw0KGgo")) throw new Error("Expected PNG");
    return { content: [
      { type: "image", mimeType: "image/png", data: data.slice(pngPrefix.length), annotations: { audience: ["user"], priority: 1 } },
      { type: "text", text: "Instagram投稿プレビューを作成しました．", annotations: { audience: ["user"] } },
    ] };
  } catch (error) {
    const text = error instanceof PreviewError ? error.message : "投稿プレビューを作成できませんでした．";
    return { content: [{ type: "text", text }], isError: true };
  }
}

export async function uploadPostPreview(request: Request, browser: PreviewBrowser) {
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  try {
    const type = request.headers.get("Content-Type") ?? "";
    if (!/^multipart\/form-data\s*;/i.test(type)) throw new PreviewError("multipart/form-data を指定してください．", 415);
    let body;
    try {
      body = await bodyBytes(request, maxPhotoBytes + 32 * 1024);
    } catch {
      throw new PreviewError("5 MiB以下の写真を指定してください．", 413);
    }
    let form: FormData;
    let tags: unknown;
    try {
      form = await new Response(body, { headers: { "Content-Type": type } }).formData();
      const rawTags = form.get("tags");
      tags = rawTags === null ? undefined : typeof rawTags === "string" && rawTags.length <= 16 * 1024 ? JSON.parse(rawTags) : null;
    } catch {
      throw new PreviewError("写真と本文をフォームに入れ，tags はJSON配列で指定してください．");
    }
    const file = form.get("image");
    if (!(file instanceof File)) throw new PreviewError("image に写真ファイルを指定してください．");
    if (file.size > maxPhotoBytes) throw new PreviewError("5 MiB以下の写真を指定してください．", 413);
    const source = attachmentPreviewImage(file.type, new Uint8Array(await file.arrayBuffer()));
    const response = await screenshot(browser, cardHtml(source, form.get("caption"), tags), "binary");
    if (response.headers.get("Content-Type") !== "image/png") throw new Error("Expected PNG");
    return new Response(response.body, { headers: {
      ...headers, "Content-Type": "image/png", "Content-Disposition": 'attachment; filename="karte-instagram-preview.png"',
    } });
  } catch (error) {
    const status = error instanceof PreviewError ? error.status : 502;
    const message = error instanceof PreviewError ? error.message : "投稿プレビューを作成できませんでした．";
    return new Response(message + "\n", { status, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
  }
}
