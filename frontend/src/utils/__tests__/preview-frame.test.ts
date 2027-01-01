import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writePreviewFrame } from '../preview-frame';

let iframe: HTMLIFrameElement;
let controller: AbortController;

beforeEach(() => {
    document.body.innerHTML = '<iframe></iframe>';
    iframe = document.querySelector('iframe')!;
    controller = new iframe.contentDocument!.defaultView!.AbortController();
});

afterEach(() => controller.abort());

it('removes the timestamp listener when the frame is disposed', async () => {
    const onTimestamp = vi.fn();
    window.addEventListener('karte-timestamp-click', onTimestamp);
    try {
        writePreviewFrame(iframe, '<p>Recording [0:03]</p>', controller.signal);
        await vi.waitFor(() => expect(iframe.contentDocument!.querySelector('a')).not.toBeNull());
        const link = iframe.contentDocument!.querySelector<HTMLAnchorElement>('a')!;
        link.click();
        expect(onTimestamp).toHaveBeenCalledOnce();

        controller.abort();
        expect(link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(true);
        expect(onTimestamp).toHaveBeenCalledOnce();
    } finally {
        window.removeEventListener('karte-timestamp-click', onTimestamp);
    }
});

it('preserves renderer source and leaves library loading to the document', async () => {
    writePreviewFrame(iframe, `
        <div class="karte-mermaid" data-mermaid='flowchart LR\nA["[0:03]"]'><pre>Source [0:03]</pre></div>
        <span class="katex" data-katex="[0:03]">[0:03]</span>
        <pre><code class="language-mermaid">Code</code></pre>
        <p>Recording [0:03]</p>`, controller.signal);
    const doc = iframe.contentDocument!;
    expect(doc.querySelector('[data-mermaid]')?.getAttribute('data-mermaid')).toBe('flowchart LR\nA["[0:03]"]');
    expect(doc.querySelector('[data-katex]')?.textContent).toBe('[0:03]');
    expect(doc.querySelector('.language-mermaid')?.textContent).toBe('Code');
    await vi.waitFor(() => expect(doc.querySelectorAll('a.timestamp-link')).toHaveLength(1));
    expect(doc.querySelector('script[src], link[href]')).toBeNull();
});
