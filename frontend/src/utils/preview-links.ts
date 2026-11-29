import type { FileItem } from '../types/wails-api';

export const missingDocumentMessage = 'このドキュメントは見つかりませんでした';

export interface PreviewLinks {
    listFiles: () => Promise<FileItem[] | null>;
    openDocument: (path: string, heading: string) => Promise<void>;
    openExternal: (url: string) => void;
    showMissing: () => void;
}

function decode(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return '';
    }
}

function resolvePath(path: string, currentPath: string): string | undefined {
    if (!path || path.startsWith('/') || /[\\:\x00-\x1f]/.test(path)) {
        return;
    }

    const parts = currentPath.startsWith('content/') ? currentPath.split('/').slice(0, -1) : ['content'];
    for (const part of path.split('/')) {
        if (part === '..') {
            if (parts.length === 1) return;
            parts.pop();
        } else if (part && part !== '.') {
            parts.push(part);
        }
    }
    if (parts.length > 1) return parts.join('/');
}

function findDocument(files: FileItem[], path: string): FileItem | undefined {
    const exact = files.find(file => file.path === path);
    if (exact) return exact;

    const directory = path.slice(0, path.lastIndexOf('/') + 1);
    const name = path.slice(directory.length);
    const matches = files.filter(file =>
        file.path.startsWith(directory) && !file.path.slice(directory.length).includes('/') &&
        (file.path.replace(/\.md$/i, '') === path || file.title === name)
    );
    if (matches.length === 1) return matches[0];
}

export function scrollToPreviewHeading(doc: Document, heading: string): void {
    if (!heading) return;
    const slug = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\s-]/gu, '').replace(/\s+/g, '-');
    const target = doc.getElementById(heading) ?? Array.from(doc.querySelectorAll('h1, h2, h3, h4, h5, h6'))
        .find(element => {
            const text = element.textContent?.trim() ?? '';
            return text === heading || slug(text) === heading;
        });
    target?.scrollIntoView?.();
}

export function setupPreviewLinks(doc: Document, currentPath: string, links: PreviewLinks, signal?: AbortSignal): void {
    const onClick = async (event: MouseEvent) => {
        if (event.defaultPrevented || (event.type === 'auxclick' && event.button !== 1)) return;
        const target = event.target as Element | null;
        const link = target?.closest?.('a[href], a[xlink\\:href]');
        if (!link || link.matches('.timestamp-link, [download]')) return;

        const href = (link.getAttribute('href') ?? link.getAttribute('xlink:href') ?? '').trim();
        const pathPart = decode(href.split(/[?#]/, 1)[0] ?? '');
        if (href.startsWith('/image/') && /^\/image\/(?!\/)/.test(pathPart) &&
            !/[\\:\x00-\x1f]/.test(pathPart) && !pathPart.split('/').includes('..')) return;

        event.preventDefault();
        if (/^(https?|mailto):/i.test(href)) {
            links.openExternal(href);
            return;
        }
        if (/^[a-z][a-z\d+.-]*:/i.test(href) || /[\x00-\x1f]/.test(href)) return;

        const hash = href.indexOf('#');
        const heading = hash < 0 ? '' : decode(href.slice(hash + 1));
        if (hash === 0) {
            scrollToPreviewHeading(doc, heading);
            return;
        }

        const path = resolvePath(pathPart, currentPath);
        if (!path) return;
        try {
            const file = findDocument(await links.listFiles() ?? [], path);
            if (file) {
                await links.openDocument(file.path, heading);
            } else {
                links.showMissing();
            }
        } catch (error) {
            console.error('Failed to open preview link:', error);
            links.showMissing();
        }
    };

    doc.addEventListener('click', onClick, { signal });
    doc.addEventListener('auxclick', onClick, { signal });
}
