// Copy only typography and text from received HTML. Scripts, links, and media do not load.
// Unknown layout wrappers such as main or article are unwrapped so their safe children remain.

const formatting = new Set([
    'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'b', 'strong', 'i', 'em', 'del',
    'pre', 'code', 'blockquote', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
]);

const skipped = new Set([
    'script', 'style', 'iframe', 'object', 'embed', 'link', 'meta', 'base',
    'form', 'svg', 'math', 'template', 'noscript', 'video', 'audio', 'source', 'canvas',
]);

const inboxMessagePath = /^content\/inbox\/\d{4}-\d{2}\/[0-9a-f]{64}\/message\.md$/;

export function isInboxMessagePath(path: string): boolean {
    return inboxMessagePath.test(path.replace(/\\/g, '/'));
}

export function copySafeContent(source: ParentNode, target: HTMLElement): void {
    for (const child of source.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
            target.append(child.textContent ?? '');
        } else if (child instanceof HTMLElement) {
            if (skipped.has(child.localName)) {
                continue;
            }
            if (formatting.has(child.localName)) {
                const node = document.createElement(child.localName);
                copySafeContent(child, node);
                target.append(node);
            } else if (child instanceof HTMLImageElement) {
                target.append(child.alt);
            } else {
                copySafeContent(child, target);
            }
        }
    }
}

export function sanitizeUntrustedPreviewHtml(html: string): string {
    const source = new DOMParser().parseFromString(html, 'text/html');
    const body = document.createElement('body');
    copySafeContent(source.body, body);
    return `<!doctype html><html><head><meta charset="utf-8"></head>${body.outerHTML}</html>`;
}
