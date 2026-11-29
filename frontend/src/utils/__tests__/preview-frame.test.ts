import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writePreviewFrame } from '../preview-frame';

let iframe: HTMLIFrameElement;
let controller: AbortController;

beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<iframe></iframe>';
    iframe = document.querySelector('iframe')!;
    controller = new iframe.contentDocument!.defaultView!.AbortController();
});

afterEach(() => {
    controller.abort();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

it('cancels enhancement and removes the timestamp listener when the frame is disposed', () => {
    const onTimestamp = vi.fn();
    window.addEventListener('karte-timestamp-click', onTimestamp);
    try {
        writePreviewFrame(iframe, '<a class="timestamp-link" href="#" data-timestamp="3">0:03</a>', controller.signal);
        const doc = iframe.contentDocument!;
        const link = doc.querySelector('a')!;
        link.click();
        expect(onTimestamp).toHaveBeenCalledOnce();

        controller.abort();
        vi.runAllTimers();
        expect(doc.querySelector('script')).toBeNull();
        expect(link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(true);
        expect(onTimestamp).toHaveBeenCalledOnce();
    } finally {
        window.removeEventListener('karte-timestamp-click', onTimestamp);
    }
});

it('cancels the Mermaid resize frame after rendering', async () => {
    const requestFrame = vi.fn(() => 42);
    const cancelFrame = vi.fn();
    vi.stubGlobal('requestAnimationFrame', requestFrame);
    vi.stubGlobal('cancelAnimationFrame', cancelFrame);
    const mermaid = { initialize: vi.fn(), run: vi.fn() };
    Object.assign(iframe.contentWindow!, { mermaid });
    writePreviewFrame(iframe, '<pre><code class="language-mermaid">graph TD</code></pre>', controller.signal);

    await vi.runAllTimersAsync();
    expect(mermaid.run).toHaveBeenCalledOnce();
    expect(requestFrame).toHaveBeenCalledOnce();
    controller.abort();
    expect(cancelFrame).toHaveBeenCalledExactlyOnceWith(42);
});
