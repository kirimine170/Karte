import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setupPreviewLinks } from './preview-links';

describe('preview link clicks', () => {
    let doc: Document;
    const links = {
        listFiles: vi.fn(async () => [
            { path: 'content/notes/日.md', title: '日記' },
            { path: 'content/a.md' },
            { path: 'content/notes/notes/日記.md' },
        ]),
        openDocument: vi.fn(async (_path: string, _heading: string) => {}),
        openExternal: vi.fn(),
        showMissing: vi.fn(),
    };

    beforeEach(() => {
        vi.clearAllMocks();
        doc = document.implementation.createHTMLDocument();
        setupPreviewLinks(doc, 'content/notes/current.md', links);
    });

    function click(href: string, attributes: Record<string, string> = {}, middle = false): MouseEvent {
        const link = doc.createElement('a');
        link.setAttribute('href', href);
        Object.entries(attributes).forEach(([name, value]) => link.setAttribute(name, value));
        const label = doc.createElement('strong');
        link.append(label);
        doc.body.append(link);
        const event = new MouseEvent(middle ? 'auxclick' : 'click', {
            button: middle ? 1 : 0, bubbles: true, cancelable: true,
        });
        label.dispatchEvent(event);
        return event;
    }

    it.each(['https://example.invalid/', 'HTTP://example.invalid/', 'mailto:note@example.invalid'])('opens %s externally', (href) => {
        expect(click(href).defaultPrevented).toBe(true);
        expect(links.openExternal).toHaveBeenCalledExactlyOnceWith(href);
        expect(links.listFiles).not.toHaveBeenCalled();
    });

    it.each([
        ['notes/日記.md', 'content/notes/notes/日記.md', ''],
        ['../a.md#見出し', 'content/a.md', '見出し'],
        ['%E6%97%A5.md#%E8%A6%8B%E5%87%BA%E3%81%97', 'content/notes/日.md', '見出し'],
        ['日記', 'content/notes/日.md', ''],
        ['日', 'content/notes/日.md', ''],
    ])('opens %s in the editor', async (href, path, heading) => {
        expect(click(href).defaultPrevented).toBe(true);
        await vi.waitFor(() => expect(links.openDocument).toHaveBeenCalledExactlyOnceWith(path, heading));
    });

    it('handles a middle click without opening another preview', async () => {
        expect(click('../a.md', {}, true).defaultPrevented).toBe(true);
        await vi.waitFor(() => expect(links.openDocument).toHaveBeenCalledExactlyOnceWith('content/a.md', ''));
    });

    it('scrolls to an ID or heading text in the current preview', () => {
        doc.body.innerHTML = '<h2 id="explicit">Sample heading</h2><h3>見出し</h3>';
        const first = doc.querySelector('h2')!;
        const second = doc.querySelector('h3')!;
        first.scrollIntoView = vi.fn();
        second.scrollIntoView = vi.fn();

        expect(click('#explicit').defaultPrevented).toBe(true);
        expect(click('#sample-heading').defaultPrevented).toBe(true);
        expect(click('#%E8%A6%8B%E5%87%BA%E3%81%97').defaultPrevented).toBe(true);
        expect(first.scrollIntoView).toHaveBeenCalledTimes(2);
        expect(second.scrollIntoView).toHaveBeenCalledTimes(1);
        expect(links.listFiles).not.toHaveBeenCalled();
    });

    it('reports missing documents without opening them', async () => {
        expect(click('missing.md').defaultPrevented).toBe(true);
        await vi.waitFor(() => expect(links.showMissing).toHaveBeenCalledTimes(1));
        expect(links.openDocument).not.toHaveBeenCalled();
    });

    it.each([
        'javascript:void(0)', 'java\nscript:void(0)', 'data:text/plain,example', 'file:///note.md', 'custom:note',
        '/content/a.md', '//example.invalid/a.md', 'C:/a.md', 'C%3A%5Ca.md',
        '../../a.md', '%2e%2e%2f%2e%2e%2fa.md', '%2Fcontent/a.md', '..%5c..%5ca.md', '/image/../content/a.md',
    ])('blocks %s without opening anything', (href) => {
        expect(click(href).defaultPrevented).toBe(true);
        expect(links.openExternal).not.toHaveBeenCalled();
        expect(links.listFiles).not.toHaveBeenCalled();
        expect(links.showMissing).not.toHaveBeenCalled();
    });

    it('leaves timestamps, images, and downloads to their existing handlers', () => {
        expect(click('#', { class: 'timestamp-link', 'data-timestamp': '10' }).defaultPrevented).toBe(false);
        expect(click('/image/content/sample.png').defaultPrevented).toBe(false);
        expect(click('attachment.csv', { download: '' }).defaultPrevented).toBe(false);
        expect(links.listFiles).not.toHaveBeenCalled();
        expect(links.openExternal).not.toHaveBeenCalled();
    });
});
