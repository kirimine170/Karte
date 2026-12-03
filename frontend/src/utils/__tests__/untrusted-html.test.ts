import { describe, expect, it } from 'vitest';
import { isInboxMessagePath, sanitizeUntrustedPreviewHtml } from '../untrusted-html';

describe('isInboxMessagePath', () => {
    it('accepts a workspace inbox message path', () => {
        const path = 'content/inbox/2026-12/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/message.md';
        expect(isInboxMessagePath(path)).toBe(true);
        expect(isInboxMessagePath(path.replaceAll('/', '\\'))).toBe(true);
    });

    it('rejects other inbox files', () => {
        expect(isInboxMessagePath('content/inbox/2026-12/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/files/note.md')).toBe(false);
        expect(isInboxMessagePath('content/projects/demo/note.md')).toBe(false);
    });
});

describe('sanitizeUntrustedPreviewHtml', () => {
    it('keeps typography and drops scripts, event handlers, and images', () => {
        const html = `<!doctype html><html><body>
            <h1>Template</h1>
            <p onclick="alert(1)">Hello <script>parent.go.main.App.LoadFile('secret')</script><strong>there</strong></p>
            <img src="x" onerror="parent.go.main.App.SaveFile('x','y')">
            <a href="javascript:alert(1)">link text</a>
            <iframe src="https://example.com"></iframe>
        </body></html>`;
        const sanitized = sanitizeUntrustedPreviewHtml(html);
        expect(sanitized).toContain('<h1>Template</h1>');
        expect(sanitized).toContain('<strong>there</strong>');
        expect(sanitized).toContain('Hello ');
        expect(sanitized).toContain('link text');
        expect(sanitized).not.toContain('script');
        expect(sanitized).not.toContain('parent.go');
        expect(sanitized).not.toContain('onclick');
        expect(sanitized).not.toContain('iframe');
        expect(sanitized).not.toContain('javascript:');
        expect(sanitized).not.toContain('<img');
        expect(sanitized).not.toContain('LoadFile');
        expect(sanitized).not.toContain('SaveFile');
    });

    it('unwraps layout containers so typography inside them remains', () => {
        const html = `<!doctype html><html><body>
            <main><article><p>Message body</p></article></main>
            <div class="marp-slide"><h1>Slide</h1><script>parent.go.main.App.LoadFile('x')</script></div>
        </body></html>`;
        const sanitized = sanitizeUntrustedPreviewHtml(html);
        expect(sanitized).toContain('<p>Message body</p>');
        expect(sanitized).toContain('<h1>Slide</h1>');
        expect(sanitized).not.toContain('<main');
        expect(sanitized).not.toContain('<article');
        expect(sanitized).not.toContain('script');
        expect(sanitized).not.toContain('parent.go');
        expect(sanitized).not.toContain('LoadFile');
    });
});
