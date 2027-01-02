const base = "https://github.com/kirimine170/Karte/releases/download/latest-main-successful-build/";
const downloads = {
  windows: { name: "Windows", label: "Windows 版をダウンロード", href: base + "Karte-windows-amd64.zip" },
  mac: { name: "macOS（Apple Silicon）", label: "Mac 版（Apple Silicon）をダウンロード", href: base + "Karte-macOS-apple-silicon.zip" },
  intel: { name: "macOS（Intel）", label: "Mac 版（Intel）をダウンロード", href: base + "Karte-macOS-intel.zip" },
  linux: { name: "Linux", label: "Linux 版をダウンロード", href: base + "Karte-linux-amd64.zip" },
};

type Desktop = "windows" | "mac" | "linux";

export function visitorOS(headers?: Headers): Desktop | "mobile" | "unknown" {
  const ua = headers?.get("User-Agent") ?? "";
  const platform = (headers?.get("Sec-CH-UA-Platform") ?? "").replace(/"/g, "").trim().toLowerCase();
  if (headers?.get("Sec-CH-UA-Mobile")?.trim() === "?1" ||
      /Android|iPhone|iPad|iPod|Windows Phone|IEMobile|BlackBerry|Opera Mini|Silk|Kindle|Mobile|Tablet/i.test(ua) ||
      platform === "android" || platform === "ios") return "mobile";
  if (platform === "windows") return "windows";
  if (platform === "macos") return "mac";
  if (platform === "linux") return "linux";
  if (platform && platform !== "unknown") return "unknown";
  if (/CrOS|Chrome OS/i.test(ua)) return "unknown";
  if (/Windows NT|Windows/i.test(ua)) return "windows";
  if (/Macintosh|Mac OS X/i.test(ua)) return "mac";
  if (/Linux/i.test(ua)) return "linux";
  return "unknown";
}

export const downloadVary = "User-Agent, Sec-CH-UA-Platform, Sec-CH-UA-Mobile";

export function downloadLinks(headers?: Headers) {
  const os = visitorOS(headers);
  const selected = os === "windows" || os === "mac" || os === "linux" ? downloads[os] : undefined;
  const list = Object.values(downloads).map(item => `<li><a href="${item.href}">${item.name}</a></li>`).join("");
  if (selected) {
    const intel = os === "mac" ? `<p class="lp-intel"><a href="${downloads.intel.href}">Intel Mac はこちら</a></p>` : "";
    return {
      hero: `<a class="button secondary" href="${selected.href}">${selected.label} <span aria-hidden="true">↓</span></a>`,
      details: `${intel}<div class="lp-downloads"><span class="lp-downloads-label">ほかの OS</span><ul>${list}</ul></div>`,
      app: `<a href="${selected.href}">${selected.label} <span aria-hidden="true">↓</span></a>${os === "mac" ? `<a class="lp-intel" href="${downloads.intel.href}">Intel Mac はこちら</a>` : ""}`,
    };
  }
  const notice = os === "mobile" ? "デスクトップ版は PC からダウンロードしてください．" : "お使いの OS を選んでダウンロードしてください．";
  return {
    hero: "",
    details: `<div class="lp-downloads lp-downloads-unknown"><p>${notice}</p><span class="lp-downloads-label">OS 別のダウンロード</span><ul>${list}</ul></div>`,
    app: `<a href="#desktop-downloads">OS 別のダウンロードを見る <span aria-hidden="true">↑</span></a>`,
  };
}

export const downloadCss = `
.lp-downloads { display: flex; flex-wrap: wrap; align-items: baseline; gap: .35rem .9rem; margin-top: 1rem; padding-right: .5rem; font-size: .78rem; line-height: 1.7; background: color-mix(in srgb, var(--bg) 85%, transparent); }
.lp-downloads-label { color: var(--muted); white-space: nowrap; }
.lp-downloads ul { display: flex; flex-wrap: wrap; gap: .25rem .9rem; margin: 0; padding: 0; list-style: none; }
.landing .lp-intel { margin: .65rem 0 0; font-size: .82rem; }
.landing .lp-app .lp-intel { margin-top: .4rem; padding-top: 0; }
.lp-downloads-unknown { flex-direction: column; align-items: stretch; padding: 1rem; border: 1px solid var(--line); background: var(--panel); }
.landing .lp-downloads-unknown p { margin: 0 0 .4rem; font-size: .9rem; }
.lp-downloads-unknown ul { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .5rem .9rem; font-size: .85rem; }
@media (max-width: 380px) {
 .lp-downloads-unknown ul { font-size: .78rem; }
 .landing .lp-downloads-unknown p { font-size: .8rem; white-space: nowrap; }
}
@media (max-width: 320px) {
 .landing .lp-downloads-unknown p { white-space: normal; }
 .lp-downloads-unknown ul { grid-template-columns: minmax(0, 1fr); }
}
@media print { .lp-downloads, .lp-intel { display: none; } }
`;
