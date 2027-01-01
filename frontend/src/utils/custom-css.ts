import type { Theme } from '../types/ui-state';

const THEME_VAR_NAMES = [
    '--bg',
    '--panel',
    '--ink',
    '--muted',
    '--line-strong',
    '--accent',
    '--font-ui',
    '--main-background',
    '--text-color',
    '--browsername-color',
    '--backgroundcolor',
    '--backgroundcolor-unhover',
    '--opened-tab-backgroundcolor',
    '--border-color',
    '--border-color-unhover',
    '--borderline-color',
    '--shadow-color',
    '--shadow-color-unhover',
    '--input-color-unhover',
    '--loading-color',
    '--closebutton-color',
];

export function getThemeVariablesCSS(): string {
    const cs = getComputedStyle(document.documentElement);
    const lines = THEME_VAR_NAMES.map((name) => {
        const value = cs.getPropertyValue(name).trim();
        return value ? `${name}: ${value};` : '';
    }).filter(Boolean);
    return `:root{${lines.join('')}}`;
}

export function getBasePreviewCSS(): string {
    return `
      :root:not([data-theme]), :root[data-theme] {
        color-scheme: light;
        background: var(--panel);
        --pico-font-size: 16px;
        --pico-line-height: 1.7;
        --pico-color: var(--ink);
        --pico-h1-color: var(--ink);
        --pico-h2-color: var(--ink);
        --pico-h3-color: var(--ink);
        --pico-h4-color: var(--ink);
        --pico-h5-color: var(--ink);
        --pico-h6-color: var(--ink);
        --pico-muted-color: var(--muted);
        --pico-muted-border-color: var(--line-strong);
        --pico-background-color: var(--panel);
        --pico-code-background-color: var(--bg);
        --pico-code-color: var(--ink);
        --pico-code-kbd-background-color: var(--ink);
        --pico-code-kbd-color: var(--panel);
        --pico-blockquote-border-color: var(--line-strong);
        --pico-blockquote-footer-color: var(--muted);
        --pico-table-border-color: var(--line-strong);
        --pico-table-row-stripped-background-color: var(--bg);
        --pico-primary: var(--accent);
        --pico-primary-hover: var(--accent);
        --pico-primary-underline: var(--accent);
        --pico-primary-hover-underline: var(--accent);
        --pico-mark-background-color: var(--bg);
        --pico-mark-color: var(--ink);
        --pico-del-color: var(--ink);
        --pico-ins-color: var(--ink);
      }
      :root[data-theme="dark"] { color-scheme: dark; }
      body {
        margin: 16px;
        background: var(--panel);
        color: var(--ink);
        font: 16px/1.7 var(--font-ui);
      }
      article { background: var(--panel); color: var(--ink); }
      body :where(h1, h2, h3, h4, h5, h6) { color: var(--ink); }
      h1, h2, h3 { margin-top: 1.2em; }
      a, a:is(:hover, :focus, :active) {
        color: var(--accent);
        text-decoration: underline;
        text-decoration-color: currentColor;
      }
      pre, code { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
      pre { padding: 12px; border-radius: 4px; overflow: auto; }
      pre, code, mark { background: var(--bg); color: var(--ink); }
      mark { border-bottom: 1px solid var(--line-strong); }
      kbd { background: var(--ink); color: var(--panel); }
      blockquote { border-inline-start: 3px solid var(--line-strong); color: var(--ink); }
      blockquote footer, figure figcaption { color: var(--muted); }
      :root[data-theme="dark"] .karte-chart svg {
        background: var(--panel);
      }
      :root[data-theme="dark"] .karte-chart svg :is(text, [fill="#111"]) { fill: var(--ink); }
      :root[data-theme="dark"] .karte-chart svg [fill="white"] { fill: var(--panel); }
      :root[data-theme="dark"] .karte-chart svg [stroke="#111"] { stroke: var(--ink); }
      :root[data-theme="dark"] .karte-chart svg [stroke="#ddd"] { stroke: var(--line-strong); }
      @media screen {
        :root[data-theme="dark"] .karte-chart svg rect[fill="#222"] { fill: #f0f0f0; }
        :root[data-theme="dark"] .karte-chart svg rect[fill="#666"] { fill: #c0c0c0; }
        :root[data-theme="dark"] .karte-chart svg rect[fill="#aaa"] { fill: #969696; }
        :root[data-theme="dark"] .karte-chart svg rect[fill="#ddd"] { fill: #727272; }
        :root[data-theme="dark"] .karte-chart svg rect[fill="#bbb"] { fill: #b4b4b4; }
        :root[data-theme="dark"] .karte-chart svg line[stroke="#ddd"] { stroke-opacity: 0.45; }
      }
      del, ins { color: var(--ink); }
      del { text-decoration: line-through; }
      ins { text-decoration: underline; }
      table { border-collapse: collapse; }
      th, td { border: 1px solid var(--line-strong); padding: 6px 10px; color: var(--ink); }
      th { background: var(--bg); font-weight: 700; }
      td { background: var(--panel); }
      hr { border: 0; border-top: 1px solid var(--line-strong); }
      @media print {
        :root:not([data-theme]), :root[data-theme] {
          --panel: white;
          --bg: white;
          --ink: black;
          --muted: black;
          --line-strong: black;
          --accent: black;
          color-scheme: light;
        }
      }
    `;
}

export function isMarpMarkdown(content: string): boolean {
    if (!content.startsWith('---')) {
        return false;
    }
    const fmEnd = content.indexOf('\n---\n');
    if (fmEnd <= 0) {
        return false;
    }
    const yamlContent = content.substring(4, fmEnd);
    const marpMatch = yamlContent.match(/^marp:\s*(true|false)\s*$/m);
    if (marpMatch && marpMatch[1] === 'true') {
        return true;
    }
    const hasHeader = yamlContent.match(/^header:\s*["']?/m);
    const hasFooter = yamlContent.match(/^footer:\s*["']?/m);
    const hasPaginate = yamlContent.match(/^paginate:\s*(true|false)\s*$/m);
    return Boolean(hasHeader || hasFooter || hasPaginate);
}

export function injectCustomCSS(html: string, customCss: string, theme: Theme): string {
    const themeVars = getThemeVariablesCSS();
    const baseCSS = getBasePreviewCSS();
    let cssToInject = themeVars + baseCSS;
    if (customCss) {
        cssToInject += `\n${customCss}`;
    }

    const customStyleRegex = /<style[^>]*id="karte-custom-css"[^>]*>[\s\S]*?<\/style>/i;
    if (customStyleRegex.test(html)) {
        html = html.replace(customStyleRegex, `<style id="karte-custom-css">${cssToInject}</style>`);
    } else if (html.includes('</head>')) {
        html = html.replace('</head>', `<style id="karte-custom-css">${cssToInject}</style></head>`);
    } else if (html.includes('<head>')) {
        html = html.replace('<head>', `<head><style id="karte-custom-css">${cssToInject}</style>`);
    } else if (html.includes('<html')) {
        html = html.replace(/<html([^>]*)>/i, (_match, attrs) => {
            const normalized = attrs.replace(/\s*data-theme="[^"]*"/i, '');
            return `<html${normalized} data-theme="${theme}"><head><style id="karte-custom-css">${cssToInject}</style></head>`;
        });
    } else if (html.includes('<!doctype html>')) {
        if (html.includes('</style>')) {
            const lastStyleEnd = html.lastIndexOf('</style>');
            if (lastStyleEnd !== -1) {
                html =
                    html.slice(0, lastStyleEnd + 8) +
                    `\n<style id="karte-custom-css">${cssToInject}</style>` +
                    html.slice(lastStyleEnd + 8);
            }
        } else if (html.includes('<body>')) {
            html = html.replace('<body>', `<style id="karte-custom-css">${cssToInject}</style>\n<body>`);
        } else {
            html = html.replace('<!doctype html>', `<!doctype html>\n<style id="karte-custom-css">${cssToInject}</style>`);
        }
    } else {
        html = `<style id="karte-custom-css">${cssToInject}</style>\n${html}`;
    }

    return setPreviewTheme(html, theme);
}

export function applyCustomCssToHtml(content: string, html: string, customCss: string, theme: Theme): string {
    if (isMarpMarkdown(content)) {
        return setPreviewTheme(html, theme);
    }
    return injectCustomCSS(html, customCss, theme);
}

function setPreviewTheme(html: string, theme: Theme): string {
    return html
        .replace('<script id="karte-mermaid-bootstrap">', `<script id="karte-mermaid-bootstrap" data-preview-theme="${theme}">`)
        .replace(/<html\b([^>]*)>/i, (_match, attrs: string) => {
            const normalized = attrs.replace(/\s+data-theme\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, '');
            return `<html${normalized} data-theme="${theme}">`;
        });
}
